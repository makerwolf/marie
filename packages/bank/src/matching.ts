/**
 * Matching bank transactions to the books (ADR-0020, sections 3 to 6). A match joins a transaction to a journal entry, with
 * the amount it covers. The entry is made by the commands that exist: a payment on an invoice (`invoice.record_payment`'s
 * logic), the booking of a receipt (`receipt.book`'s logic), or it is an entry that is there already. Whatever is made is a
 * DRAFT entry; posting stays `journal.post`. Nothing here is automatic: a suggestion becomes a draft only by a command.
 *
 * Scopes: `bank:write` for the commands (risk draft), `bank:read` for `suggest`. The handlers also need `ledger:write` in
 * the caller's scopes for invoices, entries and the bookings without a document, and `receipts:write` for a receipt.
 *
 * A booking made by `match` or `book` is undone with `journal.draft.discard` (a draft) or `journal.reverse` (posted), which
 * frees the transaction again; `unmatch` removes only the link and leaves the entry.
 */
import { DomainError, defineCommand, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { CONTACT_STORE, DOCUMENT_STORE, ORGANIZATION_PROFILE_STORE, assertPaymentPeriodOpen, openAmountOf, planInvoicePayment, recordInvoicePayment, recordInvoiceRefund, storeInvoicePayment } from '@marie/invoicing';
import { FILING_STORE, LEDGER_STORE, LedgerError, entryOutput, organizationOf, planBooking, type BankAccount, type BookingKind, type BookingLine, type JournalEntry, type JournalLine } from '@marie/ledger';
import { RECEIPT_STORE, attachReceiptBooking, type ReceiptRecord as Receipt, planReceiptBooking, storeReceiptBooking } from '@marie/receipts';
import { z } from 'zod';
import { chargesOf } from './charges.js';
import { BankError } from './repository.js';
import { SAVEPOINTS } from './savepoint.js';
import { deriveState } from './state.js';
import { TAX_PARTS_TEXT, registerTaxAccountCommands, taxPartLines, taxPartSchema, taxPartsOf } from './tax-account.js';
import { seriesProposalFor, seriesProposalOutput } from './series-proposals-core.js';
import { transferProposalOf, transferProposalOutput } from './transfer-proposals.js';
import { proposeSettlements, type SettleCandidate, type SettleProposal } from './settle-proposals.js';
import { rankCandidates, strongMatchIndex, type SuggestCandidate, type SuggestReason } from './suggest.js';
import { proposeTaxOffice, type FilingPayable } from './tax-office-suggest.js';
import { THIRD_PARTY, formatMinor, linksOf, repo, requireBankAccount, requireTransaction, startDatesOf, transactionOutput, viewOf } from './transactions.js';
import type { BankTransactionRecord } from './repository.js';

const id = z.uuid();
const isoDate = z.iso.date();
const minor = z.int();
const positive = z.int().min(1);

const warningOutput = z.array(z.object({ code: z.string(), lineIndex: z.int().min(0), message: z.string() }));

export const reasonOutput = z.discriminatedUnion('code', [
  z.object({ code: z.literal('number_in_remittance'), number: z.string() }),
  z.object({ code: z.literal('amount_equal'), amount: minor }),
  /** Instead of amount_equal: the document's amount with the bank's charges is what is left of the movement. */
  z.object({ code: z.literal('amount_equal_with_charges'), amount: minor, charges: minor, remaining: minor }),
  /** Instead of an amount reason, for a receipt in a foreign currency: the text names its amount; `converted` is its part of the movement at `rate`. */
  z.object({ code: z.literal('foreign_amount_in_remittance'), amount: minor, currency: z.string(), rate: z.string().optional(), converted: minor.optional() }),
  z.object({ code: z.literal('amount_differs'), open: minor, remaining: minor }),
  /** Step 6, instead of amount_differs: difference is remaining minus open (positive: more was paid than the receipt states). */
  z.object({ code: z.literal('amount_near'), open: minor, remaining: minor, difference: minor }),
  z.object({ code: z.literal('iban_known'), iban: z.string(), source: z.enum(['receipt_hint', 'earlier_payment']) }),
  z.object({ code: z.literal('name_close'), transactionName: z.string(), candidateName: z.string(), how: z.enum(['equal', 'contains', 'overlap']) }),
  z.object({ code: z.literal('date_distance'), days: z.int(), basis: z.enum(['service']).optional() }),
  z.object({ code: z.literal('date_in_remittance'), date: isoDate }),
]);

export const suggestionOutput = z.object({
  kind: z.enum(['invoice', 'receipt']),
  id,
  number: z.string().nullable(),
  name: z.string().nullable(),
  /** Positive: what is open on the invoice, or what the receipt would move on the bank account. */
  openAmount: minor,
  /** The currency of `openAmount`: the currency of the transaction, or, for a receipt in a foreign currency, its own. */
  currency: z.string(),
  /** Invoice: due date, else issue date. Receipt: issue date. */
  date: isoDate.nullable(),
  /** A receipt: the direction it has (an income receipt is money received, ADR-0045); absent for an invoice. */
  receiptDirection: z.enum(['expense', 'income']).optional(),
  /** 1 (number found, amount equal) to 5 (amount equal); lower comes first. */
  step: z.int().min(1).max(6),
  /** Stable codes with the values found, so a person or an agent sees why. */
  reasons: z.array(reasonOutput),
  /**
   * The bank's charges to pass on to `match {charges: {amount}}`: with the reason amount_equal_with_charges, and for a receipt in a
   * foreign currency when the movement names charges (its amount in the base currency is then the rest). Else null.
   */
  charges: minor.nullable(),
  /**
   * A hint: this is a very likely match (at most one suggestion of the answer, always the first). Computed on all candidates, not only
   * on the ones returned. Nothing is booked or matched by it; the person or agent still decides.
   */
  strong: z.boolean(),
});

export const settleProposalOutput = z.object({
  proposals: z.array(
    z.object({
      rule: z.enum(['numbers', 'customer']),
      /** The documents of the combination, in the order they would be settled; invoices and receipts only in rule numbers. */
      documents: z.array(
        z.object({
          kind: z.enum(['invoice', 'receipt']),
          id,
          number: z.string().nullable(),
          /** The customer of an invoice, the supplier of a receipt. */
          name: z.string().nullable(),
          openAmount: minor,
          /** Invoice: due date, else issue date. Receipt: issue date. */
          date: isoDate.nullable(),
          /** A receipt: the direction it has (an income receipt is money received, ADR-0045); absent for an invoice. */
          receiptDirection: z.enum(['expense', 'income']).optional(),
        }),
      ),
      sum: minor,
      /** What is open of the transaction minus the sum: negative when less arrived than the documents, positive when more. */
      difference: minor,
      /** More than one combination fits the amount. */
      ambiguous: z.boolean(),
      /** A hint: this combination is very likely the payment (rule numbers, difference 0, not ambiguous, the search not cut, every document found by a number of its own; at most one proposal has it). Nothing is matched or booked by it. */
      strong: z.boolean(),
      reasons: z.array(reasonOutput),
    }),
  ),
  /** The search for combinations stopped at its limit: there may be more. */
  searchCut: z.boolean(),
});

const taxReasonOutput = z.discriminatedUnion('code', [
  z.object({ code: z.literal('tax_office_name'), text: z.string() }),
  z.object({ code: z.literal('tax_office_iban'), iban: z.string(), basis: z.enum(['iban', 'iban_other_period', 'iban_form']), text: z.string() }),
  z.object({ code: z.literal('remittance_code'), settlementCode: z.string(), period: z.string().nullable(), text: z.string() }),
  z.object({ code: z.literal('charges_choose_tax'), settlementCode: z.string(), text: z.string() }),
  z.object({ code: z.literal('unknown_code'), settlementCode: z.string(), text: z.string() }),
  z.object({ code: z.literal('no_code'), text: z.string() }),
  z.object({ code: z.literal('several_parts'), text: z.string() }),
  z.object({ code: z.literal('vat_filing_payable_equal'), filingId: id, from: isoDate, to: isoDate, amount: minor, text: z.string() }),
  z.object({ code: z.literal('amount_to_choose'), text: z.string() }),
]);

/** The proposal of a booking of kind `tax_office` for a transaction recognised as a tax-office movement; null for any other. */
const taxOfficeProposalOutput = z
  .object({
    basis: z.enum(['name', 'iban', 'iban_other_period', 'iban_form']),
    /** Empty: a tax-office movement without a part. `part` null: the person chooses the tax (surcharges and interest). `amount` is filled only when there is one entry. */
    parts: z.array(z.object({ part: z.enum(['vat', 'vat_charges', 'income_tax', 'income_tax_charges']).nullable(), amount: minor.nullable(), code: z.string().nullable() })),
    reasons: z.array(taxReasonOutput),
  })
  .nullable();

/** The proposal of a private withdrawal (money out) or deposit (money in) for a transaction with one of the owner's private IBANs (ADR-0040); null for any other. */
/** One document of a proposed combination, as the commands answer it. */
export const settleProposalDocumentOutput = settleProposalOutput.shape.proposals.element.shape.documents.element;

const privateProposalOutput = z.object({ kind: z.literal('private'), direction: z.enum(['withdrawal', 'deposit']), iban: z.string() }).nullable();

const SHORT_DESCRIPTION = 140;

const normalisedIban = (iban: string | null): string | null => (iban === null || iban.trim() === '' ? null : iban.replace(/\s+/gu, '').toUpperCase());

/** The owner's private IBANs of the current profile, normalised. */
async function privateIbansOf(context: HandlerContext): Promise<ReadonlySet<string>> {
  const profile = await context.tx.get(ORGANIZATION_PROFILE_STORE).current();
  return new Set((profile?.privateIbans ?? []).map((iban) => iban.replace(/\s+/gu, '').toUpperCase()));
}

/** Private proposal of one transaction against the given IBANs; `openAmount` decides the direction. Never books anything. */
function privateProposalOf(ibans: ReadonlySet<string>, transaction: BankTransactionRecord, openAmount: number) {
  const iban = normalisedIban(transaction.counterpartyIban);
  if (iban === null || !ibans.has(iban) || openAmount === 0) return null;
  return { kind: 'private' as const, direction: openAmount < 0 ? ('withdrawal' as const) : ('deposit' as const), iban };
}

/** The default description of an entry made from a transaction: counterparty name and remittance, shortened. Third-party text, as data. */
function describe(transaction: BankTransactionRecord): string {
  const text = [transaction.counterpartyName, transaction.remittance]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(' – ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '') return `Bank transaction ${transaction.bookingDate}`;
  return text.length > SHORT_DESCRIPTION ? `${text.slice(0, SHORT_DESCRIPTION - 1)}…` : text;
}

/** Handlers that make or link entries need scopes beyond `bank:write`; the executor checks only the scope of the command. */
export function requireScopes(context: HandlerContext, scopes: readonly string[], what: string): void {
  for (const scope of scopes) {
    if (!context.actor.scopes.has(scope)) {
      throw new BankError('missing_scope', `Forbidden: ${what} also needs the scope ${scope}, which this caller does not have.`);
    }
  }
}

/** The service period of a receipt; one date alone is both ends. */
function servicePeriodOf(receipt: Receipt): { servicePeriod: { from: string; to: string } } | Record<string, never> {
  const from = receipt.serviceDateFrom ?? receipt.serviceDateTo;
  const to = receipt.serviceDateTo ?? receipt.serviceDateFrom;
  return from === null || from === undefined || to === null || to === undefined ? {} : { servicePeriod: { from, to: to < from ? from : to } };
}

/** The candidate of a receipt for a bank transaction, in the currency of the receipt (the caller marks a foreign one). */
export function receiptToCandidate(receipt: Receipt): SuggestCandidate {
  const hints = receipt.paymentHints;
  return {
    kind: 'receipt',
    receiptDirection: receipt.direction,
    id: receipt.id,
    number: receipt.documentNumber,
    name: receipt.supplierName,
    // what the payment moves: the document's total plus a payment-difference line
    openAmount: receipt.paidTotal as number,
    // only such a receipt can take a difference line, so only it is proposed for a nearly equal amount
    differenceAllowed: receipt.direction === 'expense' && receipt.kind !== 'credit_note',
    date: receipt.issueDate,
    ...servicePeriodOf(receipt),
    numbers: [receipt.documentNumber, hints.reference].filter((value): value is string => value !== null && value !== undefined && value !== ''),
    ibans: hints.iban === undefined ? [] : [hints.iban.replace(/\s+/g, '').toUpperCase()],
  };
}

/** Whether a receipt is money received (an income receipt or a credit note) rather than money paid out. */
export const receiptIsCredit = (receipt: Pick<Receipt, 'direction' | 'kind'>): boolean => receipt.direction === 'income' || receipt.kind === 'credit_note';

interface PooledReceipt {
  readonly credit: boolean;
  readonly currency: string;
  readonly candidate: SuggestCandidate;
}

interface PooledInvoice {
  readonly currency: string;
  readonly candidate: SuggestCandidate;
}

/**
 * The open documents a transaction can be matched to, read once: so a command that looks at many transactions (`bank_transaction.suggest_for_receipt`)
 * reads the invoices and receipts once, not once per transaction. The currency and the direction are chosen per transaction (`candidatesFor`).
 */
export interface CandidatePool {
  readonly invoices: readonly PooledInvoice[];
  readonly receipts: readonly PooledReceipt[];
}

/** Ready, not booked receipts with an amount and a currency (at most 1000, oldest first); `receipts: false` reads none. */
async function loadReadyReceipts(context: HandlerContext): Promise<PooledReceipt[]> {
  const pooled: PooledReceipt[] = [];
  const receipts = context.tx.get(RECEIPT_STORE);
  let afterReceipt: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const batch = await receipts.list({ status: 'ready', limit: 200, afterId: afterReceipt, order: 'oldest' });
    for (const receipt of batch) {
      if (receipt.journalEntryId !== null || receipt.paidTotal === null || receipt.paidTotal <= 0 || receipt.currency === null) continue;
      pooled.push({ credit: receiptIsCredit(receipt), currency: receipt.currency, candidate: receiptToCandidate(receipt) });
    }
    if (batch.length < 200) break;
    afterReceipt = batch.at(-1)?.id;
  }
  return pooled;
}

/** Issued and partly paid invoices with something open (at most 1000 per status). */
async function loadOpenInvoices(context: HandlerContext): Promise<PooledInvoice[]> {
  const documents = context.tx.get(DOCUMENT_STORE);
  const pooled: PooledInvoice[] = [];
  // an invoice reads its customer once per contact, not once per invoice (there is no batch read of documents; each detail is still read alone)
  const contactNames = new Map<string, string | undefined>();
  const nameOfContact = async (contactId: string): Promise<string | undefined> => {
    if (!contactNames.has(contactId)) contactNames.set(contactId, (await context.tx.get(CONTACT_STORE).get(contactId))?.name);
    return contactNames.get(contactId);
  };
  for (const status of ['issued', 'partly_paid'] as const) {
    let afterId: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const batch = await documents.list({ type: 'invoice', status, limit: 200, afterId });
      for (const summary of batch) {
        const detail = await documents.get(summary.id);
        if (detail === undefined) continue;
        const openAmount = openAmountOf(detail);
        if (openAmount <= 0) continue;
        pooled.push({
          currency: detail.currency,
          candidate: {
            kind: 'invoice',
            id: detail.id,
            number: detail.number,
            // an imported invoice has no snapshot: the contact it is linked to, else the first line of the address as printed
            name: detail.contactSnapshot?.name ?? (detail.contactId === null ? undefined : await nameOfContact(detail.contactId)) ?? detail.buyerAddress?.split('\n')[0] ?? null,
            openAmount,
            date: detail.dueDate ?? detail.issueDate,
            // a final invoice is also found by the number of an advance invoice it settles (ADR-0023): the customer may still name that one
            numbers: [
              ...(detail.number === null ? [] : [detail.number]),
              ...detail.links.filter((link) => link.relation === 'final_for' && link.fromDocumentId === detail.id && link.toNumber !== null).map((link) => link.toNumber as string),
            ],
            ibans: [],
            ...(detail.contactId !== null && { contactId: detail.contactId }),
          },
        });
      }
      if (batch.length < 200) break;
      afterId = batch.at(-1)?.id;
    }
  }
  return pooled;
}

export async function loadCandidatePool(context: HandlerContext, which: { readonly invoices: boolean; readonly receipts: boolean }): Promise<CandidatePool> {
  return { invoices: which.invoices ? await loadOpenInvoices(context) : [], receipts: which.receipts ? await loadReadyReceipts(context) : [] };
}

/**
 * The candidates of a transaction in this currency and direction: the open invoices (a credit only), and the ready receipts that point the
 * way of the transaction (an income receipt or credit note is money received, an expense is money paid out). `suggest` takes foreign-currency
 * receipts too (found by number or by their amount in the text), a settlement leaves them out.
 */
export function candidatesFor(pool: CandidatePool, currency: string, credit: boolean, withForeign: boolean): SuggestCandidate[] {
  const candidates: SuggestCandidate[] = credit ? pool.invoices.filter((invoice) => invoice.currency === currency).map((invoice) => invoice.candidate) : [];
  for (const receipt of pool.receipts) {
    if (receipt.credit !== credit) continue;
    const foreign = receipt.currency !== currency;
    if (foreign && !withForeign) continue;
    candidates.push(foreign ? { ...receipt.candidate, foreign: true, currency: receipt.currency } : receipt.candidate);
  }
  return candidates;
}

export const remittancesOf = (transaction: BankTransactionRecord): string[] =>
  [transaction.remittance, ...transaction.details.map((detail) => detail.remittance)].filter((text): text is string => text !== null);

/** The `charges` of one suggestion (see `suggestionOutput`); `named` are those of the movement. */
export function suggestionCharges(candidate: SuggestCandidate, reasons: readonly SuggestReason[], named: number | null): number | null {
  return reasons.some((reason) => reason.code === 'amount_equal_with_charges') || candidate.foreign === true ? named : null;
}

/** The forward direction of `bank_transaction.suggest` for one transaction with something open: the ranking of all its candidates and what decides `strong`. */
export async function forwardSuggestion(context: HandlerContext, countries: CountryRegistry, transaction: BankTransactionRecord, openAmount: number, pool: CandidatePool) {
  const credit = openAmount > 0;
  const candidates = candidatesFor(pool, transaction.currency, credit, true);
  const paidFrom = transaction.counterpartyIban === null ? new Set<string>() : await repo(context).contactsPaidFromIban(transaction.counterpartyIban);
  const taxOffice = await proposeTaxOfficeBooking(context, countries, transaction, openAmount);
  const charges = chargesOf(transaction, openAmount);
  const ranked = rankCandidates(
    {
      bookingDate: transaction.bookingDate,
      remaining: Math.abs(openAmount),
      currency: transaction.currency,
      counterpartyName: transaction.counterpartyName,
      counterpartyIban: transaction.counterpartyIban,
      remittances: remittancesOf(transaction),
      charges,
      credit,
    },
    candidates,
    { contactsPaidFromIban: paidFrom },
  );
  // a transfer between own accounts wins over a private IBAN (ADR-0076)
  const transferProposal = await transferProposalOf(context, transaction);
  const privateProposal = transferProposal !== null ? null : privateProposalOf(await privateIbansOf(context), transaction, openAmount);
  const strongIndex = strongMatchIndex(ranked, { hasOtherProposal: taxOffice !== null || privateProposal !== null || transferProposal !== null });
  return { ranked, strongIndex, taxOffice, privateProposal, transferProposal, charges };
}

/** Whether the transaction has a proposal that is not a document (tax office, private IBAN, own transfer): then no suggestion is called strong. */
export async function hasOtherProposal(context: HandlerContext, countries: CountryRegistry, transaction: BankTransactionRecord, openAmount: number): Promise<boolean> {
  return (await proposeTaxOfficeBooking(context, countries, transaction, openAmount)) !== null || privateProposalOf(await privateIbansOf(context), transaction, openAmount) !== null || (await transferProposalOf(context, transaction)) !== null;
}

/** The proposals of a combination of documents for one transaction (`bank_transaction.suggest_settlement`); the pool holds the candidates of the direction. */
export async function settlementProposals(context: HandlerContext, transaction: BankTransactionRecord, openAmount: number, pool: CandidatePool) {
  const candidates: SettleCandidate[] = candidatesFor(pool, transaction.currency, openAmount > 0, false);
  const paidFrom = transaction.counterpartyIban === null ? new Set<string>() : await repo(context).contactsPaidFromIban(transaction.counterpartyIban);
  return proposeSettlements(
    {
      remaining: Math.abs(openAmount),
      counterpartyName: transaction.counterpartyName,
      counterpartyIban: transaction.counterpartyIban,
      remittances: remittancesOf(transaction),
    },
    candidates,
    paidFrom,
  );
}

/** A proposal of a combination as the commands answer it. */
export function settleProposalView(proposal: SettleProposal) {
  return {
    rule: proposal.rule,
    documents: proposal.documents.map((document) => ({
      kind: document.kind,
      id: document.id,
      number: document.number,
      name: document.name,
      openAmount: document.openAmount,
      date: document.date,
      ...(document.receiptDirection !== undefined && { receiptDirection: document.receiptDirection }),
    })),
    sum: proposal.sum,
    difference: proposal.difference,
    ambiguous: proposal.ambiguous,
    strong: proposal.strong,
    reasons: proposal.reasons.map((reason) => ({ ...reason })),
  };
}

export interface OpenTransaction {
  readonly transaction: BankTransactionRecord;
  readonly bankAccount: BankAccount;
  /** What the counted links leave open, signed like the transaction; never 0. */
  readonly remaining: number;
}

/** The transaction as a match or booking needs it: not ignored, not before the start date, with something left to cover. */
export async function openTransactionOf(context: HandlerContext, transactionId: string): Promise<OpenTransaction> {
  const transaction = await requireTransaction(context, transactionId);
  const { startDates } = await startDatesOf(context);
  const derived = deriveState(transaction, startDates, await linksOf(context, transaction.id));
  if (derived.state === 'ignored') throw new BankError('transaction_ignored', 'This transaction is set aside (ignored). Take it back with bank_transaction.unignore first.');
  if (derived.state === 'before_start') {
    throw new BankError('transaction_before_start', 'This transaction lies before the start date of its bank account: it belongs to the time before MARIE and is not matched.');
  }
  if (derived.openAmount === 0) {
    throw new BankError('transaction_covered', 'The links of this transaction cover its whole amount already. Remove one with bank_transaction.unmatch, or discard or reverse its entry, to match it again.');
  }
  return { transaction, bankAccount: await requireBankAccount(context, transaction.bankAccountId), remaining: derived.openAmount };
}

/** Whether the receipt is in a currency other than the one of the bank account (an unknown receipt is not: planning it says so). */
async function isForeignReceipt(context: HandlerContext, receiptId: string, currency: string): Promise<boolean> {
  const receipt = await context.tx.get(RECEIPT_STORE).get(receiptId);
  return receipt !== undefined && receipt.currency !== null && receipt.currency !== currency;
}

/**
 * An income receipt (ADR-0045) is matched to money received (a credit), said in words of the case before the planner makes an entry that would
 * point the other way. The other receipts keep the sentence of `assertFits`, which names the amounts: an expense needs a debit, a credit note a credit.
 */
async function assertIncomeReceiptDirection(context: HandlerContext, receiptId: string, amount: number): Promise<void> {
  const receipt = await context.tx.get(RECEIPT_STORE).get(receiptId);
  if (receipt?.direction === 'income' && amount < 0) {
    throw new BankError('wrong_direction', 'An income receipt is matched to money received (a credit); this transaction is a debit (money paid out).');
  }
}

const sumOn = (lines: readonly JournalLine[], accountId: string): number => lines.filter((line) => line.accountId === accountId).reduce((sum, line) => sum + line.amount, 0);

/** What an entry the planner made moves on the bank account must have the direction of the transaction and fit the remaining amount. */
function assertFits(moved: number, open: OpenTransaction, what: string): void {
  const { transaction, remaining, bankAccount } = open;
  if (moved === 0 || Math.sign(moved) !== Math.sign(transaction.amount)) {
    throw new BankError(
      'wrong_direction',
      `${what} would move ${formatMinor(moved, bankAccount.currency)} on the bank account, but the transaction is ${formatMinor(transaction.amount, transaction.currency)}: ` +
        'money paid out (a debit) matches an expense, money received (a credit) matches an invoice payment, a credit note or an income receipt.',
    );
  }
  if (Math.abs(moved) > Math.abs(remaining)) {
    throw new BankError(
      'amount_exceeds_remaining',
      `${what} would move ${formatMinor(moved, bankAccount.currency)} on the bank account, but only ${formatMinor(remaining, transaction.currency)} of the transaction is not covered by links yet.`,
    );
  }
}

async function periodOpen(context: HandlerContext, countries: CountryRegistry, entryDate: string, lines: readonly JournalLine[]): Promise<void> {
  await assertPaymentPeriodOpen(context, countries, [entryDate, ...lines.flatMap((line) => (line.tax?.pointDate === undefined ? [] : [line.tax.pointDate]))]);
}

/** What `bookReceiptOnTransaction` needs of a receipt target (the shape `bank_transaction.match` takes). */
export interface ReceiptTarget {
  readonly receiptId: string;
  readonly amount?: number | undefined;
  readonly rateByPaymentDate?: true | undefined;
  readonly supplyDate?: string | undefined;
  readonly vatRate?: string | undefined;
  readonly vatRateSource?: 'import' | undefined;
  readonly description?: string | undefined;
}

/**
 * The booking of a ready receipt as paid by a transaction: what `bank_transaction.match` does for a `{receiptId}` target, in one place so that
 * a command that proposes a receipt (ADR-0044 slice 2) books it no other way. A receipt in a foreign currency is paid in the currency of the bank
 * account: `amount` is what this link paid for the whole document (ADR-0026). Makes the DRAFT entry; the caller links it (`linkAndShow`).
 */
export async function bookReceiptOnTransaction(context: HandlerContext, countries: CountryRegistry, open: OpenTransaction, target: ReceiptTarget, paymentDate: string) {
  const { transaction, bankAccount, remaining } = open;
  await assertIncomeReceiptDirection(context, target.receiptId, transaction.amount);
  const foreign = await isForeignReceipt(context, target.receiptId, bankAccount.currency);
  if (!foreign && target.amount !== undefined) {
    throw new BankError('amount_mismatch', 'A receipt in the currency of the bank account is booked whole; leave out the amount.');
  }
  const baseAmount = foreign ? (target.amount ?? Math.abs(remaining)) : undefined;
  if (baseAmount !== undefined && baseAmount > Math.abs(remaining)) {
    throw new BankError(
      'amount_exceeds_remaining',
      `The amount ${formatMinor(baseAmount, transaction.currency)} is more than the ${formatMinor(Math.abs(remaining), transaction.currency)} of the transaction that no link covers yet.`,
    );
  }
  const planned = await planReceiptBooking(context, countries, {
    id: target.receiptId,
    paymentDate,
    paymentAccount: 'bank',
    bankAccountId: bankAccount.id,
    ...(target.rateByPaymentDate === true && { rateByPaymentDate: true }),
    ...(target.supplyDate !== undefined && { supplyDate: target.supplyDate }),
    ...(baseAmount !== undefined && { baseAmount }),
    ...(target.vatRate !== undefined && { vatRate: target.vatRate }),
    ...(target.vatRateSource !== undefined && { vatRateSource: target.vatRateSource }),
    ...(target.description !== undefined && { description: target.description }),
  });
  const moved = sumOn(planned.plan.result.lines, bankAccount.ledgerAccountId);
  assertFits(moved, open, 'Booking this receipt');
  await periodOpen(context, countries, planned.plan.result.entryDate, planned.plan.result.lines);
  const booked = await storeReceiptBooking(context, countries, planned);
  return { entry: booked.entry, warnings: booked.warnings, moved };
}

/** Links the new entry, and returns the transaction as it stands then. */
export async function linkAndShow(context: HandlerContext, transaction: BankTransactionRecord, entryId: string, amount: number, automatic = false) {
  await repo(context).insertMatch({ transactionId: transaction.id, entryId, amount, ...(automatic && { automatic: true }) });
  return viewOf(context, transaction);
}

async function mustHaveSystemAccount(context: HandlerContext, role: string): Promise<string> {
  const account = (await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).find((candidate) => candidate.systemRole === role);
  if (account === undefined) throw new BankError('missing_system_account', `The chart has no account with the system role "${role}".`);
  return account.id;
}

export function assertActive(account: BankAccount): void {
  if (!account.active) throw new BankError('bank_account_inactive', `The bank account "${account.name}" is deactivated. Activate it again with bank_account.update.`);
}

type BookingSpec = z.output<typeof bookingSpecSchema>;

/** A movement worked out but not stored: the lines of its entry. */
interface PlannedMovement {
  readonly entryDate: string;
  readonly description: string;
  readonly lines: JournalLine[];
  readonly warnings: Array<{ code: string; lineIndex: number; message: string }>;
}

/**
 * What a category booking is: the direction of the money says expense or income, unless every line is on a category of the other side.
 * Then it is money that comes back: a credit on expense categories takes an expense back (goods returned, a double payment), a debit on
 * income categories takes income back. Its lines are negative; `amount_mismatch` refuses them with the wrong sign.
 */
async function categoryBookingKind(context: HandlerContext, lines: readonly BookingLine[], amount: number): Promise<BookingKind> {
  const [usual, opposite] = amount < 0 ? (['expense', 'income'] as const) : (['income', 'expense'] as const);
  const kinds = new Map((await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: false })).map((account) => [account.id, account.kind]));
  const kind = lines.every((line) => line.accountId !== undefined && kinds.get(line.accountId) === opposite) ? opposite : usual;
  return kind === 'expense' ? 'expense_paid' : 'income_received';
}

/**
 * The planning of a movement without a document (`bank_transaction.book`, and a part of a settlement): what a booking of the given kind
 * makes of `amount` (signed like the transaction: a debit is negative) on the bank account of the transaction, on the payment date.
 * Nothing is stored. `counterAccountId` names the other side of a transfer to another transaction; the other kinds find theirs.
 */
async function planMovement(
  context: HandlerContext,
  countries: CountryRegistry,
  subject: { readonly transaction: BankTransactionRecord; readonly bankAccount: BankAccount },
  booking: BookingSpec,
  amount: number,
  paymentDate: string,
  counterAccountId?: string,
  inSettlement = false,
): Promise<PlannedMovement> {
  const { transaction, bankAccount } = subject;
  const currency = bankAccount.currency;
  const description = booking.description ?? describe(transaction);

  if (booking.kind === 'category') {
    const lines: BookingLine[] = booking.lines;
    const plan = await planBooking(
      context,
      countries,
      {
        kind: await categoryBookingKind(context, lines, amount),
        paymentDate,
        supplyDate: booking.supplyDate,
        invoiceDate: booking.invoiceDate,
        paymentRole: 'bank',
        currency,
        description,
        lines,
      },
      bankAccount.id,
    );
    const moved = sumOn(plan.result.lines, bankAccount.ledgerAccountId);
    if (moved !== amount) {
      throw new BankError(
        'amount_mismatch',
        `The lines come to ${formatMinor(moved, currency)} on the bank account, but ${formatMinor(amount, transaction.currency)} ${inSettlement ? 'is the amount of this part' : 'of the transaction is left'}: ` +
          'the gross amount of the lines (net plus tax, for a purchase with reverse charge the net amount) must equal it. An expense that is paid and income that is received have positive lines; a refund (an expense category on money received, an income category on money paid out) has negative lines.',
      );
    }
    return { entryDate: plan.result.entryDate, description: plan.result.description, lines: [...plan.result.lines], warnings: plan.warnings.map(({ code, lineIndex, message }) => ({ code, lineIndex, message })) };
  }

  if (booking.kind === 'tax_office') {
    const absolute = Math.abs(amount);
    const sign: 1 | -1 = amount < 0 ? -1 : 1;
    const parts = taxPartsOf(booking, absolute, inSettlement ? 'of this part' : 'that is left of the transaction', transaction.currency);
    const lines: JournalLine[] = [{ accountId: bankAccount.ledgerAccountId, amount, currency }];
    // A payment (debit) debits each part, a refund (credit) credits it: the signs are the opposite of the bank line.
    lines.push(...(await taxPartLines(context, countries, parts, sign === 1 ? -1 : 1, currency, paymentDate)));
    return { entryDate: paymentDate, description, lines, warnings: [] };
  }

  // The plain entries: the bank account against another money account, no tax lines.
  let counter = counterAccountId;
  if (counter === undefined) {
    if (booking.kind === 'private') {
      counter = await mustHaveSystemAccount(context, 'private');
    } else if (booking.to === 'cash') {
      counter = await mustHaveSystemAccount(context, 'cash');
    } else if ('bankAccountId' in booking.to) {
      if (booking.to.bankAccountId === bankAccount.id) throw new BankError('transfer_invalid', 'A transfer goes to another bank account, not to the one of the transaction.');
      const target = await requireBankAccount(context, booking.to.bankAccountId);
      assertActive(target);
      if (target.currency !== bankAccount.currency) {
        throw new BankError('currency_mismatch', `The transfer target account is in ${target.currency}, not ${bankAccount.currency}.`);
      }
      counter = target.ledgerAccountId;
    } else {
      throw new BankError('transfer_invalid', 'A transfer to another transaction takes both transactions in full; it is not part of a settlement.');
    }
  }
  return {
    entryDate: paymentDate,
    description,
    lines: [
      { accountId: bankAccount.ledgerAccountId, amount, currency },
      { accountId: counter, amount: -amount, currency },
    ],
    warnings: [],
  };
}

/**
 * The work of `bank_transaction.book`, shared with the transfers between own accounts (ADR-0076): makes the DRAFT entry over all that is left of the
 * transaction and links it, and for a transfer to another transaction that one too (`other`).
 */
export async function bookOnTransaction(context: HandlerContext, countries: CountryRegistry, open: OpenTransaction, booking: BookingSpec, paymentDate: string, automatic = false) {
  const { transaction, bankAccount, remaining } = open;
  assertActive(bankAccount);
  const ledger = context.tx.get(LEDGER_STORE);
  const link = (transactionId: string, entryId: string, amount: number) => repo(context).insertMatch({ transactionId, entryId, amount, ...(automatic && { automatic: true }) });
  const draft = (planned: PlannedMovement): Promise<JournalEntry> => ledger.createDraft({ entryDate: planned.entryDate, description: planned.description, sourceType: 'manual', lines: planned.lines });

  if (booking.kind !== 'transfer' || typeof booking.to !== 'object' || !('transactionId' in booking.to)) {
    const planned = await planMovement(context, countries, open, booking, remaining, paymentDate);
    await periodOpen(context, countries, planned.entryDate, planned.lines);
    const entry = await draft(planned);
    await link(transaction.id, entry.id, remaining);
    return { entry, other: null, warnings: planned.warnings };
  }

  // A transfer to another transaction: both are linked to the one entry.
  if (transaction.amount !== remaining) {
    throw new BankError('transfer_invalid', 'Part of this transaction is already booked; a transfer takes both transactions in full.');
  }
  const other = await openTransactionOf(context, booking.to.transactionId);
  if (other.transaction.bankAccountId === bankAccount.id) throw new BankError('transfer_invalid', 'The other transaction is on the same bank account; a transfer is between two different ones.');
  if (other.transaction.currency !== transaction.currency || other.bankAccount.currency !== bankAccount.currency) {
    throw new BankError('currency_mismatch', `The two transactions are in different currencies (${transaction.currency} and ${other.transaction.currency}).`);
  }
  if (other.remaining !== -remaining) {
    throw new BankError(
      'transfer_invalid',
      `The other transaction has ${formatMinor(other.remaining, other.transaction.currency)} still open, which is not the opposite of the ${formatMinor(remaining, transaction.currency)} of this one.`,
    );
  }
  if (other.transaction.amount !== other.remaining) {
    throw new BankError('transfer_invalid', 'The other transaction is partly linked already; a transfer takes both transactions in full.');
  }
  assertActive(other.bankAccount);
  const planned = await planMovement(context, countries, open, booking, remaining, paymentDate, other.bankAccount.ledgerAccountId);
  await periodOpen(context, countries, planned.entryDate, planned.lines);
  // The entry has one date, the pair may have two: the other movement must not lie in a period that is filed or closed either.
  await periodOpen(context, countries, other.transaction.bookingDate, []);
  const otherYear = Number(other.transaction.bookingDate.slice(0, 4));
  if ((await ledger.listFiscalYears()).some((year) => year.year === otherYear && year.status === 'closed')) {
    throw new LedgerError('period_closed', `The other transaction is dated ${other.transaction.bookingDate}, and the fiscal year ${otherYear} is closed.`);
  }
  const entry = await draft(planned);
  await link(transaction.id, entry.id, remaining);
  await link(other.transaction.id, entry.id, other.remaining);
  return { entry, other, warnings: [] };
}

const chargesTarget = z
  .object({
    amount: positive.describe('Minor units, positive: what the bank kept as its own charges within this movement.'),
    accountId: id.optional().describe('The expense category of the charges; default: the one the country declares for bank charges.'),
  })
  .strict()
  .describe('The bank\'s own charges within the movement (suggestions name them as `charges`): the entry holds the document and the charges.');

const matchTarget = z.union([
  z.object({
    invoiceId: id,
    refund: z.literal(true),
    amount: positive.optional().describe('Minor units, as paid back; default: what is left of the transaction (at most what can be refunded on the invoice).'),
    rateByPaymentDate: z.boolean().optional().describe('For imported invoices only: take the tax rate on the payment date instead of the service date, when the country rules no longer know the service year.'),
  }).strict(),
  z.object({
    invoiceId: id,
    amount: positive.optional().describe('Minor units, as received; default: the smaller of what is left of the transaction and what is open on the invoice. With charges: what the customer paid, more than arrived.'),
    charges: chargesTarget.optional(),
    rateByPaymentDate: z.literal(true).optional().describe('Select the tax codes by the payment date alone (no supply date): for an invoice imported from another system whose own date lies before what the country module knows. Refused for any other invoice.'),
  }).strict(),
  z.object({
    receiptId: id,
    rateByPaymentDate: z.literal(true).optional().describe('Select the tax codes by the payment date alone (no supply date): for a receipt whose own date lies before what the country module knows (tax_code.list: knownFrom), or that was imported from another system. Refused for any other receipt and when the payment date itself lies before knownFrom.'),
    supplyDate: isoDate.optional().describe('The day of the supply for the tax code (VAT point and rate date); default: the end of the service period, else the issue date of the receipt. Refused together with rateByPaymentDate.'),
    amount: positive.optional().describe('Only for a receipt in a foreign currency: the amount of the bank account (positive minor units) that this link pays for the whole document; default: what is left of the transaction. Refused for a receipt in the currency of the bank account, which is booked whole.'),
    vatRate: z.string().optional().describe('Only for a receipt in a foreign currency: the rate for the tax base (units of the receipt currency for 1 unit of the base currency, up to 8 decimals), instead of the rate looked up for the day of the supply; stored as a manual rate unless vatRateSource says otherwise.'),
    vatRateSource: z.literal('import').optional().describe('With vatRate: the rate is the one another system used, kept with the source import. Refused unless the receipt came from an import.'),
    description: z.string().trim().min(1).max(500).optional().describe('The booking text of the entry (1 to 500 characters); default: the supplier and the document number of the receipt, else its file name.'),
    charges: chargesTarget.optional(),
  }).strict(),
  z.object({ entryId: id, amount: positive.optional().describe('Minor units; default: the smaller of what is left of the transaction and what the entry moves on the bank account and is not linked yet.') }).strict(),
]);

const transferTarget = z.union([
  z.object({ transactionId: id }).strict(),
  z.object({ bankAccountId: id }).strict(),
  z.literal('cash'),
]);

const bookingSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('category'),
    lines: z
      .array(z.object({ accountId: id, taxCodeKey: z.string().min(1).max(100), net: z.int(), tax: z.int().default(0) }))
      .min(1)
      .max(100),
    description: z.string().min(1).max(500).optional(),
    supplyDate: isoDate.optional(),
    /** Date of the invoice or credit note (purchases): decides the tax point of the input tax. */
    invoiceDate: isoDate.optional(),
  }),
  z.object({ kind: z.literal('private'), description: z.string().min(1).max(500).optional() }),
  z.object({ kind: z.literal('transfer'), to: transferTarget, description: z.string().min(1).max(500).optional() }),
  z.object({
    kind: z.literal('tax_office'),
    vatAmount: z.int().min(0).optional().describe('Shorthand without parts: the part of the transaction that is VAT, positive, in minor units (default: all that is left); the rest goes to the private account. Not together with parts.'),
    parts: z.array(taxPartSchema).min(1).max(4).optional().describe('The transaction split by what it pays: {part: "vat" | "vat_charges" | "income_tax" | "income_tax_charges", amount} with positive minor units, at most one per part, adding up to exactly what is left of the transaction. Not together with vatAmount.'),
    description: z.string().min(1).max(500).optional(),
  }),
]);

const settlePart = z.union([
  z
    .object({
      invoiceId: id,
      amount: positive.optional().describe('Minor units, as received; default: what is open on the invoice.'),
      rateByPaymentDate: z.literal(true).optional().describe('As for bank_transaction.match: for an invoice imported from another system.'),
    })
    .strict(),
  z
    .object({
      receiptId: id,
      rateByPaymentDate: z.literal(true).optional().describe('As for bank_transaction.match: for a receipt dated before what the country module knows, or imported from another system.'),
      amount: positive.optional().describe('Only for a receipt in a foreign currency, and then required: the amount of the bank account (positive minor units) that this part pays or receives for the whole document, tax included. Refused for a receipt in the currency of the bank account, which is booked whole.'),
      vatRate: z.string().optional().describe('Only for a receipt in a foreign currency: the rate for the tax base (units of the receipt currency for 1 unit of the base currency, up to 8 decimals), instead of the rate looked up for the day of the supply; stored as a manual rate unless vatRateSource says otherwise.'),
      vatRateSource: z.literal('import').optional().describe('With vatRate: the rate is the one another system used, kept with the source import. Refused unless the receipt came from an import.'),
    })
    .strict(),
  z
    .object({
      booking: bookingSpecSchema,
      amount: z.int().refine((value) => value !== 0, 'The amount of a movement is not 0.').describe('Minor units, signed like a bank transaction: money out (a fee, an expense) is negative, money in positive. Its own direction, whatever the direction of the transaction.'),
    })
    .strict(),
]);

const settleProblemOutput = z.object({ code: z.string(), message: z.string() });
const settlePreviewOutput = z.object({
  parts: z.array(
    z.object({
      index: z.int().min(0),
      kind: z.enum(['invoice', 'receipt', 'movement']),
      /** What the part moves on the bank account, signed like a bank transaction (money in positive); null when it could not be planned. */
      bankAmount: minor.nullable(),
      problem: settleProblemOutput.nullable(),
      invoiceId: id.nullable(),
      /** Invoice parts: what is open on the invoice now. */
      openAmount: minor.nullable(),
      number: z.string().nullable(),
      contactName: z.string().nullable(),
      receiptId: id.nullable(),
      documentNumber: z.string().nullable(),
      supplierName: z.string().nullable(),
      grossTotal: minor.nullable(),
      direction: z.enum(['expense', 'income']).nullable(),
    }),
  ),
  /** What the planned parts move on the bank account together (signed). */
  explained: minor,
  /** What is open of the transaction (signed). */
  transactionOpen: minor,
  /** `transactionOpen` minus `explained`. */
  left: minor,
  problems: z.array(settleProblemOutput),
  canSettle: z.boolean(),
  /** The lines of the entry `settle` would make; null unless every part could be planned. */
  lines: entryOutput.shape.lines.nullable(),
  warnings: warningOutput.nullable(),
});

type SettlePart = z.output<typeof settlePart>;
/** A part as it is planned: those of `settle`, and what only the receipt target of `match` names (supply date, booking text). */
type PlanPart = SettlePart | (Extract<SettlePart, { receiptId: string }> & { readonly supplyDate?: string | undefined; readonly description?: string | undefined });
type SettleProblem = { readonly code: string; readonly message: string };

/** One part of a settlement, planned alone as it would be paid alone; nothing of it is stored. */
type PlannedPart =
  | { readonly kind: 'invoice'; readonly planned: Awaited<ReturnType<typeof planInvoicePayment>>; readonly lines: JournalLine[]; readonly warnings: PlannedMovement['warnings'] }
  | { readonly kind: 'receipt'; readonly planned: Awaited<ReturnType<typeof planReceiptBooking>>; readonly lines: JournalLine[]; readonly warnings: PlannedMovement['warnings'] }
  | { readonly kind: 'movement'; readonly lines: JournalLine[]; readonly warnings: PlannedMovement['warnings'] };

/** The booking text a part would have alone. */
const descriptionOf = (plan: PlannedPart, fallback: string): string => (plan.kind === 'movement' ? fallback : plan.planned.plan.result.description);

interface SettlementPartResult {
  readonly index: number;
  readonly kind: 'invoice' | 'receipt' | 'movement';
  /** Null when the part could not be planned (collect mode only). */
  readonly plan: PlannedPart | null;
  /** What the part moves on the bank account, signed like a transaction; null when it could not be planned. */
  readonly bankAmount: number | null;
  readonly problem: SettleProblem | null;
}

interface SettlementPlan {
  readonly parts: SettlementPartResult[];
  /** True when every part could be planned. */
  readonly complete: boolean;
  /** The one day of the entry (the day of the first planned part); undefined when no part was planned. */
  readonly entryDate: string | undefined;
  /** The lines of the planned parts, in order. */
  readonly lines: JournalLine[];
  /** What the planned parts move on the bank account together. */
  readonly moved: number;
  /** The warnings of the planned parts, with the line index in `lines`. */
  readonly warnings: Array<{ code: string; lineIndex: number; message: string }>;
  /** Problems of the whole (collect mode only; strict mode throws the first). */
  readonly problems: SettleProblem[];
}

/**
 * The planning of `bank_transaction.settle`, one function for the command and its preview. Every part is planned on its own, as it is planned alone,
 * on the payment date; nothing is stored. `strict` (the command): the first problem is thrown as it is, in the order of the checks (a document twice,
 * each part in order, the one day, the direction and the amount, the open period). Not strict (the preview): problems of a part stay with the part, problems of
 * the whole are collected, a part in a failed state is rolled back (savepoint) and planning goes on. The checks of the whole run only when every part is planned.
 */
async function planSettlement(
  context: HandlerContext,
  countries: CountryRegistry,
  open: OpenTransaction,
  parts: readonly PlanPart[],
  paymentDate: string,
  strict: boolean,
  what = 'This settlement',
): Promise<SettlementPlan> {
  const { bankAccount } = open;
  const problems: SettleProblem[] = [];
  // Strict: rethrow. Preview: a refusal of the domain becomes a problem, anything else is a bug and goes on.
  const collect = (error: unknown): SettleProblem => {
    if (strict || !(error instanceof DomainError)) throw error;
    return { code: error.code, message: error.message };
  };

  const seen = new Set<string>();
  for (const part of parts) {
    const key = 'invoiceId' in part ? part.invoiceId : 'receiptId' in part ? part.receiptId : undefined;
    if (key === undefined) continue;
    if (seen.has(key)) {
      problems.push(collect(new BankError('duplicate_document', `The document ${key} is named twice; a document appears once in a settlement.`)));
    }
    seen.add(key);
  }

  // Planning locks each receipt; two settlements that share receipts take them in the same order.
  for (const receiptId of parts.flatMap((part) => ('receiptId' in part ? [part.receiptId] : [])).sort()) await context.tx.get(RECEIPT_STORE).lockForUpdate(receiptId);

  let entryDate: string | undefined;
  let datesDiffer = false;
  const noteDate = (date: string): void => {
    if (entryDate !== undefined && entryDate !== date) {
      const problem = collect(new BankError('settlement_dates_differ', `The parts of a settlement are booked on one day; one part would be booked on ${date}, another on ${entryDate}.`));
      if (!datesDiffer) problems.push(problem);
      datesDiffer = true;
      return;
    }
    entryDate ??= date;
  };

  const planOne = async (part: PlanPart): Promise<PlannedPart & { readonly entryDate: string }> => {
    if ('invoiceId' in part) {
      const document = await context.tx.get(DOCUMENT_STORE).get(part.invoiceId);
      if (document === undefined) throw new BankError('unknown_invoice', `There is no invoice ${part.invoiceId}. List them with invoice.list.`);
      const amount = part.amount ?? openAmountOf(document);
      if (amount <= 0) throw new BankError('amount_mismatch', `Nothing is open on the invoice ${document.number ?? part.invoiceId}; give an amount or take it out of the settlement.`);
      const planned = await planInvoicePayment(context, countries, { id: part.invoiceId, paymentDate, amount, account: 'bank', bankAccountId: bankAccount.id, ...(part.rateByPaymentDate === true && { rateByPaymentDate: true }) }, { forUpdate: strict });
      return { kind: 'invoice', planned, entryDate: planned.plan.result.entryDate, lines: planned.plan.result.lines.map((line) => ({ ...line, documentId: part.invoiceId })), warnings: [...planned.plan.warnings] };
    }
    if ('receiptId' in part) {
      const foreign = await isForeignReceipt(context, part.receiptId, bankAccount.currency);
      if (!foreign && (part.amount !== undefined || part.vatRate !== undefined || part.vatRateSource !== undefined)) {
        throw new BankError('amount_mismatch', 'A receipt in the currency of the bank account is booked whole; leave out the amount and the rate.');
      }
      if (foreign && part.amount === undefined) {
        throw new BankError('amount_mismatch', 'A receipt in a foreign currency needs the amount of the bank account that this part pays or receives for the whole document; the other parts share the transaction, so there is no default.');
      }
      const planned = await planReceiptBooking(context, countries, { id: part.receiptId, paymentDate, paymentAccount: 'bank', bankAccountId: bankAccount.id, ...(part.rateByPaymentDate === true && { rateByPaymentDate: true }), ...('supplyDate' in part && part.supplyDate !== undefined && { supplyDate: part.supplyDate }), ...('description' in part && part.description !== undefined && { description: part.description }), ...(foreign && part.amount !== undefined && { baseAmount: part.amount }), ...(part.vatRate !== undefined && { vatRate: part.vatRate }), ...(part.vatRateSource !== undefined && { vatRateSource: part.vatRateSource }) });
      return { kind: 'receipt', planned, entryDate: planned.plan.result.entryDate, lines: planned.plan.result.lines.map((line) => ({ ...line, receiptId: part.receiptId })), warnings: [...planned.plan.warnings] };
    }
    const movement = await planMovement(context, countries, open, part.booking, part.amount, paymentDate, undefined, true);
    return { kind: 'movement', entryDate: movement.entryDate, lines: movement.lines, warnings: movement.warnings };
  };

  const savepoints = strict ? undefined : context.tx.tryGet?.(SAVEPOINTS);
  const results: SettlementPartResult[] = [];
  const plans: PlannedPart[] = [];
  for (const [index, part] of parts.entries()) {
    const kind = 'invoiceId' in part ? 'invoice' : 'receiptId' in part ? 'receipt' : 'movement';
    let planned: (PlannedPart & { readonly entryDate: string }) | undefined;
    try {
      planned = await (savepoints === undefined ? planOne(part) : savepoints.attempt(() => planOne(part)));
    } catch (error) {
      results.push({ index, kind, plan: null, bankAmount: null, problem: collect(error) });
      continue;
    }
    noteDate(planned.entryDate);
    plans.push(planned);
    results.push({ index, kind, plan: planned, bankAmount: sumOn(planned.lines, bankAccount.ledgerAccountId), problem: null });
  }

  const lines = plans.flatMap((plan) => plan.lines);
  const moved = sumOn(lines, bankAccount.ledgerAccountId);
  const warnings: SettlementPlan['warnings'] = [];
  let offset = 0;
  for (const plan of plans) {
    warnings.push(...plan.warnings.map((warning) => ({ ...warning, lineIndex: warning.lineIndex + offset })));
    offset += plan.lines.length;
  }
  const complete = plans.length === parts.length;
  if (!strict && parts.length < 2) problems.push({ code: 'too_few_parts', message: 'A settlement needs at least two parts; with one part, match or book the transaction on its own.' });
  if (complete) {
    try {
      assertFits(moved, open, what);
    } catch (error) {
      problems.push(collect(error));
    }
    if (entryDate !== undefined && !datesDiffer) {
      try {
        await periodOpen(context, countries, entryDate, lines);
      } catch (error) {
        problems.push(collect(error));
      }
    }
  }
  return { parts: results, complete, entryDate, lines, moved, warnings, problems };
}

/** Stores a planned settlement: one draft entry over all parts, the documents of the parts pointing at it, one link with what it moves. */
async function storeSettlement(context: HandlerContext, countries: CountryRegistry, open: OpenTransaction, plan: SettlementPlan, description: string, automatic = false) {
  const entry = await context.tx.get(LEDGER_STORE).createDraft({ entryDate: plan.entryDate as string, description, sourceType: 'manual', lines: plan.lines });
  // The lines already carry the ids of their documents.
  for (const part of plan.parts.map((result) => result.plan as PlannedPart)) {
    if (part.kind === 'invoice') await storeInvoicePayment(context, part.planned, entry.id);
    else if (part.kind === 'receipt') await attachReceiptBooking(context, countries, part.planned, entry.id);
  }
  return { transaction: await linkAndShow(context, open.transaction, entry.id, plan.moved, automatic), entry: entryOutput.parse(entry), warnings: plan.warnings };
}

/** The expense line of the bank's own charges: the given category, else the country's, with the tax code the country declares. */
async function chargesBooking(context: HandlerContext, countries: CountryRegistry, charges: z.output<typeof chargesTarget>, paymentDate: string): Promise<BookingSpec> {
  const declared = countries.get((await organizationOf(context)).country).bankCharges;
  if (declared === undefined) throw new BankError('not_supported_yet', 'The country module names no tax code for bank charges; match the document alone and book the rest with bank_transaction.book.');
  const accountId = charges.accountId ?? (await context.tx.get(LEDGER_STORE).listAccounts({ activeOnly: true })).find((account) => account.templateKey === declared.accountTemplateKey)?.id;
  if (accountId === undefined) {
    throw new BankError('charges_account_missing', 'There is no active category for bank charges. Name one with charges.accountId (account.list).');
  }
  // The bank renders and bills the charge on the day it debits it: nothing about the tax point is assumed.
  return { kind: 'category', lines: [{ accountId, taxCodeKey: declared.taxCodeKey, net: charges.amount, tax: 0 }], supplyDate: paymentDate, invoiceDate: paymentDate };
}

/**
 * `match` of a document with the bank's charges: a settlement of two parts, the document and the charges as an expense of their own.
 * On a debit the document moves what is left less the charges, on a credit more than arrived (the bank took them off).
 */
async function matchWithCharges(
  context: HandlerContext,
  countries: CountryRegistry,
  open: OpenTransaction,
  target: Extract<z.output<typeof matchTarget>, { charges?: unknown }>,
  charges: z.output<typeof chargesTarget>,
  paymentDate: string,
) {
  const { transaction, bankAccount, remaining } = open;
  assertActive(bankAccount);
  const rest = Math.abs(remaining) + (remaining > 0 ? charges.amount : -charges.amount);
  if (rest <= 0) throw new BankError('amount_exceeds_remaining', `The charges are all of what is left of the transaction (${formatMinor(remaining, transaction.currency)}) or more: nothing is left for the document.`);
  let part: PlanPart;
  if ('receiptId' in target) {
    await assertIncomeReceiptDirection(context, target.receiptId, transaction.amount);
    const foreign = await isForeignReceipt(context, target.receiptId, bankAccount.currency);
    part = { ...target, ...(foreign && { amount: target.amount ?? rest }) };
  } else {
    const document = await context.tx.get(DOCUMENT_STORE).get(target.invoiceId);
    const documentOpen = document === undefined ? 0 : openAmountOf(document);
    part = { invoiceId: target.invoiceId, amount: target.amount ?? (documentOpen > 0 ? Math.min(rest, documentOpen) : rest), ...(target.rateByPaymentDate === true && { rateByPaymentDate: true }) };
  }
  const booking = await chargesBooking(context, countries, charges, paymentDate);
  const plan = await planSettlement(context, countries, open, [part, { booking, amount: -charges.amount }], paymentDate, true, 'Booking the document and the charges');
  return storeSettlement(context, countries, open, plan, descriptionOf(plan.parts[0]?.plan as PlannedPart, describe(transaction)));
}

/** The VAT returns that could explain a tax-office payment: submitted, ended before the booking date, with what they say is payable. */
async function submittedPayables(context: HandlerContext, bookingDate: string): Promise<FilingPayable[]> {
  const repository = context.tx.get(FILING_STORE);
  const from = `${Number(bookingDate.slice(0, 4)) - 2}-01-01`;
  const listed = (await repository.list({ status: 'submitted', from, to: bookingDate, limit: 100 })).filter((filing) => filing.origin === 'marie' && filing.periodEnd < bookingDate);
  const result: FilingPayable[] = [];
  for (const filing of listed.slice(-24)) {
    const payable = (await repository.get(filing.id))?.summary.find((item) => item.key === 'payable');
    if (payable !== undefined) result.push({ id: filing.id, from: filing.periodStart, to: filing.periodEnd, payable: payable.amount });
  }
  return result;
}

async function proposeTaxOfficeBooking(context: HandlerContext, countries: CountryRegistry, transaction: BankTransactionRecord, openAmount: number) {
  const recognition = countries.get((await organizationOf(context)).country).taxOffice?.recognition;
  if (recognition === undefined) return null;
  const found = recognition.recognise({ name: transaction.counterpartyName, iban: transaction.counterpartyIban }, transaction.bookingDate);
  if (!found.recognised || found.basis === null) return null;
  const segments = recognition.parseRemittance([transaction.remittance, ...transaction.details.map((detail) => detail.remittance)].filter((text): text is string => text !== null));
  const proposal = proposeTaxOffice({
    basis: found.basis,
    iban: transaction.counterpartyIban,
    remaining: Math.abs(openAmount),
    credit: openAmount > 0,
    bookingDate: transaction.bookingDate,
    segments,
    filings: await submittedPayables(context, transaction.bookingDate),
  });
  return { basis: proposal.basis, parts: proposal.parts.map((part) => ({ ...part })), reasons: proposal.reasons.map((reason) => ({ ...reason })) };
}

/** What `bank_transaction.match` takes. */
export interface MatchInput {
  readonly id: string;
  readonly target: z.output<typeof matchTarget>;
  readonly paymentDate?: string | undefined;
}

/**
 * The work of `bank_transaction.match`: creates or links the entry (a draft) and links it to the transaction. `automatic` marks the link as made by the rule of
 * clear proposals (ADR-0020, amendment of 2026-12-20); the automatic run calls this very function.
 */
export async function matchTransaction(context: HandlerContext, countries: CountryRegistry, input: MatchInput, automatic = false) {
  const target = input.target;
  const charges = 'charges' in target ? target.charges : undefined;
  requireScopes(context, 'receiptId' in target ? ['receipts:write'] : ['ledger:write'], 'matching to ' + ('receiptId' in target ? 'a receipt' : 'an invoice or an entry'));
  if (charges !== undefined) requireScopes(context, ['ledger:write'], 'booking the charges of the bank');
  const open = await openTransactionOf(context, input.id);
  const { transaction, bankAccount, remaining } = open;
  const paymentDate = input.paymentDate ?? transaction.bookingDate;

  if ('invoiceId' in target && 'refund' in target) {
    if (transaction.amount > 0) {
      throw new BankError('wrong_direction', 'A refund to a customer is money paid out (a debit); this transaction is a credit. Money received for an invoice is matched with {invoiceId}.');
    }
    assertActive(bankAccount);
    const amount = target.amount ?? Math.abs(remaining);
    if (amount > Math.abs(remaining)) {
      throw new BankError(
        'amount_exceeds_remaining',
        `The amount ${formatMinor(amount, transaction.currency)} is more than the ${formatMinor(Math.abs(remaining), transaction.currency)} of the transaction that no link covers yet.`,
      );
    }
    const refunded = await recordInvoiceRefund(context, countries, { id: target.invoiceId, refundDate: paymentDate, amount, account: 'bank', bankAccountId: bankAccount.id, ...(target.rateByPaymentDate === true && { rateByPaymentDate: true }) });
    return { transaction: await linkAndShow(context, transaction, refunded.entry.id, -amount, automatic), entry: refunded.entry, warnings: refunded.warnings };
  }

  if ('invoiceId' in target) {
    if (transaction.amount < 0) {
      throw new BankError('wrong_direction', 'An invoice is paid by money received (a credit); this transaction is a debit. A payment you made is matched to a receipt, or booked with bank_transaction.book.');
    }
    assertActive(bankAccount);
    const document = await context.tx.get(DOCUMENT_STORE).get(target.invoiceId);
    if (document === undefined) throw new BankError('unknown_invoice', `There is no invoice ${target.invoiceId}. List them with invoice.list.`);
    if (charges !== undefined) return matchWithCharges(context, countries, open, target, charges, paymentDate);
    const documentOpen = openAmountOf(document);
    const amount = target.amount ?? (documentOpen > 0 ? Math.min(remaining, documentOpen) : remaining);
    if (amount > remaining) {
      throw new BankError(
        'amount_exceeds_remaining',
        `The amount ${formatMinor(amount, transaction.currency)} is more than the ${formatMinor(remaining, transaction.currency)} of the transaction that no link covers yet.`,
      );
    }
    const paid = await recordInvoicePayment(context, countries, { id: target.invoiceId, paymentDate, amount, account: 'bank', bankAccountId: bankAccount.id, ...('rateByPaymentDate' in target && target.rateByPaymentDate === true && { rateByPaymentDate: true }) });
    return { transaction: await linkAndShow(context, transaction, paid.entry.id, amount, automatic), entry: paid.entry, warnings: paid.warnings };
  }

  if ('receiptId' in target) {
    if (charges !== undefined) return matchWithCharges(context, countries, open, target, charges, paymentDate);
    const booked = await bookReceiptOnTransaction(context, countries, open, target, paymentDate);
    return { transaction: await linkAndShow(context, transaction, booked.entry.id, booked.moved, automatic), entry: booked.entry, warnings: booked.warnings };
  }

  const entry = await context.tx.get(LEDGER_STORE).getEntry(target.entryId);
  if (entry === undefined) throw new BankError('unknown_entry', `There is no journal entry ${target.entryId}. List them with journal.list.`);
  if (entry.sourceType === 'opening') throw new BankError('entry_not_linkable', 'This entry is an opening entry; an opening entry is not linked to a bank transaction.');
  if (entry.reversesEntryId !== null) throw new BankError('entry_not_linkable', 'This entry is a reversal; a reversal is not linked to a bank transaction.');
  if ((await repo(context).entryStatus(entry.id)) === 'reversed') throw new BankError('entry_not_linkable', 'This entry is reversed and no longer counts. Link the entry that replaced it.');
  if ((await linksOf(context, transaction.id)).some((link) => link.entryId === entry.id)) {
    throw new BankError('already_linked', 'This transaction is linked to this entry already.');
  }
  const moved = sumOn(entry.lines, bankAccount.ledgerAccountId);
  if (moved === 0) throw new BankError('entry_not_linkable', `This entry moves nothing on the ledger account of the bank account "${bankAccount.name}".`);
  if (Math.sign(moved) !== Math.sign(transaction.amount)) {
    throw new BankError(
      'wrong_direction',
      `The entry moves ${formatMinor(moved, bankAccount.currency)} on the bank account, but the transaction is ${formatMinor(transaction.amount, transaction.currency)}: they must go the same way.`,
    );
  }
  const free = moved - (await repo(context).linkedAmountOfEntry(entry.id, bankAccount.id));
  if (free === 0) throw new BankError('amount_exceeds_entry', 'The links to this entry cover everything it moves on this bank account already.');
  const sign = Math.sign(transaction.amount);
  const amount = target.amount === undefined ? sign * Math.min(Math.abs(remaining), Math.abs(free)) : sign * target.amount;
  if (Math.abs(amount) > Math.abs(remaining)) {
    throw new BankError(
      'amount_exceeds_remaining',
      `The amount ${formatMinor(amount, transaction.currency)} is more than the ${formatMinor(remaining, transaction.currency)} of the transaction that no link covers yet.`,
    );
  }
  if (Math.abs(amount) > Math.abs(free)) {
    throw new BankError(
      'amount_exceeds_entry',
      `The amount ${formatMinor(amount, transaction.currency)} is more than the ${formatMinor(free, bankAccount.currency)} that the entry moves on this bank account and no other link covers.`,
    );
  }
  return { transaction: await linkAndShow(context, transaction, entry.id, amount, automatic), entry: entryOutput.parse(entry), warnings: [] };
}

export function registerBankMatchingCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.match',
      description:
        'Match a bank transaction to the books: creates or links a journal entry and links it to the transaction. Whatever is created is a DRAFT entry; post it with journal.post. ' +
        'The payment date defaults to the booking date of the transaction. What is "left" of a transaction is its amount less the links that count (an entry that is a draft or posted and not reversed). ' +
        'Targets: {invoiceId, amount?}: money received for an issued invoice (a credit only), as invoice.record_payment on the bank account of the transaction; the amount defaults to the smaller of what is left and what is open on the invoice. ' +
        '{invoiceId, refund: true, amount?}: money paid back to the customer of a paid or partly paid invoice (a debit only), as invoice.record_refund on the bank account of the transaction, with the refund date as the tax point; the amount defaults to what is left of the transaction. ' +
        '{receiptId}: a ready, unbooked receipt, as receipt.book on the bank account; an expense receipt needs a debit, a credit note and an income receipt a credit (wrong_direction otherwise), and what the entry moves on the bank account must not exceed what is left; a receipt is booked whole; supplyDate (optional) is the day of its supply for the tax code, as in receipt.book; description (optional, 1 to 500 characters) is the booking text of the entry, as in receipt.book. ' +
        'A receipt in a foreign currency (an expense receipt only one that shows no tax; an income receipt with or without tax) is paid from, or received on, the bank account in its currency: amount (default: what is left of the transaction) is what this link paid or received for the whole document, tax included, and the tax base is converted with the rate of the day of the supply (income under cash-basis VAT: the day of receipt). ' +
        '{entryId, amount?}: an existing draft or posted, not reversed entry that moves the ledger account of this bank account in the direction of the transaction (a payment recorded by hand before the statement arrived); it is only linked. ' +
        'With `charges` {amount, accountId?} on {receiptId} or {invoiceId} (not a refund, not an entry): the bank kept that amount as its own charges, and ONE draft entry holds the document and the charges, linked once for both, as bank_transaction.settle would make it. ' +
        'On a debit the movement is the document plus the charges, on a credit the document less the charges (the invoice amount then defaults to the smaller of what is open and what is left plus the charges; a foreign receipt\'s amount to what is left less, or plus, the charges). ' +
        'The charges are booked without input tax on the category the country declares for bank charges (accountId names another; charges_account_missing without one). Suggestions name the value to pass on as `charges`; without it they stay open. Needs ledger:write too. ' +
        'A tax point or entry date in a submitted VAT period is refused. Needs ledger:write beside bank:write (receipts:write for a receipt). ' +
        'Undo the booking with journal.draft.discard (a draft) or journal.reverse (posted), not with bank_transaction.unmatch, which removes only the link. ' +
        THIRD_PARTY,
      input: z.object({ id, target: matchTarget, paymentDate: isoDate.optional().describe('The day the money moved; default the booking date of the transaction.') }),
      output: z.object({ transaction: transactionOutput, entry: entryOutput, warnings: warningOutput }),
      scope: 'bank:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: (input, context) => matchTransaction(context, countries, input),
    }),
  );

  registerTaxAccountCommands(registry, countries);

  registry.register(
    defineCommand({
      name: 'bank_transaction.unmatch',
      description:
        'Remove the link between a bank transaction and a journal entry. The entry stays as it is, a draft or posted. ' +
        'A booking made by bank_transaction.match or bank_transaction.book is not undone by this: discard its draft with journal.draft.discard, or reverse the posted entry with journal.reverse (which also frees the transaction). ' +
        'Use unmatch to detach an entry that belongs to something else, or to let a statement be discarded. ' + THIRD_PARTY,
      input: z.object({ id, entryId: id }),
      output: z.object({ transaction: transactionOutput }),
      scope: 'bank:write',
      risk: 'draft',
      inverse: 'bank_transaction.match',
      handler: async (input, context) => {
        const transaction = await requireTransaction(context, input.id);
        if (!(await repo(context).deleteMatch(transaction.id, input.entryId))) {
          throw new BankError('link_not_found', 'This transaction is not linked to that entry. The links are listed by bank_transaction.get.');
        }
        return { transaction: await viewOf(context, transaction) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.book',
      description:
        'Book a bank transaction that has no document, always for the whole amount that no link covers yet: creates a DRAFT journal entry and links it. Post it with journal.post. The payment date defaults to the booking date. ' +
        'booking {kind: "category", lines: [{accountId, taxCodeKey, net, tax}], description?, supplyDate?, invoiceDate?}: an expense for a debit, income for a credit, through the posting policy on the bank account of the transaction (this is how bank fees are booked); ' +
        'the gross of the lines must equal what is left of the transaction. ' +
        'A refund without a document is booked on the category and with the tax code of the payment it takes back, with NEGATIVE net and tax: a credit on expense categories takes back an expense and its input tax (goods sent back, a payment made twice), ' +
        'a debit on income categories takes back income and its VAT; it counts in the period of the refund, the payment stays as booked. Lines of both sides do not mix here (bank_transaction.settle does). With a credit note of the supplier use bank_transaction.match {receiptId} instead. ' +
        '{kind: "private", description?}: a plain entry between the bank account and the private account (a private withdrawal or deposit), without tax lines. ' +
        '{kind: "transfer", to}: a plain entry between two money accounts. to is {transactionId} (a transaction on another bank account with the opposite amount, whose whole amount is still open: both transactions are linked to the one entry), ' +
        '{bankAccountId} (only this transaction is linked; link the other side later with bank_transaction.match {entryId} when its statement arrives) or "cash". ' +
        '{kind: "tax_office", parts?, vatAmount?, description?}: a payment to the tax office (a debit) or a refund from it (a credit). ' +
        'parts [{part, amount}] splits it by what it pays (amounts positive minor units, at most one per part, adding up to exactly the absolute amount that is left, else amount_mismatch; a refund uses the same parts with the opposite sign on the books). ' + TAX_PARTS_TEXT +
        'A small business (no input-tax deduction) may still book a "vat" part: the VAT it owes under reverse charge. ' +
        'vatAmount is the old shorthand, not together with parts (tax_parts_invalid): the part that is VAT, positive, in minor units, between 0 and the absolute amount that is left (default: all of it); it is booked on the VAT payable account as a plain line and the rest (income tax and its prepayments, other charges) on the private account, as a private withdrawal or deposit, without a purpose. ' +
        'No tax lines and no tax code: the entry never enters a VAT return figure, and the input tax account is not cleared (the VAT position is the balance of the VAT account and the input tax account together). ' +
        'Under the net method the VAT part is neither income nor expense (sources in docs/spikes/0030-tax-advisor-research-notes.md); under the gross method this is not yet reflected in any profit report. One transfer that covers other taxes as well goes to the private account in the rest. Not reviewed by a tax advisor (Q-51). ' +
        'The default description is the counterparty name and the remittance, shortened. A tax point or entry date in a submitted VAT period is refused. Needs ledger:write beside bank:write. ' +
        'Undo with journal.draft.discard or journal.reverse. ' + THIRD_PARTY,
      input: z.object({ id, booking: bookingSpecSchema, paymentDate: isoDate.optional().describe('The day the money moved; default the booking date of the transaction.') }),
      output: z.object({
        transaction: transactionOutput,
        entry: entryOutput,
        /** A transfer that names the other transaction links that one as well. */
        otherTransaction: transactionOutput.nullable(),
        warnings: warningOutput,
      }),
      scope: 'bank:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: async (input, context) => {
        requireScopes(context, ['ledger:write'], 'booking a transaction');
        const open = await openTransactionOf(context, input.id);
        const { entry, other, warnings } = await bookOnTransaction(context, countries, open, input.booking, input.paymentDate ?? open.transaction.bookingDate);
        return { transaction: await viewOf(context, open.transaction), entry: entryOutput.parse(entry), otherTransaction: other === null ? null : await viewOf(context, other.transaction), warnings };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.private_proposals',
      description:
        'The open bank transactions whose counterparty IBAN is one of the owner\'s private IBANs (organization_profile.set, privateIbans), each with the proposal: ' +
        'a private withdrawal for money out, a private deposit for money in (ADR-0040). Nothing is booked: confirm with bank_transaction.book (kind private) or bank_transaction.book_private_proposals. ' +
        'Optionally of one bank account; at most `limit` transactions, oldest first. ' + THIRD_PARTY,
      input: z.object({ bankAccountId: id.optional(), limit: z.int().min(1).max(200).default(200) }),
      output: z.object({
        proposals: z.array(z.object({ transactionId: id, bankAccountId: id, bookingDate: isoDate, direction: z.enum(['withdrawal', 'deposit']), iban: z.string(), openAmount: minor, currency: z.string() })),
      }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context) => {
        const ibans = await privateIbansOf(context);
        if (ibans.size === 0) return { proposals: [] };
        const { startDates } = await startDatesOf(context);
        const found = new Map<string, BankTransactionRecord>();
        for (const iban of ibans) {
          const batch = await repo(context).listTransactions({ bankAccountId: input.bankAccountId, state: 'open', startDates, text: iban, limit: 200, order: 'oldest' });
          for (const transaction of batch) found.set(transaction.id, transaction);
        }
        const proposals = [];
        for (const transaction of [...found.values()].sort((a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.id.localeCompare(b.id))) {
          const derived = deriveState(transaction, startDates, await linksOf(context, transaction.id));
          const proposal = derived.state === 'open' ? privateProposalOf(ibans, transaction, derived.openAmount) : null;
          if (proposal === null || (await transferProposalOf(context, transaction)) !== null) continue;
          proposals.push({ transactionId: transaction.id, bankAccountId: transaction.bankAccountId, bookingDate: transaction.bookingDate, direction: proposal.direction, iban: proposal.iban, openAmount: derived.openAmount, currency: transaction.currency });
          if (proposals.length === input.limit) break;
        }
        return { proposals };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.book_private_proposals',
      description:
        'Confirm several private proposals at once (ADR-0040): for each transaction id books what bank_transaction.book {kind: "private"} books, a DRAFT entry between the bank account and the private account for all that is left of the transaction, and links it. ' +
        'Every id must be a transaction that is still open and whose counterparty IBAN is one of the owner\'s private IBANs (privateIbans of the organization profile); ' +
        'otherwise nothing is booked at all (transaction_not_private, or the refusal of an ignored, covered or unknown transaction). The entries are drafts: post them with journal.post. Needs ledger:write beside bank:write. ' + THIRD_PARTY,
      input: z.object({ ids: z.array(id).min(1).max(200) }),
      output: z.object({ booked: z.array(z.object({ transaction: transactionOutput, entry: entryOutput })) }),
      scope: 'bank:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: async (input, context) => {
        requireScopes(context, ['ledger:write'], 'booking transactions');
        if (new Set(input.ids).size !== input.ids.length) throw new BankError('duplicate_transaction', 'A transaction id is given twice.');
        const ibans = await privateIbansOf(context);
        const ledger = context.tx.get(LEDGER_STORE);
        // Every id is checked before the first is booked.
        const opens: OpenTransaction[] = [];
        for (const transactionId of input.ids) {
          const open = await openTransactionOf(context, transactionId);
          if (privateProposalOf(ibans, open.transaction, open.remaining) === null || (await transferProposalOf(context, open.transaction)) !== null) {
            throw new BankError('transaction_not_private', `The counterparty of transaction ${transactionId} is none of the private IBANs of the organization profile. Nothing was booked.`);
          }
          assertActive(open.bankAccount);
          opens.push(open);
        }
        const booked = [];
        for (const open of opens) {
          const { transaction, remaining } = open;
          const planned = await planMovement(context, countries, open, { kind: 'private' }, remaining, transaction.bookingDate);
          await periodOpen(context, countries, planned.entryDate, planned.lines);
          const entry: JournalEntry = await ledger.createDraft({ entryDate: planned.entryDate, description: planned.description, sourceType: 'manual', lines: planned.lines });
          booked.push({ transaction: await linkAndShow(context, transaction, entry.id, remaining), entry: entryOutput.parse(entry) });
        }
        return { booked };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.settle',
      description:
        'Explain one bank transaction by several parts, which may go in both directions, as ONE draft journal entry linked by ONE link (ADR-0025): ' +
        'an invoice paid in full while the payer kept back a fee, an invoice set off against an expense receipt, several invoices paid in one sum, a fee deducted without a document. ' +
        'parts (at least two): {invoiceId, amount?} money received for an issued invoice (default: what is open of it), as invoice.record_payment; {receiptId, amount?, vatRate?, vatRateSource?} a ready, unbooked receipt (an income receipt too: it moves money received), booked whole, as receipt.book; a receipt in a foreign currency (see bank_transaction.match) needs amount: what the bank account pays or receives for the whole document (there is no default, the other parts share the transaction), and refuses it otherwise; ' +
        '{booking, amount} a movement without a document, shaped like the booking of bank_transaction.book (category, private, transfer to cash or to a bank account, tax_office), with its own signed amount (money out is negative); a refund has negative lines there too, while the amount keeps the direction of the money. ' +
        'Each part is booked as if it had been paid alone on the payment date on the bank account of the transaction (gross, with its tax); only the bank account shows the difference. ' +
        'What all parts move on the bank account together must have the direction of the transaction and must not exceed what is left of it; a single part may go the other way. A document appears once. ' +
        'The payment date defaults to the booking date of the transaction. A tax point or entry date in a submitted VAT period is refused. ' +
        'The entry is a DRAFT: post it with journal.post (every payment and receipt of it follows), discard it with journal.draft.discard or reverse it with journal.reverse (every part is undone together). ' +
        'Needs ledger:write and receipts:write beside bank:write. ' + THIRD_PARTY,
      input: z.object({ id, parts: z.array(settlePart).min(2).max(100), paymentDate: isoDate.optional().describe('The day the money moved; default the booking date of the transaction.') }),
      output: z.object({ transaction: transactionOutput, entry: entryOutput, warnings: warningOutput }),
      scope: 'bank:write',
      risk: 'draft',
      inverse: 'journal.draft.discard',
      handler: async (input, context) => {
        requireScopes(context, ['ledger:write', 'receipts:write'], 'settling a transaction against invoices, receipts and bookings');
        const open = await openTransactionOf(context, input.id);
        const { transaction, bankAccount } = open;
        const paymentDate = input.paymentDate ?? transaction.bookingDate;
        assertActive(bankAccount);

        const plan = await planSettlement(context, countries, open, input.parts, paymentDate, true);
        return storeSettlement(context, countries, open, plan, describe(transaction));
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.settle_preview',
      description:
        'What bank_transaction.settle would do with the same input, and what stops it. Changes nothing, and does not refuse for a problem of a part or of the whole: it reports it. ' +
        'Input as for settle, except that parts may be one or more (a person builds the list one part at a time); paymentDate defaults to the booking date of the transaction. ' +
        'An unknown transaction, one that is ignored, before its start date or covered, still refuses, as settle does. Needs invoices:read for invoice parts, receipts:read for receipt parts and ledger:read for movements, beside bank:read. ' +
        'parts: one per input part, in order: {index, kind: invoice | receipt | movement, bankAmount, problem}. bankAmount is what the part moves on the bank account, signed like a bank transaction (money in positive), ' +
        'null when the part could not be planned; problem is null or {code, message} (the code settle would refuse with, such as unknown_invoice, amount_mismatch, wrong_status, not_ready, not_supported_yet). ' +
        'Invoice parts also have invoiceId, number, contactName and openAmount (what is open on the invoice now); receipt parts receiptId, documentNumber, supplierName, grossTotal and direction (expense or income); the other fields of a part are null. ' +
        'explained: what the planned parts move on the bank account together (signed); transactionOpen: what is open of the transaction (signed); left: transactionOpen minus explained. ' +
        'problems: those of the whole, {code, message}: too_few_parts (fewer than two parts), duplicate_document, settlement_dates_differ (the parts would be booked on different days), wrong_direction and amount_exceeds_remaining (as settle: the sum must have the direction of the transaction and must not exceed what is open), ' +
        'and the refusal of a submitted VAT period (period_filed); the last three are reported only when every part could be planned. ' +
        'canSettle is true exactly when settle with this input (and at least two parts) would plan without refusal; the scopes of the caller (ledger:write, receipts:write) and the state of the bank account are not part of it. ' +
        'lines (the lines of the entry settle would make, in the shape of entry lines) and warnings (as settle returns them) are filled only when every part could be planned, else null. ' + THIRD_PARTY,
      input: z.object({ id, parts: z.array(settlePart).min(1).max(100), paymentDate: isoDate.optional().describe('The day the money moved; default the booking date of the transaction.') }),
      output: settlePreviewOutput,
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context) => {
        const needs = new Set<string>();
        for (const part of input.parts) needs.add('invoiceId' in part ? 'invoices:read' : 'receiptId' in part ? 'receipts:read' : 'ledger:read');
        requireScopes(context, [...needs], 'previewing a settlement against invoices, receipts and bookings');
        const open = await openTransactionOf(context, input.id);
        const paymentDate = input.paymentDate ?? open.transaction.bookingDate;
        // Planning may create a system account or a template category on its way to success; none of it stays after a preview.
        const discard = context.tx.tryGet?.(SAVEPOINTS)?.discard;
        const planIt = (): Promise<SettlementPlan> => planSettlement(context, countries, open, input.parts, paymentDate, false);
        const plan = await (discard === undefined ? planIt() : discard(planIt));
        const problems = [...plan.problems];
        if (open.bankAccount.active === false) problems.unshift({ code: 'bank_account_inactive', message: `The bank account "${open.bankAccount.name}" is deactivated. Activate it again with bank_account.update.` });

        const parts = [];
        for (const result of plan.parts) {
          const input_ = input.parts[result.index] as SettlePart;
          const base = { index: result.index, kind: result.kind, bankAmount: result.bankAmount, problem: result.problem, invoiceId: null, receiptId: null, openAmount: null, number: null, contactName: null, documentNumber: null, supplierName: null, grossTotal: null, direction: null };
          if ('invoiceId' in input_) {
            const document = await context.tx.get(DOCUMENT_STORE).get(input_.invoiceId);
            const contactName =
              document === undefined
                ? null
                : (document.contactSnapshot?.name ?? (document.contactId === null ? undefined : (await context.tx.get(CONTACT_STORE).get(document.contactId))?.name) ?? document.buyerAddress?.split('\n')[0] ?? null);
            parts.push({ ...base, invoiceId: input_.invoiceId, openAmount: document === undefined ? null : openAmountOf(document), number: document?.number ?? null, contactName });
          } else if ('receiptId' in input_) {
            const receipt = await context.tx.get(RECEIPT_STORE).get(input_.receiptId);
            parts.push({ ...base, receiptId: input_.receiptId, documentNumber: receipt?.documentNumber ?? null, supplierName: receipt?.supplierName ?? null, grossTotal: receipt?.grossTotal ?? null, direction: receipt?.direction ?? null });
          } else {
            parts.push(base);
          }
        }
        const explained = plan.parts.reduce((sum, part) => sum + (part.bankAmount ?? 0), 0);
        return {
          parts,
          explained,
          transactionOpen: open.remaining,
          left: open.remaining - explained,
          problems,
          canSettle: plan.complete && problems.length === 0,
          lines: plan.complete ? plan.lines : null,
          warnings: plan.complete ? plan.warnings : null,
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.suggest',
      description:
        'Candidates for the part of a bank transaction that no link covers yet, in the direction of the transaction: issued invoices with an open amount for a credit; ' +
        'receipts that are ready and not booked for a debit (expense receipts) or a credit (credit notes of a supplier and income receipts). Fixed rules, no model; nothing is matched. ' +
        'A receipt in a foreign currency is not compared by amount and the suggestion carries its currency: it is found by its number (step 2). It also counts as equal (steps 1 and 3 to 5) when the text of the movement names its amount with its currency code ("50,00 USD"; a country code such as "US" does not count), with the reason foreign_amount_in_remittance (and `rate` and `converted` when a rate named there explains the movement). Then `charges` of the suggestion is what to pass to bank_transaction.match, and the receipt takes what is left less the charges as its amount by default. ' +
        'Order: first by step, then by how close the date (invoice due or issue date, receipt issue date) is to the booking date. ' +
        'Step 1: the invoice number, or the receipt\'s document number or payment reference, is found in the remittance text (also in a detail), and the amount is equal; ' +
        '2: the number is found, the amount differs; 3: the amount is equal and the IBAN is known (the receipt names it, or an earlier payment from it was matched to an invoice of the same contact); ' +
        '4: the amount is equal and the name is close; 5: the amount is equal; 6: the amount is nearly equal. ' +
        'When the text of the movement names charges of the bank ("SPESEN: 2,30") and the document with them adds up to what is left (a debit: document plus charges; a credit: document less charges), that counts as equal (steps 1 and 3 to 5), with the reason amount_equal_with_charges instead of amount_equal; `charges` of the suggestion is what to pass to bank_transaction.match {charges: {amount}} (also set for a foreign-currency receipt when the movement names charges). ' +
        'A number is found after removing everything but letters and digits; numbers shorter than 4 characters are not used. ' +
        'Each candidate has its kind, id, number, name, open amount, date, step and reasons (stable codes with the values found). ' +
        'A receipt with a service period counts the shorter of the days to its date and to that period (reason date_distance then has basis service). `strong` is a hint, at most one suggestion has it (the first): a very likely match. Step 1 is strong unless the second candidate is step 1 too; step 3, or step 4 with a name that is equal or contained, is strong when its date lies at most 60 days from the booking date and no other candidate of step 3 or 4 has the same date distance, and when there is no `taxOffice` or `privateProposal`; step 5, or step 4 with a name that only overlaps, is strong only when its date stands in the remittance (reason date_in_remittance), no other candidate of step 3 to 5 is dated on the same day or the booking date, and there is no such proposal; step 2 and step 6 never. Nothing is matched by it. ' +
        'Step 6 (reason amount_near with difference = remaining minus open, instead of amount_differs): an expense receipt (no credit note, not an invoice) with no number hit whose amount differs from what is left of the transaction by 1 to 10 minor units, with one more sign (IBAN known, name close, its date in the remittance, or at most 3 days apart); it comes after every other step. To book it, first enter the difference on the receipt (receipt.update, a line with paymentDifference), then match. ' +
        'A transaction that is ignored, before the start date or covered has no candidates. Use bank_transaction.match with the chosen one. ' +
        '`taxOffice` is null unless the country module recognises the counterparty as the tax office (by name, or by an account number of the authority\'s list); then it proposes a booking of kind tax_office: ' +
        'its parts from the settlement code in the remittance (U: vat; E: income_tax; ZI: income_tax_charges; ST, SZA, SZB, SZC: part null, the person chooses the tax; several codes: several parts with no amounts; no or unknown code: no parts), ' +
        'and the part vat with the amount when a submitted VAT return of the period shows exactly that amount payable. The proposal is never booked by itself: confirm it with bank_transaction.book (kind tax_office, parts). ' +
        '`privateProposal` is null unless the counterparty IBAN is one of the owner\'s private IBANs (organization_profile.set, privateIbans): then {kind: "private", direction: withdrawal (money out) or deposit (money in), iban}; ' +
        'confirm it with bank_transaction.book (kind private) or several at once with bank_transaction.book_private_proposals. ' +
        '`transferProposal` is null unless the movement is recognised as a transfer between two bank accounts of the organization (ADR-0076, as bank_transaction.transfer_proposals gives it: kind, otherBankAccountId, otherBankAccountName, entryId, otherTransactionId, clear); ' +
        'then `privateProposal` and `seriesProposal` are null and nothing is strong: confirm it with bank_transaction.book_transfer_proposals. ' +
        '`seriesProposal` is null unless the counterparty IBAN is the payment hint of an unbooked receipt a receipt series made (ADR-0044): then the receipt proposed (receiptId, seriesId, period, state exact / differs / waits_for_document, receiptGross, difference); ' +
        'it is the proposal bank_transaction.series_proposals lists, confirmed with bank_transaction.book_series_proposals (exact only). ' + THIRD_PARTY,
      input: z.object({ id, limit: z.int().min(1).max(50).default(10) }),
      output: z.object({ remaining: minor, suggestions: z.array(suggestionOutput), taxOffice: taxOfficeProposalOutput, privateProposal: privateProposalOutput, transferProposal: transferProposalOutput.nullable(), seriesProposal: seriesProposalOutput.nullable() }),
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context) => {
        const transaction = await requireTransaction(context, input.id);
        const { startDates } = await startDatesOf(context);
        const derived = deriveState(transaction, startDates, await linksOf(context, transaction.id));
        if (derived.state === 'ignored' || derived.state === 'before_start' || derived.openAmount === 0) return { remaining: derived.openAmount, suggestions: [], taxOffice: null, privateProposal: null, transferProposal: null, seriesProposal: null };
        const pool = await loadCandidatePool(context, { invoices: derived.openAmount > 0, receipts: true });
        const { ranked, strongIndex, taxOffice, privateProposal, transferProposal, charges } = await forwardSuggestion(context, countries, transaction, derived.openAmount, pool);
        return {
          remaining: derived.openAmount,
          taxOffice,
          privateProposal,
          // an entry of the ledger is named only to who may read it
          transferProposal: transferProposal?.kind === 'entry' && !context.actor.scopes.has('ledger:read') ? null : transferProposal,
          seriesProposal: await seriesProposalFor(context, transaction),
          suggestions: ranked.slice(0, input.limit).map(({ candidate, step, reasons }, index) => ({
            kind: candidate.kind,
            id: candidate.id,
            number: candidate.number,
            name: candidate.name,
            openAmount: candidate.openAmount,
            currency: candidate.currency ?? transaction.currency,
            date: candidate.date,
            ...(candidate.receiptDirection !== undefined && { receiptDirection: candidate.receiptDirection }),
            step,
            reasons: reasons.map((reason) => ({ ...reason })),
            charges: suggestionCharges(candidate, reasons, charges),
            strong: index === strongIndex,
          })),
        };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'bank_transaction.suggest_settlement',
      description:
        'Proposals of a combination of open documents for a bank transaction that no link covers fully (ADR-0025): what bank_transaction.settle would take as parts. Fixed rules, no model; nothing is matched or booked. ' +
        'An ignored or covered transaction and one before its start date return none. Documents are in the currency of the transaction. ' +
        'A credit: issued and partly paid invoices with an open amount, and (when the caller holds receipts:read) ready receipts that are not booked and are money received (income receipts, credit notes of a supplier). ' +
        'A debit: ready, not booked expense receipts (needs receipts:read). ' +
        'Rule numbers: two or more documents whose number (invoice number, receipt document number or payment reference) occurs in the remittance or in a detail of the batch (the number matching of bank_transaction.suggest). ' +
        'When all of them add up to the open amount, that is the proposal. When they do not, the subsets of two or more that add up exactly are looked for (a number can be contained in another one): exactly one fits, it is proposed; several fit, the best (fewer documents, then older) is proposed with ambiguous true; none fits, all of them are proposed. ' +
        'difference is what is open of the transaction minus the sum, negative when less arrived than the documents (something kept back, a fee). Invoices and receipts can be found together by number. ' +
        'Rule customer: the party is found as bank_transaction.suggest finds it (an invoice: an earlier payment from the counterparty IBAN matched to an invoice of the contact, or a name that is equal or contained; a receipt: it names the counterparty IBAN, or its supplier name is equal or contained; receipts are grouped by supplier name); ' +
        'of the open documents of one party (at most 20, oldest first) the combinations of two or more whose open amounts add up to exactly what is open of the transaction, fewer documents first, then older, at most 3 proposals in all; ' +
        'invoices and receipts are never combined in this rule. ambiguous is true when more than one such combination exists. The search visits at most 100000 nodes; searchCut says it stopped early. ' +
        'No proposal when one single document, found by number or of the party, equals the open amount: bank_transaction.suggest covers that; except that a numbers proposal that adds up exactly is always given. ' +
        '`strong` is a hint, at most one proposal has it: rule numbers, difference 0, not ambiguous, the search not cut, and every document found by a number of its own (not all by one customer number). Nothing is matched or booked by it; the person or agent still decides. Never set for rule customer. ' +
        'Each document has kind (invoice or receipt), id, number, name (customer or supplier), openAmount, date (invoice: due date, else issue date; receipt: issue date) and, for a receipt, receiptDirection; reasons are those of suggest (number_in_remittance, iban_known, name_close). ' +
        'Use bank_transaction.settle_preview and bank_transaction.settle with the documents as parts (invoiceId or receiptId). Needs invoices:read for a credit, receipts:read for a debit, beside bank:read. ' + THIRD_PARTY,
      input: z.object({ id }),
      output: settleProposalOutput,
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context) => {
        const transaction = await requireTransaction(context, input.id);
        const credit = transaction.amount > 0;
        requireScopes(context, [credit ? 'invoices:read' : 'receipts:read'], credit ? 'proposing a settlement against invoices' : 'proposing a settlement against receipts');
        const { startDates } = await startDatesOf(context);
        const derived = deriveState(transaction, startDates, await linksOf(context, transaction.id));
        if (derived.state === 'ignored' || derived.state === 'before_start' || derived.openAmount === 0) return { proposals: [], searchCut: false };
        const pool = await loadCandidatePool(context, { invoices: credit, receipts: !credit || context.actor.scopes.has('receipts:read') });
        const result = await settlementProposals(context, transaction, derived.openAmount, pool);
        const transfer = result.proposals.some((proposal) => proposal.strong) && (await transferProposalOf(context, transaction)) !== null;
        return { searchCut: result.searchCut, proposals: result.proposals.map((proposal) => settleProposalView(transfer ? { ...proposal, strong: false } : proposal)) };
      },
    }),
  );
}

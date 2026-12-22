/**
 * `bank_transaction.suggest_entries`: the entries already booked that a bank transaction could be linked to (the other side of
 * `bank_transaction.match {entryId}`). A receipt booked on the bank account before its statement was imported, an invoice payment
 * recorded by hand or a manual entry leaves the movement open; without this the bank page cannot see the entry and a person books
 * twice. The ranking is that of `suggest.ts` (`rankCandidates`, `strongMatchIndex`), so the entry and the document candidates are
 * judged by the same rules. Nothing is linked or booked.
 */
import { defineCommand, searchAmountOf, type CommandRegistry, type CountryRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { hasOtherProposal, reasonOutput, requireScopes } from './matching.js';
import type { BankTransactionRecord, LinkableDocument, LinkableEntry } from './repository.js';
import { deriveState } from './state.js';
import { THIRD_PARTY, linksOf, repo, requireBankAccount, requireTransaction, startDatesOf } from './transactions.js';
import { rankCandidates, strongMatchIndex, type SuggestCandidate } from './suggest.js';

const id = z.uuid();
const isoDate = z.iso.date();
const minor = z.int();

/** Without a text only entries dated within this many days of the booking date are looked at. */
export const ENTRY_WINDOW_DAYS = 90;
/** Entries read at most, the nearest by date first. */
export const MAX_ENTRY_POOL = 500;

const documentOutput = z.object({ kind: z.enum(['invoice', 'receipt']), id, number: z.string().nullable(), name: z.string().nullable() });

export const entryOutput = z.object({
  entryId: id,
  /** The gapless number of a posted entry; null for a draft. */
  sequenceNo: z.int().nullable(),
  entryDate: isoDate,
  status: z.enum(['draft', 'posted']),
  description: z.string(),
  sourceType: z.string(),
  documents: z.array(documentOutput),
  /** What the entry moves on the ledger account of the bank account, signed like the transaction. */
  moved: minor,
  /** What no link covers yet of that, signed like the transaction. */
  free: minor,
  /** What bank_transaction.match {entryId} links by default: the smaller of the open rest of the transaction and `free`, signed. */
  linkAmount: minor,
  /** 1 to 5 as bank_transaction.suggest; null for an entry found by the text only. */
  step: z.int().min(1).max(6).nullable(),
  reasons: z.array(reasonOutput),
  strong: z.boolean(),
});

const output = z.object({ remaining: minor, entries: z.array(entryOutput), cut: z.boolean() });

const partyOf = (document: LinkableDocument): string | null => (document.kind === 'invoice' ? document.name : document.supplierName);
const numberOf = (document: LinkableDocument): string | null => (document.kind === 'invoice' ? document.number : document.documentNumber);

/** The entry as the ranking sees it. `kind` is a placeholder: the ranking does not use it, and the id is the entry's. */
function candidateOf(entry: LinkableEntry): SuggestCandidate {
  const numbers: string[] = [];
  const ibans: string[] = [];
  for (const document of entry.documents) {
    const number = numberOf(document);
    if (number !== null && number !== '') numbers.push(number);
    if (document.kind === 'receipt') {
      if (document.paymentReference !== null && document.paymentReference !== '') numbers.push(document.paymentReference);
      if (document.iban !== null && document.iban !== '') ibans.push(document.iban.replace(/\s+/g, '').toUpperCase());
    }
  }
  const party = entry.documents.map(partyOf).find((name): name is string => name !== null && name !== '');
  return { kind: 'receipt', id: entry.entryId, number: numbers[0] ?? null, name: party ?? entry.description, openAmount: Math.abs(entry.free), date: entry.entryDate, numbers, ibans };
}

/**
 * The ranked entries for a transaction that has something open (the body of `bank_transaction.suggest_entries`, shared with
 * `bank_transaction.strong_proposals`). `documentKinds` are the kinds of document the caller may read; a `text` searches and
 * marks no entry `strong`. Not cut to a limit: the caller does that.
 */
export async function entrySuggestionsOf(
  context: HandlerContext,
  countries: CountryRegistry,
  transaction: BankTransactionRecord,
  openAmount: number,
  documentKinds: readonly ('invoice' | 'receipt')[],
  text: string,
): Promise<{ entries: z.output<typeof entryOutput>[]; cut: boolean }> {
  const bankAccount = await requireBankAccount(context, transaction.bankAccountId);
  const sign = transaction.amount > 0 ? 1 : -1;
  const searching = text !== '';
  const pool = await repo(context).linkableEntries({
    transactionId: transaction.id,
    bankAccountId: bankAccount.id,
    ledgerAccountId: bankAccount.ledgerAccountId,
    sign,
    nearDate: transaction.bookingDate,
    ...(searching ? { terms: text.split(/\s+/u).map((word) => ({ text: word, amount: searchAmountOf(word) })) } : { withinDays: ENTRY_WINDOW_DAYS }),
    documentKinds,
    limit: MAX_ENTRY_POOL,
  });
  const cut = pool.length >= MAX_ENTRY_POOL;
  if (pool.length === 0) return { entries: [], cut };

  const byId = new Map(pool.map((entry) => [entry.entryId, entry]));
  const ranked = rankCandidates(
    {
      bookingDate: transaction.bookingDate,
      remaining: Math.abs(openAmount),
      counterpartyName: transaction.counterpartyName,
      counterpartyIban: transaction.counterpartyIban,
      remittances: [transaction.remittance, ...transaction.details.map((detail) => detail.remittance)].filter((remittance): remittance is string => remittance !== null),
    },
    pool.map(candidateOf),
    { contactsPaidFromIban: new Set() },
  );
  // a text search ranks what the person typed for, not what the system finds likely: no entry is `strong` then (L-3)
  const strongIndex = searching ? null : strongMatchIndex(ranked, { hasOtherProposal: await hasOtherProposal(context, countries, transaction, openAmount) });
  const view = (entry: LinkableEntry, step: number | null, reasons: z.output<typeof entryOutput>['reasons'], strong: boolean): z.output<typeof entryOutput> => ({
    entryId: entry.entryId,
    sequenceNo: entry.sequenceNo,
    entryDate: entry.entryDate,
    status: entry.status,
    description: entry.description,
    sourceType: entry.sourceType,
    documents: entry.documents.map((document) => ({ kind: document.kind, id: document.id, number: numberOf(document), name: partyOf(document) })),
    moved: entry.moved,
    free: entry.free,
    linkAmount: sign * Math.min(Math.abs(openAmount), Math.abs(entry.free)),
    step,
    reasons,
    strong,
  });
  const entries = ranked.map(({ candidate, step, reasons }, index) => view(byId.get(candidate.id) as LinkableEntry, step, reasons.map((reason) => ({ ...reason })), index === strongIndex));
  if (searching) {
    const shown = new Set(ranked.map(({ candidate }) => candidate.id));
    for (const entry of pool) if (!shown.has(entry.entryId)) entries.push(view(entry, null, [], false));
  }
  return { entries, cut };
}

export function registerBankEntrySuggestCommands(registry: CommandRegistry, countries: CountryRegistry): void {
  registry.register(
    defineCommand({
      name: 'bank_transaction.suggest_entries',
      description:
        'Entries that are booked already and that this bank transaction could be linked to: check this before booking or matching a transaction, to avoid booking twice (a receipt, an invoice payment or a manual entry made on this bank account before its statement was imported). Nothing is linked by it; confirm one with bank_transaction.match {entryId}. ' +
        'Candidates are the entries bank_transaction.match {entryId} accepts: draft or posted, not reversed, not a reversal, not an opening entry, not linked to this transaction yet, and moving the ledger account of this bank account in the direction of the transaction with a part that no link covers (`free`). ' +
        'Same rules as bank_transaction.suggest (step 1: a document number or payment reference of the entry is in the remittance and the amount is equal; 2: number found, amount differs; 3: amount equal and IBAN known; 4: amount equal and name close; 5: amount equal; the amount is `free`, the date is the entry date), first by step, then by closeness of the dates; an entry that fits no step is left out. ' +
        '`strong` is a hint, at most the first entry, by the same rule as bank_transaction.suggest: a very likely match; with `text` no entry is strong. ' +
        'Without `text` only entries dated within 90 days of the booking date are looked at (at most 500 read, the nearest by date). With `text` all entries are searched, without the date window: every word must be found in the description, the sequence number, a document number, the name of the party or the payment reference of a receipt, or a word that reads as an amount must equal what the entry moves or has free; ranked entries come first, then the others by date (step null). ' +
        'Each entry has its number (sequenceNo, null for a draft), date, status, description, source type, documents (kind, id, number, name), moved, free, linkAmount (what match would link by default), step and reasons. ' +
        'A transaction that is ignored, before the start date or covered has no entries. Needs ledger:read beside bank:read. The documents of an entry (invoices, receipts) are given and searched only as far as the caller holds invoices:read (invoices) and receipts:read (receipts), like journal.documents: without a scope the documents of that kind are not read: they are not in documents, take no part in the ranking and are not searched by a text. The description of an entry is ledger data and is always given; it can name a document or a party. ' + THIRD_PARTY,
      input: z.object({ id, text: z.string().max(200).optional(), limit: z.int().min(1).max(50).default(10) }),
      output,
      scope: 'bank:read',
      risk: 'read',
      handler: async (input, context): Promise<z.output<typeof output>> => {
        requireScopes(context, ['ledger:read'], 'looking for the entries a bank transaction can be linked to');
        const transaction = await requireTransaction(context, input.id);
        const { startDates } = await startDatesOf(context);
        const derived = deriveState(transaction, startDates, await linksOf(context, transaction.id));
        if (derived.state === 'ignored' || derived.state === 'before_start' || derived.openAmount === 0) return { remaining: derived.openAmount, entries: [], cut: false };
        // What a document of the entry says (its number, the name of the party, a payment reference) needs the scope of its kind, like `journal.documents`: without it the
        // document is not read from the database at all, so no field, reason, step, rank, `strong` or search hit can show it.
        const documentKinds = [...(context.actor.scopes.has('invoices:read') ? (['invoice'] as const) : []), ...(context.actor.scopes.has('receipts:read') ? (['receipt'] as const) : [])];
        const found = await entrySuggestionsOf(context, countries, transaction, derived.openAmount, documentKinds, input.text?.trim() ?? '');
        return { remaining: derived.openAmount, entries: found.entries.slice(0, input.limit), cut: found.cut };
      },
    }),
  );
}

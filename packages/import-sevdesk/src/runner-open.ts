/**
 * The receipts of open years (ADR-0022, section 3, part 2): applies `plan.openReceipts` through the command layer, after the
 * closed part. A receipt of an open year is an ordinary MARIE receipt, so that the person goes on where the old system stopped:
 *
 *  1. Before anything is written, every category key is resolved against the chart of the organization (the account's template
 *     key; active, an expense category), and every tax code is checked on the dates the later booking uses (the date of the
 *     document, the payment date, the date that selects the rate), through the country port. Any failure stops the open part
 *     with codes and counts; the closed part is not affected.
 *  2. `receipt.import_open` makes the receipt (header, lines, file, external reference, in one transaction). It passes the
 *     ordinary checks of `receipt.mark_ready` and is ready, or it stays in review. No check is bypassed. A receipt that comes in by a
 *     person's decision (`byDecision`) or one with a position marked as an asset in the old system (`hasAsset`, ADR-0027 section 4) is made with
 *     `leaveInReview` and stays in review whatever the checks say; its asset lines come in with the hint `importedAsset` and, without a
 *     target in the mapping, without a category; it is never booked or matched by the run.
 *  3. A paid receipt that was paid on a check account mapped to the cash box is booked with `receipt.book` (`paymentAccount: 'cash'`)
 *     on the payment date, and posted. Otherwise a paid receipt is booked the ordinary way: `bank_transaction.match` with the receipt on the stored transaction
 *     `sevdesk:<id>` of the mapped bank account, dated at the payment of the old system, then `journal.post`. A refusal leaves
 *     the receipt ready, is counted as `rejected:<code>` and the run goes on.
 *
 * Resumable in every state: a receipt that is there is not made again; a ready receipt without an entry is matched; a draft
 * entry that the match made is posted; a booked receipt is left alone. A receipt that a person changed (in review, rejected,
 * or released again by a reversal) is not touched. Open years are never closed by the run.
 *
 * Counts, codes and year labels only: nothing of a record is ever put into a problem or a summary.
 */
import { encodeBase64 } from '@marie/files';
import type { OpenYearCountry } from './account-mapping.js';
import { ZERO_RATE_REINTERPRETED_NOTE, incomeTaxCodeFits, incomeTaxCodesOf, taxCodeFits } from './account-mapping.js';
import type { ImportPlan, PlannedOpenReceipt } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedOpen, AppliedOpenYear } from './report.js';

type Output = Record<string, any>;

/** A command refused something: the code of the refusal, never its text. */
export class Refused extends Error {
  constructor(readonly code: string | undefined) {
    super('A command was refused.');
  }
}

export interface OpenPartPorts {
  /** Runs one command as the importing user; throws `Refused` when the command refuses. */
  call(name: string, input: unknown): Promise<Output>;
  readFile(fileName: string): Promise<Uint8Array>;
  readonly country: OpenYearCountry;
}

export interface OpenPartContext {
  readonly runId: string;
  readonly sourceSystem: string;
  readonly problems: Problems;
  /** The bank account of MARIE per check account of the old system, for the check accounts this run (or an earlier one) mapped. */
  readonly bankAccountOf: ReadonlyMap<string, string>;
  /** The check accounts mapped to the cash box, and the ledger account with the system role `cash` (`undefined`: the chart has none). A payment on one is booked with `receipt.book` and `paymentAccount: 'cash'`, no bank transaction is involved. */
  readonly cash?: { readonly checkAccountIds: ReadonlySet<string>; readonly ledgerAccountId: string | undefined };
  /** The voucher references that exist already (receipts of the earlier runs). */
  readonly knownVouchers: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

const freshCounts = (): { created: number; existing: number } => ({ created: 0, existing: 0 });

/**
 * The dates a booking of this receipt takes its tax codes from. A receipt marked `rateFromSource` (dated before the range of the country, ADR-0022,
 * section 3) has only the payment date: its own date is never asked about, and the booking is asked for by payment date (`rateByPaymentDate`).
 */
function datesOf(receipt: PlannedOpenReceipt, country: OpenYearCountry): string[] | null {
  const byPayment = receipt.rateFromSource === true;
  const dates = new Set<string>(byPayment ? [] : [receipt.issueDate]);
  const payment = receipt.payments[0];
  try {
    if (byPayment) {
      if (payment === undefined) return null;
      dates.add(payment.date);
      dates.add(country.rateDate({ paymentDate: payment.date }));
    } else if (payment !== undefined) {
      dates.add(payment.date);
      // receipt.book: the supply date is the end of the service period, else the issue date
      dates.add(country.rateDate({ paymentDate: payment.date, supplyDate: receipt.foreignConversion?.serviceDateTo ?? receipt.issueDate }));
    }
  } catch {
    return null;
  }
  return [...dates];
}

/**
 * Whether every line of the receipt has a tax code that is valid for input tax (an income receipt: output tax, not reverse charge) on every date a booking looks at,
 * with a rate that fits the line.
 */
function taxCodesFit(receipt: PlannedOpenReceipt, country: OpenYearCountry): boolean {
  const dates = datesOf(receipt, country);
  if (dates === null) return false;
  const income = receipt.direction === 'income';
  for (const date of dates) {
    let codes;
    try {
      codes = income ? incomeTaxCodesOf(country, date) : country.taxCodes(date);
    } catch {
      return false;
    }
    for (const line of receipt.lines) {
      if (line.taxCodeKey === null) continue; // an asset line without a target: the person completes it
      const code = codes.find((candidate) => candidate.key === line.taxCodeKey);
      if (code === undefined || code.direction === (income ? 'input' : 'output')) return false;
      if (!(income ? incomeTaxCodeFits : taxCodeFits)(code, { rateBp: line.rateBp, taxZero: line.tax === 0 })) return false;
    }
  }
  return true;
}

interface Resolved {
  readonly accountOf: ReadonlyMap<string, string>;
  /** Why the open part must stop; empty if it need not. */
  readonly stop: boolean;
}

/** Step 1a: every category key against the chart. Counts the keys, not the lines. */
async function resolveCategories(receipts: readonly PlannedOpenReceipt[], ports: OpenPartPorts, problems: Problems): Promise<Resolved> {
  const accounts = (await ports.call('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; active: boolean; kind: string; templateKey: string | null; systemRole?: string | null }>;
  const byTemplateKey = new Map(accounts.filter((account) => account.templateKey !== null).map((account) => [account.templateKey as string, account]));
  // the kind a category must have: an expense receipt names expense categories, an income receipt income categories (ADR-0045 slice 4)
  const wanted = new Map<string, Set<'expense' | 'income'>>();
  for (const receipt of receipts) {
    for (const line of receipt.lines) {
      if (line.categoryKey === null) continue;
      wanted.set(line.categoryKey, (wanted.get(line.categoryKey) ?? new Set()).add(receipt.direction === 'income' ? 'income' : 'expense'));
    }
  }
  const keys = wanted.keys();
  const accountOf = new Map<string, string>();
  let missing = 0;
  let archived = 0;
  let notExpense = 0;
  for (const key of keys) {
    const account = byTemplateKey.get(key);
    if (account === undefined) missing += 1;
    else if ([...(wanted.get(key) as Set<string>)].some((kind) => kind !== account.kind)) notExpense += 1;
    else if (!account.active) archived += 1;
    else accountOf.set(key, account.id);
  }
  problems.add('open_category_missing', 'account', missing);
  problems.add('open_category_archived', 'account', archived);
  problems.add('open_category_not_expense', 'account', notExpense);
  return { accountOf, stop: missing + archived + notExpense > 0 };
}

/** The two steps of an open part: what is written (the documents and their payments) comes first, what the documents are now (the tally) after the settlements. */
export interface OpenStage<T> {
  finish(): Promise<T>;
}

export async function applyOpenReceipts(plan: ImportPlan, ports: OpenPartPorts, context: OpenPartContext): Promise<AppliedOpen | undefined> {
  return (await beginOpenReceipts(plan, ports, context)).finish();
}

/**
 * The receipts are made and the paid ones booked, one by one; the payments that belong to a settlement (ADR-0025) are left for
 * `applySettlements`. `finish` says what the receipts are now.
 */
export async function beginOpenReceipts(plan: ImportPlan, ports: OpenPartPorts, context: OpenPartContext): Promise<OpenStage<AppliedOpen | undefined>> {
  const receipts = plan.openReceipts;
  if (receipts.length === 0) return { finish: async () => undefined };
  const { problems } = context;
  const yearsOf = [...new Set(receipts.map((receipt) => receipt.planYear))].sort((a, b) => a - b);

  // 1. nothing is written before the categories and the tax codes are known to be usable
  const resolved = await resolveCategories(receipts, ports, problems);
  const badCodes = receipts.filter((receipt) => !taxCodesFit(receipt, ports.country)).length;
  problems.add('open_tax_code_invalid', 'receipt', badCodes);
  if (resolved.stop || badCodes > 0) {
    problems.add('open_part_not_applied', 'year', yearsOf.length);
    context.log('open years: not applied (a category or a tax code cannot be used)');
    return { finish: async () => ({ stopped: true, years: yearsOf.map((year) => ({ year, receipts: freshCounts(), ready: 0, inReview: 0, booked: 0, other: 0, refused: {} })) }) };
  }

  const perYear = new Map<number, { receipts: { created: number; existing: number }; refused: Record<string, number>; planned: Array<{ id: string; receipt: PlannedOpenReceipt }> }>();
  for (const year of yearsOf) perYear.set(year, { receipts: freshCounts(), refused: {}, planned: [] });

  const refuse = (year: number, code: string | undefined, kind: 'receipt' | 'payment' = 'receipt'): void => {
    const reason = rejectedReason(code);
    problems.add(reason, kind);
    const refused = (perYear.get(year) as { refused: Record<string, number> }).refused;
    refused[reason] = (refused[reason] ?? 0) + 1;
  };
  const attempt = async (year: number, name: string, input: unknown): Promise<Output | undefined> => {
    try {
      return await ports.call(name, input);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(year, error.code);
      return undefined;
    }
  };

  // 2. the receipts, then 3. the booking of the paid ones
  let done = 0;
  for (const receipt of receipts) {
    done += 1;
    if (done % 500 === 0) context.log(`open receipts: ${done} of ${receipts.length}`);
    const year = perYear.get(receipt.planYear) as NonNullable<ReturnType<typeof perYear.get>>;
    let id = context.knownVouchers.get(receipt.sourceId);
    if (id !== undefined) {
      year.receipts.existing += 1;
    } else {
      const file = receipt.fileName === null ? undefined : { fileName: receipt.fileName, contentBase64: encodeBase64(await ports.readFile(receipt.fileName)) };
      const made = await attempt(receipt.planYear, 'receipt.import_open', {
        runId: context.runId,
        sourceSystem: context.sourceSystem,
        sourceKind: 'voucher',
        sourceId: receipt.sourceId,
        kind: receipt.kind,
        ...(receipt.direction === 'income' && { direction: 'income' }),
        supplierName: receipt.supplierName,
        supplierVatId: receipt.supplierVatId,
        documentNumber: receipt.documentNumber,
        issueDate: receipt.issueDate,
        dueDate: receipt.dueDate,
        currency: receipt.currency,
        netTotal: receipt.netTotal,
        taxTotal: receipt.taxTotal,
        grossTotal: receipt.grossTotal,
        paymentHints: { ...(receipt.iban !== null && { iban: receipt.iban }), ...(receipt.zeroRateReinterpreted === true && { note: ZERO_RATE_REINTERPRETED_NOTE }) },
        lines: receipt.lines.map((line) => ({
          description: line.description,
          accountId: line.categoryKey === null ? null : (resolved.accountOf.get(line.categoryKey) as string),
          taxCodeKey: line.taxCodeKey,
          net: line.net,
          tax: line.tax,
          ...(line.asset === true && { importedAsset: true }),
        })),
        relatesTo: receipt.relatesTo,
        // a voucher in a foreign currency: its supply day decides the rate day of the booking (ADR-0041)
        ...(receipt.foreignConversion?.serviceDateFrom != null && receipt.foreignConversion.serviceDateTo != null && { serviceDateFrom: receipt.foreignConversion.serviceDateFrom, serviceDateTo: receipt.foreignConversion.serviceDateTo }),
        // A receipt that comes in by a person's decision stays in review, whatever the checks say; the command keeps it there.
        ...((receipt.byDecision || receipt.hasAsset === true || receipt.zeroRateReinterpreted === true) && { leaveInReview: true }),
        ...(file !== undefined && { file }),
      });
      if (made === undefined) continue;
      id = made['id'] as string;
      year.receipts[made['created'] === true ? 'created' : 'existing'] += 1;
      if (made['created'] === true) {
        if (made['fileShared'] === true) problems.add('file_content_shared', 'file');
        if (made['retentionBasis'] === 'capture_date') problems.add('retention_capture_date_used', 'file');
        if (made['retentionExpired'] === true) problems.add('retention_already_expired', 'file');
      }
    }
    year.planned.push({ id, receipt });
    // a payment of a settlement is booked together with the others of its transaction, never alone (ADR-0025)
    // a receipt with an asset position is the person's: its bank transaction stays unmatched (ADR-0027, section 4)
    if (receipt.state === 'paid' && receipt.hasAsset !== true && receipt.zeroRateReinterpreted !== true && receipt.payments[0]?.settlement === undefined) await bookPaid(receipt, id, context, ports, (code) => refuse(receipt.planYear, code));
  }

  return {
    finish: async () => {
      // what the receipts are now (a person may have changed some since an earlier run)
      const years: AppliedOpenYear[] = [];
      for (const [yearNumber, year] of perYear) {
        const tally = { ready: 0, inReview: 0, booked: 0, other: 0 };
        for (const { id, receipt } of year.planned) {
          const detail = (await ports.call('receipt.get', { id })) as { status: string };
          if (detail.status === 'booked') tally.booked += 1;
          else if (detail.status === 'ready') {
            tally.ready += 1;
            if (receipt.state === 'paid') problems.add('open_receipt_not_booked', 'receipt');
          } else if (detail.status === 'needs_review') {
            tally.inReview += 1;
            if (!receipt.byDecision && receipt.hasAsset !== true && receipt.zeroRateReinterpreted !== true) problems.add('open_receipt_needs_review', 'receipt');
          } else tally.other += 1;
        }
        years.push({ year: yearNumber, receipts: year.receipts, ...tally, refused: year.refused });
      }
      context.log(`open years: ${years.map((year) => `${year.year}: ${year.receipts.created} receipts created, ${year.booked} booked`).join('; ')}`);
      return { stopped: false, years };
    },
  };
}

/**
 * Books a paid receipt the ordinary way and posts the entry, from whatever state an earlier run left it in. Refusals are reported
 * through `refuse`; a missing transaction is a flagged reason of its own. Nothing here throws for a refusal.
 */
async function bookPaid(
  receipt: PlannedOpenReceipt,
  id: string,
  context: OpenPartContext,
  ports: OpenPartPorts,
  refuse: (code: string | undefined) => void,
): Promise<void> {
  const { problems } = context;
  const payment = receipt.payments[0];
  const detail = (await ports.call('receipt.get', { id })) as { status: string; journalEntryId: string | null; entries: Array<{ id: string; status: string }> };
  // booked: done. In review, rejected: a person's. Released again (an entry exists, none is linked now): a person reversed it.
  if (detail.status !== 'ready' || payment === undefined) return;

  const post = async (entryId: string): Promise<void> => {
    try {
      await ports.call('journal.post', { id: entryId });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(error.code);
    }
  };

  // a draft entry from an earlier run (the match was made, the posting not): post it
  if (detail.journalEntryId !== null) {
    if (detail.entries.some((entry) => entry.id === detail.journalEntryId && entry.status === 'draft')) await post(detail.journalEntryId);
    return;
  }
  if (detail.entries.length > 0) return;

  const foreign = receipt.foreignConversion;
  if (foreign !== undefined && payment.checkAccountId !== null && context.cash?.checkAccountIds.has(payment.checkAccountId) === true) {
    // a voucher in a foreign currency paid in cash is not booked by the run (ADR-0041 knows only the bank payment): a person looks at it
    problems.add('dependency_failed', 'receipt');
    return;
  }
  if (payment.checkAccountId !== null && context.cash?.checkAccountIds.has(payment.checkAccountId) === true) {
    // paid in cash: booked on the cash account on the payment date (receipt.book), the amount checked as for a bank payment
    let booked: Output;
    try {
      booked = await ports.call('receipt.book', { id, paymentDate: payment.date, paymentAccount: 'cash', ...(receipt.rateFromSource === true && { rateByPaymentDate: true }) });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(error.code);
      return;
    }
    const entry = booked['entry'] as { id: string; lines: Array<{ accountId: string; amount: number }> };
    const ledgerAccountId = context.cash.ledgerAccountId;
    const moved = entry.lines.filter((line) => line.accountId === ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
    if (ledgerAccountId === undefined || Math.abs(moved) !== payment.amount) {
      // another amount moves on the cash account than the old system paid: not posted, the draft is discarded, a person looks at it
      problems.add('open_receipt_amount_differs', 'receipt');
      try {
        await ports.call('journal.draft.discard', { id: entry.id });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refuse(error.code);
      }
      return;
    }
    await post(entry.id);
    return;
  }
  const bankAccountId = payment.checkAccountId === null ? undefined : context.bankAccountOf.get(payment.checkAccountId);
  if (bankAccountId === undefined || payment.transactionId === null) {
    problems.add('dependency_failed', 'receipt');
    return;
  }
  const found = await ports.call('import.find_bank_transaction', { bankAccountId, transactionKey: `sevdesk:${payment.transactionId}` });
  const transactionId = found['transactionId'] as string | null;
  if (transactionId === null) {
    problems.add('bank_match_transaction_missing', 'receipt');
    return;
  }
  let matched: Output;
  try {
    // A voucher in a foreign currency is matched with what the old system paid for it, never with what is left of the transaction: the same
    // transaction also carries the bank's charge as a voucher of its own (ADR-0041). `as_booked` also keeps the rate of the old system.
    const foreignTarget = foreign === undefined ? {} : { amount: payment.amount, ...(foreign.choice === 'as_booked' && foreign.rate !== null && { vatRate: foreign.rate, vatRateSource: 'import' as const }) };
    matched = await ports.call('bank_transaction.match', { id: transactionId, target: { receiptId: id, ...(receipt.rateFromSource === true && { rateByPaymentDate: true }), ...foreignTarget }, paymentDate: payment.date });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    refuse(error.code);
    return;
  }
  const entry = matched['entry'] as { id: string };
  const link = (matched['transaction'] as { links: Array<{ entryId: string; amount: number }> }).links.find((candidate) => candidate.entryId === entry.id);
  if (link === undefined || Math.abs(link.amount) !== payment.amount) {
    // The booking of the receipt moves another amount on the bank account than the old system paid (the receipt is not what was paid):
    // not posted, the draft is discarded (the transaction is free again) and a person looks at it.
    problems.add('open_receipt_amount_differs', 'receipt');
    try {
      await ports.call('journal.draft.discard', { id: entry.id });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(error.code);
    }
    return;
  }
  await post(entry.id);
}


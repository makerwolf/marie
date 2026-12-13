/**
 * The settlements of open years (ADR-0025, section 5): applies `plan.settlements` through the command layer, after the receipts and the
 * issued invoices of open years are made. A settlement is one bank transaction of the old system explained by payment links of opposite
 * sign (an invoice paid in full and an expense voucher paid in full, the transaction being the difference):
 *
 *  1. Only settlements planned as such (`status: 'planned'`) are looked at; every document of one is planned with its payment, and those
 *     payments were left unbooked by the one-by-one booking. Settlements that cannot be applied (a part is not planned) were flagged by
 *     the plan and are never tried here, with `bank_transaction.match` or otherwise.
 *  2. What an earlier run left is read from the documents: every part free (receipt ready and not booked, invoice without that payment)
 *     is applied with ONE `bank_transaction.settle` on the stored transaction `sevdesk:<id>` (parts `{receiptId}` (a voucher in a foreign currency with `amount`, the bank's amount, and the old rate when kept) and `{invoiceId, amount}`,
 *     the payment date, `rateByPaymentDate` where the plan says so), and the entry is posted; every part on one draft entry: the entry is
 *     posted; every part on one posted entry: already there, nothing is written; anything else (a receipt booked alone, an invoice paid
 *     some other way, a payment a person reversed, a receipt in review): skipped and counted, never forced.
 *  3. What the entry moves on the bank account is checked against the transaction as a single payment is checked; if it differs, the draft is
 *     discarded and the settlement is not applied. A refusal of a command is counted as `rejected:<code>` and leaves the documents as they are.
 *
 * Counts, codes and year labels only: nothing of a record is ever put into a problem or a summary.
 */
import type { ImportPlan } from './plan.js';
import { Problems, rejectedReason } from './reasons.js';
import type { AppliedSettlementYear, AppliedSettlements } from './report.js';
import { Refused, type OpenPartPorts } from './runner-open.js';

type Output = Record<string, any>;

export interface SettlementsContext {
  readonly problems: Problems;
  /** The bank account of MARIE per check account of the old system. */
  readonly bankAccountOf: ReadonlyMap<string, string>;
  /** The receipts and invoices of MARIE by the source id of the voucher and the invoice (made by this run or an earlier one). */
  readonly receiptIds: ReadonlyMap<string, string>;
  readonly invoiceIds: ReadonlyMap<string, string>;
  readonly log: (line: string) => void;
}

/** Where a part of a settlement stands: free (nothing booked for it), on an entry (draft or posted), or somebody else's. */
type PartState = { readonly kind: 'free' } | { readonly kind: 'entry'; readonly entryId: string; readonly state: 'draft' | 'posted' } | { readonly kind: 'other' };

export async function applySettlements(plan: ImportPlan, ports: OpenPartPorts, context: SettlementsContext): Promise<AppliedSettlements | undefined> {
  const planned = plan.settlements.filter((settlement) => settlement.status === 'planned');
  if (planned.length === 0) return undefined;
  const { problems } = context;
  const receipts = new Map(plan.openReceipts.map((receipt) => [receipt.sourceId, receipt]));
  const years = new Map<number, { applied: number; existing: number; skipped: number; refused: Record<string, number> }>();
  for (const settlement of planned) if (!years.has(settlement.year)) years.set(settlement.year, { applied: 0, existing: 0, skipped: 0, refused: {} });
  const bankLedgerOf = new Map<string, string>(
    ((await ports.call('bank_account.list', {}))['bankAccounts'] as Array<{ id: string; ledgerAccountId: string }>).map((account) => [account.id, account.ledgerAccountId]),
  );

  for (const settlement of planned) {
    const year = years.get(settlement.year) as NonNullable<ReturnType<typeof years.get>>;
    const refuse = (code: string | undefined): void => {
      const reason = rejectedReason(code);
      problems.add(reason, 'payment');
      year.refused[reason] = (year.refused[reason] ?? 0) + 1;
    };
    const post = async (entryId: string): Promise<boolean> => {
      try {
        await ports.call('journal.post', { id: entryId });
        return true;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refuse(error.code);
        return false;
      }
    };

    // the documents of the settlement: made by this run or an earlier one
    const ids = settlement.parts.map((part) => (part.kind === 'receipt' ? context.receiptIds : context.invoiceIds).get(part.sourceId));
    if (ids.some((id) => id === undefined)) {
      problems.add('dependency_failed', 'payment');
      year.skipped += 1;
      continue;
    }
    const states: PartState[] = [];
    for (const [index, part] of settlement.parts.entries()) {
      const id = ids[index] as string;
      states.push(part.kind === 'receipt' ? await receiptState(id, ports) : await invoiceState(id, part.amount, settlement.paymentDate as string, ports));
    }

    if (states.some((state) => state.kind === 'other')) {
      year.skipped += 1;
      continue;
    }
    if (states.every((state) => state.kind === 'entry')) {
      const entries = states as Array<Extract<PartState, { kind: 'entry' }>>;
      const first = entries[0] as Extract<PartState, { kind: 'entry' }>;
      if (entries.some((state) => state.entryId !== first.entryId)) {
        year.skipped += 1;
        continue;
      }
      if (entries.every((state) => state.state === 'posted')) {
        year.existing += 1;
        continue;
      }
      // the settlement was made by an earlier run and the posting was not: post it
      if (await post(first.entryId)) year.applied += 1;
      continue;
    }
    if (states.some((state) => state.kind === 'entry')) {
      // some parts are booked, others are not: a person (or another path) booked part of it; nothing is forced
      year.skipped += 1;
      continue;
    }

    // every part is free: one settle on the stored transaction
    const bankAccountId = context.bankAccountOf.get(settlement.checkAccountId);
    if (bankAccountId === undefined) {
      problems.add('dependency_failed', 'payment');
      year.skipped += 1;
      continue;
    }
    const found = await ports.call('import.find_bank_transaction', { bankAccountId, transactionKey: `sevdesk:${settlement.transactionId}` });
    const transactionId = found['transactionId'] as string | null;
    if (transactionId === null) {
      problems.add('bank_match_transaction_missing', 'payment');
      year.skipped += 1;
      continue;
    }
    let settled: Output;
    try {
      settled = await ports.call('bank_transaction.settle', {
        id: transactionId,
        paymentDate: settlement.paymentDate,
        parts: settlement.parts.map((part, index) => {
          if (part.kind !== 'receipt') return { invoiceId: ids[index], amount: part.amount, ...(part.rateFromSource && { rateByPaymentDate: true }) };
          // A voucher in a foreign currency is given what the old system paid for it (ADR-0041, as for a single match in runner-open); `as_booked`
          // also keeps the rate of the old system.
          const foreign = receipts.get(part.sourceId)?.foreignConversion;
          return {
            receiptId: ids[index],
            ...(part.rateFromSource && { rateByPaymentDate: true }),
            ...(foreign !== undefined && { amount: part.amount, ...(foreign.choice === 'as_booked' && foreign.rate !== null && { vatRate: foreign.rate, vatRateSource: 'import' as const }) }),
          };
        }),
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(error.code);
      continue;
    }
    const entry = settled['entry'] as { id: string; lines: Array<{ accountId: string; amount: number }> };
    const ledgerAccountId = bankLedgerOf.get(bankAccountId);
    const moved = entry.lines.filter((line) => line.accountId === ledgerAccountId).reduce((sum, line) => sum + line.amount, 0);
    const link = (settled['transaction'] as { links: Array<{ entryId: string; amount: number }> }).links.find((candidate) => candidate.entryId === entry.id);
    if (ledgerAccountId === undefined || moved !== settlement.amount || link === undefined || link.amount !== settlement.amount) {
      // The entry moves another amount on the bank account than the old system's transaction: not posted, the draft is discarded (the
      // transaction and the documents are free again) and a person looks at it.
      problems.add('open_settlement_amount_differs', 'payment');
      year.skipped += 1;
      try {
        await ports.call('journal.draft.discard', { id: entry.id });
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refuse(error.code);
      }
      continue;
    }
    if (await post(entry.id)) year.applied += 1;
  }

  const result: AppliedSettlementYear[] = [...years].sort(([a], [b]) => a - b).map(([year, counts]) => ({ year, ...counts }));
  context.log(`settlements: ${result.map((year) => `${year.year}: ${year.applied} applied, ${year.existing} already there, ${year.skipped} skipped`).join('; ')}`);
  return { years: result };
}

/** A receipt: booked (its entry), ready with a draft entry (an earlier run made it), ready and free, or anything else (a person's). */
async function receiptState(id: string, ports: OpenPartPorts): Promise<PartState> {
  const detail = (await ports.call('receipt.get', { id })) as { status: string; journalEntryId: string | null; entries: Array<{ id: string; status: string }> };
  if (detail.status === 'booked' && detail.journalEntryId !== null) return { kind: 'entry', entryId: detail.journalEntryId, state: detail.entries.some((entry) => entry.id === detail.journalEntryId && entry.status === 'draft') ? 'draft' : 'posted' };
  if (detail.status !== 'ready') return { kind: 'other' };
  if (detail.journalEntryId !== null) return detail.entries.some((entry) => entry.id === detail.journalEntryId && entry.status === 'draft') ? { kind: 'entry', entryId: detail.journalEntryId, state: 'draft' } : { kind: 'other' };
  // ready without an entry that counts: free; with entries behind it (a person reversed one) it is not ours to book
  return detail.entries.length === 0 ? { kind: 'free' } : { kind: 'other' };
}

/** An invoice: the payment of the settlement is there (by its date and amount; its state), or not (free), or the invoice is cancelled (a person's). */
async function invoiceState(id: string, amount: number, date: string, ports: OpenPartPorts): Promise<PartState> {
  const detail = (await ports.call('invoice.get', { id }))['document'] as { status: string; openAmount: number; payments: Array<{ journalEntryId: string; paymentDate: string; amount: number; state: string }> };
  if (detail.status === 'cancelled') return { kind: 'other' };
  const found = detail.payments.find((payment) => payment.amount > 0 && payment.paymentDate === date && payment.amount === amount);
  // the payment is not there: free, unless the invoice was paid some other way and less is open than the settlement pays
  if (found === undefined) return detail.openAmount >= amount ? { kind: 'free' } : { kind: 'other' };
  if (found.state === 'draft' || found.state === 'posted') return { kind: 'entry', entryId: found.journalEntryId, state: found.state };
  return { kind: 'other' };
}


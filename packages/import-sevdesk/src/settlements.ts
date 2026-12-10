/**
 * Settlements (ADR-0025, section 5): one bank transaction of the old system that carries several payment links of opposite sign, for
 * example an issued invoice paid in full (the link is positive) and an expense voucher paid in full (the link is negative), the
 * transaction being the difference. MARIE applies such a transaction with ONE `bank_transaction.settle`; applied one link at a time
 * the commands refuse it (`wrong_direction`, `amount_exceeds_remaining`).
 *
 *  - `settlementGroupsOf` reads the export alone (no mapping): the transactions that look like a settlement, by the rules of
 *    0017 (rule 101).
 *  - `planSettlements` sets them against the planned receipts and invoices of open years, once the mappings are applied. Pure and
 *    idempotent: it starts from `plan.settlementGroups` every time, so it may run after each mapping and after the decisions.
 *
 * Counts and codes only: nothing of a record is ever put into a problem.
 */
import { Problems, type ProblemCount } from './reasons.js';
import type { ImportPlan, PlannedOpenPayment, PlannedSettlement, PlannedSettlementPart, SettlementGroup } from './plan.js';

/** What a link says, as the plan reads it. `amount` is signed from the bank's point of view, minor units, never 0. */
export interface RawLink {
  readonly transactionId: string;
  readonly documentKind: 'voucher' | 'invoice';
  readonly documentId: string;
  readonly amount: number | null;
}

export interface RawTransaction {
  readonly checkAccountId: string | null;
  /** The date the transaction belongs to (value date, else entry date), `null` when it cannot be read. */
  readonly date: string | null;
  /** Minor units, signed; `null` when it cannot be read. */
  readonly amount: number | null;
}

/**
 * The transactions that are a settlement as far as the export alone can say: (a) two or more links, (b) at least one link against the
 * direction of the transaction, (c) the links, signed, add up to the amount of the transaction exactly, and (d, in part) the transaction
 * lies in an open year (`isOpen`) and on a check account the export knows. That the check account is mapped to a bank account, and that
 * the documents are planned, is `planSettlements`.
 */
export function settlementGroupsOf(
  links: readonly RawLink[],
  transactions: ReadonlyMap<string, RawTransaction>,
  isOpen: (date: string) => boolean,
  knownCheckAccount: (id: string) => boolean,
): SettlementGroup[] {
  const byTransaction = new Map<string, RawLink[]>();
  for (const link of links) byTransaction.set(link.transactionId, [...(byTransaction.get(link.transactionId) ?? []), link]);
  const groups: SettlementGroup[] = [];
  for (const [transactionId, own] of byTransaction) {
    const transaction = transactions.get(transactionId);
    if (own.length < 2 || transaction === undefined) continue;
    const { checkAccountId, date, amount } = transaction;
    if (checkAccountId === null || date === null || amount === null || amount === 0) continue;
    if (!knownCheckAccount(checkAccountId) || !isOpen(date)) continue;
    const signed = own.map((link) => link.amount);
    if (signed.some((value) => value === null || value === 0)) continue;
    const numbers = signed as number[];
    if (!numbers.some((value) => Math.sign(value) !== Math.sign(amount))) continue;
    if (numbers.reduce((sum, value) => sum + value, 0) !== amount) continue;
    groups.push({
      transactionId,
      checkAccountId,
      year: Number(date.slice(0, 4)),
      amount,
      links: own.map((link) => ({ documentKind: link.documentKind, documentId: link.documentId, amount: link.amount as number })),
    });
  }
  return groups.sort((a, b) => (a.transactionId.length !== b.transactionId.length ? a.transactionId.length - b.transactionId.length : a.transactionId < b.transactionId ? -1 : a.transactionId > b.transactionId ? 1 : 0));
}

const SETTLEMENT_REASONS = new Set<string>(['open_settlement_part_not_planned', 'open_settlement_dates_differ']);

/**
 * The plan with its settlements: every group on a check account that is mapped to a bank account, in its year, with its parts.
 * A planned payment of an open receipt or invoice that belongs to a settlement is marked (`settlement`: the transaction id), whatever
 * becomes of the settlement, so that it is never applied alone. A settlement is applied (`status: 'planned'`) only when every document
 * of it is planned with exactly that payment, each document appears once, and the payments are dated the same day (the command books
 * the parts of a settlement on one day). Otherwise the settlement is not applied at all: its planned payments stay unbooked and a
 * reason code says why (counted per planned payment that stays unbooked).
 */
export function planSettlements(plan: ImportPlan): ImportPlan {
  const mapped = new Set(plan.bankAccounts.map((account) => account.checkAccountId));
  const groups = plan.settlementGroups.filter((group) => mapped.has(group.checkAccountId));
  const receipts = new Map(plan.openReceipts.map((receipt) => [receipt.sourceId, receipt]));
  const invoices = new Map(plan.openInvoices.map((invoice) => [invoice.sourceId, invoice]));
  const settlements: PlannedSettlement[] = [];

  for (const group of groups) {
    const parts: PlannedSettlementPart[] = [];
    const seen = new Set<string>();
    const dates = new Set<string>();
    let allPlanned = true;
    for (const link of group.links) {
      const key = `${link.documentKind}:${link.documentId}`;
      const duplicate = seen.has(key);
      seen.add(key);
      let planned = !duplicate;
      let rateFromSource = false;
      if (link.documentKind === 'voucher') {
        const receipt = receipts.get(link.documentId);
        const own = receipt?.payments.filter((payment) => payment.transactionId === group.transactionId) ?? [];
        const payment = own[0];
        if (receipt === undefined || receipt.state !== 'paid' || receipt.hasAsset === true || receipt.payments.length !== 1 || own.length !== 1 || payment === undefined || payment.amount !== (receipt.direction === 'income' || receipt.kind === 'credit_note' ? link.amount : -link.amount)) planned = false;
        else if (planned) dates.add(payment.date);
        rateFromSource = receipt?.rateFromSource === true;
      } else {
        const invoice = invoices.get(link.documentId);
        const own = invoice?.payments.filter((payment) => payment.transactionId === group.transactionId) ?? [];
        const payment = own[0];
        if (invoice === undefined || invoice.state === 'cancelled' || own.length !== 1 || payment === undefined || payment.amount !== link.amount) planned = false;
        else if (planned) dates.add(payment.date);
        rateFromSource = invoice?.rateFromSource === true;
      }
      if (!planned) allPlanned = false;
      parts.push({ kind: link.documentKind === 'voucher' ? 'receipt' : 'invoice', sourceId: link.documentId, amount: Math.abs(link.amount), planned, rateFromSource });
    }
    const status: PlannedSettlement['status'] = !allPlanned ? 'part_not_planned' : dates.size > 1 ? 'dates_differ' : 'planned';
    settlements.push({ year: group.year, transactionId: group.transactionId, checkAccountId: group.checkAccountId, amount: group.amount, paymentDate: status === 'planned' ? ([...dates][0] as string) : null, parts, status });
  }

  // the planned payments of a settlement are marked, whatever becomes of it; a mark of an earlier call is replaced
  const byTransaction = new Map(settlements.map((settlement) => [settlement.transactionId, settlement]));
  let unbooked = { part_not_planned: 0, dates_differ: 0 };
  const mark = (payment: PlannedOpenPayment): PlannedOpenPayment => {
    const settlement = payment.transactionId === null ? undefined : byTransaction.get(payment.transactionId);
    if (settlement !== undefined) {
      if (settlement.status !== 'planned') unbooked = { ...unbooked, [settlement.status]: unbooked[settlement.status] + 1 };
      return payment.settlement === settlement.transactionId ? payment : { ...payment, settlement: settlement.transactionId };
    }
    if (payment.settlement === undefined) return payment;
    const { settlement: _removed, ...rest } = payment;
    return rest;
  };
  const same = (a: readonly PlannedOpenPayment[], b: readonly PlannedOpenPayment[]): boolean => a.every((payment, index) => payment === b[index]);
  const openReceipts = plan.openReceipts.map((receipt) => {
    const payments = receipt.payments.map(mark);
    return same(payments, receipt.payments) ? receipt : { ...receipt, payments };
  });
  const openInvoices = plan.openInvoices.map((invoice) => {
    const payments = invoice.payments.map(mark);
    return same(payments, invoice.payments) ? invoice : { ...invoice, payments };
  });

  const problems = new Problems();
  problems.merge(plan.problems.filter((problem: ProblemCount) => !SETTLEMENT_REASONS.has(problem.reason)));
  problems.add('open_settlement_part_not_planned', 'payment', unbooked.part_not_planned);
  problems.add('open_settlement_dates_differ', 'payment', unbooked.dates_differ);
  return { ...plan, openReceipts, openInvoices, settlements, problems: problems.list() };
}

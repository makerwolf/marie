/**
 * The proposal of a combination of open invoices for one credit (`bank_transaction.suggest_settlement`, ADR-0025). Fixed rules, no model.
 * Pure: the transaction and the open invoices come in, the proposals come out. The number matching and the name closeness are those of
 * `suggest.ts`, so a single suggestion and a proposal of several invoices agree.
 *
 *   numbers    two or more invoices whose number occurs in the remittance (or in a detail of the batch): one proposal with all of them,
 *              whatever the sum; `difference` is what is open of the transaction minus the sum (negative: less arrived than the invoices)
 *   customer   the open invoices of the customer of the transaction (the IBAN paid an invoice of the contact before, or the name is
 *              `equal` or `contains`), at most 20, oldest first: the subsets of two or more whose open amounts sum to exactly what is open
 *
 * No proposal at all when one single invoice (found by number, or of the customer) equals the open amount: the single suggestion covers it.
 */
import { findNumber, nameCloseness, type SuggestReason } from './suggest.js';

export interface SettleCandidate {
  readonly id: string;
  readonly number: string | null;
  readonly contactName: string | null;
  readonly contactId?: string | undefined;
  /** Positive, in the currency of the transaction. */
  readonly openAmount: number;
  /** Due date, else issue date. */
  readonly dueDate: string | null;
  /** The invoice number and the numbers of advance invoices it settles. */
  readonly numbers: readonly string[];
}

export interface SettleTransaction {
  /** What is open of the credit, positive. */
  readonly remaining: number;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  readonly remittances: readonly string[];
}

export interface SettleProposal {
  readonly rule: 'numbers' | 'customer';
  readonly invoices: readonly SettleCandidate[];
  readonly sum: number;
  /** Open of the transaction minus the sum; negative: less arrived than the invoices. */
  readonly difference: number;
  readonly ambiguous: boolean;
  readonly reasons: readonly SuggestReason[];
}

export interface SettleProposals {
  readonly proposals: readonly SettleProposal[];
  /** The search for subsets stopped at its node limit: there may be more combinations. */
  readonly searchCut: boolean;
}

export const MAX_CUSTOMER_INVOICES = 20;
export const MAX_NODES = 100_000;
export const MAX_PROPOSALS = 3;

const byDate = (a: SettleCandidate, b: SettleCandidate): number => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31');

export function proposeSettlements(
  transaction: SettleTransaction,
  candidates: readonly SettleCandidate[],
  contactsPaidFromIban: ReadonlySet<string>,
  maxNodes: number = MAX_NODES,
): SettleProposals {
  const none: SettleProposals = { proposals: [], searchCut: false };
  const wanted = transaction.remaining;
  if (wanted <= 0) return none;
  const open = candidates.filter((candidate) => candidate.openAmount > 0);

  const found = open.flatMap((candidate) => {
    const number = findNumber(candidate.numbers, transaction.remittances);
    return number === undefined ? [] : [{ candidate, number }];
  });
  // a stable order, whatever order the store listed them in
  found.sort((a, b) => byDate(a.candidate, b.candidate) || (a.candidate.number ?? '').localeCompare(b.candidate.number ?? ''));

  // The customer: invoices whose contact paid from this IBAN before, or whose name is close; grouped by contact.
  const groups = new Map<string, { invoices: SettleCandidate[]; reason: SuggestReason }>();
  for (const candidate of open) {
    const iban = transaction.counterpartyIban;
    let reason: SuggestReason | undefined;
    if (iban !== null && candidate.contactId !== undefined && contactsPaidFromIban.has(candidate.contactId)) reason = { code: 'iban_known', iban, source: 'earlier_payment' };
    else if (transaction.counterpartyName !== null && candidate.contactName !== null) {
      const how = nameCloseness(transaction.counterpartyName, candidate.contactName);
      if (how === 'equal' || how === 'contains') reason = { code: 'name_close', transactionName: transaction.counterpartyName, candidateName: candidate.contactName, how };
    }
    if (reason === undefined) continue;
    const key = candidate.contactId ?? `name:${(candidate.contactName ?? '').trim().toLowerCase()}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { invoices: [candidate], reason });
    else group.invoices.push(candidate);
  }

  // One invoice alone covers it: the single suggestion is the answer.
  if (found.some(({ candidate }) => candidate.openAmount === wanted)) return none;
  for (const group of groups.values()) if (group.invoices.some((candidate) => candidate.openAmount === wanted)) return none;

  const proposals: SettleProposal[] = [];
  let numbersIds: string | undefined;
  if (found.length >= 2) {
    const invoices = found.map(({ candidate }) => candidate);
    const sum = invoices.reduce((total, candidate) => total + candidate.openAmount, 0);
    numbersIds = invoices.map((candidate) => candidate.id).sort().join('|');
    proposals.push({
      rule: 'numbers',
      invoices,
      sum,
      difference: wanted - sum,
      ambiguous: false,
      reasons: found.map(({ number }): SuggestReason => ({ code: 'number_in_remittance', number })),
    });
  }

  let nodes = 0;
  let cut = false;
  let fittingCount = 0;
  let fitting: Array<{ invoices: SettleCandidate[]; reason: SuggestReason }> = [];
  // Fewer invoices first, then older (compared date by date).
  const dates = (invoices: readonly SettleCandidate[]): string => invoices.map((candidate) => candidate.dueDate ?? '9999-12-31').join(' ');
  const better = (a: { invoices: readonly SettleCandidate[] }, b: { invoices: readonly SettleCandidate[] }): number =>
    a.invoices.length - b.invoices.length || dates(a.invoices).localeCompare(dates(b.invoices));
  // Amounts are cents as numbers; a branch is dropped only when it misses by more than rounding noise.
  const EPSILON = 1e-6;
  for (const group of groups.values()) {
    const pool = [...group.invoices].sort(byDate).slice(0, MAX_CUSTOMER_INVOICES);
    // suffix[i]: what the invoices from i on add up to (all amounts are positive), so a branch that cannot reach the wanted sum is cut.
    const suffix: number[] = new Array<number>(pool.length + 1).fill(0);
    for (let index = pool.length - 1; index >= 0; index -= 1) suffix[index] = (suffix[index + 1] as number) + (pool[index] as SettleCandidate).openAmount;
    const chosen: SettleCandidate[] = [];
    const walk = (start: number, sum: number): void => {
      for (let index = start; index < pool.length; index += 1) {
        if (cut) return;
        // later starts have smaller suffix sums, so nothing from here on can reach the wanted sum
        if (sum + (suffix[index] as number) < wanted - EPSILON) return;
        nodes += 1;
        if (nodes > maxNodes) {
          cut = true;
          return;
        }
        const next = sum + (pool[index] as SettleCandidate).openAmount;
        if (next > wanted) continue;
        chosen.push(pool[index] as SettleCandidate);
        if (next === wanted && chosen.length >= 2 && chosen.map((candidate) => candidate.id).sort().join('|') !== numbersIds) {
          fittingCount += 1;
          fitting.push({ invoices: [...chosen], reason: group.reason });
          // only the best few are shown; the count alone says "ambiguous"
          if (fitting.length > MAX_PROPOSALS * 4) fitting = fitting.sort(better).slice(0, MAX_PROPOSALS);
        }
        if (next < wanted) walk(index + 1, next);
        chosen.pop();
      }
    };
    walk(0, 0);
    if (cut) break;
  }
  fitting.sort(better);
  const ambiguous = fittingCount > 1;
  for (const { invoices, reason } of fitting.slice(0, MAX_PROPOSALS)) {
    proposals.push({ rule: 'customer', invoices, sum: wanted, difference: 0, ambiguous, reasons: [reason] });
  }
  return { proposals: proposals.slice(0, MAX_PROPOSALS), searchCut: cut };
}

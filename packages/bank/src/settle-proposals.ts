/**
 * The proposal of a combination of open documents for one bank transaction (`bank_transaction.suggest_settlement`, ADR-0025). Fixed rules,
 * no model. Pure: the transaction and the open documents come in, the proposals come out. The number matching and the name closeness are
 * those of `suggest.ts`, so a single suggestion and a proposal of several documents agree.
 *
 * A document is an issued invoice, or a ready receipt that is not booked yet (the caller decides which, by the direction of the
 * transaction: a debit pays expense receipts, a credit is paid by invoices, income receipts and credit notes).
 *
 *   numbers    two or more documents whose number occurs in the remittance (or in a detail of the batch). When all of them add up to what is
 *              open: that one proposal. When they do not, the subsets of two or more that add up exactly are looked for (a number can be
 *              contained in another one, so a document can be found that is not named): exactly one fits, it is proposed; several fit, the
 *              best (fewer documents, then older) is proposed with `ambiguous`; none fits, all of them are proposed with the difference
 *              (`difference` is what is open of the transaction minus the sum; negative: less arrived than the documents)
 *   customer   the open documents of one party of the transaction (an invoice: the IBAN paid an invoice of the contact before, or the name
 *              is `equal` or `contains`; a receipt: it names the IBAN, or its supplier's name is close; receipts are grouped by supplier
 *              name), at most 20 per party, oldest first: the subsets of two or more whose open amounts sum to exactly what is open. Invoices
 *              and receipts are never combined.
 *
 * No proposal at all when one single document (found by number, or of the party) equals the open amount: the single suggestion covers it;
 * except for a `numbers` proposal that adds up exactly, which is always given.
 *
 * `strong`: a `numbers` proposal that adds up exactly, is not ambiguous, was found by a search that was not cut, and whose documents were
 * each found by a number of their own (one customer number on every bill names none of them). A hint, nothing is booked.
 */
import { findNumber, nameCloseness, nameWords, normalizeForNumber, type SuggestReason } from './suggest.js';

export interface SettleCandidate {
  readonly kind: 'invoice' | 'receipt';
  readonly id: string;
  readonly number: string | null;
  /** The customer of an invoice, the supplier of a receipt. */
  readonly name: string | null;
  readonly contactId?: string | undefined;
  /** Positive, in the currency of the transaction. */
  readonly openAmount: number;
  /** Invoice: due date, else issue date. Receipt: issue date. */
  readonly date: string | null;
  /** A receipt: its direction. */
  readonly receiptDirection?: 'expense' | 'income' | undefined;
  /** The invoice number and the numbers of advance invoices it settles; the document number and payment reference of a receipt. */
  readonly numbers: readonly string[];
  /** The IBAN a receipt names for payment (normalised). */
  readonly ibans: readonly string[];
}

export interface SettleTransaction {
  /** What is open of the transaction, positive. */
  readonly remaining: number;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  readonly remittances: readonly string[];
}

export interface SettleProposal {
  readonly rule: 'numbers' | 'customer';
  readonly documents: readonly SettleCandidate[];
  readonly sum: number;
  /** Open of the transaction minus the sum; negative: less arrived than the documents. */
  readonly difference: number;
  readonly ambiguous: boolean;
  /** A very likely match: rule numbers, difference 0, not ambiguous, the search not cut, every document found by a number of its own. A hint for the person. */
  readonly strong: boolean;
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

const byDate = (a: SettleCandidate, b: SettleCandidate): number => (a.date ?? '9999-12-31').localeCompare(b.date ?? '9999-12-31');

// Amounts are cents as numbers; a branch is dropped only when it misses by more than rounding noise.
const EPSILON = 1e-6;

const idsKey = (documents: readonly SettleCandidate[]): string => documents.map((candidate) => `${candidate.kind}:${candidate.id}`).sort().join('|');
// Fewer documents first, then older (compared date by date).
const dates = (documents: readonly SettleCandidate[]): string => documents.map((candidate) => candidate.date ?? '9999-12-31').join(' ');
const better = (a: readonly SettleCandidate[], b: readonly SettleCandidate[]): number => a.length - b.length || dates(a).localeCompare(dates(b));

/** The node budget of one proposal run, shared by every search of it. */
interface Budget {
  nodes: number;
  readonly max: number;
  cut: boolean;
}

/** The subsets of two or more of `documents` (at most 20, oldest first) whose open amounts sum to exactly `wanted`; only the best few are kept, all are counted. */
function searchSubsets(documents: readonly SettleCandidate[], wanted: number, budget: Budget, skip: string | undefined): { fitting: SettleCandidate[][]; count: number } {
  let count = 0;
  let fitting: SettleCandidate[][] = [];
  const pool = [...documents].sort(byDate).slice(0, MAX_CUSTOMER_INVOICES);
  // suffix[i]: what the documents from i on add up to (all amounts are positive), so a branch that cannot reach the wanted sum is cut.
  const suffix: number[] = new Array<number>(pool.length + 1).fill(0);
  for (let index = pool.length - 1; index >= 0; index -= 1) suffix[index] = (suffix[index + 1] as number) + (pool[index] as SettleCandidate).openAmount;
  const chosen: SettleCandidate[] = [];
  const walk = (start: number, sum: number): void => {
    for (let index = start; index < pool.length; index += 1) {
      if (budget.cut) return;
      // later starts have smaller suffix sums, so nothing from here on can reach the wanted sum
      if (sum + (suffix[index] as number) < wanted - EPSILON) return;
      budget.nodes += 1;
      if (budget.nodes > budget.max) {
        budget.cut = true;
        return;
      }
      const next = sum + (pool[index] as SettleCandidate).openAmount;
      if (next > wanted) continue;
      chosen.push(pool[index] as SettleCandidate);
      if (next === wanted && chosen.length >= 2 && idsKey(chosen) !== skip) {
        count += 1;
        fitting.push([...chosen]);
        // only the best few are kept; the count alone says "ambiguous"
        if (fitting.length > MAX_PROPOSALS * 4) fitting = fitting.sort(better).slice(0, MAX_PROPOSALS);
      }
      if (next < wanted) walk(index + 1, next);
      chosen.pop();
    }
  };
  walk(0, 0);
  fitting.sort(better);
  return { fitting, count };
}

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
  const budget: Budget = { nodes: 0, max: maxNodes, cut: false };

  const found = open.flatMap((candidate) => {
    const number = findNumber(candidate.numbers, transaction.remittances);
    return number === undefined ? [] : [{ candidate, number }];
  });
  // a stable order, whatever order the store listed them in
  found.sort((a, b) => byDate(a.candidate, b.candidate) || (a.candidate.number ?? '').localeCompare(b.candidate.number ?? ''));

  // The party: invoices of a contact that paid from this IBAN before or whose name is close; receipts that name this IBAN or whose supplier's
  // name is close, grouped by supplier name. Invoices and receipts are never in one group.
  const groups = new Map<string, { documents: SettleCandidate[]; reason: SuggestReason }>();
  for (const candidate of open) {
    const iban = transaction.counterpartyIban;
    let reason: SuggestReason | undefined;
    if (iban !== null && candidate.kind === 'invoice' && candidate.contactId !== undefined && contactsPaidFromIban.has(candidate.contactId)) reason = { code: 'iban_known', iban, source: 'earlier_payment' };
    else if (iban !== null && candidate.kind === 'receipt' && candidate.ibans.includes(iban)) reason = { code: 'iban_known', iban, source: 'receipt_hint' };
    else if (transaction.counterpartyName !== null && candidate.name !== null) {
      const how = nameCloseness(transaction.counterpartyName, candidate.name);
      if (how === 'equal' || how === 'contains') reason = { code: 'name_close', transactionName: transaction.counterpartyName, candidateName: candidate.name, how };
    }
    if (reason === undefined) continue;
    const key =
      candidate.kind === 'receipt'
        ? `receipt:${nameWords(candidate.name ?? '').join(' ')}`
        : `invoice:${candidate.contactId ?? `name:${(candidate.name ?? '').trim().toLowerCase()}`}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { documents: [candidate], reason });
    else group.documents.push(candidate);
  }

  // Rule numbers.
  let numbersProposal: SettleProposal | undefined;
  if (found.length >= 2) {
    const all = found.map(({ candidate }) => candidate);
    const numberReasons = (documents: readonly SettleCandidate[]): SuggestReason[] =>
      found.filter(({ candidate }) => documents.includes(candidate)).map(({ number }): SuggestReason => ({ code: 'number_in_remittance', number }));
    const sum = all.reduce((total, candidate) => total + candidate.openAmount, 0);
    if (sum === wanted) {
      numbersProposal = { rule: 'numbers', documents: all, sum, difference: 0, ambiguous: false, strong: false, reasons: numberReasons(all) };
    } else {
      // a number can be contained in another one: a subset that adds up exactly is the better answer than all of them
      const { fitting, count } = searchSubsets(all, wanted, budget, undefined);
      const best = fitting[0];
      numbersProposal =
        best === undefined
          ? { rule: 'numbers', documents: all, sum, difference: wanted - sum, ambiguous: false, strong: false, reasons: numberReasons(all) }
          : { rule: 'numbers', documents: best, sum: wanted, difference: 0, ambiguous: count > 1, strong: false, reasons: numberReasons(best) };
    }
    const named = numbersProposal.documents;
    const ownNumbers = new Set(found.filter(({ candidate }) => named.includes(candidate)).map(({ number }) => normalizeForNumber(number)));
    numbersProposal = { ...numbersProposal, strong: numbersProposal.difference === 0 && !numbersProposal.ambiguous && !budget.cut && ownNumbers.size === named.length };
  }
  const exactNumbers = numbersProposal !== undefined && numbersProposal.difference === 0;

  // One document alone covers it: the single suggestion is the answer, except for a group found by number that adds up exactly.
  const singleCovers =
    found.some(({ candidate }) => candidate.openAmount === wanted) || [...groups.values()].some((group) => group.documents.some((candidate) => candidate.openAmount === wanted));
  if (singleCovers) return exactNumbers && numbersProposal !== undefined ? { proposals: [{ ...numbersProposal, strong: numbersProposal.strong && !budget.cut }], searchCut: budget.cut } : none;

  const proposals: SettleProposal[] = numbersProposal === undefined ? [] : [numbersProposal];
  const skip = numbersProposal === undefined ? undefined : idsKey(numbersProposal.documents);
  let fittingCount = 0;
  let fitting: Array<{ documents: SettleCandidate[]; reason: SuggestReason }> = [];
  for (const group of groups.values()) {
    const result = searchSubsets(group.documents, wanted, budget, skip);
    fittingCount += result.count;
    fitting.push(...result.fitting.map((documents) => ({ documents, reason: group.reason })));
    if (budget.cut) break;
  }
  fitting = fitting.sort((a, b) => better(a.documents, b.documents));
  const ambiguous = fittingCount > 1;
  for (const { documents, reason } of fitting.slice(0, MAX_PROPOSALS)) {
    proposals.push({ rule: 'customer', documents, sum: wanted, difference: 0, ambiguous, strong: false, reasons: [reason] });
  }
  const limited = proposals.slice(0, MAX_PROPOSALS);
  // the search may have been cut after the numbers proposal was found: it is no longer strong
  return { proposals: limited.map((proposal) => (proposal.strong && budget.cut ? { ...proposal, strong: false } : proposal)), searchCut: budget.cut };
}

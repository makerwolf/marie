/**
 * The derived state of a bank transaction (ADR-0020, section 3). Pure: the links come in, the state comes out. A link counts
 * while its entry is a draft or posted and not reversed; a reversed entry (or a discarded draft, which is deleted) frees the
 * transaction again.
 */
import type { BankMatchView, BankTransactionRecord, TransactionState } from './repository.js';

export interface DerivedState {
  readonly state: TransactionState;
  /** What the counted links add up to, signed like the transaction. */
  readonly matchedAmount: number;
  /** The amount less the matched amount, signed like the transaction. */
  readonly openAmount: number;
}

export const counts = (link: Pick<BankMatchView, 'entryStatus'>): boolean => link.entryStatus !== 'reversed';

export function matchedAmountOf(links: readonly Pick<BankMatchView, 'entryStatus' | 'amount'>[]): number {
  return links.filter(counts).reduce((sum, link) => sum + link.amount, 0);
}

export function deriveState(
  transaction: Pick<BankTransactionRecord, 'ignoredReason' | 'bookingDate' | 'bankAccountId' | 'amount'>,
  startDates: ReadonlyMap<string, string>,
  links: readonly Pick<BankMatchView, 'entryStatus' | 'amount'>[],
): DerivedState {
  const matchedAmount = matchedAmountOf(links);
  const openAmount = transaction.amount - matchedAmount;
  const start = startDates.get(transaction.bankAccountId);
  let state: TransactionState;
  if (transaction.ignoredReason !== null) state = 'ignored';
  else if (start !== undefined && transaction.bookingDate < start) state = 'before_start';
  else if (openAmount !== 0) state = 'open';
  else state = links.some((link) => counts(link) && link.entryStatus === 'draft') ? 'drafted' : 'matched';
  return { state, matchedAmount, openAmount };
}

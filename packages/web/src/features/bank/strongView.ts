import { useQuery } from '@tanstack/react-query';
import { commandQuery, useCan } from '../../api/hooks';
import type { Suggestion, Transaction } from './bankModel';
import type { SettleProposal } from './settleModel';

/** The query of `bank_transaction.suggest` that the card of a strong match and the list below it share: one key, one request. */
export function useSuggestQuery(transactionId: string) {
  return useQuery({ ...commandQuery('bank_transaction.suggest', { id: transactionId, limit: 8 }, 0), refetchOnMount: 'always' });
}

/**
 * Whether the proposals of a settlement are asked for: a credit is paid by invoices (needs `invoices:read`), a debit by receipts
 * (needs `receipts:read`), and only an open transaction has a rest to explain.
 */
export function useSettlementEnabled(transaction: Transaction): boolean {
  const invoices = useCan('invoices:read');
  const receipts = useCan('receipts:read');
  return transaction.state === 'open' && transaction.openAmount !== 0 && (transaction.openAmount > 0 ? invoices : receipts);
}

/** The query of `bank_transaction.suggest_settlement` that the group card and the list of proposals share. */
export function useSettlementQuery(transaction: Transaction) {
  const enabled = useSettlementEnabled(transaction);
  return useQuery({ ...commandQuery('bank_transaction.suggest_settlement', { id: transaction.id }, 0), refetchOnMount: 'always', enabled });
}

export interface StrongView {
  /** False while an answer that decides what stands where is still on its way: nothing is placed before, so nothing jumps. */
  readonly ready: boolean;
  /** The group card: a collective payment that is very likely (a strong proposal). */
  readonly group: SettleProposal | undefined;
  /** The card of a single very likely match; never while the group card shows. */
  readonly single: Suggestion | undefined;
  /** The suggestions of the list: without the one in a card, and without the documents of the group. */
  readonly suggestions: readonly Suggestion[];
  /** The proposals of the list: without the strong one. */
  readonly proposals: readonly SettleProposal[];
  /** A card is shown: the buttons of the lists step back. */
  readonly hasStrong: boolean;
}

/**
 * The one decision about the cards at the top of the transaction panel (ADR-0020, ADR-0025 "As built (2026-12-16)"): the group card of a
 * collective payment beats the card of a single match. While the group card shows, the single card does not, its document goes back into
 * the list unless it belongs to the group, and the documents of the group are not offered again.
 */
export function strongView(suggestions: readonly Suggestion[] | undefined, proposals: readonly SettleProposal[] | undefined, settlementAsked: boolean, settlementDone: boolean): StrongView {
  const ready = suggestions !== undefined && (!settlementAsked || settlementDone);
  const group = proposals?.find((proposal) => proposal.strong);
  const inGroup = new Set((group?.documents ?? []).map((document) => `${document.kind}:${document.id}`));
  const strong = suggestions?.find((suggestion) => suggestion.strong);
  const single = group === undefined ? strong : undefined;
  return {
    ready,
    group,
    single,
    suggestions: (suggestions ?? []).filter((suggestion) => suggestion !== single && !inGroup.has(`${suggestion.kind}:${suggestion.id}`)),
    proposals: (proposals ?? []).filter((proposal) => proposal !== group),
    hasStrong: group !== undefined || single !== undefined,
  };
}

/** `strongView` over the two shared queries. */
export function useStrongView(transaction: Transaction): StrongView {
  const asked = useSettlementEnabled(transaction);
  const suggest = useSuggestQuery(transaction.id);
  const settlement = useSettlementQuery(transaction);
  // A first failure counts as an answer: the retry of a network error must not hold the whole panel back.
  return strongView(suggest.data?.suggestions, settlement.data?.proposals, asked, !settlement.isPending || settlement.failureCount > 0);
}

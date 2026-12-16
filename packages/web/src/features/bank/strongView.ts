import { useQuery } from '@tanstack/react-query';
import { commandQuery, useCan } from '../../api/hooks';
import type { EntrySuggestion, Suggestion, Transaction } from './bankModel';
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

/**
 * Whether the entries already booked are asked for: only for an open transaction with something left, and only for a person who may read
 * the books (the answer lists entries of the ledger) and link (`ledger:write`, `bank:write`). Without the right nothing is asked.
 */
export function useEntriesEnabled(transaction: Transaction): boolean {
  const ledgerRead = useCan('ledger:read');
  return transaction.state === 'open' && transaction.openAmount !== 0 && ledgerRead;
}

/** The query of `bank_transaction.suggest_entries` that the card of a strong entry and the list of existing bookings share. */
export function useEntriesQuery(transaction: Transaction) {
  const enabled = useEntriesEnabled(transaction);
  return useQuery({ ...commandQuery('bank_transaction.suggest_entries', { id: transaction.id, limit: 8 }, 0), refetchOnMount: 'always', enabled });
}

export interface StrongView {
  /** False while an answer that decides what stands where is still on its way: nothing is placed before, so nothing jumps. */
  readonly ready: boolean;
  /** The group card: a collective payment that is very likely (a strong proposal). */
  readonly group: SettleProposal | undefined;
  /** The card of a single very likely match; never while the group card shows. */
  readonly single: Suggestion | undefined;
  /** The card of an entry that is booked already and very likely the one for this movement; it beats the group card and the single card. */
  readonly entry: EntrySuggestion | undefined;
  /** The further entries with an equal amount (steps 1, 3, 4, 5) that are not the card. */
  readonly entries: readonly EntrySuggestion[];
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
 * An entry that is booked already and very likely the one (the entry card, "Schon gebucht") beats both: neither shows, their documents
 * stay in the lists, and the buttons of the lists step back.
 */
export function strongView(
  suggestions: readonly Suggestion[] | undefined,
  proposals: readonly SettleProposal[] | undefined,
  settlementAsked: boolean,
  settlementDone: boolean,
  existing: { readonly list: readonly EntrySuggestion[] | undefined; readonly asked: boolean; readonly done: boolean } = { list: undefined, asked: false, done: true },
): StrongView {
  const ready = suggestions !== undefined && (!settlementAsked || settlementDone) && (!existing.asked || existing.done);
  const entry = existing.list?.find((candidate) => candidate.strong);
  const entries = (existing.list ?? []).filter((candidate) => candidate !== entry && candidate.step !== null && candidate.step !== 2);
  const group = entry === undefined ? proposals?.find((proposal) => proposal.strong) : undefined;
  const inGroup = new Set((group?.documents ?? []).map((document) => `${document.kind}:${document.id}`));
  const strong = suggestions?.find((suggestion) => suggestion.strong);
  const single = group === undefined && entry === undefined ? strong : undefined;
  return {
    ready,
    group,
    single,
    entry,
    entries,
    suggestions: (suggestions ?? []).filter((suggestion) => suggestion !== single && !inGroup.has(`${suggestion.kind}:${suggestion.id}`)),
    proposals: (proposals ?? []).filter((proposal) => proposal !== group),
    hasStrong: group !== undefined || single !== undefined || entry !== undefined,
  };
}

/** `strongView` over the two shared queries. */
export function useStrongView(transaction: Transaction): StrongView {
  const asked = useSettlementEnabled(transaction);
  const suggest = useSuggestQuery(transaction.id);
  const settlement = useSettlementQuery(transaction);
  const entriesAsked = useEntriesEnabled(transaction);
  const entries = useEntriesQuery(transaction);
  // A first failure counts as an answer: the retry of a network error must not hold the whole panel back.
  return strongView(suggest.data?.suggestions, settlement.data?.proposals, asked, !settlement.isPending || settlement.failureCount > 0, {
    list: entries.data?.entries,
    asked: entriesAsked,
    done: !entries.isPending || entries.failureCount > 0,
  });
}

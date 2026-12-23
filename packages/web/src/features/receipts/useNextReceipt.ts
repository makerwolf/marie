import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { callCommand } from '../../api/client';

/** The receipts that still wait for a step, in the order of the row: to be reviewed, just arrived, ready to be booked (these may wait for their payment). */
const OPEN_STATUSES = ['needs_review', 'inbox', 'ready'] as const;

/** How many receipts of each list the next one is looked for in (a receipt further down than this starts again at the oldest). */
const NEXT_WINDOW = 200;

/** The receipts that wait for a step as one row, each list oldest first. */
async function openRow(): Promise<string[]> {
  const lists = await Promise.all(OPEN_STATUSES.map((status) => callCommand('receipt.list', { status, limit: NEXT_WINDOW, order: 'oldest' })));
  return lists.flatMap(({ receipts }) => receipts.map((receipt) => receipt.id));
}

/**
 * The receipt after `currentId`: the one behind it in `order` that is still open, at the end of the row the first other one. `order` is the row
 * as it was when the page opened, because the current receipt moves (review, ready) and leaves (booked) while a person works on it; going on from the
 * place it had moves forward and stays in the list it was opened from. Without a place in that row: the first other open receipt.
 */
export function nextInRow(open: readonly string[], order: readonly string[], currentId: string): string | null {
  const waiting = new Set(open);
  waiting.delete(currentId);
  const at = order.indexOf(currentId);
  const candidates = at === -1 ? open : [...order.slice(at + 1), ...order.slice(0, at), ...open];
  return candidates.find((id) => waiting.has(id)) ?? null;
}

/** The next receipt of the review page: its id, null when no other receipt waits, undefined while that is not known. */
export function useNextReceipt(currentId: string): string | null | undefined {
  const row = useQuery({ queryKey: ['command', 'receipt.list', 'next', currentId], queryFn: openRow, staleTime: 0 }).data;
  const opened = useRef<{ readonly id: string; readonly row: readonly string[] } | undefined>(undefined);
  if (row === undefined) return undefined;
  if (opened.current?.id !== currentId) opened.current = { id: currentId, row };
  return nextInRow(row, opened.current.row, currentId);
}

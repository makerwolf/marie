/** The columns of the receipt list that can be sorted by (the address key `sort`). */
export const RECEIPT_SORT_KEYS = ['date', 'name', 'number', 'amount'] as const;
export type ReceiptSortKey = (typeof RECEIPT_SORT_KEYS)[number];
export type ReceiptSortDirection = 'asc' | 'desc';
export interface ReceiptSort {
  readonly key: ReceiptSortKey;
  readonly dir: ReceiptSortDirection;
}

/** The direction a column starts with when it is chosen: text ascending, date and amount newest or largest first. */
export function firstDirection(key: ReceiptSortKey): ReceiptSortDirection {
  return key === 'name' || key === 'number' ? 'asc' : 'desc';
}

export const DEFAULT_RECEIPT_SORT: ReceiptSort = { key: 'date', dir: 'desc' };

/** What the address says (`sort`, `order`); anything else is the default, and a direction left out is the column's first. */
export function parseReceiptSort(search: Record<string, unknown>): ReceiptSort {
  const key = RECEIPT_SORT_KEYS.find((candidate) => candidate === search['sort']) ?? 'date';
  const dir = search['order'] === 'asc' || search['order'] === 'desc' ? search['order'] : firstDirection(key);
  return { key, dir };
}

/** The address keys of a sort; the default (date, newest first) writes nothing. */
export function receiptSortToSearch(sort: ReceiptSort): { sort?: ReceiptSortKey; order?: ReceiptSortDirection } {
  return {
    ...(sort.key !== 'date' && { sort: sort.key }),
    ...(sort.dir !== firstDirection(sort.key) && { order: sort.dir }),
  };
}

/** The sort after a click on a column: the active one turns, another starts with its first direction. */
export function clickSort(current: ReceiptSort, key: ReceiptSortKey): ReceiptSort {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  return { key, dir: firstDirection(key) };
}

/** The inputs of `receipt.list`: for a date `newest` is the newest first, for the others descending. */
export function receiptSortParams(sort: ReceiptSort) {
  return { sort: sort.key, order: sort.dir === 'desc' ? ('newest' as const) : ('oldest' as const) };
}

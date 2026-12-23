import { listSort, type ListSort, type SortDirection } from '../../lib/listSort';

/** The columns of the receipt list that can be sorted by (the address key `sort`). */
export const RECEIPT_SORT_KEYS = ['date', 'name', 'number', 'amount'] as const;
export type ReceiptSortKey = (typeof RECEIPT_SORT_KEYS)[number];
export type ReceiptSortDirection = SortDirection;
export type ReceiptSort = ListSort<ReceiptSortKey>;

// Text starts ascending, date and amount newest or largest first; the default is the date, newest first.
const receiptSort = listSort<ReceiptSortKey>({ keys: RECEIPT_SORT_KEYS, ascendingFirst: ['name', 'number'], defaultKey: 'date' });

export const firstDirection = receiptSort.firstDirection;
export const DEFAULT_RECEIPT_SORT: ReceiptSort = receiptSort.defaultSort;
export const parseReceiptSort = receiptSort.parse;
export const receiptSortToSearch = receiptSort.toSearch;
export const clickSort = receiptSort.click;
/** The inputs of `receipt.list`. */
export const receiptSortParams = receiptSort.params;

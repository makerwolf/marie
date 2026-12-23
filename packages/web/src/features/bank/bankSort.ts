import { listSort, type ListSort, type SortDirection } from '../../lib/listSort';

/** The columns of the list of bank transactions that can be sorted by (the address key `sort`). */
export const BANK_SORT_KEYS = ['date', 'name', 'amount'] as const;
export type BankSortKey = (typeof BANK_SORT_KEYS)[number];
export type BankSortDirection = SortDirection;
export type BankSort = ListSort<BankSortKey>;

// The name starts ascending, date and amount newest or largest first; the default is the date, newest first.
const bankSort = listSort<BankSortKey>({ keys: BANK_SORT_KEYS, ascendingFirst: ['name'], defaultKey: 'date' });

export const parseBankSort = bankSort.parse;
export const bankSortToSearch = bankSort.toSearch;
export const clickBankSort = bankSort.click;
/** The inputs of `bank_transaction.list`. */
export const bankSortParams = bankSort.params;

import { listSort, type ListSort } from '../../lib/listSort';

/** The columns of the list of estimates that can be sorted by (the address key `sort`). */
export const ESTIMATE_SORT_KEYS = ['number', 'name', 'date', 'validUntil', 'amount'] as const;
export type EstimateSortKey = (typeof ESTIMATE_SORT_KEYS)[number];
export type EstimateSort = ListSort<EstimateSortKey>;

export const estimateSort = listSort<EstimateSortKey>({ keys: ESTIMATE_SORT_KEYS, ascendingFirst: ['number', 'name', 'validUntil'], defaultKey: 'date' });

import { listSort, type ListSort } from '../../lib/listSort';

/** The columns of the journal that can be sorted by (the address key `sort`). */
export const JOURNAL_SORT_KEYS = ['date', 'number', 'description', 'amount'] as const;
export type JournalSortKey = (typeof JOURNAL_SORT_KEYS)[number];
export type JournalSort = ListSort<JournalSortKey>;

export const journalSort = listSort<JournalSortKey>({ keys: JOURNAL_SORT_KEYS, ascendingFirst: ['description'], defaultKey: 'date' });

/** The inputs of `journal.list`; the default stays the order by date the command always had. */
export const journalSortParams = (sort: JournalSort) => (sort.key === 'date' && sort.dir === 'desc' ? { order: 'date' as const } : journalSort.params(sort));

import { listSort, type ListSort } from '../../lib/listSort';

/** The columns of the list of contacts that can be sorted by (the address key `sort`). */
export const CONTACT_SORT_KEYS = ['name', 'vatId', 'place'] as const;
export type ContactSortKey = (typeof CONTACT_SORT_KEYS)[number];
export type ContactSort = ListSort<ContactSortKey>;

export const contactSort = listSort<ContactSortKey>({ keys: CONTACT_SORT_KEYS, ascendingFirst: CONTACT_SORT_KEYS, defaultKey: 'name' });

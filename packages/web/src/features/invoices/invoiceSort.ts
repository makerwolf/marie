import { listSort, type ListSort } from '../../lib/listSort';

/** The columns of the list of invoices that can be sorted by (the address key `sort`); the tab "Archiv" has only some of them. */
export const INVOICE_SORT_KEYS = ['number', 'name', 'date', 'due', 'amount', 'open'] as const;
export type InvoiceSortKey = (typeof INVOICE_SORT_KEYS)[number];
export type InvoiceSort = ListSort<InvoiceSortKey>;

export const invoiceSort = listSort<InvoiceSortKey>({ keys: INVOICE_SORT_KEYS, ascendingFirst: ['number', 'name', 'due'], defaultKey: 'date' });

export type ArchiveSortKey = 'number' | 'name' | 'date' | 'amount';
export type ArchiveSort = ListSort<ArchiveSortKey>;

/** The sort as the archive takes it: a column it does not have (due, open) falls back to the default. */
export const archiveSortOf = (sort: InvoiceSort): ArchiveSort => (sort.key === 'due' || sort.key === 'open' ? { key: 'date', dir: 'desc' } : { key: sort.key, dir: sort.dir });

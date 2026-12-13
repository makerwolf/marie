import type { ListFilterOptions } from '../filters';

/** The journal is narrowed by the entry date and the amount (the debit total); an entry has no direction (ADR-0053). */
export const JOURNAL_FILTER_OPTIONS: ListFilterOptions = { amount: true };

/**
 * What a list is narrowed by (ADR-0053) and how it travels in the URL. One value type for every list; each list says in
 * `ListFilterOptions` which parts it knows. `parseListFilters` is for `validateSearch` (never throws, broken values fall away),
 * `listFiltersToSearch` is its inverse and leaves out whatever is the default, so a list at its default has a clean URL.
 *
 * URL keys: `period` (`this-month` `last-month` `this-quarter` `last-quarter` `this-year` `last-year` `all` `2026-03` `2026-Q1`
 * `custom`), `from` and `to` (days, with `custom`), `date` (`payment` | `supply`), `dir`, `min` and `max` (minor units, without
 * sign), `missing` (`date` | `amount`).
 */
import { PERIOD_ALL, PERIOD_PRESETS, isIsoDate, isValidYear, periodNarrows, periodsEqual, type Period, type PeriodPreset } from './period';

export type SecondDate = 'payment' | 'supply';
export type MissingKind = 'date' | 'amount';

export interface ListFilters {
  readonly period: Period;
  /** The second date the list is filtered and sorted by; absent is the list's own date. */
  readonly dateField?: SecondDate;
  /** One of the list's directions (`in`, `out`, `expense` …). */
  readonly direction?: string;
  /** Minor units, without sign, both ends inclusive. */
  readonly amountFrom?: number;
  readonly amountTo?: number;
  /** Only the records without the date or the amount (what a list dropped, shown on request). */
  readonly missing?: MissingKind;
}

/** What a list supports. Everything is off unless named. */
export interface ListFilterOptions {
  /** The period the list opens at: `all` unless named ("Privat" opens at this year). */
  readonly defaultPeriod?: Period;
  /** The second dates the list can filter by at all (which of them are offered for a period is the tax profile's say, see `useVatDateChoices`). */
  readonly dateFields?: readonly SecondDate[];
  /** The values of its directions, for example `['in', 'out']`. */
  readonly directions?: readonly string[];
  readonly amount?: boolean;
  readonly missing?: boolean;
}

export const defaultPeriodOf = (options: Pick<ListFilterOptions, 'defaultPeriod'>): Period => options.defaultPeriod ?? PERIOD_ALL;

/** The keys a list's filters use in the URL. */
export const LIST_FILTER_KEYS = ['period', 'from', 'to', 'date', 'dir', 'min', 'max', 'missing'] as const;
export type ListFilterSearch = {
  period?: string;
  from?: string;
  to?: string;
  date?: SecondDate;
  dir?: string;
  min?: number;
  max?: number;
  missing?: MissingKind;
};

const PRESET_KEYS: Record<PeriodPreset, string> = {
  thisMonth: 'this-month',
  lastMonth: 'last-month',
  thisQuarter: 'this-quarter',
  lastQuarter: 'last-quarter',
  thisYear: 'this-year',
  lastYear: 'last-year',
};

function periodKey(period: Period): string {
  switch (period.kind) {
    case 'all':
      return 'all';
    case 'preset':
      return PRESET_KEYS[period.preset];
    case 'month':
      return `${period.year}-${String(period.month).padStart(2, '0')}`;
    case 'quarter':
      return `${period.year}-Q${period.quarter}`;
    case 'custom':
      return 'custom';
  }
}

/** The period of one URL value (`from` and `to` apply to `custom` only); undefined when it is not a period. */
function periodOfKey(key: string, from: string | undefined, to: string | undefined): Period | undefined {
  if (key === 'all') return PERIOD_ALL;
  if (key === 'custom') {
    // A start after the end cannot mean anything: the end falls away.
    const end = from !== undefined && to !== undefined && to < from ? undefined : to;
    return { kind: 'custom', ...(from !== undefined && { from }), ...(end !== undefined && { to: end }) };
  }
  const preset = PERIOD_PRESETS.find((candidate) => PRESET_KEYS[candidate] === key);
  if (preset !== undefined) return { kind: 'preset', preset };
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/u.exec(key);
  if (month !== null && isValidYear(Number(month[1]))) return { kind: 'month', year: Number(month[1]), month: Number(month[2]) };
  const quarter = /^(\d{4})-Q([1-4])$/u.exec(key);
  if (quarter !== null && isValidYear(Number(quarter[1]))) return { kind: 'quarter', year: Number(quarter[1]), quarter: Number(quarter[2]) };
  return undefined;
}

/** Minor units as the URL parser may hand them over: a number, or digits as text (a router may or may not read `4000` as a number). */
function minorOf(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,12}$/u.test(value) ? Number(value) : Number.NaN;
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

export function parseListFilters(search: Record<string, unknown>, options: ListFilterOptions = {}): ListFilters {
  const dayOf = (value: unknown): string | undefined => (isIsoDate(value) ? value : undefined);
  const key = typeof search['period'] === 'string' ? search['period'] : undefined;
  const period = (key === undefined ? undefined : periodOfKey(key, dayOf(search['from']), dayOf(search['to']))) ?? defaultPeriodOf(options);
  const date = search['date'];
  const direction = search['dir'];
  const from = options.amount === true ? minorOf(search['min']) : undefined;
  let to = options.amount === true ? minorOf(search['max']) : undefined;
  if (from !== undefined && to !== undefined && to < from) to = undefined;
  const missing = search['missing'];
  return {
    period,
    ...((date === 'payment' || date === 'supply') && options.dateFields?.includes(date) === true && { dateField: date }),
    ...(typeof direction === 'string' && options.directions?.includes(direction) === true && { direction }),
    ...(from !== undefined && { amountFrom: from }),
    ...(to !== undefined && { amountTo: to }),
    ...((missing === 'date' || missing === 'amount') && options.missing === true && { missing }),
  };
}

/** The URL keys of filters; whatever equals the default is left out. `period=all` stays when the list's default is another period. */
export function listFiltersToSearch(filters: ListFilters, options: Pick<ListFilterOptions, 'defaultPeriod'> = {}): ListFilterSearch {
  const custom = filters.period.kind === 'custom' ? filters.period : undefined;
  return {
    ...(!periodsEqual(filters.period, defaultPeriodOf(options)) && { period: periodKey(filters.period) }),
    ...(custom?.from !== undefined && { from: custom.from }),
    ...(custom?.to !== undefined && { to: custom.to }),
    ...(filters.dateField !== undefined && { date: filters.dateField }),
    ...(filters.direction !== undefined && { dir: filters.direction }),
    ...(filters.amountFrom !== undefined && { min: filters.amountFrom }),
    ...(filters.amountTo !== undefined && { max: filters.amountTo }),
    ...(filters.missing !== undefined && { missing: filters.missing }),
  };
}

/** A search object without the filter keys: merge `listFiltersToSearch(next)` into it so a removed filter leaves the URL. */
export function withoutListFilterKeys<T extends Record<string, unknown>>(search: T): Omit<T, (typeof LIST_FILTER_KEYS)[number]> {
  const rest: Record<string, unknown> = { ...search };
  for (const key of LIST_FILTER_KEYS) delete rest[key];
  return rest as Omit<T, (typeof LIST_FILTER_KEYS)[number]>;
}

/** The filters of a list that has none set. */
export const emptyListFilters = (options: Pick<ListFilterOptions, 'defaultPeriod'> = {}): ListFilters => ({ period: defaultPeriodOf(options) });

/** Is the period a chip? It is when it differs from the list's default in what it shows ("Benutzerdefiniert" with nothing typed is "Alle"). */
export function periodIsSet(filters: ListFilters, options: Pick<ListFilterOptions, 'defaultPeriod'> = {}): boolean {
  const base = defaultPeriodOf(options);
  return !periodsEqual(filters.period, base) && (periodNarrows(filters.period) || periodNarrows(base));
}

/** Every filter that is set is a chip: the period (other than the default), direction, amount, missing. */
export function activeFilterCount(filters: ListFilters, options: Pick<ListFilterOptions, 'defaultPeriod'> = {}): number {
  return (
    Number(periodIsSet(filters, options)) +
    Number(filters.direction !== undefined) +
    Number(filters.amountFrom !== undefined || filters.amountTo !== undefined) +
    Number(filters.missing !== undefined)
  );
}

/** The second date that applies: the chosen one if the period offers it, else the list's own date (undefined). `offered` undefined means "not known yet": the choice stands. */
export function effectiveDateField(filters: ListFilters, offered: readonly SecondDate[] | undefined): SecondDate | undefined {
  if (filters.dateField === undefined) return undefined;
  return offered === undefined || offered.includes(filters.dateField) ? filters.dateField : undefined;
}

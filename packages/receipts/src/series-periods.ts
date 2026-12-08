/**
 * The periods of a receipt series (ADR-0044): pure date arithmetic, no clock and no storage.
 *
 * Period n is `firstPeriod` + n × `intervalMonths` months. It keeps the day of the month of `firstPeriod` and is clamped to the last day of
 * the month where that day does not exist (a series that starts on the 31st has the 28th or 29th in February, and the 31st again in March:
 * every period is computed from the first one, never from the one before). A period after `endDate` does not exist. Dates are ISO
 * `YYYY-MM-DD` strings in the calendar; no time zone is involved.
 */

export interface SeriesGrid {
  readonly firstPeriod: string;
  readonly intervalMonths: number;
  /** The last day a period may fall on, inclusive; null: no end. */
  readonly endDate: string | null;
}

function parts(date: string): { year: number; month: number; day: number } {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  return { year, month, day };
}

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Month index of a date on a line of whole months (year × 12 + month - 1). */
const monthIndex = (date: string): number => {
  const { year, month } = parts(date);
  return year * 12 + month - 1;
};

/** Period number `n` (0 is `firstPeriod`), without looking at the end date. */
export function periodAt(firstPeriod: string, intervalMonths: number, n: number): string {
  const { day } = parts(firstPeriod);
  const index = monthIndex(firstPeriod) + n * intervalMonths;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(Math.min(day, daysInMonth(year, month)), 2)}`;
}

/** The number of the period that `date` is, or undefined when `date` is not on the grid (or lies before the first period, or after the end). */
export function periodNumber(grid: SeriesGrid, date: string): number | undefined {
  if (date < grid.firstPeriod) return undefined;
  const months = monthIndex(date) - monthIndex(grid.firstPeriod);
  if (months % grid.intervalMonths !== 0) return undefined;
  const n = months / grid.intervalMonths;
  if (periodAt(grid.firstPeriod, grid.intervalMonths, n) !== date) return undefined;
  if (grid.endDate !== null && date > grid.endDate) return undefined;
  return n;
}

export const isOnGrid = (grid: SeriesGrid, date: string): boolean => periodNumber(grid, date) !== undefined;

/**
 * Every period from the first one up to and including `today`, oldest first (those after the end date do not exist). With `limit` at most that
 * many, the oldest ones.
 */
export function periodsUpTo(grid: SeriesGrid, today: string, limit = Number.POSITIVE_INFINITY): string[] {
  const result: string[] = [];
  for (let n = 0; result.length < limit; n += 1) {
    const period = periodAt(grid.firstPeriod, grid.intervalMonths, n);
    if (period > today || (grid.endDate !== null && period > grid.endDate)) break;
    result.push(period);
  }
  return result;
}

/** The first period after `today` (the next one that will come), or null when the series has ended before it. */
export function nextPeriodAfter(grid: SeriesGrid, today: string): string | null {
  const first = grid.firstPeriod;
  let n = 0;
  if (today >= first) {
    // start near the answer instead of at the first period
    n = Math.max(0, Math.floor((monthIndex(today) - monthIndex(first)) / grid.intervalMonths) - 1);
  }
  for (;; n += 1) {
    const period = periodAt(first, grid.intervalMonths, n);
    if (period > today) return grid.endDate !== null && period > grid.endDate ? null : period;
  }
}

export interface Dated {
  readonly validFrom: string;
}

/** The version a period is made from: the one with the latest `validFrom` on or before the period; undefined when there is none. */
export function versionFor<T extends Dated>(versions: readonly T[], period: string): T | undefined {
  let best: T | undefined;
  for (const version of versions) {
    if (version.validFrom <= period && (best === undefined || version.validFrom > best.validFrom)) best = version;
  }
  return best;
}

/** `date` plus a number of days (calendar days, UTC). */
export function addDays(date: string, days: number): string {
  const { year, month, day } = parts(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export type PeriodState = 'receipt' | 'open' | 'upcoming' | 'no_template';

export interface PeriodEntry<R> {
  readonly period: string;
  /**
   * `receipt`: the period has a receipt (any status; a rejected one keeps the period taken). `open`: due, with a template, and no receipt
   * yet. `upcoming`: the next period after today. `no_template`: no version of the template is valid on that period, so nothing is made.
   */
  readonly state: PeriodState;
  readonly receipt?: R;
}

/**
 * Every period of the grid from the first one up to today, and the next one after today. `taken` holds the receipt of each period that has one;
 * `versions` the valid-from dates of the template.
 */
export function seriesPeriodList<R>(grid: SeriesGrid, today: string, versions: readonly Dated[], taken: ReadonlyMap<string, R>): PeriodEntry<R>[] {
  const periods = periodsUpTo(grid, today);
  const next = nextPeriodAfter(grid, today);
  if (next !== null) periods.push(next);
  return periods.map((period): PeriodEntry<R> => {
    const receipt = taken.get(period);
    if (receipt !== undefined) return { period, state: 'receipt', receipt };
    if (versionFor(versions, period) === undefined) return { period, state: 'no_template' };
    return { period, state: period > today ? 'upcoming' : 'open' };
  });
}

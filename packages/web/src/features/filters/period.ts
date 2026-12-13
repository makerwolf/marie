/**
 * The period of a list (ADR-0053): a preset that stays relative ("this month" follows the calendar), a named month or quarter,
 * everything, or days the person chose with either end left open. Pure calendar arithmetic on ISO days, both ends inclusive;
 * the clock comes in as `today`, so nothing here reads it.
 */
import type { Translator } from '../../i18n';

/** `YYYY-MM-DD`, a real calendar day. */
export type IsoDate = string;
export type DayRange = { readonly from?: IsoDate; readonly to?: IsoDate };

export const PERIOD_PRESETS = ['thisMonth', 'lastMonth', 'thisQuarter', 'lastQuarter', 'thisYear', 'lastYear'] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export type Period =
  | { readonly kind: 'all' }
  | { readonly kind: 'preset'; readonly preset: PeriodPreset }
  | { readonly kind: 'month'; readonly year: number; readonly month: number }
  | { readonly kind: 'quarter'; readonly year: number; readonly quarter: number }
  | { readonly kind: 'custom'; readonly from?: IsoDate; readonly to?: IsoDate };

export const PERIOD_ALL: Period = { kind: 'all' };
export const PERIOD_THIS_YEAR: Period = { kind: 'preset', preset: 'thisYear' };

export const MIN_YEAR = 1900;
export const MAX_YEAR = 2199;

const pad = (value: number): string => String(value).padStart(2, '0');
const isoOf = (year: number, month: number, day: number): IsoDate => `${year}-${pad(month)}-${pad(day)}`;
const lastDayOf = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** A real calendar day in the writing `YYYY-MM-DD`, year 1900 to 2199 (the range the date field reads too). */
export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return year >= MIN_YEAR && year <= MAX_YEAR && month >= 1 && month <= 12 && day >= 1 && day <= lastDayOf(year, month);
}

export const isValidYear = (year: number): boolean => Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR;

function monthRange(year: number, month: number): Required<DayRange> {
  return { from: isoOf(year, month, 1), to: isoOf(year, month, lastDayOf(year, month)) };
}

function quarterRange(year: number, quarter: number): Required<DayRange> {
  const first = (quarter - 1) * 3 + 1;
  return { from: isoOf(year, first, 1), to: isoOf(year, first + 2, lastDayOf(year, first + 2)) };
}

/** The first of the month `delta` months from the one of `year`/`month`, as year and month. */
function shiftMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** The days a period covers on a given day, both ends inclusive; an open end is left out. `all` and an empty custom period are `{}`. */
export function periodRange(period: Period, today: IsoDate): DayRange {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const quarter = Math.ceil(month / 3);
  switch (period.kind) {
    case 'all':
      return {};
    case 'month':
      return monthRange(period.year, period.month);
    case 'quarter':
      return quarterRange(period.year, period.quarter);
    case 'custom':
      return { ...(period.from !== undefined && { from: period.from }), ...(period.to !== undefined && { to: period.to }) };
    case 'preset':
      switch (period.preset) {
        case 'thisMonth':
          return monthRange(year, month);
        case 'lastMonth': {
          const previous = shiftMonths(year, month, -1);
          return monthRange(previous.year, previous.month);
        }
        case 'thisQuarter':
          return quarterRange(year, quarter);
        case 'lastQuarter':
          return quarter === 1 ? quarterRange(year - 1, 4) : quarterRange(year, quarter - 1);
        case 'thisYear':
          return { from: isoOf(year, 1, 1), to: isoOf(year, 12, 31) };
        case 'lastYear':
          return { from: isoOf(year - 1, 1, 1), to: isoOf(year - 1, 12, 31) };
      }
  }
}

export function periodsEqual(a: Period, b: Period): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'all':
      return true;
    case 'preset':
      return a.preset === (b as typeof a).preset;
    case 'month':
      return a.year === (b as typeof a).year && a.month === (b as typeof a).month;
    case 'quarter':
      return a.year === (b as typeof a).year && a.quarter === (b as typeof a).quarter;
    case 'custom':
      return a.from === (b as typeof a).from && a.to === (b as typeof a).to;
  }
}

/** Does the period narrow the list at all? An empty custom period does not. */
export function periodNarrows(period: Period): boolean {
  return period.kind !== 'all' && !(period.kind === 'custom' && period.from === undefined && period.to === undefined);
}

/** The words of a period: "März 2026", "Q1 2026", "Dieses Jahr", "01.03.2026 bis 15.03.2026", "ab 01.03.2026", "bis 15.03.2026". */
export function periodLabel(period: Period, i18n: Pick<Translator, 't' | 'date' | 'month'>): string {
  const { t, date, month } = i18n;
  switch (period.kind) {
    case 'all':
      return t('filters.period.all');
    case 'preset':
      return t(`filters.period.${period.preset}`);
    case 'month':
      return month(isoOf(period.year, period.month, 1));
    case 'quarter':
      return t('filters.period.quarterName', { quarter: period.quarter, year: period.year });
    case 'custom':
      if (period.from !== undefined && period.to !== undefined) return t('filters.period.range', { from: date(period.from, 'short'), to: date(period.to, 'short') });
      if (period.from !== undefined) return t('filters.period.since', { from: date(period.from, 'short') });
      if (period.to !== undefined) return t('filters.period.until', { to: date(period.to, 'short') });
      return t('filters.period.all');
  }
}

/** The instants of a range of days, for lists that keep time of day (the access log, inquiries): the start of the from-day and the start of the day after the to-day, in the browser's time zone; the end is exclusive. */
export function instantRangeOf(range: DayRange): { from?: string; to?: string } {
  const start = (iso: IsoDate, plusDays: number): string => {
    const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
    return new Date(year, month - 1, day + plusDays).toISOString();
  };
  return { ...(range.from !== undefined && { from: start(range.from, 0) }), ...(range.to !== undefined && { to: start(range.to, 1) }) };
}

/**
 * Due date of the periodic VAT return (U 30). Nothing here was reviewed by a
 * tax advisor.
 *
 * - § 21 Abs 1 UStG: the return is due on the 15th day (Fälligkeitstag) of the
 *   second calendar month after the month it covers; § 21 Abs 2: for a
 *   taxpayer whose period is the quarter, the second month after the quarter.
 *   Both read at RIS on 2026-11-29.
 * - § 108 Abs 3 BAO: a deadline that ends on a Saturday, Sunday, public
 *   holiday, Good Friday or 24 December ends on the next day that is none of
 *   these. Read at RIS on 2026-11-29. (Whether § 108 BAO applies to the due
 *   date of § 21 UStG in every case was not checked.)
 * - Public holidays: § 7 Abs 2 Arbeitsruhegesetz (ARG), read at RIS on
 *   2026-11-29: 1 Jan, 6 Jan, Easter Monday, 1 May, Ascension, Whit Monday,
 *   Corpus Christi, 15 Aug, 26 Oct, 1 Nov, 8 Dec, 25 Dec, 26 Dec. The brief
 *   named the Feiertagsruhegesetz; the list was found in the ARG (the
 *   Feiertagsruhegesetz page was not found at RIS). Good Friday is not a
 *   public holiday there, but § 108 Abs 3 BAO names it.
 */
import type { IsoDate, ReturnPeriod, SourceRef } from '@marie/country-api';
import { ARG_URL, BAO_URL, USTG_URL, source } from './sources.js';

const dueDateSource: SourceRef = source(
  '§ 21 Abs 1 und 2 UStG (15th day of the second month after the month or quarter); § 108 Abs 3 BAO (Saturday, Sunday, public holiday, Good Friday, 24 December: next other day); § 7 Abs 2 ARG (public holidays)',
  `${USTG_URL('21')} ; ${BAO_URL('108')} ; ${ARG_URL('7')}`,
);

const utc = (year: number, month: number, day: number): Date => new Date(Date.UTC(year, month - 1, day));
const iso = (date: Date): IsoDate => date.toISOString().slice(0, 10);
const addDays = (date: Date, days: number): Date => new Date(date.getTime() + days * 86_400_000);

/** Easter Sunday of the Gregorian calendar (Meeus/Jones/Butcher). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}

/** The public holidays of a year (ARG § 7 Abs 2), as ISO dates. */
export function publicHolidays(year: number): ReadonlySet<IsoDate> {
  const easter = easterSunday(year);
  const fixed = ['01-01', '01-06', '05-01', '08-15', '10-26', '11-01', '12-08', '12-25', '12-26'].map((md) => `${year}-${md}`);
  const movable = [1, 39, 50, 60].map((offset) => iso(addDays(easter, offset)));
  return new Set([...fixed, ...movable]);
}

/** A day on which a deadline cannot end (§ 108 Abs 3 BAO). */
export function isNonBusinessDay(date: Date): boolean {
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return true;
  const year = date.getUTCFullYear();
  const text = iso(date);
  if (text === `${year}-12-24`) return true;
  if (text === iso(addDays(easterSunday(year), -2))) return true;
  return publicHolidays(year).has(text);
}

/** The deadline moved to the next day that is none of the days of § 108 Abs 3 BAO. */
export function nextBusinessDay(day: IsoDate): IsoDate {
  let date = utc(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)));
  while (isNonBusinessDay(date)) date = addDays(date, 1);
  return iso(date);
}

export function dueDateOf(period: ReturnPeriod): { readonly date: IsoDate; readonly source: SourceRef } {
  const valid =
    period.kind === 'month'
      ? Number.isInteger(period.month) && period.month >= 1 && period.month <= 12
      : Number.isInteger(period.quarter) && period.quarter >= 1 && period.quarter <= 4;
  if (!valid || !Number.isInteger(period.year)) throw new RangeError('Invalid return period.');
  const lastMonth = period.kind === 'month' ? period.month : period.quarter * 3;
  const total = period.year * 12 + (lastMonth - 1) + 2;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const plain = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-15`;
  return { date: nextBusinessDay(plain), source: dueDateSource };
}

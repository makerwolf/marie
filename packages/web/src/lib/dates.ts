/** Calendar days between ISO dates, for showing "due in N days" next to a due date. Calendar arithmetic only, in UTC (no time zones, no business rules). */

const DAY_MS = 86_400_000;
const toUtc = (iso: string): number => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));

export function daysBetweenIso(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

/** The same day some months on or back; a day the month does not have becomes its last one (31 March, one month back: 28 February). */
export function addMonthsIso(iso: string, months: number): string {
  const [year, month] = [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + months];
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(Number(iso.slice(8, 10)), last))).toISOString().slice(0, 10);
}

/** Days since Monday: 0 for a Monday, 6 for a Sunday. */
export function weekdayFromMonday(iso: string): number {
  return (new Date(toUtc(iso)).getUTCDay() + 6) % 7;
}

export function addDaysIso(iso: string, days: number): string {
  return new Date(toUtc(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Dates as people type them in Austria. This is reading a text, not calendar arithmetic: it decides which day was meant and
 * whether that day exists.
 *
 *   15.3.2026   15.03.26   15.3.   15.3   1503   150326   15032026   2026-03-15
 *
 * A date without a year means the current year; a two-digit year is 20yy (a business document is not from the last century).
 * Dots, slashes, hyphens and spaces separate the parts; a run of digits is split as ddmm, ddmmyy or ddmmyyyy.
 */

export type DateParse =
  | { readonly ok: true; readonly iso: string }
  | { readonly ok: false; readonly code: 'empty' | 'invalid' | 'impossible' };

const pad = (value: number): string => String(value).padStart(2, '0');

function build(day: number, month: number, year: number): DateParse {
  if (month < 1 || month > 12 || day < 1 || year < 1900 || year > 2199) return { ok: false, code: 'impossible' };
  // Day 31 in a 30-day month, 29 February in a common year: the Date object rolls these over, so compare.
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return { ok: false, code: 'impossible' };
  return { ok: true, iso: `${year}-${pad(month)}-${pad(day)}` };
}

export function parseDateText(text: string, today: Date = new Date()): DateParse {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, code: 'empty' };
  const currentYear = today.getFullYear();

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(trimmed);
  if (iso !== null) return build(Number(iso[3]), Number(iso[2]), Number(iso[1]));

  const yearOf = (part: string): number => (part.length <= 2 ? 2000 + Number(part) : Number(part));

  // A bare run of digits: ddmm, ddmmyy, ddmmyyyy.
  if (/^\d+$/u.test(trimmed)) {
    if (trimmed.length === 4) return build(Number(trimmed.slice(0, 2)), Number(trimmed.slice(2, 4)), currentYear);
    if (trimmed.length === 6) return build(Number(trimmed.slice(0, 2)), Number(trimmed.slice(2, 4)), yearOf(trimmed.slice(4)));
    if (trimmed.length === 8) return build(Number(trimmed.slice(0, 2)), Number(trimmed.slice(2, 4)), Number(trimmed.slice(4)));
    return { ok: false, code: 'invalid' };
  }

  // "15.3." ends with a separator: the empty last part is dropped.
  const cleaned = trimmed.split(/[.\-/\s]+/u).filter((part) => part !== '');
  if (cleaned.length < 2 || cleaned.length > 3 || cleaned.some((part) => !/^\d{1,4}$/u.test(part))) return { ok: false, code: 'invalid' };
  const [day, month, year] = cleaned as [string, string, string | undefined];
  if (year !== undefined && year.length === 3) return { ok: false, code: 'invalid' };
  return build(Number(day), Number(month), year === undefined ? currentYear : yearOf(year));
}

/** `2026-03-15` to `15.03.2026`, the way a normalised field shows it; anything else is returned as it is. */
export function isoToInput(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(iso);
  return match === null ? iso : `${match[3]}.${match[2]}.${match[1]}`;
}

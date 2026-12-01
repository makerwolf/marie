/**
 * Numbers, amounts and dates for the two locales of the app. Everything goes through `Intl`.
 *
 * Amounts: the server sends integer minor units (cents). They are formatted from an exact decimal string, never through
 * a floating-point division. de-AT: `1.234,56 €` (separators of the `de` data: the CLDR data of `de-AT` itself groups
 * four-digit numbers with a space and puts the symbol in front, which breaks the alignment of a column of amounts).
 * en: `€1,234.56`.
 */

export type Locale = 'de-AT' | 'en';
export const LOCALES: readonly Locale[] = ['de-AT', 'en'];

/** Locale tag passed to `Intl` for numbers: see the note above. */
const numberTag: Record<Locale, string> = { 'de-AT': 'de', en: 'en-GB' };
const dateTag: Record<Locale, string> = { 'de-AT': 'de-AT', en: 'en-GB' };

const NBSP = ' ';

const digitCache = new Map<string, number>();
export function fractionDigits(currency: string): number {
  let digits = digitCache.get(currency);
  if (digits === undefined) {
    try {
      digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      digits = 2;
    }
    digitCache.set(currency, digits);
  }
  return digits;
}

const symbolCache = new Map<string, string>();
function currencySymbol(currency: string, locale: Locale): string {
  const cacheKey = `${locale}:${currency}`;
  let symbol = symbolCache.get(cacheKey);
  if (symbol === undefined) {
    try {
      symbol =
        new Intl.NumberFormat(numberTag[locale], { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
          .formatToParts(0)
          .find((part) => part.type === 'currency')?.value ?? currency;
    } catch {
      symbol = currency;
    }
    symbolCache.set(cacheKey, symbol);
  }
  return symbol;
}

/** `1234567` minor units with 2 digits -> `"12345.67"`, exact for every safe integer (and for bigint strings). */
export function minorToDecimalString(minor: number, digits: number): string {
  const negative = minor < 0;
  const digitsOnly = BigInt(Math.abs(Math.trunc(minor))).toString().padStart(digits + 1, '0');
  const whole = digitsOnly.slice(0, digitsOnly.length - digits);
  const fraction = digitsOnly.slice(digitsOnly.length - digits);
  return `${negative ? '-' : ''}${whole}${digits > 0 ? `.${fraction}` : ''}`;
}

/** The number only, with the separators and the decimals of the currency: `1.234,56`. No symbol: for tables that name the currency elsewhere. */
export function formatAmount(minor: number, currency: string, locale: Locale): string {
  const digits = fractionDigits(currency);
  return new Intl.NumberFormat(numberTag[locale], { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: 'always' }).format(
    minorToDecimalString(minor, digits) as `${number}`,
  );
}

/** An amount with its currency: `1.234,56 €` (de-AT), `€1,234.56` (en), `-1.234,56 €`, `-€1,234.56`. */
export function formatMoney(minor: number, currency: string, locale: Locale): string {
  const symbol = currencySymbol(currency, locale);
  const negative = minor < 0;
  const body = formatAmount(Math.abs(minor), currency, locale);
  if (locale === 'de-AT') return `${negative ? '-' : ''}${body}${NBSP}${symbol}`;
  return `${negative ? '-' : ''}${symbol.length > 1 ? `${symbol}${NBSP}` : symbol}${body}`;
}

export function formatNumber(value: number, locale: Locale, options: Intl.NumberFormatOptions = {}): string {
  return new Intl.NumberFormat(numberTag[locale], options).format(value);
}

/** Basis points as a percentage: `2000` -> `20 %` (de-AT) / `20%` (en); `550` -> `5,5 %`. */
export function formatBasisPoints(bp: number, locale: Locale): string {
  const percent = new Intl.NumberFormat(numberTag[locale], { style: 'percent', maximumFractionDigits: 2 }).format(bp / 10_000);
  return percent;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** A calendar date (`2026-11-26`, no time, no zone): formatted as the same day everywhere. */
export function formatDate(isoDate: string, locale: Locale, style: 'short' | 'medium' | 'long' | 'full' = 'medium'): string {
  const match = ISO_DATE.exec(isoDate);
  if (match === null) return isoDate;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const options: Intl.DateTimeFormatOptions =
    style === 'short' ? { year: 'numeric', month: '2-digit', day: '2-digit' } : { dateStyle: style };
  return new Intl.DateTimeFormat(dateTag[locale], { ...options, timeZone: 'UTC' }).format(date);
}

/** The month of a calendar date as a name with the year: `Juli 2026`, `July 2026`. */
export function formatMonth(isoDate: string, locale: Locale): string {
  const match = ISO_DATE.exec(isoDate);
  if (match === null) return isoDate;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return new Intl.DateTimeFormat(dateTag[locale], { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
}

/** A moment (ISO 8601 with zone), shown in the viewer's time zone. */
export function formatDateTime(isoInstant: string, locale: Locale): string {
  const date = new Date(isoInstant);
  if (Number.isNaN(date.getTime())) return isoInstant;
  return new Intl.DateTimeFormat(dateTag[locale], { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

/** Today as an ISO calendar date in the viewer's time zone (the start date suggested for a tax profile). */
export function todayIso(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

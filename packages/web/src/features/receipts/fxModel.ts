import { fractionDigits } from '../../i18n/format';

/**
 * Exchange-rate figures for DISPLAY and for reading what a person types (ADR-0026). The server decides every booked figure;
 * nothing here is posted. A rate is "units of the foreign currency for 1 unit of the base currency", as a decimal string.
 */

export type RateParse = { readonly ok: true; readonly rate: string } | { readonly ok: false; readonly code: 'empty' | 'invalid' | 'zero' };

/** `1,0850`, `1.085`, `0,00667` to the string the server takes (`.` as separator, at most 8 decimals, above 0). */
export function parseRateText(text: string): RateParse {
  const trimmed = text.replace(/\s/gu, '');
  if (trimmed === '') return { ok: false, code: 'empty' };
  const normalized = trimmed.replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,8})?$/u.test(normalized)) return { ok: false, code: 'invalid' };
  if (!/[1-9]/u.test(normalized)) return { ok: false, code: 'zero' };
  return { ok: true, rate: normalized };
}

/**
 * The rate that turns `foreignMinor` into `baseMinor`: units of the foreign currency for 1 unit of the base currency, 8 decimals,
 * rounded half up (the same figure the server's `deriveRate` gives). Null for amounts that are not positive whole numbers.
 */
export function derivedRate(foreignMinor: number, foreignCurrency: string, baseMinor: number, baseCurrency: string): string | null {
  if (!Number.isSafeInteger(foreignMinor) || !Number.isSafeInteger(baseMinor) || foreignMinor <= 0 || baseMinor <= 0) return null;
  let numerator = BigInt(foreignMinor) * 10n ** 8n;
  let denominator = BigInt(baseMinor);
  const shift = fractionDigits(baseCurrency) - fractionDigits(foreignCurrency);
  if (shift >= 0) numerator *= 10n ** BigInt(shift);
  else denominator *= 10n ** BigInt(-shift);
  const rounded = (2n * numerator + denominator) / (2n * denominator);
  const text = rounded.toString().padStart(9, '0');
  return `${text.slice(0, -8)}.${text.slice(-8)}`;
}

/**
 * What `foreignMinor` (minor units of `foreignCurrency`, a magnitude or signed) comes to in the base currency at `rate` (units of the
 * foreign currency for 1 unit of the base currency, a decimal string with up to 8 decimals): exact BigInt arithmetic, half away from
 * zero, minor-unit digits of both currencies. For display only (the server converts what is booked). Null for a rate that is none or
 * a result that is not a safe integer.
 */
export function convertToBase(foreignMinor: number, foreignCurrency: string, rate: string, baseCurrency: string): number | null {
  if (!Number.isSafeInteger(foreignMinor) || !/^\d{1,12}(\.\d{1,8})?$/u.test(rate)) return null;
  const [whole = '', fraction = ''] = rate.split('.');
  const scaled = BigInt(whole + fraction.padEnd(8, '0'));
  if (scaled === 0n) return null;
  const negative = foreignMinor < 0;
  const magnitude = BigInt(negative ? -foreignMinor : foreignMinor);
  const numerator = magnitude * 10n ** BigInt(fractionDigits(baseCurrency) + 8);
  const denominator = scaled * 10n ** BigInt(fractionDigits(foreignCurrency));
  const rounded = (2n * numerator + denominator) / (2n * denominator);
  const result = Number(negative ? -rounded : rounded);
  return Number.isSafeInteger(result) ? result : null;
}

/**
 * Number patterns: literal characters plus `{YYYY}`, `{YY}` and exactly one `{seq:N}` (the counter, zero-padded to N
 * digits, 1 to 9). The country module says which characters and lengths a printed number may have
 * (`invoiceRules.numbering()`); the counter and its gapless assignment are the database's (migration 0011).
 */
import type { NumberingConstraints } from '@marie/country-api';

export type SequenceReset = 'never' | 'yearly';

const TOKEN = /\{(YYYY|YY|seq:[1-9])\}/g;

export interface ParsedPattern {
  readonly width: number;
  readonly usesYear: boolean;
}

/** Throws `RangeError` with the reason when the pattern is unusable. */
export function parsePattern(pattern: string, reset: SequenceReset, constraints: NumberingConstraints): ParsedPattern {
  const tokens = [...pattern.matchAll(TOKEN)].map((match) => match[1] as string);
  const withoutTokens = pattern.replace(TOKEN, '');
  if (/[{}]/.test(withoutTokens)) throw new RangeError('A pattern may only contain {YYYY}, {YY} and {seq:N} between braces.');
  const counters = tokens.filter((token) => token.startsWith('seq:'));
  if (counters.length !== 1) throw new RangeError('A pattern needs exactly one counter such as {seq:4}.');
  const usesYear = tokens.some((token) => token === 'YYYY' || token === 'YY');
  if (reset === 'yearly' && !usesYear) throw new RangeError('A pattern that restarts every year must contain {YYYY} or {YY}, or numbers would repeat.');
  const width = Number((counters[0] as string).slice(4));
  // The longest number the pattern can print: a counter that fills its width.
  const longest = formatNumber(pattern, 10 ** width - 1, 9999);
  if (longest.length > constraints.maxLength) throw new RangeError(`A number would be longer than ${constraints.maxLength} characters.`);
  if (!constraints.allowedCharacters.test(longest)) throw new RangeError('The pattern prints characters a number may not contain.');
  return { width, usesYear };
}

export function formatNumber(pattern: string, value: number, year: number): string {
  return pattern.replace(TOKEN, (_whole, token: string) => {
    if (token === 'YYYY') return String(year).padStart(4, '0');
    if (token === 'YY') return String(year % 100).padStart(2, '0');
    return String(value).padStart(Number(token.slice(4)), '0');
  });
}

export const yearOf = (isoDate: string): number => Number(isoDate.slice(0, 4));

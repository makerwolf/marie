/**
 * Where a value occurs in a line of text: character spans for dates, amounts
 * and strings. Shared by the grounding evidence (confidence.ts) and the role
 * check (roles.ts).
 */
import { parseAmount, parseDate } from './parse.js';

export interface Span {
  readonly start: number;
  readonly end: number;
}

export const DATE_PATTERNS: readonly RegExp[] = [
  /(?<!\d)\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)/g,
  /(?<!\d)\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{2,4}(?!\d)/g,
  /(?<!\d)\d{1,2}\.?[\s-]*[A-Za-zÄÖÜäöü]{3,9}\.?,?[\s-]*\d{2,4}(?!\d)/g,
  /[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}(?!\d)/g,
];

/**
 * Every date in the text as span and ISO date. The patterns are tried in the order of `DATE_PATTERNS`
 * (year first, then day first, then month names); a later pattern never claims text an earlier one
 * took ("2026-02-01 - 2026-02-28" is two ISO dates, not "02-01 - 2026").
 */
export function dateSpans(text: string): (Span & { readonly iso: string })[] {
  const accepted: (Span & { iso: string })[] = [];
  for (const pattern of DATE_PATTERNS) {
    for (const m of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
      const iso = parseDate(m[0]);
      const span = { start: m.index, end: m.index + m[0].length };
      if (iso !== null && !accepted.some((a) => span.start < a.end && a.start < span.end)) accepted.push({ ...span, iso });
    }
  }
  return accepted.sort((a, b) => a.start - b.start);
}

/** A number with optional thousands marks (dot, comma, apostrophe, spaces) and up to two decimals. */
export const AMOUNT_PATTERN = /\d+(?:[.,' \u00a0\u202f]\d{3})*(?:[.,]\d{1,2})?/g;

/**
 * Number tokens that are amounts: not part of a date or identifier (touching a letter, a slash
 * or a hyphen-joined digit group), not a percentage. `value` is the absolute amount in minor units.
 */
export function amountSpans(text: string): (Span & { readonly value: number })[] {
  const out: (Span & { value: number })[] = [];
  const dates = dateSpans(text);
  for (const m of text.matchAll(new RegExp(AMOUNT_PATTERN.source, 'g'))) {
    const start = m.index;
    const end = start + m[0].length;
    const before = text[start - 1] ?? '';
    const after = text[end] ?? '';
    if (dates.some((d) => start < d.end && d.start < end)) continue;
    if (/[A-Za-zÄÖÜäöüß/#]/.test(before) || /[A-Za-zÄÖÜäöüß/]/.test(after)) continue;
    if (/^\s*%/.test(text.slice(end))) continue;
    if (before === '-' && /[\p{L}\p{N}]/u.test(text[start - 2] ?? '')) continue;
    if (/^-\d/.test(text.slice(end))) continue;
    const full = parseAmount(m[0]);
    if (full !== null) out.push({ start, end, value: Math.abs(full) });
    // a number glued to the previous one by a space may be two numbers: also offer the first part
    const first = m[0].split(/[ \u00a0\u202f]/)[0];
    if (first !== undefined && first !== m[0]) {
      const alone = parseAmount(first);
      if (alone !== null) out.push({ start, end: start + first.length, value: Math.abs(alone) });
    }
  }
  return out;
}

/**
 * The distinct amounts of money on a document: numbers with two decimals, above zero, whatever their sign. The one count of "the only amount on
 * the document" for the model path (confidence.ts) and the rules (text-rules/amounts.ts).
 */
export function moneyAmounts(texts: Iterable<string>): Set<number> {
  const money = new Set<number>();
  for (const text of texts) {
    for (const s of amountSpans(text)) if (s.value > 0 && /[.,]\d{2}$/.test(text.slice(s.start, s.end))) money.add(s.value);
  }
  return money;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BOUNDARY_BEFORE = '(?<![\\p{L}\\p{N}])';
const BOUNDARY_AFTER = '(?![\\p{L}\\p{N}])';

/** Case-insensitive occurrences of a string; runs of white space in the value match any white space. */
export function textSpans(text: string, value: string): Span[] {
  const body = value.trim().split(/\s+/).filter((w) => w !== '').map(escape).join('\\s+');
  if (body === '') return [];
  return [...text.matchAll(new RegExp(BOUNDARY_BEFORE + body + BOUNDARY_AFTER, 'giu'))].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/** Like textSpans, but spaces, dots and hyphens may be inserted between any two characters (IBAN groups, "ATU 1234 5678"). */
export function identifierSpans(text: string, value: string): Span[] {
  const chars = [...value.replace(/[\s.-]/g, '')].map(escape);
  if (chars.length === 0) return [];
  return [...text.matchAll(new RegExp(BOUNDARY_BEFORE + chars.join('[\\s.-]*') + BOUNDARY_AFTER, 'giu'))].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

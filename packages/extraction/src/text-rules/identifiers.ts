/**
 * VAT id, IBAN and currency. An identifier is taken only when it is valid in form (the IBAN: its check
 * digits), is not one of the organization's own, does not stand under a label of the recipient, and is
 * the only one left. Two different ones are none.
 */
import { ibanChecksumValid, KNOWN_CURRENCIES, normaliseCurrency, normaliseIban, normaliseVatId, vatIdShapeValid } from '../ollama-vision/parse.js';
import { amountSpans } from '../ollama-vision/spans.js';
import type { TextContext } from './context.js';
import { columnOf, underSeller } from './seller.js';
import { onlyOne, RULE_CONFIDENCE, scored, type Fields } from './util.js';

/** What the organization knows about itself, so that its own identifiers are never taken for the supplier's. */
export interface OwnIdentity {
  readonly vatIds: readonly string[];
  readonly ibans: readonly string[];
  readonly names: readonly string[];
}

export const NO_IDENTITY: OwnIdentity = { vatIds: [], ibans: [], names: [] };

/** The form of the number after the country prefix, per member state of the EU (and Northern Ireland, Great Britain, and the one-stop shop). */
const VAT_BODY: Readonly<Record<string, RegExp>> = {
  AT: /^U\d{8}$/, BE: /^[01]?\d{9}$/, BG: /^\d{9,10}$/, CY: /^\d{8}[A-Z]$/, CZ: /^\d{8,10}$/, DE: /^\d{9}$/, DK: /^\d{8}$/, EE: /^\d{9}$/,
  EL: /^\d{9}$/, ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/, FI: /^\d{8}$/, FR: /^[A-Z0-9]{2}\d{9}$/, GB: /^(?:\d{9}|\d{12}|GD\d{3}|HA\d{3})$/, HR: /^\d{11}$/, HU: /^\d{8}$/,
  IE: /^(?:\d[A-Z0-9+*]\d{5}[A-Z]{1,2}|\d{7}[A-Z]{1,2})$/, IT: /^\d{11}$/, LT: /^(?:\d{9}|\d{12})$/, LU: /^\d{8}$/, LV: /^\d{11}$/, MT: /^\d{8}$/,
  NL: /^\d{9}B\d{2}$/, PL: /^\d{10}$/, PT: /^\d{9}$/, RO: /^\d{2,10}$/, SE: /^\d{12}$/, SI: /^\d{8}$/, SK: /^\d{10}$/,
  XI: /^(?:\d{9}|\d{12})$/, EU: /^\d{9}$/,
};
const VAT_START = new RegExp(`(?<![A-Za-z0-9])(${Object.keys(VAT_BODY).join('|')})(?=[ .-]?[A-Z0-9])`, 'g');
/** How much text after the prefix can belong to one id (with spaces and dots between groups). */
const VAT_WINDOW = 20;
/** The characters of an id after its prefix, and of the separators between its groups. */
const VAT_SOLID = /^[ .-]?([A-Z0-9+*]+)/;

interface Found {
  readonly value: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

/**
 * The length of the id after `prefix`, in characters of `tail`; 0 for none. An id that is whole at the first
 * boundary, without a separator inside, is taken as it stands ("IE1234567T A Company": the "A" belongs to the
 * company, not to the id). Only when that is no id, separators between groups are allowed, and the shortest id
 * that ends at a boundary wins ("DE 123 456 789", "NL 123456789 B01", "ATU 1234 5678").
 */
function idLength(prefix: string, tail: string): number {
  const body = VAT_BODY[prefix] as RegExp;
  const solid = VAT_SOLID.exec(tail);
  if (solid !== null && body.test(solid[1] as string)) return solid[0].length;
  for (let end = 1; end <= tail.length; end++) {
    const raw = tail.slice(0, end);
    if (!/^[A-Z0-9 .+*-]+$/.test(raw) || !/[A-Z0-9]$/.test(raw) || /[A-Za-z0-9]/.test(tail[end] ?? ' ')) continue;
    if (body.test(raw.replace(/[ .-]/g, ''))) return end;
  }
  return 0;
}

/** Every VAT id in a line. */
function vatIdsIn(text: string, line: number): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(VAT_START)) {
    const prefix = m[1] as string;
    const from = m.index + 2;
    const length = idLength(prefix, text.slice(from, from + VAT_WINDOW));
    if (length === 0) continue;
    const raw = text.slice(from, from + length);
    // the old Irish form has a "+" or "*" as its second character; the normal form of an id keeps neither, so it would be shortened
    if (/[+*]/.test(raw)) continue;
    const id = normaliseVatId(prefix + raw.replace(/[ .-]/g, ''));
    if (id !== null && vatIdShapeValid(id)) out.push({ value: id, line, start: m.index, end: from + length });
  }
  return out;
}

/** The VAT ids that a text carries, normalised (for tools that look for the organization's own id in a set of documents). */
export function vatIdsInText(text: string): string[] {
  return text.split('\n').flatMap((line, index) => vatIdsIn(line, index).map((found) => found.value));
}

/** The length of an IBAN per country (the countries of SEPA); an IBAN of another length is no IBAN. */
const IBAN_LENGTH: Readonly<Record<string, number>> = {
  AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22,
  IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24,
};
const IBAN_START = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?= ?[A-Z0-9])/g;

function ibansIn(text: string, line: number): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(IBAN_START)) {
    const length = IBAN_LENGTH[m[0].slice(0, 2)];
    if (length === undefined) continue;
    const window = text.slice(m.index, m.index + length + Math.ceil(length / 4));
    for (let end = window.length; end > 0; end--) {
      const raw = window.slice(0, end);
      if (!/[A-Z0-9]$/.test(raw) || /[A-Z0-9]/.test(window[end] ?? ' ')) continue;
      const compact = raw.replace(/ /g, '');
      if (compact.length !== length || !/^[A-Z0-9]+$/.test(compact)) continue;
      if (ibanChecksumValid(compact)) out.push({ value: compact, line, start: m.index, end: m.index + end });
      break;
    }
  }
  return out;
}

interface Place extends Found {
  readonly labelled: boolean;
  readonly underSeller: boolean;
  readonly x0: number;
  readonly x1: number;
}

/** Where a block of the supplier stands: the column of its name. Ties between several ids are broken by it. */
export interface NameAnchor {
  readonly line: number;
  readonly x0: number;
  readonly x1: number;
}

/** The place of every identifier of a kind that is not own and not the recipient's. */
function placesOf(ctx: TextContext, find: (text: string, line: number) => Found[], isOwn: (value: string) => boolean, label: 'vatId' | 'iban'): Place[] {
  const out: Place[] = [];
  ctx.lines.forEach((line, index) => {
    for (const found of find(line.text, index)) {
      if (isOwn(found.value)) continue;
      const labels = ctx.governing(index, found);
      if (labels.includes('recipient')) continue;
      // "RO 12" or "RO-2026" is a word and a number far more often than a Romanian id: a short one needs its label
      if (label === 'vatId' && /^RO\d{2,5}$/.test(found.value) && !labels.includes('vatId')) continue;
      const { x0, x1 } = columnOf(ctx, index, found.start, found.end);
      out.push({ ...found, labelled: labels.includes(label), underSeller: underSeller(ctx, index, found.start, found.end), x0, x1 });
    }
  });
  return out;
}

/**
 * The one identifier the document means, with whether it stands beside its label. Several different ones are
 * broken by, in this order: the one under a seller label; the ones with the label of the field; the one in the
 * column block of the supplier's name. Else none.
 */
function chosen(places: readonly Place[], anchor: NameAnchor | undefined): { value: string; labelled: boolean } | undefined {
  let pool = places;
  const values = (list: readonly Place[]): Set<string> => new Set(list.map((p) => p.value));
  if (values(pool).size > 1) {
    const sellers = pool.filter((p) => p.underSeller);
    if (sellers.length > 0) pool = sellers;
    else if (pool.some((p) => p.labelled)) pool = pool.filter((p) => p.labelled);
  }
  if (values(pool).size > 1 && anchor !== undefined) {
    const near = pool.filter((p) => Math.abs(p.line - anchor.line) <= BLOCK_LINES && Math.min(p.x1, anchor.x1) - Math.max(p.x0, anchor.x0) > 0);
    if (near.length > 0) pool = near;
  }
  const value = onlyOne(values(pool));
  if (value === undefined) return undefined;
  return { value, labelled: places.some((p) => p.value === value && p.labelled) };
}

/** Lines apart that a block of the supplier may be. */
const BLOCK_LINES = 8;

/**
 * An own id is recognised however it was written: spaces, dots and case do not matter, "GR" is "EL", and an id
 * written without its country prefix ("U12345678") is the same as one with it.
 */
function ownVatMatcher(ids: readonly string[]): (value: string) => boolean {
  const keys = new Set<string>();
  for (const id of ids) {
    const normal = normaliseVatId(id)?.replace(/^GR(?=\d)/, 'EL');
    if (normal === undefined) continue;
    keys.add(normal);
    if (/^[A-Z]{2}/.test(normal) && normal.length - 2 >= 8) keys.add(normal.slice(2));
  }
  return (value) => keys.has(value) || (value.length - 2 >= 8 && keys.has(value.slice(2)));
}

export function readIdentifiers(ctx: TextContext, own: OwnIdentity, anchor: NameAnchor | undefined, fields: Fields): void {
  const vat = chosen(placesOf(ctx, vatIdsIn, ownVatMatcher(own.vatIds), 'vatId'), anchor);
  if (vat !== undefined) fields.supplierVatId = scored(vat.value, vat.labelled ? RULE_CONFIDENCE.identifierLabelled : RULE_CONFIDENCE.identifierBare);

  const ownIban = new Set(own.ibans.map((iban) => normaliseIban(iban)).filter((iban): iban is string => iban !== null));
  const iban = chosen(placesOf(ctx, ibansIn, (value) => ownIban.has(value), 'iban').map((p) => ({ ...p, underSeller: false })), undefined);
  if (iban !== undefined) fields.iban = scored(iban.value, iban.labelled ? RULE_CONFIDENCE.identifierLabelled : RULE_CONFIDENCE.identifierBare);
}

/** Dollar signs with a country: "CA$ 10", "AU$", "NZ$", "HK$", "S$" are no US dollars. */
const DOLLARS: Readonly<Record<string, string>> = { 'CA$': 'CAD', 'AU$': 'AUD', 'NZ$': 'NZD', 'HK$': 'HKD', 'S$': 'SGD', 'US$': 'USD' };
/** Every ISO code the reader knows, the symbols, and the signs of the other dollars; the longest first. */
const CURRENCY = `(?:(?<![\\p{L}$])(?:CA\\$|AU\\$|NZ\\$|HK\\$|US\\$|S\\$)|€|£|(?<![\\p{L}$])\\$|(?<![\\p{L}])(?:${[...KNOWN_CURRENCIES].join('|')})(?![\\p{L}])|(?<![\\p{L}])(?:SFr\\.|Euro)(?![\\p{L}]))`;
const CURRENCY_TOKEN = new RegExp(CURRENCY, 'gu');
/** The currency signs right before or behind an amount, at most one space apart (two spaces are another column). */
const CURRENCY_BEFORE = new RegExp(`(?:${CURRENCY}\\s?)+$`, 'u');
const CURRENCY_BEHIND = new RegExp(`^(?:\\s?${CURRENCY})+`, 'u');

const codesIn = (text: string): (string | null)[] => [...text.matchAll(CURRENCY_TOKEN)].map((m) => DOLLARS[m[0]] ?? normaliseCurrency(m[0]));

/** The currencies that stand at the total itself, wherever the document prints it. */
function codesAtTotal(ctx: TextContext, gross: number): (string | null)[] {
  return ctx.lines.flatMap(({ text }) =>
    amountSpans(text)
      .filter((span) => span.value === gross)
      .flatMap((span) => [...codesIn(CURRENCY_BEFORE.exec(text.slice(0, span.start))?.[0] ?? ''), ...codesIn(CURRENCY_BEHIND.exec(text.slice(span.end))?.[0] ?? '')]),
  );
}

/**
 * The one currency the document prints, as an ISO code. A document with several (a Euro invoice that also lists amounts in
 * CZK or PLN) has the one that stands at its total, when only one does; else none.
 */
export function readCurrency(ctx: TextContext, gross: number | undefined, fields: Fields): void {
  const one = (codes: readonly (string | null)[]): string | undefined => (codes.some((code) => code === null) ? undefined : onlyOne(codes as string[]));
  const code = one(codesIn(ctx.text)) ?? (gross === undefined ? undefined : one(codesAtTotal(ctx, gross)));
  if (code !== undefined) fields.currency = scored(code, RULE_CONFIDENCE.currency);
}

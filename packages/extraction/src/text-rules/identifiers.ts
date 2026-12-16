/**
 * VAT id, IBAN and currency. An identifier is taken only when it is valid in form (the IBAN: its check
 * digits), is not one of the organization's own, does not stand under a label of the recipient, and is
 * the only one left. Two different ones are none.
 */
import { ibanChecksumValid, normaliseCurrency, normaliseIban, normaliseVatId, vatIdShapeValid } from '../ollama-vision/parse.js';
import type { TextContext } from './context.js';
import { onlyOne, RULE_CONFIDENCE, scored, type Fields } from './util.js';

/** What the organization knows about itself, so that its own identifiers are never taken for the supplier's. */
export interface OwnIdentity {
  readonly vatIds: readonly string[];
  readonly ibans: readonly string[];
  readonly names: readonly string[];
}

export const NO_IDENTITY: OwnIdentity = { vatIds: [], ibans: [], names: [] };

/** The form of the number after the country prefix, per member state of the EU (and Northern Ireland, and the one-stop shop). */
const VAT_BODY: Readonly<Record<string, RegExp>> = {
  AT: /^U\d{8}$/, BE: /^[01]?\d{9}$/, BG: /^\d{9,10}$/, CY: /^\d{8}[A-Z]$/, CZ: /^\d{8,10}$/, DE: /^\d{9}$/, DK: /^\d{8}$/, EE: /^\d{9}$/,
  EL: /^\d{9}$/, ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/, FI: /^\d{8}$/, FR: /^[A-Z0-9]{2}\d{9}$/, HR: /^\d{11}$/, HU: /^\d{8}$/,
  IE: /^(?:\d[A-Z0-9+*]\d{5}[A-Z]{1,2}|\d{7}[A-Z]{1,2})$/, IT: /^\d{11}$/, LT: /^(?:\d{9}|\d{12})$/, LU: /^\d{8}$/, LV: /^\d{11}$/, MT: /^\d{8}$/,
  NL: /^\d{9}B\d{2}$/, PL: /^\d{10}$/, PT: /^\d{9}$/, RO: /^\d{2,10}$/, SE: /^\d{12}$/, SI: /^\d{8}$/, SK: /^\d{10}$/,
  XI: /^(?:\d{9}|\d{12})$/, EU: /^\d{9}$/,
};
const VAT_START = new RegExp(`(?<![A-Za-z0-9])(${Object.keys(VAT_BODY).join('|')})(?=[ .-]?[A-Z0-9])`, 'g');
/** How much text after the prefix can belong to one id (with spaces and dots between groups). */
const VAT_WINDOW = 20;

interface Found {
  readonly value: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

/** Every VAT id in a line: the longest run after a prefix that is a whole id and ends at a boundary. */
function vatIdsIn(text: string, line: number): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(VAT_START)) {
    const prefix = m[1] as string;
    const body = VAT_BODY[prefix] as RegExp;
    const from = m.index + 2;
    const window = text.slice(from, from + VAT_WINDOW);
    for (let end = window.length; end > 0; end--) {
      const raw = window.slice(0, end);
      if (!/[A-Z0-9]$/.test(raw) || /[A-Z0-9]/.test(window[end] ?? ' ')) continue;
      const compact = raw.replace(/[ .-]/g, '');
      if (!body.test(compact)) continue;
      const id = normaliseVatId(prefix + compact);
      if (id !== null && vatIdShapeValid(id)) out.push({ value: id, line, start: m.index, end: from + end });
      break;
    }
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

/**
 * The only identifier of a kind that the document carries, with the label that stands beside it.
 * `labelled` is true when one of its places has the label of the field itself.
 */
function onlyIdentifier(ctx: TextContext, find: (text: string, line: number) => Found[], own: ReadonlySet<string>, label: 'vatId' | 'iban'): { value: string; labelled: boolean } | undefined {
  const labelled = new Map<string, boolean>();
  ctx.lines.forEach((line, index) => {
    for (const found of find(line.text, index)) {
      if (own.has(found.value)) continue;
      const labels = ctx.governing(index, found);
      if (labels.includes('recipient')) continue;
      labelled.set(found.value, (labelled.get(found.value) ?? false) || labels.includes(label));
    }
  });
  const value = onlyOne(labelled.keys());
  return value === undefined ? undefined : { value, labelled: labelled.get(value) === true };
}

export function readIdentifiers(ctx: TextContext, own: OwnIdentity, fields: Fields): void {
  const ownVat = new Set(own.vatIds.map((id) => normaliseVatId(id)).filter((id): id is string => id !== null));
  const vat = onlyIdentifier(ctx, vatIdsIn, ownVat, 'vatId');
  if (vat !== undefined) fields.supplierVatId = scored(vat.value, vat.labelled ? RULE_CONFIDENCE.identifierLabelled : RULE_CONFIDENCE.identifierBare);

  const ownIban = new Set(own.ibans.map((iban) => normaliseIban(iban)).filter((iban): iban is string => iban !== null));
  const iban = onlyIdentifier(ctx, ibansIn, ownIban, 'iban');
  if (iban !== undefined) fields.iban = scored(iban.value, iban.labelled ? RULE_CONFIDENCE.identifierLabelled : RULE_CONFIDENCE.identifierBare);
}

const CURRENCY_TOKEN = /€|US\$|£|\$|\b(?:EUR|USD|GBP|CHF)\b|\bEuro\b/g;

/** The one currency the document prints, as an ISO code. */
export function readCurrency(ctx: TextContext, fields: Fields): void {
  const codes = [...ctx.text.matchAll(CURRENCY_TOKEN)].map((m) => normaliseCurrency(m[0]));
  if (codes.some((code) => code === null)) return;
  const code = onlyOne(codes as string[]);
  if (code !== undefined) fields.currency = scored(code, RULE_CONFIDENCE.currency);
}

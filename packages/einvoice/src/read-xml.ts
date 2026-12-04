/**
 * Shared parts of the e-invoice readers: safe XML parsing, namespace-based
 * recognition of the root, tree access, and exact decimal reading.
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { ReadAddress, ReadInvoice, ReadProblem, ReadVatBreakdown } from './read-types.js';

export type XNode = Record<string, unknown>;

/** Decodes XML bytes: a byte order mark or an encoding declaration of ISO-8859-1 / windows-1252 is honoured. */
export const MAX_EINVOICE_XML_BYTES = 5 * 1024 * 1024;

export function decodeXml(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_EINVOICE_XML_BYTES) {
    throw new Error(`XML payload exceeds ${MAX_EINVOICE_XML_BYTES} byte limit`);
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]?.toLowerCase();
  const legacy = declared === 'iso-8859-1' || declared === 'windows-1252' || declared === 'latin1';
  return new TextDecoder(legacy ? 'windows-1252' : 'utf-8').decode(bytes);
}

export interface RootInfo {
  /** The local name of the root element. */
  readonly local: string;
  /** The namespace the root element is in, or null. */
  readonly namespace: string | null;
}

/**
 * The root element's local name and namespace, found without building a tree:
 * the first start tag after declarations, comments and processing instructions.
 */
export function rootInfo(xml: string): RootInfo | null {
  let rest = xml.replace(/^﻿/, '');
  for (let guard = 0; guard < 64; guard++) {
    rest = rest.trimStart();
    if (rest.startsWith('<?')) {
      const end = rest.indexOf('?>');
      if (end < 0) return null;
      rest = rest.slice(end + 2);
    } else if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->');
      if (end < 0) return null;
      rest = rest.slice(end + 3);
    } else break;
  }
  const match = /^<(?:([A-Za-z_][\w.-]*):)?([A-Za-z_][\w.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(rest);
  if (match === null) return null;
  const prefix = match[1];
  const attributes = match[3] ?? '';
  const declaration = prefix === undefined ? /(?:^|\s)xmlns\s*=\s*(?:"([^"]*)"|'([^']*)')/ : new RegExp(`(?:^|\\s)xmlns:${prefix.replace(/[.-]/g, '\\$&')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const ns = declaration.exec(attributes);
  return { local: match[2] ?? '', namespace: ns === null ? null : (ns[1] ?? ns[2] ?? null) };
}

/** A document type declaration or entity definition: refused, as in the bank statement reader. */
export function hasDoctype(xml: string): boolean {
  return /<!DOCTYPE|<!ENTITY/i.test(xml);
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  // Values stay strings: an amount, an IBAN or a number must never turn into a JS number.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  ignoreDeclaration: true,
  ignorePiTags: true,
  maxNestedTags: 60,
});

/** The parsed tree with namespace prefixes removed, or null when the text is not well-formed enough to parse. */
export function parseXml(xml: string): XNode | null {
  if (Buffer.byteLength(xml, 'utf8') > MAX_EINVOICE_XML_BYTES) return null;
  try {
    if (XMLValidator.validate(xml) !== true) return null;
    const tree: unknown = parser.parse(xml);
    return obj(tree) ?? null;
  } catch {
    return null;
  }
}

export function obj(value: unknown): XNode | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as XNode) : undefined;
}

/** The value as a list: absent gives an empty list, one element a list of one. */
export function arr(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Every element reached by the path; lists on the way are flattened. */
export function all(node: unknown, ...path: string[]): unknown[] {
  let current: unknown[] = arr(node);
  for (const key of path) {
    const next: unknown[] = [];
    for (const item of current) {
      const o = obj(item);
      if (o !== undefined) next.push(...arr(o[key]));
    }
    current = next;
  }
  return current;
}

/** The first element reached by the path. */
export function first(node: unknown, ...path: string[]): unknown {
  return all(node, ...path)[0];
}

/** The text of an element (also when it has attributes), trimmed; null when absent or empty. */
export function textOf(value: unknown): string | null {
  const raw = typeof value === 'string' ? value : obj(value)?.['#text'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

export function str(node: unknown, ...path: string[]): string | null {
  return textOf(first(node, ...path));
}

/** All non-empty texts reached by the path. */
export function strs(node: unknown, ...path: string[]): string[] {
  return all(node, ...path).flatMap((value) => {
    const text = textOf(value);
    return text === null ? [] : [text];
  });
}

/** An attribute of an element (prefix of the attribute name already removed by the parser). */
export function attr(value: unknown, name: string): string | null {
  const raw = obj(value)?.[`@_${name}`];
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

export function nullIfEmpty(value: string | null | undefined): string | null {
  return value === undefined || value === null || value.trim() === '' ? null : value.trim();
}

// ---- exact decimals ----

const MAX = BigInt(Number.MAX_SAFE_INTEGER);

type Scaled = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly reason: 'invalid' | 'precision' };

/** A decimal string as an integer scaled by 10^scale, by string arithmetic. More non-zero places than `scale` is a precision problem. */
export function scaleDecimal(raw: string, scale: number): Scaled {
  const match = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(raw.trim());
  if (match === null) return { ok: false, reason: 'invalid' };
  const whole = match[2] ?? '';
  const fractionRaw = (match[3] ?? '').replace(/0+$/, '');
  if (whole === '' && fractionRaw === '' && !/\d/.test(raw)) return { ok: false, reason: 'invalid' };
  if (fractionRaw.length > scale) return { ok: false, reason: 'precision' };
  const digits = `${whole === '' ? '0' : whole}${fractionRaw.padEnd(scale, '0')}`;
  const big = BigInt(digits);
  if (big > MAX) return { ok: false, reason: 'invalid' };
  const value = Number(big);
  return { ok: true, value: match[1] === '-' && value !== 0 ? -value : value };
}

/** A decimal string without sign plus, leading zeros and trailing fraction zeros: `+01.500` becomes `1.5`. Null when it is no decimal. */
export function normalizeDecimal(raw: string): string | null {
  const match = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(raw.trim());
  if (match === null || !/\d/.test(raw)) return null;
  const whole = (match[2] ?? '').replace(/^0+(?=\d)/, '') || '0';
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  const body = fraction === '' ? whole : `${whole}.${fraction}`;
  return match[1] === '-' && body !== '0' ? `-${body}` : body;
}

/** Collects problems (without repeating one) and reads values with them. */
export class Collector {
  readonly problems: ReadProblem[] = [];

  add(code: string, message: string): void {
    if (!this.problems.some((p) => p.code === code && p.message === message)) this.problems.push({ code, message });
  }

  /** Minor units (two decimals). */
  money(raw: string | null, label: string): number | null {
    if (raw === null) return null;
    const result = scaleDecimal(raw, 2);
    if (result.ok) return result.value;
    this.add(result.reason === 'precision' ? 'amount_precision' : 'amount_invalid', `${label}: "${shorten(raw)}" ${result.reason === 'precision' ? 'has more than two decimal places and is not rounded' : 'is not an amount'}.`);
    return null;
  }

  /** A percentage as basis points. */
  rate(raw: string | null, label: string): number | null {
    if (raw === null) return null;
    const result = scaleDecimal(raw, 2);
    if (result.ok) return result.value;
    this.add('rate_invalid', `${label}: "${shorten(raw)}" is not a rate with at most two decimal places.`);
    return null;
  }

  decimal(raw: string | null, label: string): string | null {
    if (raw === null) return null;
    const normalized = normalizeDecimal(raw);
    if (normalized === null) this.add('decimal_invalid', `${label}: "${shorten(raw)}" is not a number.`);
    return normalized;
  }

  /** `YYYY-MM-DD` from an ISO date (a time or zone after it is dropped) or from `YYYYMMDD`. */
  date(raw: string | null, label: string): string | null {
    if (raw === null) return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:Z|[+-]\d{2}:?\d{2}|T.*)?$/.exec(raw) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
    if (match !== null) {
      const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
      const check = new Date(Date.UTC(year, month - 1, day));
      if (check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day) return `${match[1]}-${match[2]}-${match[3]}`;
    }
    this.add('date_invalid', `${label}: "${shorten(raw)}" is not a date.`);
    return null;
  }
}

function shorten(value: string): string {
  return value.length > 40 ? `${value.slice(0, 40)}...` : value;
}

export function address(parts: { line1: string | null; line2: string | null; postCode: string | null; city: string | null; countryCode: string | null }): ReadAddress | null {
  return Object.values(parts).every((v) => v === null) ? null : parts;
}

/**
 * The reader's own checks, only what it needs to trust its result: the
 * breakdown against the totals (allowing a tolerance of one minor unit per
 * breakdown row for per-row rounding), and net plus tax against gross
 * (EN 16931-1 BR-CO-15: BT-112 = BT-109 + BT-110 is an exact sum of
 * already-rounded totals with zero tolerance; BT-114 payable rounding only
 * affects BT-115 per BR-CO-16).
 */
export function checkTotals(invoice: Pick<ReadInvoice, 'totals' | 'vatBreakdown'>, problems: Collector, options: { readonly grossCheck: boolean }): void {
  const { totals, vatBreakdown } = invoice;
  const tolerance = Math.max(1, vatBreakdown.length);
  const complete = vatBreakdown.length > 0 && vatBreakdown.every((row: ReadVatBreakdown) => row.basis !== null && row.tax !== null);
  if (complete) {
    const basis = vatBreakdown.reduce((sum, row) => sum + (row.basis ?? 0), 0);
    const tax = vatBreakdown.reduce((sum, row) => sum + (row.tax ?? 0), 0);
    if (totals.net !== null && Math.abs(basis - totals.net) > tolerance) {
      problems.add('breakdown_differs_from_totals', `The VAT breakdown has a basis of ${basis} minor units, the document states a net total of ${totals.net}.`);
    }
    if (totals.tax !== null && Math.abs(tax - totals.tax) > tolerance) {
      problems.add('breakdown_differs_from_totals', `The VAT breakdown has a tax of ${tax} minor units, the document states a tax total of ${totals.tax}.`);
    }
  }
  if (options.grossCheck && totals.net !== null && totals.tax !== null && totals.gross !== null && totals.net + totals.tax !== totals.gross) {
    problems.add('gross_differs', `Net ${totals.net} plus tax ${totals.tax} is not the gross total ${totals.gross} (minor units).`);
  }
}

/** What one syntax reader returns: the invoice without the container facts and the problems, which the caller adds. */
export type Draft = Omit<ReadInvoice, 'container' | 'attachmentName' | 'problems'>;

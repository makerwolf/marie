/**
 * Writer for the FinanzOnline data-stream XML of the U 30 ("ab 07/2026").
 * Hand-written, no XML library. The output is pure ASCII (every other
 * character becomes a numeric character reference) and declares ISO-8859-1,
 * the encoding in the BMF XSD and sample XML; ASCII is valid in UTF-8 too.
 */
import { type Kz, XSD_ORDER, lineOf } from './lines.js';
import { checkU30 } from './checks.js';
import { type Cents, UvaError, type U30Return, assertSupportedPeriod, periodRange } from './u30.js';

export function escapeXml(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (ch === '"') out += '&quot;';
    else if (ch === "'") out += '&apos;';
    else if (code === 9 || code === 10 || code === 13 || (code >= 0x20 && code < 0x7f)) out += ch;
    else if (code < 0x20) throw new UvaError(`Control character U+${code.toString(16)} cannot be written to XML.`);
    else out += `&#x${code.toString(16).toUpperCase()};`;
  }
  return out;
}

/** Cents to the XSD format: plain decimal, `.` separator, exactly two decimals, `-` for negatives, no grouping. */
export function formatAmount(cents: Cents): string {
  if (!Number.isSafeInteger(cents)) throw new UvaError(`Not an integer number of cents: ${cents}`);
  const abs = Math.abs(cents);
  const text = `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  return cents < 0 ? `-${text}` : text;
}

export interface WriteOptions {
  /** Creation time as written in the header (date `YYYY-MM-DD`, time `HH:MM:SS`). */
  readonly createdAt: { readonly date: string; readonly time: string };
  /** `PAKET_NR`: 1 to 999999999. Default 1. */
  readonly packageNumber?: number;
  /** `SATZNR`: positive integer. Default 1. */
  readonly recordNumber?: number;
  /** `IDENTIFIKATIONSBEGRIFF`: tax number of the submitter. Default: the taxpayer's own (own-account filing). */
  readonly submitterTaxNumber?: string;
}

export class UvaValidationError extends UvaError {
  override readonly name = 'UvaValidationError';
}

/** Lines that are written even when zero. */
const ALWAYS = new Set<Kz>(['000']);

function amountElement(kz: Kz, ret: U30Return, indent: string): string | undefined {
  const value = ret.lines[kz];
  if (value === undefined) return undefined;
  if (value === 0 && !ALWAYS.has(kz)) return undefined;
  return `${indent}<KZ${kz} type="kz">${formatAmount(value)}</KZ${kz}>`;
}

function block(name: string, children: readonly (string | undefined)[], indent: string): string | undefined {
  const present = children.filter((c): c is string => c !== undefined);
  if (present.length === 0) return undefined;
  return [`${indent}<${name}>`, ...present, `${indent}</${name}>`].join('\n');
}

export function writeU30(ret: U30Return, options: WriteOptions): string {
  assertSupportedPeriod(ret.period);
  for (const kz of Object.keys(ret.lines)) lineOf(kz);
  const problems = checkU30(ret);
  if (problems.length > 0) {
    throw new UvaValidationError(`U 30 return fails ${problems.length} check(s):\n${problems.map((p) => `- ${p.rule}: ${p.message}`).join('\n')}`);
  }
  const { packageNumber = 1, recordNumber = 1 } = options;
  if (!Number.isInteger(packageNumber) || packageNumber < 1 || packageNumber > 999_999_999) throw new UvaError('packageNumber out of range.');
  if (!Number.isInteger(recordNumber) || recordNumber < 1) throw new UvaError('recordNumber out of range.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.createdAt.date) || !/^\d{2}:\d{2}:\d{2}$/.test(options.createdAt.time)) {
    throw new UvaError('createdAt must be { date: YYYY-MM-DD, time: HH:MM:SS }.');
  }
  const submitter = options.submitterTaxNumber ?? ret.taxNumber;
  if (!/^\d{9}$/.test(submitter)) throw new UvaError('submitterTaxNumber must be nine digits.');

  const { from, to } = periodRange(ret.period);
  const a = (kz: Kz, indent: string) => amountElement(kz, ret, indent);
  const sub = (group: keyof typeof XSD_ORDER, indent: string): (string | undefined)[] =>
    (XSD_ORDER[group] as readonly string[]).map((key) => {
      if (key === 'VST') return ret.exemptSection === undefined ? undefined : `${indent}<VST>${escapeXml(ret.exemptSection)}</VST>`;
      if (key === 'ARE') return ret.applySurplusToDebts === true ? `${indent}<ARE>J</ARE>` : undefined;
      if (key === 'REPO') return ret.invoiceCopiesByPost === true ? `${indent}<REPO>J</REPO>` : undefined;
      return a(key as Kz, indent);
    });

  const t3 = '\t\t\t';
  const t4 = '\t\t\t\t';
  const supplies = block(
    'LIEFERUNGEN_LEISTUNGEN_EIGENVERBRAUCH',
    [
      a('000', t3),
      a('001', t3),
      a('021', t3),
      block('STEUERFREI', sub('STEUERFREI', t4), t3),
      block('VERSTEUERT', sub('VERSTEUERT', t4), t3),
    ],
    '\t\t',
  );
  const acquisitions = block(
    'INNERGEMEINSCHAFTLICHE_ERWERBE',
    [a('070', t3), a('071', t3), block('VERSTEUERT_IGE', sub('VERSTEUERT_IGE', t4), t3)],
    '\t\t',
  );
  const inputTax = block('VORSTEUER', sub('VORSTEUER', t3), '\t\t');

  const customer = ret.customerInfo === undefined ? [] : [`\t\t\t<KUNDENINFO>${escapeXml(ret.customerInfo)}</KUNDENINFO>`];
  const parts = [
    '<?xml version="1.0" encoding="iso-8859-1"?>',
    '<ERKLAERUNGS_UEBERMITTLUNG>',
    '\t<INFO_DATEN>',
    '\t\t<ART_IDENTIFIKATIONSBEGRIFF>FASTNR</ART_IDENTIFIKATIONSBEGRIFF>',
    `\t\t<IDENTIFIKATIONSBEGRIFF>${submitter}</IDENTIFIKATIONSBEGRIFF>`,
    `\t\t<PAKET_NR>${packageNumber}</PAKET_NR>`,
    `\t\t<DATUM_ERSTELLUNG type="datum">${options.createdAt.date}</DATUM_ERSTELLUNG>`,
    `\t\t<UHRZEIT_ERSTELLUNG type="uhrzeit">${options.createdAt.time}</UHRZEIT_ERSTELLUNG>`,
    '\t\t<ANZAHL_ERKLAERUNGEN>1</ANZAHL_ERKLAERUNGEN>',
    '\t</INFO_DATEN>',
    '\t<ERKLAERUNG art="U30">',
    `\t\t<SATZNR>${recordNumber}</SATZNR>`,
    '\t\t<ALLGEMEINE_DATEN>',
    '\t\t\t<ANBRINGEN>U30</ANBRINGEN>',
    `\t\t\t<ZRVON type="jahrmonat">${from}</ZRVON>`,
    `\t\t\t<ZRBIS type="jahrmonat">${to}</ZRBIS>`,
    `\t\t\t<FASTNR>${ret.taxNumber}</FASTNR>`,
    ...customer,
    '\t\t</ALLGEMEINE_DATEN>',
    supplies,
    acquisitions,
    inputTax,
    '\t</ERKLAERUNG>',
    '</ERKLAERUNGS_UEBERMITTLUNG>',
    '',
  ];
  return parts.filter((p): p is string => p !== undefined).join('\n');
}

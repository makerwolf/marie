/**
 * Recognising the Austrian tax office (Finanzamt) in a bank transaction and reading the settlement instruction (Verrechnungsweisung,
 * § 214 Abs 4 BAO) a payment may carry in its remittance.
 *
 * Codes: from the ministry's "Verzeichnis der Abgabenarten" (11/2025), linked on
 * https://www.bmf.gv.at/themen/steuern/fristen-verfahren/steuerzahlungen.html (read 2026-12-05): U Umsatzsteuer (period MM/JJJJ),
 * E Einkommensteuer (calendar year, prepayment), SZA/SZB/SZC Säumniszuschlag (year), ST Stundungszinsen (year), ZI Anspruchszinsen (year).
 *
 * NOT VERIFIED: no official layout of the remittance was found. Real remittances look like `<digits>/<digits>+<digits><CODE>` (one or
 * several in one text, sometimes without the first part, sometimes empty); what the digits mean is not known. So the parser reads the
 * code reliably (letters right after the digits of a segment) and a period only when it is written with separators in an unambiguous
 * pattern next to it (MM/JJJJ, Q1/JJJJ, JJJJ, or the form "E 01-12/JJJJ" seen in the literature). Everything else leaves the period
 * null. The text is third-party data: it is only matched, never interpreted. Not reviewed by a tax advisor.
 */
import type { IsoDate, TaxOfficeBasis, TaxOfficePeriod, TaxOfficeRecognition, TaxOfficeSegment, TaxOfficeSegmentKind } from '@marie/country-api';
import { bmfTables, hasTaxOfficeIbanForm } from './tax-office-ibans.js';

const NAME = /finanzamt/i;

export function recogniseTaxOffice(counterparty: { readonly name: string | null; readonly iban: string | null }, on: IsoDate): TaxOfficeRecognition {
  if (counterparty.name !== null && NAME.test(counterparty.name)) return { recognised: true, basis: 'name' };
  if (counterparty.iban !== null) {
    const iban = counterparty.iban.replace(/\s+/g, '').toUpperCase();
    const tables = bmfTables(on);
    let basis: TaxOfficeBasis | null = null;
    if (tables.current.has(iban)) basis = 'iban';
    else if (tables.other.has(iban)) basis = 'iban_other_period';
    else if (hasTaxOfficeIbanForm(iban)) basis = 'iban_form';
    if (basis !== null) return { recognised: true, basis };
  }
  return { recognised: false, basis: null };
}

const KINDS: Readonly<Record<string, TaxOfficeSegmentKind>> = { U: 'vat', E: 'income_tax', ZI: 'income_tax_charges', ST: 'charges', SZA: 'charges', SZB: 'charges', SZC: 'charges' };
const kindOf = (code: string): TaxOfficeSegmentKind => KINDS[code] ?? 'other';

/** `<digits>[/<digits>]+<digits><CODE>`: the code is the letters right after the digits, not followed by another letter. */
const SEGMENT = /(\d+(?:\/\d+)?)\+(\d+) ?([A-Za-z]{1,3})(?![A-Za-z])/g;
/** A known code first, then its period (`E 01-12/2000`); counts only with a period pattern, so a plain letter is never a code. */
const CODE_FIRST = /(?<![A-Za-z0-9])(U|E|ZI|ST|SZA|SZB|SZC) +(?=\S)/gi;

const YEAR = '(?:19|20)\\d{2}';
const MONTH = '(?:0[1-9]|1[0-2])';

/** Every unambiguous period pattern in a piece of text, each once; what a pattern matched is blanked so a shorter pattern cannot read it again. */
function periodsIn(text: string): TaxOfficePeriod[] {
  const found: TaxOfficePeriod[] = [];
  const seen = new Set<string>();
  let rest = text;
  const take = (pattern: RegExp, make: (match: string[]) => TaxOfficePeriod | null): void => {
    rest = rest.replace(pattern, (...args: unknown[]) => {
      const whole = String(args[0]);
      const groups = args.slice(0, -2) as string[];
      const period = make(groups);
      if (period !== null && !seen.has(JSON.stringify(period))) {
        seen.add(JSON.stringify(period));
        found.push(period);
      }
      return ' '.repeat(whole.length);
    });
  };
  // a range of months in one year: 01-12/2026 is the year, 01-03/2026 a quarter; any other range is not read
  take(new RegExp(`(?<![\\d/.-])(${MONTH}) ?- ?(${MONTH}) ?/ ?(${YEAR})(?!\\d)`, 'g'), (m) => {
    const from = Number(m[1]);
    const to = Number(m[2]);
    const year = Number(m[3]);
    if (from === 1 && to === 12) return { kind: 'year', year };
    if (to - from === 2 && (from - 1) % 3 === 0) return { kind: 'quarter', year, quarter: (from - 1) / 3 + 1 };
    return null;
  });
  take(new RegExp(`(?<![A-Za-z0-9])Q ?([1-4]) ?[/.-]? ?(${YEAR})(?!\\d)`, 'gi'), (m) => ({ kind: 'quarter', year: Number(m[2]), quarter: Number(m[1]) }));
  take(new RegExp(`(?<![A-Za-z0-9])([1-4])\\.? ?(?:Q|Quartal) ?[/.-]? ?(${YEAR})(?!\\d)`, 'gi'), (m) => ({ kind: 'quarter', year: Number(m[2]), quarter: Number(m[1]) }));
  // MM/JJJJ needs a two-digit month: "3/2026" could be a month or a quarter and is not read
  take(new RegExp(`(?<![\\d/.-])(${MONTH}) ?[/.-] ?(${YEAR})(?!\\d)`, 'g'), (m) => ({ kind: 'month', year: Number(m[2]), month: Number(m[1]) }));
  // a bare year, but not part of a date or a longer number
  take(new RegExp(`(?<![\\d/.-])(${YEAR})(?![\\d]|[/.-]\\d)`, 'g'), (m) => ({ kind: 'year', year: Number(m[1]) }));
  return found;
}

/** The period fits the kind of tax: VAT may be a month, a quarter or a year; the others are years. Two different readings count as none. */
function periodFor(kind: TaxOfficeSegmentKind, text: string): TaxOfficePeriod | null {
  const found = periodsIn(text).filter((period) => kind === 'vat' || period.kind === 'year');
  return found.length === 1 ? (found[0] ?? null) : null;
}

function segmentsOf(text: string): TaxOfficeSegment[] {
  const hits = [...text.matchAll(SEGMENT)].map((match) => ({ code: (match[3] as string).toUpperCase(), start: match.index, end: match.index + match[0].length }));
  const result: TaxOfficeSegment[] = hits.map((hit, index) => {
    const kind = kindOf(hit.code);
    // what follows the code up to the next segment
    return { code: hit.code, kind, period: periodFor(kind, text.slice(hit.end, hits[index + 1]?.start ?? text.length)) };
  });
  for (const match of text.matchAll(CODE_FIRST)) {
    if (hits.some((hit) => match.index >= hit.start && match.index < hit.end)) continue;
    const code = (match[1] as string).toUpperCase();
    const kind = kindOf(code);
    // only what follows the code at once: digits and separators (a word ends it)
    const lead = /^[0-9Qq./ -]*/.exec(text.slice(match.index + match[0].length))?.[0] ?? '';
    const period = periodFor(kind, lead);
    if (period !== null) result.push({ code, kind, period });
  }
  return result;
}

/** The settlement instructions of all texts, each (code, period) once. */
export function parseTaxOfficeRemittance(texts: readonly string[]): readonly TaxOfficeSegment[] {
  const result: TaxOfficeSegment[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const segment of segmentsOf(text)) {
      const key = `${segment.code}|${JSON.stringify(segment.period)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(segment);
    }
  }
  return result;
}

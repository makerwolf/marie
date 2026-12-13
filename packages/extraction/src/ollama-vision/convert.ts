/**
 * Intermediate (what the model printed) to typed values. No confidence here;
 * a field that cannot be parsed is left out (no statement) and noted in `issues`.
 * `issues` name fields, never values, so they are safe to keep.
 */
import type { DocumentKind, ServicePeriod, TaxLine } from '../schema.js';
import type { Intermediate } from './spec.js';
import { SUBJECT_MAX } from '../schema.js';
import { ibanChecksumValid, normaliseCurrency, normaliseIban, normaliseVatId, parseAmount, parseDate, parseRateBp, vatIdShapeValid } from './parse.js';

/** `undefined`: not stated (unparseable); `null`: the document does not have it. */
export interface ConvertedValues {
  supplierName?: string | null;
  supplierVatId?: string | null;
  supplierAddress?: string | null;
  documentNumber?: string | null;
  issueDate?: string | null;
  serviceDate?: ServicePeriod | null;
  dueDate?: string | null;
  currency?: string | null;
  net?: number | null;
  tax?: number | null;
  gross?: number | null;
  taxBreakdown?: TaxLine[] | null;
  iban?: string | null;
  paymentReference?: string | null;
  /** What was bought, for the whole document; null when it does not say. */
  subject?: string | null;
  documentKind: DocumentKind;
}

export interface Converted {
  readonly values: ConvertedValues;
  readonly issues: string[];
  /** Null when there is no IBAN / VAT ID. */
  readonly ibanChecksumValid: boolean | null;
  readonly vatShapeValid: boolean | null;
  /** A credit note printed without minus signs: MARIE's convention (negative amounts) was applied. */
  readonly signInferred: boolean;
}

const clean = (s: string): string | null => {
  const t = s.normalize('NFKC').replace(/\s+/g, ' ').trim();
  return t === '' || /^(?:null|n\/a|none|-+|—)$/i.test(t) ? null : t;
};

/** A subject as the document says it: whitespace folded, cut to the allowed length at a word where one is near; null when empty. */
export function subjectOf(input: string | undefined): string | null {
  const t = clean(input ?? '');
  if (t === null) return null;
  if (t.length <= SUBJECT_MAX) return t;
  const cut = t.slice(0, SUBJECT_MAX);
  const space = cut.lastIndexOf(' ');
  return (space >= SUBJECT_MAX - 20 ? cut.slice(0, space) : cut).trim();
}

export function convert(raw: Intermediate): Converted {
  const issues: string[] = [];
  const values: ConvertedValues = { documentKind: raw.documentKind };
  let ibanOk: boolean | null = null;
  let vatOk: boolean | null = null;

  const text = (field: 'supplierName' | 'supplierAddress' | 'documentNumber' | 'paymentReference', input: string): void => {
    values[field] = clean(input);
  };
  text('supplierName', raw.supplierName);
  text('supplierAddress', raw.supplierAddress);
  text('documentNumber', raw.documentNumber);
  text('paymentReference', raw.paymentReference);

  const vat = clean(raw.supplierVatId);
  if (vat === null) values.supplierVatId = null;
  else {
    const id = normaliseVatId(vat);
    if (id === null) issues.push('supplierVatId: not a VAT ID');
    else {
      values.supplierVatId = id;
      vatOk = vatIdShapeValid(id);
    }
  }

  const iban = clean(raw.iban);
  if (iban === null) values.iban = null;
  else {
    const normalised = normaliseIban(iban);
    if (normalised === null) issues.push('iban: not IBAN-shaped');
    else {
      values.iban = normalised;
      ibanOk = ibanChecksumValid(normalised);
    }
  }

  const date = (field: 'issueDate' | 'dueDate', input: string): void => {
    const t = clean(input);
    if (t === null) values[field] = null;
    else {
      const iso = parseDate(t);
      if (iso === null) issues.push(`${field}: not a date`);
      else values[field] = iso;
    }
  };
  date('issueDate', raw.issueDate);
  date('dueDate', raw.dueDate);

  const from = clean(raw.serviceDateFrom);
  const to = clean(raw.serviceDateTo);
  if (from === null && to === null) values.serviceDate = null;
  else {
    const a = parseDate(from ?? to ?? '');
    const b = parseDate(to ?? from ?? '');
    if (a === null || b === null) issues.push('serviceDate: not a date');
    else if (a > b) issues.push('serviceDate: period ends before it starts');
    else values.serviceDate = { from: a, to: b };
  }

  const cur = clean(raw.currency);
  if (cur === null) values.currency = null;
  else {
    const code = normaliseCurrency(cur);
    if (code === null) issues.push('currency: unknown');
    else values.currency = code;
  }

  const amount = (field: 'net' | 'tax' | 'gross', input: string): void => {
    const t = clean(input);
    if (t === null) values[field] = null;
    else {
      const minor = parseAmount(t);
      if (minor === null) issues.push(`${field}: not an amount`);
      else values[field] = minor;
    }
  };
  amount('net', raw.netTotal);
  amount('tax', raw.taxTotal);
  amount('gross', raw.grossTotal);

  values.subject = subjectOf(raw.subject);

  const breakdown: TaxLine[] = [];
  let breakdownOk = true;
  for (const [index, line] of raw.taxLines.entries()) {
    const rateBp = parseRateBp(line.rate);
    const base = parseAmount(line.base);
    const tax = parseAmount(line.tax);
    if (rateBp === null || base === null || tax === null) {
      issues.push(`taxBreakdown[${index}]: not parseable`);
      breakdownOk = false;
    } else {
      const subject = subjectOf(line.subject);
      breakdown.push({ rateBp, base, tax, ...(subject !== null && { subject }) });
    }
  }
  if (breakdownOk) values.taxBreakdown = breakdown;

  // MARIE stores credit notes with negative amounts. If the document printed them positive, apply the convention.
  let signInferred = false;
  if (raw.documentKind === 'credit_note') {
    const all = [values.net, values.tax, values.gross, ...(values.taxBreakdown ?? []).flatMap((l) => [l.base, l.tax])].filter((v): v is number => typeof v === 'number');
    if (all.length > 0 && all.every((v) => v >= 0) && all.some((v) => v > 0)) {
      signInferred = true;
      if (typeof values.net === 'number') values.net = -values.net;
      if (typeof values.tax === 'number') values.tax = -values.tax;
      if (typeof values.gross === 'number') values.gross = -values.gross;
      if (values.taxBreakdown) values.taxBreakdown = values.taxBreakdown.map((l) => ({ ...l, base: -l.base, tax: -l.tax }));
      issues.push('amounts: credit note printed without sign, negated');
    }
  }
  return { values, issues, ibanChecksumValid: ibanOk, vatShapeValid: vatOk, signInferred };
}

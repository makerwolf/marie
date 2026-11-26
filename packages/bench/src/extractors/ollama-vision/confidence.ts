/**
 * MARIE's own confidence (ADR-0013, docs/AI.md 3.3). The model's self-report is
 * never used; the model is not even asked for one. Confidence comes from
 * deterministic, explainable signals:
 *
 *  1. grounding: does the value occur in the PDF's embedded text?
 *  2. arithmetic consistency of the amounts,
 *  3. format validity and plausibility (IBAN checksum, VAT ID shape, dates).
 *
 * The rule table is in docs/spikes/0009-ollama-extractor-notes.md and is
 * written down before looking at any result. The constants are round numbers
 * set a priori, not fitted to the fixtures.
 */
import type { Prediction, TaxLine } from '../../schema.js';
import type { Converted } from './convert.js';
import { ibanChecksumValid, parseAmount, parseDate } from './parse.js';

export const CONFIDENCE = {
  /** text field found in the PDF text / not found though a text layer exists / no text layer to check against */
  text: { grounded: 0.9, ungrounded: 0.25, noTextLayer: 0.5 },
  /** amount fields: grounded or not, crossed with the arithmetic result for this field */
  amount: {
    grounded: { pass: 0.97, none: 0.85 },
    ungrounded: { pass: 0.5, none: 0.2 },
    noTextLayer: { pass: 0.7, none: 0.5 },
    /** any implicated arithmetic check failed, whatever the grounding */
    fail: 0.3,
  },
  /** VAT ID or IBAN with a valid shape / checksum AND grounded */
  identifierValidAndGrounded: 0.95,
  /** IBAN without a valid checksum: lowered, not dropped */
  ibanChecksumInvalid: 0.1,
  vatShapeInvalid: 0.2,
  /** due date before issue date */
  dateOrderBroken: 0.3,
  /** the model says "not on the document" and the text shows a hint that it is / shows none / no text layer */
  absent: { hinted: 0.2, noHint: 0.7, noTextLayer: 0.4 },
  /** a required field that is empty */
  requiredMissing: 0.1,
  /** credit note amounts printed without a sign: convention applied, not read */
  signInferredCap: 0.5,
  kind: { keyword: 0.8, none: 0.5, signMismatch: 0.3 },
} as const;

/** What can be learned from the embedded text of a PDF. */
export interface TextEvidence {
  /** lower case, letters and digits only: whitespace- and punctuation-insensitive substring search */
  readonly compact: string;
  /** upper case, original spacing: for keyword hints */
  readonly upper: string;
  readonly dates: ReadonlySet<string>;
  /** absolute values in minor units of every number that looks like an amount */
  readonly amounts: ReadonlySet<number>;
}

const MIN_TEXT_CHARS = 20;

/** Null when the PDF has no usable text layer (a scan). */
export function buildEvidence(lines: readonly string[]): TextEvidence | null {
  const text = lines.join('\n');
  const compact = compactText(text);
  if (compact.length < MIN_TEXT_CHARS) return null;
  const dates = new Set<string>();
  const datePatterns = [
    /(?<!\d)\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)/g,
    /(?<!\d)\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{2,4}(?!\d)/g,
    /(?<!\d)\d{1,2}\.?[\s-]*[A-Za-zÄÖÜäöü]{3,9}\.?,?[\s-]*\d{2,4}(?!\d)/g,
    /[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}(?!\d)/g,
  ];
  for (const pattern of datePatterns) {
    for (const match of text.matchAll(pattern)) {
      const iso = parseDate(match[0]);
      if (iso !== null) dates.add(iso);
    }
  }
  const amounts = new Set<number>();
  for (const match of text.matchAll(/\d{1,3}(?:[.,'   ]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?/g)) {
    const value = parseAmount(match[0]);
    if (value !== null) amounts.add(Math.abs(value));
    // a number glued to the previous one by a thin or normal space may be two numbers; also try without grouping spaces
    const first = match[0].split(/[   ]/)[0];
    if (first !== undefined && first !== match[0]) {
      const alone = parseAmount(first);
      if (alone !== null) amounts.add(Math.abs(alone));
    }
  }
  return { compact, upper: text.toUpperCase(), dates, amounts };
}

function compactText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const found = (e: TextEvidence, value: string): boolean => {
  const c = compactText(value);
  return c !== '' && e.compact.includes(c);
};

/** An address counts as grounded if all of its comma- or line-separated parts occur. */
const addressFound = (e: TextEvidence, value: string): boolean => found(e, value) || value.split(/[,\n]/).map((p) => p.trim()).filter((p) => p !== '').every((p) => found(e, p));

type Check = 'pass' | 'fail' | 'none';

function combine(checks: readonly Check[]): Check {
  if (checks.includes('fail')) return 'fail';
  return checks.includes('pass') ? 'pass' : 'none';
}

const within = (a: number, b: number, tolerance = 1): Check => (Math.abs(a - b) <= tolerance ? 'pass' : 'fail');

function roundHalfAway(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

function taxLineCheck(line: TaxLine): Check {
  return within(line.tax, roundHalfAway((line.base * line.rateBp) / 10_000));
}

export interface ArithmeticChecks {
  readonly net: Check;
  readonly tax: Check;
  readonly gross: Check;
  readonly taxBreakdown: Check;
}

/** Sums and rates, per field that is implicated in a check. Tolerance: 1 cent (rounding on the printed document). */
export function checkArithmetic(v: { net?: number | null | undefined; tax?: number | null | undefined; gross?: number | null | undefined; taxBreakdown?: readonly TaxLine[] | null | undefined }): ArithmeticChecks {
  const { net, tax, gross } = v;
  const lines = v.taxBreakdown ?? [];
  const sum = (pick: (l: TaxLine) => number): number => lines.reduce((s, l) => s + pick(l), 0);
  const nets: Check[] = [];
  const taxes: Check[] = [];
  const grosses: Check[] = [];
  const breakdowns: Check[] = [];
  if (typeof net === 'number' && typeof tax === 'number' && typeof gross === 'number') {
    const c = within(net + tax, gross);
    nets.push(c);
    taxes.push(c);
    grosses.push(c);
  }
  if (lines.length > 0) {
    if (typeof net === 'number') {
      const c = within(sum((l) => l.base), net);
      nets.push(c);
      breakdowns.push(c);
    }
    if (typeof tax === 'number') {
      const c = within(sum((l) => l.tax), tax);
      taxes.push(c);
      breakdowns.push(c);
    }
    if (typeof gross === 'number') {
      const c = within(sum((l) => l.base + l.tax), gross);
      grosses.push(c);
      breakdowns.push(c);
    }
    for (const line of lines) breakdowns.push(taxLineCheck(line));
  }
  return { net: combine(nets), tax: combine(taxes), gross: combine(grosses), taxBreakdown: combine(breakdowns) };
}

type Grounding = true | false | null; // null: no text layer

function textConfidence(g: Grounding): number {
  return g === null ? CONFIDENCE.text.noTextLayer : g ? CONFIDENCE.text.grounded : CONFIDENCE.text.ungrounded;
}

function amountConfidence(g: Grounding, check: Check): number {
  if (check === 'fail') return CONFIDENCE.amount.fail;
  const table = g === null ? CONFIDENCE.amount.noTextLayer : g ? CONFIDENCE.amount.grounded : CONFIDENCE.amount.ungrounded;
  return table[check];
}

const HINTS: Readonly<Record<string, RegExp>> = {
  supplierVatId: /UID|UST-?\s?ID|VAT\s*(ID|NO|NUMBER|REG)|\bATU\s?\d{8}\b|\bDE\s?\d{9}\b/,
  iban: /IBAN|\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,}/,
  dueDate: /FÄLLIG|FAELLIG|ZAHLBAR|DUE DATE|PAYABLE|ZAHLUNGSZIEL|PAYMENT DUE/,
  serviceDate: /LEISTUNGSDATUM|LEISTUNGSZEITRAUM|LIEFERDATUM|SERVICE (DATE|PERIOD)|DELIVERY DATE|BILLING PERIOD|ABRECHNUNGSZEITRAUM/,
  documentNumber: /NUMMER|\bNR\b|NUMBER|\bNO\b/,
  paymentReference: /ZAHLUNGSREFERENZ|VERWENDUNGSZWECK|PAYMENT REFERENCE|REFERENCE/,
  net: /NETTO|\bNET\b|SUBTOTAL|ZWISCHENSUMME/,
  tax: /MWST|\bUST\b|UMSATZSTEUER|\bVAT\b|\bTAX\b/,
};

function absentConfidence(field: string, e: TextEvidence | null): number {
  if (e === null) return CONFIDENCE.absent.noTextLayer;
  const hint = HINTS[field];
  if (hint === undefined) return CONFIDENCE.absent.noHint;
  if (field === 'iban') {
    // a valid IBAN anywhere in the text contradicts "no IBAN"
    for (const m of e.upper.matchAll(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{2,4}){3,8}\b/g)) {
      if (ibanChecksumValid(m[0].replace(/\s/g, ''))) return CONFIDENCE.absent.hinted;
    }
    return CONFIDENCE.absent.noHint;
  }
  return hint.test(e.upper) ? CONFIDENCE.absent.hinted : CONFIDENCE.absent.noHint;
}

const KIND_WORDS: Readonly<Record<string, RegExp>> = {
  invoice: /RECHNUNG|INVOICE/,
  till_receipt: /KASSABON|KASSENBON|\bBON\b|BELEG|RECEIPT|QUITTUNG/,
  credit_note: /GUTSCHRIFT|CREDIT NOTE|STORNO/,
};

const round2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * Attach confidences. `evidence` is null for non-PDF input and for PDFs without a text layer.
 */
export function withConfidence(converted: Converted, evidence: TextEvidence | null): Prediction {
  const { values: v } = converted;
  const fields: Prediction['fields'] = {};
  const e = evidence;
  const ground = (test: (e: TextEvidence) => boolean): Grounding => (e === null ? null : test(e));
  const capSign = (c: number): number => (converted.signInferred ? Math.min(c, CONFIDENCE.signInferredCap) : c);

  const textField = (name: 'supplierName' | 'supplierAddress' | 'documentNumber' | 'paymentReference', required = false): void => {
    const value = v[name];
    if (value === undefined) return;
    if (value === null) fields[name] = { value: null, confidence: required ? CONFIDENCE.requiredMissing : absentConfidence(name, e) };
    else fields[name] = { value, confidence: round2(textConfidence(ground((ev) => (name === 'supplierAddress' ? addressFound(ev, value) : found(ev, value))))) };
  };
  textField('supplierName', true);
  textField('supplierAddress');
  textField('documentNumber');
  textField('paymentReference');

  if (v.supplierVatId !== undefined) {
    if (v.supplierVatId === null) fields.supplierVatId = { value: null, confidence: absentConfidence('supplierVatId', e) };
    else {
      const id = v.supplierVatId;
      const g = ground((ev) => found(ev, id));
      let c = g === true && converted.vatShapeValid === true ? CONFIDENCE.identifierValidAndGrounded : textConfidence(g);
      if (converted.vatShapeValid === false) c = Math.min(c, CONFIDENCE.vatShapeInvalid);
      fields.supplierVatId = { value: id, confidence: round2(c) };
    }
  }

  if (v.iban !== undefined) {
    if (v.iban === null) fields.iban = { value: null, confidence: absentConfidence('iban', e) };
    else {
      const iban = v.iban;
      const g = ground((ev) => found(ev, iban));
      let c = g === true && converted.ibanChecksumValid === true ? CONFIDENCE.identifierValidAndGrounded : textConfidence(g);
      if (converted.ibanChecksumValid === false) c = CONFIDENCE.ibanChecksumInvalid;
      fields.iban = { value: iban, confidence: round2(c) };
    }
  }

  const orderBroken = typeof v.issueDate === 'string' && typeof v.dueDate === 'string' && v.dueDate < v.issueDate;
  const dateField = (name: 'issueDate' | 'dueDate', required: boolean): void => {
    const value = v[name];
    if (value === undefined) return;
    if (value === null) {
      fields[name] = { value: null, confidence: required ? CONFIDENCE.requiredMissing : absentConfidence(name, e) };
      return;
    }
    let c = textConfidence(ground((ev) => ev.dates.has(value)));
    if (orderBroken) c = Math.min(c, CONFIDENCE.dateOrderBroken);
    fields[name] = { value, confidence: round2(c) };
  };
  dateField('issueDate', true);
  dateField('dueDate', false);

  if (v.serviceDate !== undefined) {
    if (v.serviceDate === null) fields.serviceDate = { value: null, confidence: absentConfidence('serviceDate', e) };
    else {
      const period = v.serviceDate;
      fields.serviceDate = { value: period, confidence: round2(textConfidence(ground((ev) => ev.dates.has(period.from) && ev.dates.has(period.to)))) };
    }
  }

  if (v.currency !== undefined) {
    const code = v.currency;
    if (code === null) fields.currency = { value: null, confidence: CONFIDENCE.requiredMissing };
    else {
      const symbol = code === 'EUR' ? '€' : code === 'USD' ? '$' : code === 'GBP' ? '£' : code;
      fields.currency = { value: code, confidence: round2(textConfidence(ground((ev) => ev.upper.includes(code) || ev.upper.includes(symbol)))) };
    }
  }

  const arithmetic = checkArithmetic(v);
  const amountField = (name: 'net' | 'tax' | 'gross'): void => {
    const value = v[name];
    if (value === undefined) return;
    if (value === null) {
      fields[name] = { value: null, confidence: name === 'gross' ? CONFIDENCE.requiredMissing : absentConfidence(name, e) };
      return;
    }
    const g = ground((ev) => ev.amounts.has(Math.abs(value)));
    fields[name] = { value, confidence: round2(capSign(amountConfidence(g, arithmetic[name]))) };
  };
  amountField('net');
  amountField('tax');
  amountField('gross');

  if (v.taxBreakdown !== undefined && v.taxBreakdown !== null) {
    const lines = v.taxBreakdown;
    let c: number;
    if (lines.length === 0) {
      c = e === null ? 0.4 : /\d\s*%/.test(e.upper) ? 0.2 : 0.6;
    } else {
      const g = ground((ev) => lines.every((l) => ev.amounts.has(Math.abs(l.base)) && ev.amounts.has(Math.abs(l.tax))));
      c = amountConfidence(g, arithmetic.taxBreakdown);
    }
    fields.taxBreakdown = { value: [...lines], confidence: round2(capSign(c)) };
  }

  // document kind: a keyword for the stated kind, and the sign of the gross total must agree
  {
    const kind = v.documentKind;
    let c: number = e !== null && KIND_WORDS[kind]?.test(e.upper) ? CONFIDENCE.kind.keyword : CONFIDENCE.kind.none;
    if (kind === 'other') c = Math.min(c, CONFIDENCE.kind.none);
    if (typeof v.gross === 'number' && v.gross < 0 && kind !== 'credit_note') c = Math.min(c, CONFIDENCE.kind.signMismatch);
    fields.documentKind = { value: kind, confidence: round2(c) };
  }

  return { fields };
}

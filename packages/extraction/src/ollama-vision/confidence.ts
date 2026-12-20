/**
 * MARIE's own confidence (ADR-0013, docs/AI.md 3.3). The model's self-report is
 * never used; the model is not even asked for one. Confidence comes from
 * deterministic, explainable signals:
 *
 *  1. grounding: does the value occur in the PDF's embedded text, or, for a scan or
 *     photo, in what the text recognition read (ADR-0059)?
 *  2. role: does it stand next to the label of its own field (roles.ts)?
 *  3. arithmetic consistency of the amounts,
 *  4. format validity and plausibility (IBAN checksum, VAT ID shape, dates,
 *     identifier shape of free-text fields).
 *
 * The rule table (version 2) is in docs/spikes/0009-ollama-extractor-notes.md,
 * section "Confidence v2: role check", and was written down before the first
 * measurement. The constants are round numbers set a priori, not fitted. Every
 * field keeps the list of checks that fired (`reasons`, codes only, never values).
 */
import type { Prediction, TaxLine } from '../schema.js';
import type { Converted } from './convert.js';
import type { LayoutLine } from './layout.js';
import { ibanChecksumValid, parseAmount, parseDate } from './parse.js';
import type { LabelId } from './labels.js';
import { checkRole, type RoleResult } from './roles.js';
import { amountSpans, moneyAmounts, dateSpans, DATE_PATTERNS, identifierSpans, textSpans, type Span } from './spans.js';

export const CONFIDENCE = {
  /** supplier name, address, currency: found in the PDF text / not found though a text layer exists / no text layer to check against */
  text: { grounded: 0.9, ungrounded: 0.25, noTextLayer: 0.5 },
  /** amount fields: grounded or not, crossed with the arithmetic result for this field (role confirmed: see `role.amount`) */
  amount: {
    grounded: { pass: 0.97, none: 0.85 },
    ungrounded: { pass: 0.5, none: 0.2 },
    noTextLayer: { pass: 0.7, none: 0.5 },
    /** any implicated arithmetic check failed, whatever the grounding */
    fail: 0.3,
  },
  /** Version 2: grounded values by the role of their occurrence in the layout. */
  role: {
    /** role_conflict, or the value's only support is a position that another field has confirmed */
    conflict: 0.15,
    /** role_confirmed but the same value also stands under a different, unexplained label */
    ambiguousCap: 0.7,
    /** two fields claim the same literal position and neither is confirmed */
    contestedCap: 0.4,
    /** issue, due and service date: own label next to the value / no label near */
    date: { confirmed: 0.95, unknown: 0.6 },
    /** document number, payment reference: identifier-like and own label / identifier-like, no label / not identifier-like (a sentence, a word) */
    identifier: { confirmed: 0.95, unknown: 0.6, notIdentifier: 0.3 },
    /** net, tax, gross, grounded: own label or not, times arithmetic result (a failed check is 0.30 in both) */
    amount: { confirmed: { pass: 0.97, none: 0.9 }, unknown: { pass: 0.9, none: 0.6 } },
    /** issue date or gross without a label that is the only date or the only money amount on the document (ADR-0059 "Without a label") */
    only: 0.9,
    /** VAT ID and IBAN, grounded and valid: own label / no label */
    id: { confirmed: 0.95, unknown: 0.8 },
  },
  /** VAT ID or IBAN with a valid shape / checksum AND grounded: see `role.id`; IBAN without a valid checksum: lowered, not dropped */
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
  /** the text as it was given, lines joined: for tokens (`snapToTextLayer`) */
  readonly raw: string;
  /** upper case, original spacing: for keyword hints */
  readonly upper: string;
  readonly dates: ReadonlySet<string>;
  /** absolute values in minor units of every number that looks like an amount */
  readonly amounts: ReadonlySet<number>;
  /** Positioned lines for the role check; null when the layout could not be read (roles are then not checked). */
  readonly layout: readonly LayoutLine[] | null;
  /**
   * `text_layer`: the characters of the document itself; a value that is not in it is most likely wrong. `ocr`: a second reading of the same
   * picture, which makes mistakes of its own; a value it did not find is unconfirmed, not contradicted.
   */
  readonly source: 'text_layer' | 'ocr';
}

const MIN_TEXT_CHARS = 20;

/** Null when there is no usable text (a scan without text recognition, or one it could not read). */
export function buildEvidence(lines: readonly string[], layout: readonly LayoutLine[] | null = null, source: TextEvidence['source'] = 'text_layer'): TextEvidence | null {
  const text = lines.join('\n');
  const compact = compactText(text);
  if (compact.length < MIN_TEXT_CHARS) return null;
  const dates = new Set<string>();
  for (const pattern of DATE_PATTERNS) {
    for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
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
  return { compact, raw: text, upper: text.toUpperCase(), dates, amounts, layout, source };
}

function compactText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const found = (e: TextEvidence, value: string): boolean => {
  const c = compactText(value);
  return c !== '' && e.compact.includes(c);
};

/**
 * Characters a model reads for one another in a printed identifier: the capital I, the small l and the digit 1; the letter O and the digit 0; S and 5; B and 8; Z and 2.
 * Only these, because they are the pairs of one typeface that differ by a stroke (D/0, Q/O, G/6 were left out: seen too rarely to risk a wrong merge).
 */
const CONFUSABLE: Readonly<Record<string, string>> = { I: '1', L: '1', O: '0', S: '5', B: '8', Z: '2' };
const MIN_SNAP_CHARS = 6;
const confusableKey = (value: string): string => compactText(value).toUpperCase().replace(/[ILOSBZ]/g, (c) => CONFUSABLE[c] ?? c);

/**
 * A document number or payment reference the model read that is not in the text layer, but whose characters equal exactly one token of it after
 * the confusable characters are folded: the text layer's token ("3BTSBQ74P2SV03I8" for a read "3BTSBQ74P2SV0318"). None or several: undefined.
 * Only for the characters of the document itself (`text_layer`); a recognised text makes such mistakes too.
 */
export function snapToTextLayer(e: TextEvidence, value: string): string | undefined {
  if (e.source !== 'text_layer' || found(e, value)) return undefined;
  const key = confusableKey(value);
  if (key.length < MIN_SNAP_CHARS || !/\d/.test(key)) return undefined;
  const tokens = new Map<string, string>();
  for (const word of e.raw.split(/\s+/)) {
    const token = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (token.length >= MIN_SNAP_CHARS && confusableKey(token) === key) tokens.set(compactText(token), token);
  }
  return tokens.size === 1 ? [...tokens.values()][0] : undefined;
}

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

/** null: no text to check against; `unconfirmed`: the text recognition did not read this value (see `TextEvidence.source`). */
type Grounding = true | false | 'unconfirmed' | null;

function textConfidence(g: Grounding): number {
  return g === null || g === 'unconfirmed' ? CONFIDENCE.text.noTextLayer : g ? CONFIDENCE.text.grounded : CONFIDENCE.text.ungrounded;
}

function amountConfidence(g: Grounding, check: Check): number {
  if (check === 'fail') return CONFIDENCE.amount.fail;
  const table = g === null || g === 'unconfirmed' ? CONFIDENCE.amount.noTextLayer : g ? CONFIDENCE.amount.grounded : CONFIDENCE.amount.ungrounded;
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

const absentReason = (c: number): string => (c === CONFIDENCE.absent.hinted ? 'absent_hinted' : c === CONFIDENCE.absent.noHint ? 'absent_no_hint' : 'no_text_layer');

const groundReason = (g: Grounding, source: TextEvidence['source'] | undefined): string =>
  g === null ? 'no_text_layer' : g === 'unconfirmed' ? 'ocr_not_found' : !g ? 'not_grounded' : source === 'ocr' ? 'ocr_grounded' : 'grounded';

/**
 * A free-text field must look like an identifier: at most 3 words, at most 40
 * characters, at least one digit, no sentence punctuation (`, ; ! ?`, or a full
 * stop followed by a space). "RE-2026-0001" and "0315241578" qualify; "Kartenzahlung"
 * and "Paid by card on the issue date." do not.
 */
export function looksLikeIdentifier(value: string): boolean {
  const v = value.trim();
  if (v === '' || v.length > 40) return false;
  if (v.split(/\s+/).length > 3) return false;
  if (/[,;!?]|\.\s/.test(v)) return false;
  return /\d/.test(v);
}

/** Fields that get a role check, with the label that confirms them. */
type RoleFieldName = 'issueDate' | 'dueDate' | 'serviceDate' | 'documentNumber' | 'paymentReference' | 'net' | 'tax' | 'gross' | 'iban' | 'supplierVatId' | 'supplierName';

const ROLE_OWN: Readonly<Record<RoleFieldName, LabelId | null>> = {
  issueDate: 'issueDate',
  dueDate: 'dueDate',
  serviceDate: 'serviceDate',
  documentNumber: 'documentNumber',
  paymentReference: 'paymentReference',
  net: 'net',
  tax: 'tax',
  gross: 'gross',
  iban: 'iban',
  supplierVatId: 'vatId',
  supplierName: null,
};

/** Which field a label belongs to; the labels of other roles belong to no field. */
const LABEL_FIELD: Readonly<Record<LabelId, RoleFieldName | null>> = {
  issueDate: 'issueDate',
  serviceDate: 'serviceDate',
  dueDate: 'dueDate',
  documentNumber: 'documentNumber',
  net: 'net',
  tax: 'tax',
  gross: 'gross',
  paymentReference: 'paymentReference',
  iban: 'iban',
  vatId: 'supplierVatId',
  recipient: null,
  otherNumber: null,
  otherDate: null,
  paymentMethod: null,
};

/** Identity of a value for "is the same value": kind prefix, so a date never equals an amount. */
type ValueKey = string;

interface RoleSubject {
  readonly name: RoleFieldName;
  readonly key: ValueKey;
  readonly find: (lineText: string) => readonly Span[];
}

function subjectOf(v: Converted['values'], name: RoleFieldName): RoleSubject | null {
  const compact = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  switch (name) {
    case 'issueDate':
    case 'dueDate': {
      const iso = v[name];
      return typeof iso === 'string' ? { name, key: `d:${iso}`, find: (t) => dateSpans(t).filter((s) => s.iso === iso) } : null;
    }
    case 'serviceDate': {
      const period = v.serviceDate;
      return period === undefined || period === null ? null : { name, key: `d:${period.from}`, find: (t) => dateSpans(t).filter((s) => s.iso === period.from) };
    }
    case 'net':
    case 'tax':
    case 'gross': {
      const amount = v[name];
      return typeof amount === 'number' ? { name, key: `a:${Math.abs(amount)}`, find: (t) => amountSpans(t).filter((s) => s.value === Math.abs(amount)) } : null;
    }
    case 'iban':
    case 'supplierVatId': {
      const id = v[name];
      return typeof id === 'string' ? { name, key: `s:${compact(id)}`, find: (t) => identifierSpans(t, id) } : null;
    }
    case 'documentNumber':
    case 'paymentReference':
    case 'supplierName': {
      const text = v[name];
      return typeof text === 'string' ? { name, key: `s:${compact(text)}`, find: (t) => textSpans(t, text) } : null;
    }
  }
}

/** Fields whose chosen occurrence is one and the same literal: 'claimed' (another field is confirmed there) or 'contested' (neither is). */
export function sharedOccurrences(items: readonly { readonly name: string; readonly key: string; readonly result: RoleResult | null }[]): Map<string, 'claimed' | 'contested'> {
  const out = new Map<string, 'claimed' | 'contested'>();
  for (const a of items) {
    const chosen = a.result?.chosen;
    if (chosen === null || chosen === undefined || a.result?.role === 'role_confirmed') continue;
    for (const b of items) {
      if (b === a || b.key !== a.key || b.result?.chosen?.key !== chosen.key) continue;
      if (b.result.role === 'role_confirmed') out.set(a.name, 'claimed');
      else if (!out.has(a.name)) out.set(a.name, 'contested');
    }
  }
  return out;
}


interface Draft {
  value: unknown;
  confidence: number;
  reasons: string[];
}

/**
 * Attach confidences and reasons. `evidence` is null when there is no text to check against
 * (a scan or photo that no text recognition read); its `layout` is null when the positions could not be read.
 */
export function withConfidence(converted: Converted, evidence: TextEvidence | null): Prediction {
  const e = evidence;
  // A model's identifier that is one confusable character away from a token of the text layer is that token (ADR-0060 "As built (2026-12-20, ...)").
  const matched = new Set<string>();
  const v = { ...converted.values };
  for (const name of ['documentNumber', 'paymentReference'] as const) {
    const value = v[name];
    const token = e !== null && typeof value === 'string' ? snapToTextLayer(e, value) : undefined;
    if (token !== undefined) {
      v[name] = token;
      matched.add(name);
    }
  }
  const layout = e?.layout ?? null;
  const ground = (test: (e: TextEvidence) => boolean): Grounding => (e === null ? null : test(e) ? true : e.source === 'ocr' ? 'unconfirmed' : false);
  const capSign = (c: number): number => (converted.signInferred ? Math.min(c, CONFIDENCE.signInferredCap) : c);
  const drafts: Partial<Record<string, Draft>> = {};
  const set = (name: string, value: unknown, confidence: number, reasons: string[]): void => {
    drafts[name] = { value, confidence: round2(confidence), reasons };
  };

  // 1. grounding of every field that has a role, and the role of grounded values
  const grounded: Partial<Record<RoleFieldName, Grounding>> = {};
  const subjects: Partial<Record<RoleFieldName, RoleSubject>> = {};
  const roles: Partial<Record<RoleFieldName, RoleResult>> = {};
  const arithmetic = checkArithmetic(v);
  const groundingOf = (name: RoleFieldName): Grounding => {
    switch (name) {
      case 'issueDate':
      case 'dueDate': {
        const iso = v[name];
        return typeof iso === 'string' ? ground((ev) => ev.dates.has(iso)) : null;
      }
      case 'serviceDate': {
        const p = v.serviceDate;
        return p === undefined || p === null ? null : ground((ev) => ev.dates.has(p.from) && ev.dates.has(p.to));
      }
      case 'net':
      case 'tax':
      case 'gross': {
        const x = v[name];
        return typeof x === 'number' ? ground((ev) => ev.amounts.has(Math.abs(x))) : null;
      }
      default: {
        const s = v[name];
        return typeof s === 'string' ? ground((ev) => found(ev, s)) : null;
      }
    }
  };
  for (const name of Object.keys(ROLE_OWN) as RoleFieldName[]) {
    const subject = subjectOf(v, name);
    if (subject === null) continue;
    subjects[name] = subject;
    const g = groundingOf(name);
    grounded[name] = g;
    if (g === true && layout !== null) {
      roles[name] = checkRole(layout, { own: ROLE_OWN[name], ...(name === 'supplierName' ? { conflictsWith: new Set<LabelId>(['recipient']) } : {}), find: subject.find });
    }
  }

  // 2. cross-field rules
  const shared = sharedOccurrences(Object.values(subjects).map((s) => ({ name: s.name, key: s.key, result: roles[s.name] ?? null })));
  /** A different label's occurrence of this value is explained when the field of that label has the same value. */
  const ambiguous = (name: RoleFieldName): boolean => {
    const result = roles[name];
    const subject = subjects[name];
    if (result === undefined || subject === undefined || result.role !== 'role_confirmed') return false;
    return result.occurrences.some((o) => {
      if (o.role !== 'role_conflict' || o.label === null) return false;
      const owner = LABEL_FIELD[o.label];
      return owner === null || subjects[owner]?.key !== subject.key;
    });
  };

  // The two rules below were chosen on one part of a private set of receipts and checked once on another (docs/spikes/0045, "Without a label").
  const money = moneyAmounts((layout ?? []).map((line) => line.text));
  const grossAmount = typeof v.gross === 'number' ? Math.abs(v.gross) : null;
  /**
   * No label stands beside it, and none is needed: there is nothing else it could be. The date only for recognised text: a scan or photo is
   * mostly a till receipt with one date; in a text layer the only date was the date of the document in three of four cases.
   */
  const only = (name: RoleFieldName): boolean => {
    if (e === null || grounded[name] !== true || roles[name]?.role !== 'role_unknown') return false;
    if (name === 'issueDate') return e.source === 'ocr' && e.dates.size === 1;
    return name === 'gross' && money.size === 1 && grossAmount !== null && money.has(grossAmount);
  };
  /**
   * The total also stands beside a tax label or a way of paying ("inkl. 20 % MwSt 120,00", "Bankomat 120,00"). That is no doubt about a total
   * that is the largest amount on the document and the sum of a net and a tax amount that are both printed.
   */
  const largestTotal = (name: RoleFieldName): boolean =>
    name === 'gross' &&
    grossAmount !== null &&
    arithmetic.gross === 'pass' &&
    grounded.net === true &&
    grounded.tax === true &&
    v.net !== 0 &&
    v.tax !== 0 &&
    money.has(grossAmount) &&
    grossAmount === Math.max(...money) &&
    (roles.gross?.occurrences ?? []).every((o) => o.label === null || o.label === 'gross' || o.label === 'tax' || o.label === 'paymentMethod');
  const doubtful = (name: RoleFieldName): boolean => ambiguous(name) && !largestTotal(name);

  /** Role stage for a grounded value; returns the cap/base chosen by `table` and the reason codes. */
  const roleReasons = (name: RoleFieldName): string[] => {
    const result = roles[name];
    const reasons: string[] = [];
    if (layout === null) return ['role_not_checked'];
    if (result === undefined) return reasons;
    reasons.push(result.role);
    if (only(name)) return [...reasons, 'only_on_document'];
    if (ambiguous(name)) reasons.push(largestTotal(name) ? 'largest_amount' : 'role_ambiguous');
    const s = shared.get(name);
    if (s !== undefined) reasons.push('shared_occurrence');
    return reasons;
  };
  /** Caps from the cross-field rules and the role conflict. */
  const roleCap = (name: RoleFieldName, c: number): number => {
    const result = roles[name];
    if (only(name)) return c;
    let out = c;
    if (result?.role === 'role_conflict') out = Math.min(out, CONFIDENCE.role.conflict);
    if (doubtful(name)) out = Math.min(out, CONFIDENCE.role.ambiguousCap);
    const s = shared.get(name);
    if (s === 'claimed') out = Math.min(out, CONFIDENCE.role.conflict);
    if (s === 'contested') out = Math.min(out, CONFIDENCE.role.contestedCap);
    return out;
  };
  const roleOf = (name: RoleFieldName): 'role_confirmed' | 'role_unknown' | 'role_conflict' => roles[name]?.role ?? 'role_unknown';

  // 3. fields
  const textField = (name: 'supplierName' | 'supplierAddress' | 'documentNumber' | 'paymentReference', required = false): void => {
    const value = v[name];
    if (value === undefined) return;
    if (value === null) {
      const c = required ? CONFIDENCE.requiredMissing : absentConfidence(name, e);
      set(name, null, c, required ? ['value_absent', 'required_missing'] : ['value_absent', absentReason(c)]);
      return;
    }
    const g = name === 'supplierAddress' ? ground((ev) => addressFound(ev, value)) : (grounded[name as RoleFieldName] ?? null);
    const reasons = [groundReason(g, e?.source)];
    if (name === 'documentNumber' || name === 'paymentReference') {
      if (matched.has(name)) reasons.push('matched_text_layer');
      const identifier = looksLikeIdentifier(value);
      if (g === true) {
        reasons.push(...roleReasons(name), identifier ? 'format_ok' : 'format_invalid');
        const table = CONFIDENCE.role.identifier;
        const base = !identifier ? table.notIdentifier : roleOf(name) === 'role_confirmed' ? table.confirmed : table.unknown;
        set(name, value, roleCap(name, base), reasons);
      } else {
        reasons.push(identifier ? 'format_ok' : 'format_invalid');
        set(name, value, textConfidence(g), reasons);
      }
      return;
    }
    if (name === 'supplierName' && g === true) reasons.push(...roleReasons(name));
    set(name, value, name === 'supplierName' && g === true ? roleCap(name, CONFIDENCE.text.grounded) : textConfidence(g), reasons);
  };
  textField('supplierName', true);
  textField('supplierAddress');
  textField('documentNumber');
  textField('paymentReference');

  if (v.supplierVatId !== undefined) {
    if (v.supplierVatId === null) {
      const c = absentConfidence('supplierVatId', e);
      set('supplierVatId', null, c, ['value_absent', absentReason(c)]);
    } else {
      const g = grounded.supplierVatId ?? null;
      const reasons = [groundReason(g, e?.source)];
      let c: number;
      if (g === true && converted.vatShapeValid === true) {
        reasons.push(...roleReasons('supplierVatId'), 'format_ok');
        c = roleCap('supplierVatId', roleOf('supplierVatId') === 'role_confirmed' ? CONFIDENCE.role.id.confirmed : CONFIDENCE.role.id.unknown);
      } else {
        c = textConfidence(g);
        if (g === true) reasons.push(...roleReasons('supplierVatId'));
        if (g === true) c = roleCap('supplierVatId', c);
      }
      if (converted.vatShapeValid === false) {
        c = Math.min(c, CONFIDENCE.vatShapeInvalid);
        reasons.push('format_invalid');
      }
      set('supplierVatId', v.supplierVatId, c, reasons);
    }
  }

  if (v.iban !== undefined) {
    if (v.iban === null) {
      const c = absentConfidence('iban', e);
      set('iban', null, c, ['value_absent', absentReason(c)]);
    } else {
      const g = grounded.iban ?? null;
      const reasons = [groundReason(g, e?.source)];
      let c: number;
      if (converted.ibanChecksumValid === false) {
        c = CONFIDENCE.ibanChecksumInvalid;
        reasons.push(...(g === true ? roleReasons('iban') : []), 'format_invalid');
      } else if (g === true && converted.ibanChecksumValid === true) {
        reasons.push(...roleReasons('iban'), 'format_ok');
        c = roleCap('iban', roleOf('iban') === 'role_confirmed' ? CONFIDENCE.role.id.confirmed : CONFIDENCE.role.id.unknown);
      } else {
        c = textConfidence(g);
        if (g === true) {
          reasons.push(...roleReasons('iban'));
          c = roleCap('iban', c);
        }
      }
      set('iban', v.iban, c, reasons);
    }
  }

  const orderBroken = typeof v.issueDate === 'string' && typeof v.dueDate === 'string' && v.dueDate < v.issueDate;
  const dateField = (name: 'issueDate' | 'dueDate', required: boolean): void => {
    const value = v[name];
    if (value === undefined) return;
    if (value === null) {
      const c = required ? CONFIDENCE.requiredMissing : absentConfidence(name, e);
      set(name, null, c, required ? ['value_absent', 'required_missing'] : ['value_absent', absentReason(c)]);
      return;
    }
    const g = grounded[name] ?? null;
    const reasons = [groundReason(g, e?.source)];
    let c: number;
    if (g === true) {
      reasons.push(...roleReasons(name));
      c = roleCap(name, only(name) ? CONFIDENCE.role.only : roleOf(name) === 'role_confirmed' ? CONFIDENCE.role.date.confirmed : CONFIDENCE.role.date.unknown);
    } else c = textConfidence(g);
    if (orderBroken) {
      c = Math.min(c, CONFIDENCE.dateOrderBroken);
      reasons.push('date_order_broken');
    }
    set(name, value, c, reasons);
  };
  dateField('issueDate', true);
  dateField('dueDate', false);

  if (v.serviceDate !== undefined) {
    if (v.serviceDate === null) {
      const c = absentConfidence('serviceDate', e);
      set('serviceDate', null, c, ['value_absent', absentReason(c)]);
    } else {
      const g = grounded.serviceDate ?? null;
      const reasons = [groundReason(g, e?.source)];
      let c: number;
      if (g === true) {
        reasons.push(...roleReasons('serviceDate'));
        c = roleCap('serviceDate', roleOf('serviceDate') === 'role_confirmed' ? CONFIDENCE.role.date.confirmed : CONFIDENCE.role.date.unknown);
      } else c = textConfidence(g);
      set('serviceDate', v.serviceDate, c, reasons);
    }
  }

  if (v.currency !== undefined) {
    const code = v.currency;
    if (code === null) set('currency', null, CONFIDENCE.requiredMissing, ['value_absent', 'required_missing']);
    else {
      const symbol = code === 'EUR' ? '€' : code === 'USD' ? '$' : code === 'GBP' ? '£' : code;
      const g = ground((ev) => ev.upper.includes(code) || ev.upper.includes(symbol));
      set('currency', code, textConfidence(g), [groundReason(g, e?.source)]);
    }
  }

  const arithmeticReason = (check: Check): string[] => (check === 'pass' ? ['arithmetic_ok'] : check === 'fail' ? ['arithmetic_failed'] : []);
  const amountField = (name: 'net' | 'tax' | 'gross'): void => {
    const value = v[name];
    if (value === undefined) return;
    if (value === null) {
      const c = name === 'gross' ? CONFIDENCE.requiredMissing : absentConfidence(name, e);
      set(name, null, c, name === 'gross' ? ['value_absent', 'required_missing'] : ['value_absent', absentReason(c)]);
      return;
    }
    const g = grounded[name] ?? null;
    const check = arithmetic[name];
    const reasons = [groundReason(g, e?.source), ...(g === true ? roleReasons(name) : []), ...arithmeticReason(check)];
    if (converted.signInferred) reasons.push('sign_inferred');
    let c: number;
    if (g === true) {
      const table = roleOf(name) === 'role_confirmed' ? CONFIDENCE.role.amount.confirmed : CONFIDENCE.role.amount.unknown;
      c = check === 'fail' ? CONFIDENCE.amount.fail : only(name) ? CONFIDENCE.role.only : table[check];
      c = roleCap(name, c);
    } else c = amountConfidence(g, check);
    set(name, value, capSign(c), reasons);
  };
  amountField('net');
  amountField('tax');
  amountField('gross');

  if (v.taxBreakdown !== undefined && v.taxBreakdown !== null) {
    const lines = v.taxBreakdown;
    let c: number;
    const reasons: string[] = [];
    if (lines.length === 0) {
      const tax = e !== null && /\d\s*%/.test(e.upper);
      c = e === null ? 0.4 : tax ? 0.2 : 0.6;
      reasons.push(e === null ? 'no_text_layer' : tax ? 'tax_summary_expected' : 'no_tax_summary');
    } else {
      const g = ground((ev) => lines.every((l) => ev.amounts.has(Math.abs(l.base)) && ev.amounts.has(Math.abs(l.tax))));
      c = amountConfidence(g, arithmetic.taxBreakdown);
      reasons.push(groundReason(g, e?.source), ...arithmeticReason(arithmetic.taxBreakdown));
    }
    if (converted.signInferred) reasons.push('sign_inferred');
    set('taxBreakdown', [...lines], capSign(c), reasons);
  }

  // document kind: a keyword for the stated kind, and the sign of the gross total must agree
  {
    const kind = v.documentKind;
    const keyword = e !== null && KIND_WORDS[kind]?.test(e.upper) === true;
    const reasons = [keyword ? 'kind_keyword' : e === null ? 'no_text_layer' : 'kind_no_keyword'];
    let c: number = keyword ? CONFIDENCE.kind.keyword : CONFIDENCE.kind.none;
    if (kind === 'other') c = Math.min(c, CONFIDENCE.kind.none);
    if (typeof v.gross === 'number' && v.gross < 0 && kind !== 'credit_note') {
      c = Math.min(c, CONFIDENCE.kind.signMismatch);
      reasons.push('kind_sign_mismatch');
    }
    set('documentKind', kind, c, reasons);
  }

  const fields: Record<string, { value: unknown; confidence: number; reasons: string[] }> = {};
  for (const [name, draft] of Object.entries(drafts)) if (draft !== undefined) fields[name] = { value: draft.value, confidence: draft.confidence, reasons: draft.reasons };
  // The subject of the whole document carries no confidence (ADR-0057 section 3): it is read for the proposal of a line, never shown as a value.
  const extra: Record<string, { value: unknown }> = {};
  if (v.subject !== undefined && v.subject !== null) extra['subject'] = { value: v.subject };
  return { fields: { ...fields, ...extra } } as Prediction;
}

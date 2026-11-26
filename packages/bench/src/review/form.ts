/**
 * The review form as the page sends it (raw text as typed) and its conversion
 * to a truth file. All parsing happens here, on the server, so the page and the
 * stored labels cannot disagree. Errors are codes; the page owns the wording.
 */
import { z } from 'zod';
import {
  DOCUMENT_KINDS,
  FIELD_NAMES,
  BOOKING_CRITICAL_FIELDS,
  IsoDateSchema,
  TruthFileSchema,
  type FieldName,
  type TruthFile,
} from '../schema.js';
import { kit, type StoredAmounts } from './derive.js';
import { DERIVED_FIELD_PATTERN } from './store.js';

export const FieldInputSchema = z.strictObject({
  /** `value`: a value is entered; `null`: labelled as not on the document; `unchecked`: no label. */
  state: z.enum(['value', 'null', 'unchecked']),
  text: z.string().max(5000).optional(),
  from: z.string().max(100).optional(),
  to: z.string().max(100).optional(),
  rows: z.array(z.record(z.string(), z.string().max(2000))).max(200).optional(),
});
export type FieldInput = z.infer<typeof FieldInputSchema>;
export type FormInput = { [K in FieldName]?: FieldInput | undefined };
export const FormInputSchema = z.strictObject(Object.fromEntries(FIELD_NAMES.map((n) => [n, FieldInputSchema.optional()])) as Record<FieldName, z.ZodOptional<typeof FieldInputSchema>>);

const AmountText = z.string().max(100);
/**
 * The amount block as the page sends it: the lines as typed (see `LineInput` in derive.ts) and the optional
 * printed totals. The server calculates rows, totals and `derivedFields` from this itself; it takes no number from the page.
 */
export const AmountsInputSchema = z.strictObject({
  /** false: "not checked" (net, tax, gross and the breakdown are all unlabelled). */
  checked: z.boolean(),
  lines: z.array(z.strictObject({ amount: AmountText, mode: z.enum(['gross', 'net']), rate: AmountText, rateTyped: z.boolean(), tax: AmountText, taxTyped: z.boolean() })).max(50),
  /** Printed totals that differ from the sums of the lines; empty text = not given. */
  override: z.strictObject({ net: AmountText, tax: AmountText, gross: AmountText }).optional(),
});
export type AmountsInput = z.infer<typeof AmountsInputSchema>;
/** The four fields the amount block replaces. */
export const AMOUNT_FIELDS: ReadonlySet<FieldName> = new Set<FieldName>(['net', 'tax', 'gross', 'taxBreakdown']);

export interface FieldError {
  readonly code: string;
  readonly row?: number;
  readonly column?: string;
}
export type FieldErrors = Partial<Record<FieldName, FieldError>>;

/** Fields that can never be "not on the document". */
export const NON_NULLABLE: ReadonlySet<FieldName> = new Set<FieldName>(['supplierName', 'issueDate', 'currency', 'gross', 'taxBreakdown', 'documentKind']);

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (code: string): Parsed<never> => ({ ok: false, code });

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Amount and rate text handling is shared with the page (see derive.ts). */
export const { parseAmount, parseRate, formatAmount, formatRate } = kit;

/** DD.MM.YYYY (leading zeros optional) or YYYY-MM-DD to ISO. */
export function parseDate(text: string): Parsed<string> {
  const trimmed = text.trim();
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(trimmed);
  const candidate = german === null ? trimmed : `${german[3]}-${pad2(Number(german[2]))}-${pad2(Number(german[1]))}`;
  return IsoDateSchema.safeParse(candidate).success ? ok(candidate) : fail('invalidDate');
}

export function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-') as [string, string, string];
  return `${d}.${m}.${y}`;
}

/** The amounts of a truth file for the page's amount block (unlabelled values are left out). */
export function storedAmounts(truth: TruthFile, derivedFields: readonly string[] = []): StoredAmounts {
  const unlabelled = new Set(truth.unlabelled ?? []);
  return {
    checked: !unlabelled.has('gross') && !unlabelled.has('taxBreakdown'),
    net: unlabelled.has('net') ? null : truth.net,
    tax: unlabelled.has('tax') ? null : truth.tax,
    gross: unlabelled.has('gross') ? null : truth.gross,
    rows: unlabelled.has('taxBreakdown') ? [] : truth.taxBreakdown.map((l) => ({ rateBp: l.rateBp, base: l.base, tax: l.tax })),
    derivedFields: [...derivedFields],
  };
}

/** The form values that show a truth value; unlabelled fields start as `unchecked` (with their placeholder prefilled). */
export function toFormInput(truth: TruthFile): Record<FieldName, FieldInput> {
  const unlabelled = new Set(truth.unlabelled ?? []);
  const form = {} as Record<FieldName, FieldInput>;
  for (const name of FIELD_NAMES) {
    const value = truth[name];
    const state: FieldInput['state'] = unlabelled.has(name) ? 'unchecked' : value === null ? 'null' : 'value';
    if (value === null) {
      form[name] = { state };
      continue;
    }
    switch (name) {
      case 'issueDate':
      case 'dueDate':
        form[name] = { state, text: formatDate(truth[name] as string) };
        break;
      case 'net':
      case 'tax':
      case 'gross':
        form[name] = { state, text: formatAmount(truth[name] as number) };
        break;
      case 'serviceDate': {
        const p = truth.serviceDate as { from: string; to: string };
        form[name] = { state, from: formatDate(p.from), to: formatDate(p.to) };
        break;
      }
      case 'taxBreakdown':
        form[name] = { state, rows: truth.taxBreakdown.map((l) => ({ rate: formatRate(l.rateBp), base: formatAmount(l.base), tax: formatAmount(l.tax) })) };
        break;
      case 'lines':
        form[name] = {
          state,
          rows: (truth.lines ?? []).map((l) => ({ description: l.description, amount: formatAmount(l.amount), rate: formatRate(l.rateBp), basis: l.basis })),
        };
        break;
      default:
        form[name] = { state, text: String(value) };
    }
  }
  return form;
}

function parseRows(rows: readonly Record<string, string>[], columns: readonly string[], optionalColumns: readonly string[]): { rows: Record<string, string>[]; error?: FieldError } {
  const kept: Record<string, string>[] = [];
  for (const row of rows) {
    const blank = columns.every((c) => (row[c] ?? '').trim() === '');
    if (blank) continue;
    const index = kept.length;
    for (const column of columns) {
      if ((row[column] ?? '').trim() === '' && !optionalColumns.includes(column)) return { rows: kept, error: { code: 'incompleteRow', row: index, column } };
    }
    kept.push(row);
  }
  return { rows: kept };
}

type FieldResult = { readonly value: unknown } | { readonly error: FieldError };

function convert(name: FieldName, input: FieldInput): FieldResult {
  const text = (input.text ?? '').trim();
  const bad = (code: string, extra: Partial<FieldError> = {}): FieldResult => ({ error: { code, ...extra } });
  switch (name) {
    case 'issueDate':
    case 'dueDate': {
      if (text === '') return bad('required');
      const r = parseDate(text);
      return r.ok ? { value: r.value } : bad(r.code);
    }
    case 'net':
    case 'tax':
    case 'gross': {
      if (text === '') return bad('required');
      const r = parseAmount(text);
      return r.ok ? { value: r.value } : bad(r.code);
    }
    case 'currency':
      return text === '' ? bad('required') : { value: text.toUpperCase() };
    case 'documentKind':
      return (DOCUMENT_KINDS as readonly string[]).includes(text) ? { value: text } : bad('required');
    case 'serviceDate': {
      const from = parseDate(input.from ?? '');
      if (!from.ok) return bad(from.code, { column: 'from' });
      const to = (input.to ?? '').trim() === '' ? from : parseDate(input.to ?? '');
      if (!to.ok) return bad(to.code, { column: 'to' });
      return { value: { from: from.value, to: to.value } };
    }
    case 'taxBreakdown': {
      const { rows, error } = parseRows(input.rows ?? [], ['rate', 'base', 'tax'], []);
      if (error !== undefined) return { error };
      const out: { rateBp: number; base: number; tax: number }[] = [];
      for (const [i, row] of rows.entries()) {
        const rate = parseRate(row['rate'] as string);
        if (!rate.ok) return bad(rate.code, { row: i, column: 'rate' });
        const base = parseAmount(row['base'] as string);
        if (!base.ok) return bad(base.code, { row: i, column: 'base' });
        const tax = parseAmount(row['tax'] as string);
        if (!tax.ok) return bad(tax.code, { row: i, column: 'tax' });
        out.push({ rateBp: rate.value, base: base.value, tax: tax.value });
      }
      return { value: out };
    }
    case 'lines': {
      const { rows, error } = parseRows(input.rows ?? [], ['description', 'amount', 'rate', 'basis'], ['basis']);
      if (error !== undefined) return { error };
      const out: { description: string; amount: number; rateBp: number; basis: 'net' | 'gross' }[] = [];
      for (const [i, row] of rows.entries()) {
        const amount = parseAmount(row['amount'] as string);
        if (!amount.ok) return bad(amount.code, { row: i, column: 'amount' });
        const rate = parseRate(row['rate'] as string);
        if (!rate.ok) return bad(rate.code, { row: i, column: 'rate' });
        const basis = (row['basis'] ?? '').trim() || 'net';
        if (basis !== 'net' && basis !== 'gross') return bad('invalidBasis', { row: i, column: 'basis' });
        out.push({ description: (row['description'] as string).trim(), amount: amount.value, rateBp: rate.value, basis });
      }
      return { value: out };
    }
    default:
      return text === '' ? bad('required') : { value: text };
  }
}

export type BuildResult =
  | { readonly ok: true; readonly truth: TruthFile; readonly changedFields: FieldName[]; readonly derivedFields: string[] }
  | { readonly ok: false; readonly errors: FieldErrors };

/**
 * Builds the corrected truth from the form. A field missing from the form keeps
 * its original state. `unchecked` stores the original file's placeholder value
 * and lists the field as unlabelled. A verified review needs the booking-critical
 * fields to be labelled.
 */
export function buildTruth(form: FormInput, original: TruthFile, options: { requireCritical: boolean }, amounts?: AmountsInput): BuildResult {
  const originalForm = toFormInput(original);
  const errors: FieldErrors = {};
  const values: Record<string, unknown> = {};
  const unlabelled: FieldName[] = [];
  // The amount block, when sent, decides net, tax, gross and the breakdown; the per-field values for them are ignored.
  const block = amounts === undefined || !amounts.checked ? null : kit.evalBlock({ lines: amounts.lines, override: amounts.override });
  for (const name of FIELD_NAMES) {
    if (amounts !== undefined && AMOUNT_FIELDS.has(name)) {
      if (block === null) {
        if (options.requireCritical && (BOOKING_CRITICAL_FIELDS as readonly string[]).includes(name)) errors[name] = { code: 'criticalUnchecked' };
        values[name] = original[name];
        unlabelled.push(name);
      } else if (block.ok && block.totals !== null) {
        values[name] = name === 'taxBreakdown' ? block.rows.map((r) => ({ rateBp: r.rateBp, base: r.base, tax: r.tax })) : block.totals[name as 'net' | 'tax' | 'gross'];
      } else if (name === 'taxBreakdown') {
        if (block.firstError !== null) errors[name] = { code: block.firstError.code, row: block.firstError.row, column: block.firstError.column };
        else if (block.rows.length === 0) errors[name] = { code: 'noLine' };
      } else {
        const code = block.overrideErrors[name as 'net' | 'tax' | 'gross'];
        if (code !== undefined) errors[name] = { code };
      }
      continue;
    }
    const input = form[name] ?? originalForm[name];
    if (input.state === 'unchecked') {
      if (options.requireCritical && (BOOKING_CRITICAL_FIELDS as readonly string[]).includes(name)) errors[name] = { code: 'criticalUnchecked' };
      values[name] = original[name];
      unlabelled.push(name);
    } else if (input.state === 'null') {
      if (NON_NULLABLE.has(name)) errors[name] = { code: 'notNullable' };
      values[name] = null;
    } else {
      const result = convert(name, input);
      if ('error' in result) errors[name] = result.error;
      else values[name] = result.value;
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const candidate = { ...values, ...(unlabelled.length > 0 ? { unlabelled } : {}) };
  const parsed = TruthFileSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (typeof field === 'string' && (FIELD_NAMES as readonly string[]).includes(field) && errors[field as FieldName] === undefined) {
        errors[field as FieldName] = { code: 'schema' };
      }
    }
    if (Object.keys(errors).length === 0) errors.supplierName = { code: 'schema' };
    return { ok: false, errors };
  }
  const derivedFields = block === null ? [] : cleanDerivedFields(block.derived, parsed.data);
  return { ok: true, truth: parsed.data, changedFields: changedFields(original, parsed.data), derivedFields };
}

/** Fields whose labelled state or value differs. */
export function changedFields(original: TruthFile, corrected: TruthFile): FieldName[] {
  const before = new Set(original.unlabelled ?? []);
  const after = new Set(corrected.unlabelled ?? []);
  return FIELD_NAMES.filter((name) => {
    if (before.has(name) !== after.has(name)) return true;
    if (after.has(name)) return false;
    return JSON.stringify(original[name]) !== JSON.stringify(corrected[name]);
  });
}

export interface ConsistencyHint {
  readonly code: 'baseSumNet' | 'taxSumTax' | 'netPlusTaxGross' | 'rateTimesBase';
  readonly row?: number;
  /** Formatted amounts, for the page. */
  readonly expected: string;
  readonly actual: string;
}

/** Arithmetic hints; never a block, because real documents can be inconsistent. Unlabelled fields are not compared. */
export function consistencyHints(truth: TruthFile): ConsistencyHint[] {
  const unlabelled = new Set(truth.unlabelled ?? []);
  const has = (name: FieldName): boolean => !unlabelled.has(name);
  const hints: ConsistencyHint[] = [];
  const { net, tax, gross, taxBreakdown } = truth;
  if (has('taxBreakdown') && taxBreakdown.length > 0) {
    const bases = taxBreakdown.reduce((s, l) => s + l.base, 0);
    const taxes = taxBreakdown.reduce((s, l) => s + l.tax, 0);
    if (has('net') && net !== null && bases !== net) hints.push({ code: 'baseSumNet', expected: formatAmount(net), actual: formatAmount(bases) });
    if (has('tax') && tax !== null && taxes !== tax) hints.push({ code: 'taxSumTax', expected: formatAmount(tax), actual: formatAmount(taxes) });
    for (const [row, line] of taxBreakdown.entries()) {
      const expected = Math.round((line.base * line.rateBp) / 10_000);
      if (Math.abs(line.tax - expected) > 1) hints.push({ code: 'rateTimesBase', row, expected: formatAmount(expected), actual: formatAmount(line.tax) });
    }
  }
  if (has('net') && has('tax') && has('gross') && net !== null && tax !== null && net + tax !== gross) {
    hints.push({ code: 'netPlusTaxGross', expected: formatAmount(gross), actual: formatAmount(net + tax) });
  }
  return hints;
}

/**
 * The derived-field paths the page reported, reduced to those that exist in the
 * saved truth (a labelled value; a breakdown row that was kept), sorted, without duplicates.
 */
export function cleanDerivedFields(requested: readonly string[], truth: TruthFile): string[] {
  const unlabelled = new Set(truth.unlabelled ?? []);
  const keep = new Set<string>();
  for (const path of requested) {
    if (!DERIVED_FIELD_PATTERN.test(path)) continue;
    const row = /^taxBreakdown\[(\d+)\]\./.exec(path);
    if (row !== null) {
      if (unlabelled.has('taxBreakdown') || Number(row[1]) >= truth.taxBreakdown.length) continue;
    } else if (unlabelled.has(path as FieldName) || truth[path as 'net' | 'tax' | 'gross'] === null) continue;
    keep.add(path);
  }
  return [...keep].sort();
}

/**
 * What the review page says about the values a local model proposed (ADR-0030, section 7). Pure functions over the output of
 * `receipt.get`: which mark a field carries, which reason is worth a sentence, how many fields ask for a look. The number
 * (the rule value) is never shown; the server decided the level.
 */
import type { ReceiptDetail } from './receiptModel';

type Extraction = NonNullable<ReceiptDetail['extraction']>;
export type ModelRun = Extract<Extraction, { method: 'model' }>;
export type ModelField = ModelRun['fields'][number];
export type FieldName = ModelField['name'];
export type FieldLevel = ModelField['level'];

/**
 * The reasons that can lower a value, the most telling first. Only the first one found is said on the page. The codes that only
 * confirm (`grounded`, `role_confirmed`, `arithmetic_ok`, `format_ok`, `kind_keyword`) and those of absent values (`value_absent`,
 * `absent_hinted`, `absent_no_hint`, `required_missing`: such a field has no value to mark) are not here.
 */
export const LOWERING_REASONS = [
  'derived_from_totals',
  'kind_sign_mismatch',
  'arithmetic_failed',
  'format_invalid',
  'date_order_broken',
  'not_grounded',
  'role_conflict',
  'shared_occurrence',
  'role_ambiguous',
  'tax_summary_expected',
  'no_tax_summary',
  'kind_no_keyword',
  'role_unknown',
  'role_not_checked',
  'sign_inferred',
  'no_text_layer',
] as const;
export type LoweringReason = (typeof LOWERING_REASONS)[number];

/** The sentence of a field says why it is not quiet: its first lowering reason in the fixed order; none for a quiet field. */
export function tellingReason(field: Pick<ModelField, 'level' | 'reasons'>, options: { noTextLayerSaidOnce: boolean }): LoweringReason | 'unconfirmed' | undefined {
  if (field.level === 'supported') return undefined;
  for (const reason of LOWERING_REASONS) {
    if (reason === 'no_text_layer' && options.noTextLayerSaidOnce) continue;
    if (field.reasons.includes(reason)) return reason;
  }
  // `check` without any known reason (no rule value, or only reasons of this list's complement): say that nothing confirmed it.
  return options.noTextLayerSaidOnce && field.reasons.includes('no_text_layer') ? undefined : 'unconfirmed';
}

/** Every proposed value comes from a document without a text layer: the note says so once and the fields do not repeat it. */
export function allWithoutTextLayer(run: ModelRun): boolean {
  return run.fields.length > 0 && run.fields.every((field) => field.reasons.includes('no_text_layer'));
}

export interface FieldMarkInfo {
  readonly level: FieldLevel;
  readonly reason: LoweringReason | 'unconfirmed' | undefined;
}

export type Marks = Partial<Record<FieldName, FieldMarkInfo>>;

/**
 * The marks of a receipt: one per proposed field that the server still reports as `unchanged` and that `untouched` says the person
 * has not changed in the form (the mark comes back when they restore the text). A run that was not applied has no marks.
 */
export function marksOf(extraction: Extraction | null, untouched: (name: FieldName) => boolean): Marks {
  if (extraction === null || extraction.method !== 'model' || extraction.outcome !== 'applied') return {};
  const noTextLayerSaidOnce = allWithoutTextLayer(extraction);
  const marks: Marks = {};
  for (const field of extraction.fields) {
    if (!field.unchanged || !untouched(field.name)) continue;
    marks[field.name] = { level: field.level, reason: tellingReason(field, { noTextLayerSaidOnce }) };
  }
  return marks;
}

/** How many of the marks ask for a look (`check`, `doubt`); `supported` is quiet. A field with a mark on two inputs (`servicePeriod`) counts once. */
export function marksToLookAt(marks: Marks): number {
  return Object.values(marks).filter((mark) => mark.level !== 'supported').length;
}

/**
 * The fields of a run that still hold the proposed value and ask for a look. The note stands outside the form and cannot know what the
 * person typed since, so it counts the marks the page draws for a receipt nobody has edited: the same `marksOf`, never a count of its own.
 */
export function fieldsToLookAt(run: ModelRun): number {
  return marksToLookAt(marksOf(run, () => true));
}

export type StatedTotals = { readonly net?: number; readonly tax?: number; readonly gross?: number };

type Totalled = Pick<ReceiptDetail, 'extraction' | 'lines' | 'netTotal' | 'taxTotal' | 'grossTotal'>;

/**
 * The totals the document states (ADR-0057 section 1), as far as a run read them and the receipt still holds them. For a model run: each
 * total that is among its proposed fields and still unchanged (this is also where its mark belongs). For a structured e-invoice: the totals
 * that differ from the lines or stand without lines (equal to the lines they say nothing the lines do not). Null: nothing to show.
 */
export function statedTotalsOf(receipt: Totalled): StatedTotals | null {
  const run = receipt.extraction;
  if (run === null || (run.method === 'model' && run.outcome !== 'applied')) return null;
  const sums = { net: receipt.lines.reduce((total, line) => total + line.net, 0), tax: receipt.lines.reduce((total, line) => total + line.tax, 0) };
  const held = { net: receipt.netTotal, tax: receipt.taxTotal, gross: receipt.grossTotal };
  const lineSum = { net: sums.net, tax: sums.tax, gross: sums.net + sums.tax };
  const stated: { net?: number; tax?: number; gross?: number } = {};
  for (const key of ['net', 'tax', 'gross'] as const) {
    const value = held[key];
    if (value === null) continue;
    if (run.method === 'model') {
      if (run.fields.some((field) => field.name === `${key}Total` && field.unchanged)) stated[key] = value;
    } else if (receipt.lines.length === 0 || value !== lineSum[key]) {
      stated[key] = value;
    }
  }
  return Object.keys(stated).length === 0 ? null : stated;
}

/** The model can read these files (the server's own list: PDF, JPEG, PNG). */
export const modelReadable = (mimeType: string | null | undefined): boolean => mimeType === 'application/pdf' || mimeType === 'image/jpeg' || mimeType === 'image/png';

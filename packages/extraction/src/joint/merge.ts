/**
 * The joint reading (ADR-0060 section 4, slice 3): what the rules read from the text layer of a PDF and what the model read from the same document, put together per
 * field. A pure function over two predictions; no network, no model, no file.
 *
 *  - Both read the same value (after normalisation): the rules' spelling, `readers_agree`, and a confidence of at least 0.9.
 *  - Both read different values: the rules' value, `readers_differ`, the rules' confidence (the page asks for a look).
 *  - Only the rules read one: the rules' value, `read_by_rules`.
 *  - Only the model read one: the model's field, unchanged.
 *
 * The amounts (net, tax, gross, tax breakdown) are one block, taken whole from one reader: never a net of one with a gross of the other.
 * The supplier's name is never the rules' guess; it is the model's (or, in the receipts package, the books').
 */
import type { Prediction } from '../schema.js';

/** Changes with every change of how the two readings are put together; stored with the run (together with the version of the rules). */
export const JOINT_VERSION = 'joint-4';

/**
 * The fields of a reading by rules that make it worth keeping (ADR-0060): the same test for a reading without a model and for one next to a model that failed.
 * The server (`rulesUseful` in `extraction-job.ts`, which does not load this package at start) and the benchmark apply it; a test holds the two together.
 */
export function rulesUseful(fields: object): boolean {
  return ['gross', 'issueDate', 'documentNumber', 'supplierVatId'].some((name) => (fields as Record<string, { value?: unknown } | undefined>)[name]?.value != null);
}

/** The three reasons this function adds. */
export const JOINT_REASONS = ['readers_agree', 'readers_differ', 'read_by_rules'] as const;

/** A value of the two readers agree on is at least this sure (the level `supported` of ADR-0030). */
const AGREE_CONFIDENCE = 0.9;
const SIGN_INFERRED_CAP = 0.5;
const MAX_REASONS = 16;
/** Negative check reasons carried from either side: agreement must never hide a broken check or boost it to `supported`. */
const NEGATIVE_REASONS: ReadonlySet<string> = new Set([
  'arithmetic_failed',
  'date_order_broken',
  'kind_sign_mismatch',
  'format_invalid',
]);
const DATE_FIELDS: ReadonlySet<string> = new Set(['issueDate', 'dueDate', 'serviceDate']);

interface Field {
  value: unknown;
  confidence?: number | undefined;
  reasons?: string[] | undefined;
}
type Fields = Record<string, Field | undefined>;

const hasValue = (field: Field | undefined): field is Field => field !== undefined && field.value !== null && field.value !== undefined;
const reasonsOf = (field: Field | undefined): string[] => [...(field?.reasons ?? [])];
const withReason = (field: Field, extra: string): string[] => [...new Set([...reasonsOf(field), extra])].slice(-MAX_REASONS);
const inferred = (...fields: (Field | undefined)[]): boolean => fields.some((field) => field?.reasons?.includes('sign_inferred') === true);

const letters = (value: unknown): string => String(value).replace(/[^\p{L}\p{N}]+/gu, '').toUpperCase();
const exact = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner) ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : inner,
  );

type Normaliser = (value: unknown) => string;
const NORMALISER: Readonly<Record<string, Normaliser>> = {
  documentNumber: letters,
  supplierVatId: letters,
  iban: letters,
  paymentReference: letters,
};

function agreed(rules: Field, model: Field, keepConfidence: boolean, fieldName?: string): Field {
  const carried = reasonsOf(model).filter((reason) => NEGATIVE_REASONS.has(reason));
  const reasons = [...new Set([...reasonsOf(rules), ...carried, 'readers_agree'])].slice(-MAX_REASONS);
  const hasNegative = reasons.some((reason) => NEGATIVE_REASONS.has(reason));
  const hasSignInferred = rules.reasons?.includes('sign_inferred') === true || model.reasons?.includes('sign_inferred') === true;
  const unlabelledDate =
    fieldName !== undefined &&
    DATE_FIELDS.has(fieldName) &&
    rules.reasons?.includes('role_unknown') === true &&
    model.reasons?.includes('role_unknown') === true &&
    !rules.reasons.includes('only_on_document') &&
    !model.reasons.includes('only_on_document');
  let confidence: number | undefined;
  if (hasNegative) {
    const defined = [rules.confidence, model.confidence].filter((c): c is number => c !== undefined);
    confidence = defined.length === 0 ? undefined : Math.min(...defined);
  } else if (keepConfidence || hasSignInferred || unlabelledDate) {
    confidence = rules.confidence;
  } else {
    confidence = Math.max(rules.confidence ?? 0, model.confidence ?? 0, AGREE_CONFIDENCE);
  }
  return {
    value: rules.value,
    confidence,
    reasons,
  };
}
const differed = (rules: Field): Field => ({ value: rules.value, confidence: rules.confidence, reasons: withReason(rules, 'readers_differ') });
const byRulesOnly = (rules: Field): Field => ({ value: rules.value, confidence: rules.confidence, reasons: withReason(rules, 'read_by_rules') });
/** A field without keys that are `undefined` (the schema is strict about them only in `exactOptionalPropertyTypes` tools). */
const clean = (field: Field): Field => {
  const { value, confidence, reasons } = field;
  return { value, ...(confidence !== undefined && { confidence }), ...(reasons !== undefined && { reasons }) };
};

/** One field read by one or both readers. */
function mergeField(name: string, rules: Field | undefined, model: Field | undefined): Field | undefined {
  if (!hasValue(rules)) return model ?? rules;
  if (!hasValue(model)) return clean(byRulesOnly(rules));
  const normalise = NORMALISER[name] ?? exact;
  if (normalise(rules.value) === normalise(model.value)) return clean(agreed(rules, model, rules.reasons?.includes('sign_inferred') === true, name));
  return clean(differed(rules));
}

const SCALARS = ['supplierVatId', 'documentNumber', 'issueDate', 'serviceDate', 'dueDate', 'currency', 'iban', 'paymentReference'] as const;
const AMOUNTS = ['net', 'tax', 'gross'] as const;

interface Row {
  rateBp: number;
  base: number;
  tax: number;
  subject?: string | undefined;
}
const rowsOf = (field: Field | undefined): Row[] => (Array.isArray(field?.value) ? (field.value as Row[]) : []);

/** The breakdown as a set: the rows by rate, base and tax (their subject and order do not count). */
const breakdownKey = (rows: readonly Row[], absolute: boolean): string =>
  rows
    .map((row) => `${row.rateBp}:${absolute ? Math.abs(row.base) : row.base}:${absolute ? Math.abs(row.tax) : row.tax}`)
    .sort()
    .join('|');

/** The amounts of the rules against the amounts of the model; the rules hold a tax breakdown, so the block is theirs. */
function rulesBlock(rules: Fields, model: Fields, out: Fields): void {
  for (const name of AMOUNTS) {
    const ours = rules[name];
    if (!hasValue(ours)) continue;
    const theirs = model[name];
    if (!hasValue(theirs)) {
      out[name] = clean(byRulesOnly(ours));
      continue;
    }
    const absolute = inferred(ours, theirs);
    const same = absolute ? Math.abs(ours.value as number) === Math.abs(theirs.value as number) : ours.value === theirs.value;
    out[name] = clean(same ? agreed(ours, theirs, absolute) : differed(ours));
  }
  const ours = rules['taxBreakdown'];
  if (!hasValue(ours)) return;
  const theirs = model['taxBreakdown'];
  const ourRows = rowsOf(ours);
  const theirRows = rowsOf(theirs);
  let field: Field;
  if (theirRows.length === 0) field = byRulesOnly(ours);
  else {
    const absolute = inferred(ours, theirs);
    field = breakdownKey(ourRows, absolute) === breakdownKey(theirRows, absolute) ? agreed(ours, theirs as Field, absolute) : differed(ours);
  }
  // What was bought exists only in the model's rows (and its subject of the whole document): carry it to the row of the same rate.
  const documentSubject = typeof model['subject']?.value === 'string' ? (model['subject'].value as string) : undefined;
  const rows = ourRows.map((row) => {
    const sameRate = ourRows.filter((candidate) => candidate.rateBp === row.rateBp).length === 1 ? theirRows.filter((candidate) => candidate.rateBp === row.rateBp) : [];
    const subject =
      (sameRate.length === 1 ? sameRate[0]?.subject : undefined) ??
      (ourRows.length === 1 && theirRows.length === 1 ? theirRows[0]?.subject : undefined) ??
      (ourRows.length === 1 ? documentSubject : undefined);
    return { ...row, ...(row.subject === undefined && subject !== undefined && { subject }) };
  });
  out['taxBreakdown'] = clean({ ...field, value: rows });
}

/** Puts the reading of the rules and the reading of the model together (see the file comment). */
export function mergeReadings(rules: Prediction, model: Prediction): Prediction {
  const r = rules.fields as Fields;
  const m = model.fields as Fields;
  const out: Fields = {};

  for (const name of SCALARS) {
    const merged = mergeField(name, r[name], m[name]);
    if (merged !== undefined) out[name] = merged;
  }

  // The amounts: one block, from one reader.
  const rulesBreakdown = rowsOf(r['taxBreakdown']).length > 0;
  let amountsFromModel = false;
  const takeModelBlock = (): void => {
    for (const name of [...AMOUNTS, 'taxBreakdown']) if (m[name] !== undefined) out[name] = m[name];
    amountsFromModel = true;
  };
  // The rules found no tax on the document (`no_tax_shown`), the model read one: the rules may have missed it, so neither their amounts nor their note stand.
  const modelTax = ((m['tax']?.value as number | null | undefined) ?? 0) !== 0 || rowsOf(m['taxBreakdown']).some((row) => row.tax !== 0);
  const taxMissed = modelTax && r['taxBreakdown']?.reasons?.includes('no_tax_shown') === true;
  if (taxMissed) takeModelBlock();
  else if (rulesBreakdown) rulesBlock(r, m, out);
  else if (hasValue(r['gross'])) {
    const ours = r['gross'];
    const theirs = m['gross'];
    if (!hasValue(theirs)) {
      for (const name of AMOUNTS) if (hasValue(r[name])) out[name] = clean(byRulesOnly(r[name] as Field));
    } else {
      const absolute = inferred(ours, theirs);
      const same = absolute ? Math.abs(ours.value as number) === Math.abs(theirs.value as number) : ours.value === theirs.value;
      if (same) {
        takeModelBlock();
        const mergedGross = agreed({ ...theirs }, ours, absolute, 'gross');
        const rulesInferredSignDiffers =
          ours.reasons?.includes('sign_inferred') === true &&
          Math.sign(ours.value as number) !== Math.sign(theirs.value as number);
        out['gross'] = clean(
          rulesInferredSignDiffers
            ? {
                ...mergedGross,
                confidence: Math.min(mergedGross.confidence ?? SIGN_INFERRED_CAP, SIGN_INFERRED_CAP),
                reasons: withReason(mergedGross, 'sign_inferred'),
              }
            : mergedGross,
        );
      } else {
        out['gross'] = clean(differed(ours));
        for (const name of ['net', 'tax'] as const) if (hasValue(r[name])) out[name] = clean(byRulesOnly(r[name] as Field));
      }
    }
  } else takeModelBlock();

  // The kind: the sign belongs to the amounts. When they come from the model and exactly one of the kinds is a credit note, the model's kind stands.
  const rulesKind = r['documentKind'];
  const modelKind = m['documentKind'];
  if (amountsFromModel && hasValue(rulesKind) && hasValue(modelKind) && rulesKind.value !== modelKind.value && (rulesKind.value === 'credit_note') !== (modelKind.value === 'credit_note')) {
    out['documentKind'] = clean({ ...modelKind, reasons: withReason(modelKind, 'readers_differ') });
  } else {
    const merged = mergeField('documentKind', rulesKind, modelKind);
    if (merged !== undefined) out['documentKind'] = merged;
  }

  // The tax note: from either (the rules' first); never compared.
  const note = taxMissed ? m['taxNote'] : hasValue(r['taxNote']) ? r['taxNote'] : m['taxNote'];
  if (note !== undefined) out['taxNote'] = note;

  // The word "Gutschrift" somewhere in the text: only the rules look for it.
  if (r['creditWord'] !== undefined) out['creditWord'] = r['creditWord'];

  // What only the model knows, and the name: the model's, never the rules' guess.
  for (const name of ['supplierName', 'supplierAddress', 'subject', 'lines']) if (m[name] !== undefined) out[name] = m[name];
  // What was bought, in the word the rules found (a parking ticket without tax), when the model read none.
  if (!hasValue(out['subject']) && hasValue(r['subject'])) out['subject'] = r['subject'];

  return { fields: out } as Prediction;
}

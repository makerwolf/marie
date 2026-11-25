/**
 * Metrics exactly as defined in docs/AI.md 6.5. Pure functions; the decisions
 * on edge cases are written down here and in docs/spikes/0006-bench-seed-notes.md.
 *
 * Counting rules for one (document, field) pair, with T the truth and P the
 * extractor's statement:
 *  - T null,  P null or absent         -> correct   (nothing there, nothing claimed)
 *  - T null,  P a value                -> wrong     (invented value)
 *  - T value, P null or absent         -> missing   (counts as incorrect)
 *  - T value, P a value, canonical equal -> correct
 *  - T value, P a value, different     -> wrong
 * Every pair counts in the denominator of its field, so fields that are often
 * null on the documents reward extractors that stay silent. The per-field
 * report therefore also gives the accuracy over the documents where the field
 * is present.
 *
 * Confidence: a pair has a confidence only if the extractor stated a value
 * (including an explicit null) with a confidence. Pairs without confidence are
 * left out of the calibration error and can never be accepted automatically.
 */
import { canonical, normaliseAddress, normaliseText } from './normalise.js';
import { BOOKING_CRITICAL_FIELDS, FIELD_NAMES, type FieldName, type Prediction, type Receipt } from './schema.js';

export type Outcome = 'correct' | 'wrong' | 'missing';

export interface ScoredField {
  readonly outcome: Outcome;
  readonly confidence: number | null;
  /** ANLS similarity for the free-text fields, otherwise null. */
  readonly similarity: number | null;
}

export type ScoredFields = Record<FieldName, ScoredField>;

export interface ScoredDocument {
  readonly id: string;
  readonly tags: readonly string[];
  readonly split: string;
  readonly fields: ScoredFields;
}

/** Weights of the weighted mean field accuracy. Booking-critical and identifying fields weigh more. */
export const FIELD_WEIGHTS: Readonly<Record<FieldName, number>> = {
  supplierName: 3,
  supplierVatId: 2,
  supplierAddress: 1,
  documentNumber: 2,
  issueDate: 3,
  serviceDate: 1,
  dueDate: 1,
  currency: 2,
  net: 2,
  tax: 2,
  gross: 3,
  taxBreakdown: 3,
  iban: 1,
  paymentReference: 1,
  documentKind: 1,
  lines: 1,
};

export const ANLS_THRESHOLD = 0.5;
export const CALIBRATION_BINS = 10;
export const DEFAULT_TARGET_PRECISION = 0.995;
export const ANLS_FIELDS = ['supplierName', 'supplierAddress'] as const satisfies readonly FieldName[];

export function levenshtein(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const current = [i];
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      current[j] = Math.min((previous[j] as number) + 1, (current[j - 1] as number) + 1, (previous[j - 1] as number) + cost);
    }
    previous = current;
  }
  return previous[y.length] as number;
}

/**
 * Normalised edit similarity as in ANLS: NL = distance / max length;
 * score = 1 - NL if NL < threshold, else 0. Two empty strings score 1.
 */
export function anls(truth: string, predicted: string, threshold = ANLS_THRESHOLD): number {
  const longest = Math.max(Array.from(truth).length, Array.from(predicted).length);
  if (longest === 0) return 1;
  const nl = levenshtein(truth, predicted) / longest;
  return nl < threshold ? 1 - nl : 0;
}

type AnyValue = Receipt[FieldName];

/** Compares one field. `predicted` is `undefined` when the extractor made no statement. */
export function scoreField(
  field: FieldName,
  truth: AnyValue,
  predicted: { value: AnyValue; confidence?: number | undefined } | undefined,
): ScoredField {
  const truthKey = canonical(field, truth as never);
  const predictedKey = predicted === undefined ? null : canonical(field, predicted.value as never);
  const outcome: Outcome =
    truthKey === null ? (predictedKey === null ? 'correct' : 'wrong') : predictedKey === null ? 'missing' : predictedKey === truthKey ? 'correct' : 'wrong';

  let similarity: number | null = null;
  if (field === 'supplierName' || field === 'supplierAddress') {
    if (truthKey === null) similarity = predictedKey === null ? 1 : 0;
    else if (predictedKey === null) similarity = 0;
    else {
      const normalise = field === 'supplierName' ? normaliseText : normaliseAddress;
      similarity = anls(normalise(truth as string), normalise(predicted?.value as string));
    }
  }
  return { outcome, confidence: predicted?.confidence ?? null, similarity };
}

export function scoreDocument(truth: Receipt, prediction: Prediction): ScoredFields {
  const fields = {} as Record<FieldName, ScoredField>;
  const given = prediction.fields as Partial<Record<FieldName, { value: AnyValue; confidence?: number | undefined }>>;
  for (const name of FIELD_NAMES) fields[name] = scoreField(name, truth[name], given[name]);
  return fields;
}

export function isDocumentCorrect(fields: ScoredFields): boolean {
  return BOOKING_CRITICAL_FIELDS.every((name) => fields[name].outcome === 'correct');
}

export interface Item {
  readonly confidence: number | null;
  readonly correct: boolean;
}

export interface CalibrationBin {
  readonly lower: number;
  readonly upper: number;
  readonly count: number;
  readonly meanConfidence: number | null;
  readonly accuracy: number | null;
}

export interface Calibration {
  readonly ece: number | null;
  readonly items: number;
  readonly bins: readonly CalibrationBin[];
}

/**
 * Expected calibration error with equal-width bins on [0, 1] (the last bin
 * includes 1.0): sum over bins of (n_bin / N) * |accuracy - mean confidence|,
 * over the items that have a confidence. Null if there are none.
 */
export function expectedCalibrationError(items: readonly Item[], binCount = CALIBRATION_BINS): Calibration {
  const stated = items.filter((item): item is { confidence: number; correct: boolean } => item.confidence !== null);
  const sums = Array.from({ length: binCount }, () => ({ count: 0, confidence: 0, correct: 0 }));
  for (const item of stated) {
    const index = Math.min(binCount - 1, Math.floor(item.confidence * binCount));
    const bin = sums[index] as { count: number; confidence: number; correct: number };
    bin.count += 1;
    bin.confidence += item.confidence;
    bin.correct += item.correct ? 1 : 0;
  }
  let ece = 0;
  const bins = sums.map((bin, index): CalibrationBin => {
    const meanConfidence = bin.count === 0 ? null : bin.confidence / bin.count;
    const accuracy = bin.count === 0 ? null : bin.correct / bin.count;
    if (meanConfidence !== null && accuracy !== null) ece += (bin.count / stated.length) * Math.abs(accuracy - meanConfidence);
    return { lower: index / binCount, upper: (index + 1) / binCount, count: bin.count, meanConfidence, accuracy };
  });
  return { ece: stated.length === 0 ? null : ece, items: stated.length, bins };
}

export interface Automation {
  readonly targetPrecision: number;
  /** Lowest confidence threshold at which the accepted items meet the target; null if no threshold does. */
  readonly threshold: number | null;
  readonly accepted: number;
  readonly total: number;
  /** accepted / total, over all items including those without a confidence. */
  readonly share: number;
  /** Precision of the accepted items at that threshold. */
  readonly precision: number | null;
}

/**
 * Automation rate at fixed precision: among the distinct stated confidences,
 * the lowest threshold t such that the items with confidence >= t are correct
 * with at least `targetPrecision`; reports the share of all items accepted.
 * Precision is not monotone in t, so the largest accepted set that meets the
 * target wins. Items without a confidence are never accepted.
 */
export function automationAtPrecision(items: readonly Item[], targetPrecision = DEFAULT_TARGET_PRECISION): Automation {
  const total = items.length;
  const stated = items
    .filter((item): item is { confidence: number; correct: boolean } => item.confidence !== null)
    .sort((a, b) => b.confidence - a.confidence);
  let best: { threshold: number; accepted: number; precision: number } | null = null;
  let accepted = 0;
  let correct = 0;
  for (let i = 0; i < stated.length; i++) {
    const item = stated[i] as { confidence: number; correct: boolean };
    accepted += 1;
    correct += item.correct ? 1 : 0;
    const next = stated[i + 1];
    if (next !== undefined && next.confidence === item.confidence) continue; // finish the group of equal confidences
    const precision = correct / accepted;
    if (precision >= targetPrecision - 1e-12) best = { threshold: item.confidence, accepted, precision };
  }
  return {
    targetPrecision,
    threshold: best?.threshold ?? null,
    accepted: best?.accepted ?? 0,
    total,
    share: total === 0 || best === null ? 0 : best.accepted / total,
    precision: best?.precision ?? null,
  };
}

export interface FieldMetrics {
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number | null;
  /** Documents where the field is not null in the truth, and how many of them are right. */
  readonly presentTotal: number;
  readonly presentCorrect: number;
  readonly presentAccuracy: number | null;
}

export interface Metrics {
  readonly documents: number;
  readonly fields: Readonly<Record<FieldName, FieldMetrics>>;
  /** Sum of weight * field accuracy over the sum of weights (FIELD_WEIGHTS). */
  readonly weightedFieldAccuracy: number | null;
  readonly documentAccuracy: number | null;
  /** Share of documents whose tax breakdown matches as a set of (rate, base, tax). */
  readonly taxBreakdownAccuracy: number | null;
  readonly anls: Readonly<Record<(typeof ANLS_FIELDS)[number], number | null>>;
  readonly calibration: Calibration;
  readonly automation: { readonly fields: Automation; readonly documents: Automation };
}

export interface MetricOptions {
  readonly targetPrecision?: number;
}

function ratio(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

/** `truthPresent[i]` is not needed here: presence is carried by the truth, so the caller passes it per document. */
export interface MetricDocument extends ScoredDocument {
  readonly present: Readonly<Record<FieldName, boolean>>;
}

export function computeMetrics(documents: readonly MetricDocument[], options: MetricOptions = {}): Metrics {
  const target = options.targetPrecision ?? DEFAULT_TARGET_PRECISION;
  const fields = {} as Record<FieldName, FieldMetrics>;
  const fieldItems: Item[] = [];
  for (const name of FIELD_NAMES) {
    let correct = 0;
    let presentTotal = 0;
    let presentCorrect = 0;
    for (const doc of documents) {
      const scored = doc.fields[name];
      const ok = scored.outcome === 'correct';
      if (ok) correct += 1;
      if (doc.present[name]) {
        presentTotal += 1;
        if (ok) presentCorrect += 1;
      }
      fieldItems.push({ confidence: scored.confidence, correct: ok });
    }
    fields[name] = {
      total: documents.length,
      correct,
      accuracy: ratio(correct, documents.length),
      presentTotal,
      presentCorrect,
      presentAccuracy: ratio(presentCorrect, presentTotal),
    };
  }

  let weighted = 0;
  let weights = 0;
  for (const name of FIELD_NAMES) {
    const accuracy = fields[name].accuracy;
    if (accuracy === null) continue;
    weighted += FIELD_WEIGHTS[name] * accuracy;
    weights += FIELD_WEIGHTS[name];
  }

  const documentItems: Item[] = documents.map((doc) => {
    const confidences = BOOKING_CRITICAL_FIELDS.map((name) => doc.fields[name].confidence);
    const complete = confidences.every((c): c is number => c !== null);
    return { confidence: complete ? Math.min(...(confidences as number[])) : null, correct: isDocumentCorrect(doc.fields) };
  });

  const meanSimilarity = (name: (typeof ANLS_FIELDS)[number]): number | null => {
    if (documents.length === 0) return null;
    return documents.reduce((sum, doc) => sum + (doc.fields[name].similarity ?? 0), 0) / documents.length;
  };

  return {
    documents: documents.length,
    fields,
    weightedFieldAccuracy: weights === 0 ? null : weighted / weights,
    documentAccuracy: ratio(documentItems.filter((item) => item.correct).length, documents.length),
    taxBreakdownAccuracy: fields.taxBreakdown.accuracy,
    anls: { supplierName: meanSimilarity('supplierName'), supplierAddress: meanSimilarity('supplierAddress') },
    calibration: expectedCalibrationError(fieldItems),
    automation: { fields: automationAtPrecision(fieldItems, target), documents: automationAtPrecision(documentItems, target) },
  };
}

export function presenceOf(truth: Receipt): Record<FieldName, boolean> {
  const present = {} as Record<FieldName, boolean>;
  for (const name of FIELD_NAMES) present[name] = truth[name] !== null;
  return present;
}

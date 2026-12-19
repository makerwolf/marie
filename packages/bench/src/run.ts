/**
 * The runner: privacy guard, per-document scoring, aggregation, result file.
 */
import { readFile } from 'node:fs/promises';
import { mimeTypeOf, selectSplit, type Dataset, type LabelMode, type LabelStatus, type Privacy, type Split } from './dataset.js';
import type { Extractor, ExtractorLocation, ModelUsage } from './extractor.js';
import { computeMetrics, DEFAULT_TARGET_PRECISION, isDocumentCorrect, presenceOf, scoreDocument, type Metrics, type MetricDocument, type Outcome } from './metrics.js';
import { FIELD_NAMES, PredictionSchema, type FieldName, type Prediction } from './schema.js';

export class PrivacyViolationError extends Error {
  override readonly name = 'PrivacyViolationError';
}

/**
 * Cloud extractors may only run on synthetic data sets (docs/AI.md 6.3), with one exception the owner of a private set makes in its manifest:
 * a non-local extractor that states the host it sends to (`host`) may read the set when `allowedHosts` of the manifest holds exactly that host.
 * There is no command-line switch and no environment variable. Anything that is not explicitly `local` counts as cloud, so a mislabelled extractor is refused too.
 */
export function assertPrivacyAllowed(location: ExtractorLocation, privacy: Privacy, target: { readonly host?: string | undefined; readonly allowedHosts?: readonly string[] | undefined } = {}): void {
  if (location === 'local' || privacy === 'synthetic') return;
  const { host, allowedHosts } = target;
  if (host === undefined) {
    throw new PrivacyViolationError(
      `Refusing to run a cloud extractor on the "${privacy}" data set: the extractor states no host it sends documents to, and only synthetic data sets may be sent to an unnamed cloud provider.`,
    );
  }
  if (allowedHosts === undefined || !allowedHosts.includes(host)) {
    throw new PrivacyViolationError(
      `Refusing to run a cloud extractor on the "${privacy}" data set: the host "${host}" is not in allowedHosts of the manifest (the manifest of the set must name the host).`,
    );
  }
}

export interface FieldResult {
  readonly outcome: Outcome;
  readonly confidence: number | null;
  readonly similarity: number | null;
  /** Codes of the checks behind the confidence (no values: kept for private data sets too). */
  readonly reasons?: readonly string[];
  /** Left out of the result file for private data sets. */
  readonly truth?: unknown;
  readonly predicted?: unknown;
}

export interface DocumentResult {
  readonly id: string;
  readonly tags: readonly string[];
  readonly split: Split;
  readonly durationMs: number;
  /** Token counts of the model call, for an extractor that reports them (an API; absent for a local model). */
  readonly usage?: ModelUsage;
  /** The extractor threw or returned something that is not a valid prediction; every field then counts as missing. */
  readonly failed: boolean;
  /** Only for synthetic data sets: error text can quote document content. */
  readonly error?: string;
  /** Null if no booking-critical field of the document is labelled. */
  readonly documentCorrect: boolean | null;
  readonly fields: Readonly<Record<FieldName, FieldResult>>;
}

export interface BenchResult {
  readonly schemaVersion: 1;
  readonly dataset: { readonly name: string; readonly version: string; readonly privacy: Privacy; readonly labelStatus: LabelStatus;
    /** Which labels were scored (see `LabelMode`). */
    readonly labels: LabelMode;
    /** Scored documents whose labels were checked by a person. */
    readonly verified: { readonly count: number; readonly total: number };
  };
  readonly extractor: { readonly id: string; readonly version: string; readonly location: ExtractorLocation; readonly host?: string; readonly details?: Readonly<Record<string, unknown>> };
  /** Present when the run covered only the first documents of the selection (`--limit`). */
  readonly limited?: { readonly limit: number; readonly selected: number };
  readonly date: string;
  readonly split: Split | 'all';
  readonly metrics: {
    readonly overall: Metrics;
    readonly byTag: Readonly<Record<string, Metrics>>;
    readonly bySplit: Readonly<Record<string, Metrics>>;
  };
  /** Only when a document has token counts: the time per document and the sums of the counts. */
  readonly performance?: Performance;
  readonly documents: readonly DocumentResult[];
}

export interface Performance {
  /** Median and 90th percentile (nearest rank) of `durationMs` over the documents. */
  readonly durationMs: { readonly median: number; readonly p90: number };
  /** Sums over the documents that have counts; a count a response did not carry is taken as 0. */
  readonly tokens: { readonly documents: number; readonly prompt: number; readonly cached: number; readonly completion: number; readonly reasoning: number };
}

/** Median (mean of the two middle values for an even count) and 90th percentile (nearest rank). Null without values. */
export function medianAndP90(values: readonly number[]): { median: number; p90: number } | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  return { median, p90: sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.9 * sorted.length) - 1))] as number };
}

export function performanceOf(documents: readonly Pick<DocumentResult, 'durationMs' | 'usage'>[]): Performance | undefined {
  const withUsage = documents.filter((d) => d.usage !== undefined);
  const time = medianAndP90(documents.map((d) => d.durationMs));
  if (withUsage.length === 0 || time === null) return undefined;
  const sum = (pick: (u: ModelUsage) => number | null): number => withUsage.reduce((total, d) => total + (pick(d.usage as ModelUsage) ?? 0), 0);
  return {
    durationMs: { median: time.median, p90: time.p90 },
    tokens: { documents: withUsage.length, prompt: sum((u) => u.promptTokens), cached: sum((u) => u.cachedTokens), completion: sum((u) => u.completionTokens), reasoning: sum((u) => u.reasoningTokens) },
  };
}

export interface RunOptions {
  readonly dataset: Dataset;
  readonly extractor: Extractor;
  readonly split?: Split | 'all';
  /** ISO timestamp written into the result; passed in so that runs are reproducible. */
  readonly date: string;
  readonly targetPrecision?: number;
  /** Only the first n documents of the selected split, in manifest order. */
  readonly limit?: number;
  /** Monotonic clock in milliseconds. Defaults to performance.now(). */
  readonly now?: () => number;
}

function group<T>(items: readonly T[], keys: (item: T) => readonly string[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    for (const key of keys(item)) {
      const list = groups.get(key);
      if (list === undefined) groups.set(key, [item]);
      else list.push(item);
    }
  }
  return new Map([...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export async function runBenchmark(options: RunOptions): Promise<BenchResult> {
  const { dataset, extractor } = options;
  const privacy = dataset.manifest.privacy;
  // First thing, before any document is read.
  assertPrivacyAllowed(extractor.location, privacy, { host: extractor.host, allowedHosts: dataset.manifest.allowedHosts });

  const now = options.now ?? (() => performance.now());
  const split = options.split ?? 'all';
  const keepContent = privacy === 'synthetic';
  const selected = selectSplit(dataset, split);
  if (options.limit !== undefined && !(Number.isInteger(options.limit) && options.limit >= 1)) throw new Error('limit must be a positive integer');
  const documents = options.limit === undefined ? selected : selected.slice(0, options.limit);
  await extractor.prepare?.();

  const results: DocumentResult[] = [];
  const metricDocs: MetricDocument[] = [];
  for (const doc of documents) {
    const bytes = await readFile(doc.filePath);
    const started = now();
    let prediction: Prediction = { fields: {} };
    let failed = false;
    let error: string | undefined;
    let usage: ModelUsage | null = null;
    try {
      const input = { path: doc.filePath, bytes, mimeType: mimeTypeOf(doc.filePath) };
      let raw: unknown;
      if (extractor.extractWithUsage === undefined) raw = await extractor.extract(input);
      else {
        const reading = await extractor.extractWithUsage(input);
        raw = reading.prediction;
        usage = reading.usage;
      }
      const parsed = PredictionSchema.safeParse(raw);
      if (parsed.success) prediction = parsed.data;
      else {
        failed = true;
        error = 'invalid prediction: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      }
    } catch (cause) {
      failed = true;
      error = cause instanceof Error ? cause.message : String(cause);
    }
    const durationMs = Math.max(0, now() - started);

    const scored = scoreDocument(doc.truth, prediction, doc.unlabelled);
    const fields = {} as Record<FieldName, FieldResult>;
    for (const name of FIELD_NAMES) {
      const s = scored[name];
      const reasons = prediction.fields[name]?.reasons;
      const base = { outcome: s.outcome, confidence: s.confidence, similarity: s.similarity, ...(reasons === undefined ? {} : { reasons }) };
      fields[name] = keepContent ? { ...base, truth: doc.truth[name], predicted: prediction.fields[name]?.value ?? null } : base;
    }
    results.push({
      id: doc.entry.id,
      tags: doc.entry.tags,
      split: doc.entry.split,
      durationMs,
      ...(usage === null ? {} : { usage }),
      failed,
      ...(keepContent && error !== undefined ? { error } : {}),
      documentCorrect: isDocumentCorrect(scored),
      fields,
    });
    metricDocs.push({ id: doc.entry.id, tags: doc.entry.tags, split: doc.entry.split, fields: scored, present: presenceOf(doc.truth) });
  }

  const metricOptions = { targetPrecision: options.targetPrecision ?? DEFAULT_TARGET_PRECISION };
  const byTag: Record<string, Metrics> = {};
  for (const [tag, docs] of group(metricDocs, (d) => d.tags)) byTag[tag] = computeMetrics(docs, metricOptions);
  const bySplit: Record<string, Metrics> = {};
  for (const [name, docs] of group(metricDocs, (d) => [d.split])) bySplit[name] = computeMetrics(docs, metricOptions);

  const measured = performanceOf(results);
  return {
    schemaVersion: 1,
    dataset: {
      name: dataset.manifest.name,
      version: dataset.manifest.version,
      privacy,
      labelStatus: dataset.manifest.labelStatus,
      labels: dataset.labels,
      verified: { count: documents.filter((d) => d.verified).length, total: documents.length },
    },
    extractor: { id: extractor.id, version: extractor.version, location: extractor.location, ...(extractor.host === undefined ? {} : { host: extractor.host }), ...(extractor.describe === undefined ? {} : { details: extractor.describe() }) },
    ...(options.limit !== undefined && options.limit < selected.length ? { limited: { limit: options.limit, selected: selected.length } } : {}),
    date: options.date,
    split,
    metrics: { overall: computeMetrics(metricDocs, metricOptions), byTag, bySplit },
    ...(measured === undefined ? {} : { performance: measured }),
    documents: results,
  };
}

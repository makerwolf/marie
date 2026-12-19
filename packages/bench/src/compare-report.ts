/**
 * The comparison of result files (ADR-0063 section 3): per file the shares of right, wrong and missing values per field, the reason codes of the
 * joint reading, how often a confident field is wrong, failures, time, tokens and cost; and what "local first, external only where the local reading is
 * unsure" would have given. It works from outcomes, confidences and counts only, so it is fine for the result files of a private set.
 */
import { FIELD_NAMES, BOOKING_CRITICAL_FIELDS, type FieldName } from './schema.js';
import { medianAndP90, type BenchResult, type DocumentResult } from './run.js';

/** Euro per million tokens. */
export interface Prices {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

export const DEFAULT_HIGH_CONFIDENCE = 0.9;
export const COMPARED_REASONS = ['readers_agree', 'readers_differ', 'read_by_rules'] as const;

export interface FieldShares {
  readonly right: number;
  readonly wrong: number;
  readonly missing: number;
  /** Labelled documents: right + wrong + missing. */
  readonly total: number;
}

export interface Summary {
  readonly name: string;
  readonly extractor: string;
  readonly documents: number;
  readonly failed: number;
  readonly fields: Readonly<Record<FieldName, FieldShares>>;
  /** Of all (document, field) pairs that carry reason codes: how many carry each of the compared ones. */
  readonly reasons: { readonly pairs: number; readonly counts: Readonly<Record<(typeof COMPARED_REASONS)[number], number>> };
  /** Labelled fields with a confidence at or above `threshold`, and how many of them are wrong. */
  readonly highConfidence: { readonly threshold: number; readonly fields: number; readonly wrong: number };
  readonly seconds: { readonly median: number; readonly p90: number } | null;
  /** Per document that has counts; null when no document has. */
  readonly tokens: { readonly documents: number; readonly prompt: number; readonly cached: number; readonly completion: number; readonly reasoning: number } | null;
  readonly cost: { readonly total: number; readonly perDocument: number } | null;
}

export function summarise(result: BenchResult, options: { name: string; high?: number; prices?: Prices }): Summary {
  const threshold = options.high ?? DEFAULT_HIGH_CONFIDENCE;
  const fields = Object.fromEntries(FIELD_NAMES.map((n) => [n, { right: 0, wrong: 0, missing: 0, total: 0 }])) as Record<FieldName, { right: number; wrong: number; missing: number; total: number }>;
  const reasonCounts = { readers_agree: 0, readers_differ: 0, read_by_rules: 0 };
  let pairs = 0;
  let highFields = 0;
  let highWrong = 0;
  for (const doc of result.documents) {
    for (const name of FIELD_NAMES) {
      const f = doc.fields[name];
      if (f.reasons !== undefined && f.reasons.length > 0) {
        pairs += 1;
        for (const reason of COMPARED_REASONS) if (f.reasons.includes(reason)) reasonCounts[reason] += 1;
      }
      if (f.outcome === 'unlabelled') continue;
      const row = fields[name];
      row.total += 1;
      if (f.outcome === 'correct') row.right += 1;
      else if (f.outcome === 'wrong') row.wrong += 1;
      else row.missing += 1;
      if (f.confidence !== null && f.confidence >= threshold) {
        highFields += 1;
        if (f.outcome === 'wrong') highWrong += 1;
      }
    }
  }
  const withUsage = result.documents.filter((d) => d.usage !== undefined);
  const sum = (pick: (u: NonNullable<DocumentResult['usage']>) => number | null): number => withUsage.reduce((total, d) => total + (pick(d.usage as NonNullable<DocumentResult['usage']>) ?? 0), 0);
  const tokens = withUsage.length === 0 ? null : { documents: withUsage.length, prompt: sum((u) => u.promptTokens), cached: sum((u) => u.cachedTokens), completion: sum((u) => u.completionTokens), reasoning: sum((u) => u.reasoningTokens) };
  const time = medianAndP90(result.documents.map((d) => d.durationMs / 1000));
  let cost: Summary['cost'] = null;
  if (tokens !== null && options.prices !== undefined) {
    // prompt tokens include the cached ones; completion tokens include the reasoning ones
    const total = (Math.max(0, tokens.prompt - tokens.cached) * options.prices.input + tokens.cached * options.prices.cached + tokens.completion * options.prices.output) / 1_000_000;
    cost = { total, perDocument: total / tokens.documents };
  }
  return {
    name: options.name,
    extractor: `${result.extractor.id} ${result.extractor.version}`,
    documents: result.documents.length,
    failed: result.documents.filter((d) => d.failed).length,
    fields,
    reasons: { pairs, counts: reasonCounts },
    highConfidence: { threshold, fields: highFields, wrong: highWrong },
    seconds: time === null ? null : { median: time.median, p90: time.p90 },
    tokens,
    cost,
  };
}

const pct = (part: number, whole: number): string => (whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(1)} %`);
const num = (n: number): string => Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
const euro = (n: number): string => `${n < 0.01 ? n.toFixed(5) : n.toFixed(4)} EUR`;

export function formatSummaries(summaries: readonly Summary[]): string {
  const out: string[] = [];
  for (const s of summaries) {
    out.push(`== ${s.name}: ${s.extractor}`);
    out.push(`documents ${s.documents}, failed ${s.failed} (${pct(s.failed, s.documents)})`);
    out.push('field                right    wrong  missing   (labelled)');
    for (const name of FIELD_NAMES) {
      const f = s.fields[name];
      out.push(`${name.padEnd(20)} ${pct(f.right, f.total).padStart(7)} ${pct(f.wrong, f.total).padStart(8)} ${pct(f.missing, f.total).padStart(8)}   (${f.total})`);
    }
    out.push(`reason codes (of ${s.reasons.pairs} fields with reasons): ${COMPARED_REASONS.map((r) => `${r} ${pct(s.reasons.counts[r], s.reasons.pairs)}`).join(', ')}`);
    out.push(`confidence >= ${s.highConfidence.threshold}: ${s.highConfidence.wrong} wrong of ${s.highConfidence.fields} labelled fields (${pct(s.highConfidence.wrong, s.highConfidence.fields)})`);
    out.push(s.seconds === null ? 'time: n/a' : `time per document: median ${s.seconds.median.toFixed(1)} s, p90 ${s.seconds.p90.toFixed(1)} s`);
    if (s.tokens === null) out.push('tokens: none reported');
    else {
      const each = (n: number): string => num(n / (s.tokens as { documents: number }).documents);
      out.push(`tokens per document (${s.tokens.documents} documents): prompt ${each(s.tokens.prompt)} (cached ${each(s.tokens.cached)}), completion ${each(s.tokens.completion)} (reasoning ${each(s.tokens.reasoning)})`);
    }
    if (s.cost !== null) out.push(`cost: ${euro(s.cost.total)} in all, ${euro(s.cost.perDocument)} per document`);
    out.push('');
  }
  return out.join('\n');
}

export interface Mix {
  /** Documents present in both files. */
  readonly documents: number;
  readonly targetConfidence: number;
  /** Documents where the local reading failed or has a booking-critical field below the target (or without a confidence). */
  readonly leaving: number;
  readonly fields: Readonly<Record<FieldName, { readonly local: FieldShares; readonly external: FieldShares; readonly mix: FieldShares }>>;
}

const unsure = (doc: DocumentResult, target: number): boolean =>
  doc.failed || BOOKING_CRITICAL_FIELDS.some((name) => doc.fields[name].outcome !== 'unlabelled' && (doc.fields[name].confidence === null || (doc.fields[name].confidence as number) < target));

/**
 * What "local first, external only for a document where the local reading has a booking-critical field below the target confidence" would give:
 * those documents take the external reading, the others the local one. Documents are paired by id. A booking-critical field without a label does not make a document unsure.
 */
export function mixOf(local: BenchResult, external: BenchResult, targetConfidence: number): Mix {
  const externalById = new Map(external.documents.map((d) => [d.id, d]));
  const empty = (): { right: number; wrong: number; missing: number; total: number } => ({ right: 0, wrong: 0, missing: 0, total: 0 });
  const rows = Object.fromEntries(FIELD_NAMES.map((n) => [n, { local: empty(), external: empty(), mix: empty() }])) as Record<FieldName, { local: ReturnType<typeof empty>; external: ReturnType<typeof empty>; mix: ReturnType<typeof empty> }>;
  const count = (row: ReturnType<typeof empty>, outcome: string): void => {
    if (outcome === 'unlabelled') return;
    row.total += 1;
    if (outcome === 'correct') row.right += 1;
    else if (outcome === 'wrong') row.wrong += 1;
    else row.missing += 1;
  };
  let documents = 0;
  let leaving = 0;
  for (const l of local.documents) {
    const e = externalById.get(l.id);
    if (e === undefined) continue;
    documents += 1;
    const leaves = unsure(l, targetConfidence);
    if (leaves) leaving += 1;
    for (const name of FIELD_NAMES) {
      count(rows[name].local, l.fields[name].outcome);
      count(rows[name].external, e.fields[name].outcome);
      count(rows[name].mix, (leaves ? e : l).fields[name].outcome);
    }
  }
  return { documents, targetConfidence, leaving, fields: rows };
}

export function formatMix(mix: Mix): string {
  const out = [
    `== local first, external where a booking-critical field of the local reading is below ${mix.targetConfidence}`,
    `documents in both files: ${mix.documents}; would leave the network: ${mix.leaving} (${pct(mix.leaving, mix.documents)})`,
    'field                  local    external       mix   (labelled)',
  ];
  for (const name of FIELD_NAMES) {
    const f = mix.fields[name];
    out.push(`${name.padEnd(20)} ${pct(f.local.right, f.local.total).padStart(8)} ${pct(f.external.right, f.external.total).padStart(10)} ${pct(f.mix.right, f.mix.total).padStart(9)}   (${f.mix.total})`);
  }
  const criticalRight = (pick: 'local' | 'external' | 'mix'): string => {
    let right = 0;
    let total = 0;
    for (const name of BOOKING_CRITICAL_FIELDS) {
      right += mix.fields[name][pick].right;
      total += mix.fields[name][pick].total;
    }
    return pct(right, total);
  };
  out.push(`booking-critical fields right: local ${criticalRight('local')}, external ${criticalRight('external')}, mix ${criticalRight('mix')}`, '');
  return out.join('\n');
}

/** Prices as "0.1,0.055" for the files in order; an empty list gives none. */
export function parsePriceList(text: string | undefined, files: number, flag: string): number[] | undefined {
  if (text === undefined) return undefined;
  const values = text.split(',').map((v) => Number(v.trim()));
  if (values.length !== files || values.some((v) => !Number.isFinite(v) || v < 0)) throw new Error(`${flag} needs one non-negative number per result file (${files}), comma separated`);
  return values;
}

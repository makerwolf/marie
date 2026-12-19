/** Plain-text table for the terminal and a Markdown report next to the result file. */
import { FIELD_NAMES } from './schema.js';
import type { Automation, Metrics } from './metrics.js';
import { medianAndP90, type BenchResult } from './run.js';

function pct(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)} %`;
}

function automationText(a: Automation): string {
  return a.threshold === null
    ? `0.0 % (no threshold reaches ${pct(a.targetPrecision)} precision)`
    : `${pct(a.share)} (threshold ${a.threshold.toFixed(2)}, precision ${pct(a.precision)}, target ${pct(a.targetPrecision)})`;
}

function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const format = (cells: readonly string[]): string => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i] as number) : c.padStart(widths[i] as number))).join('  ');
  return [format(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(format)];
}

/** "labels original, 12 of 20 documents verified (60.0 %)" */
export function labelsText(dataset: BenchResult['dataset']): string {
  const { count, total } = dataset.verified;
  return `labels ${dataset.labelStatus}, scoring ${dataset.labels} labels, ${count} of ${total} documents verified (${total === 0 ? 'n/a' : pct(count / total)})`;
}

/** Median and 90th percentile (nearest rank) of the per-document wall time, in seconds. Null without documents. */
export function durationStats(result: BenchResult): { medianSeconds: number; p90Seconds: number } | null {
  const stats = medianAndP90(result.documents.map((d) => d.durationMs / 1000));
  return stats === null ? null : { medianSeconds: stats.median, p90Seconds: stats.p90 };
}

function extraLines(result: BenchResult): string[] {
  const out: string[] = [];
  const stats = durationStats(result);
  if (stats !== null) out.push(`seconds per document:      median ${stats.medianSeconds.toFixed(1)}, p90 ${stats.p90Seconds.toFixed(1)}`);
  const tokens = result.performance?.tokens;
  if (tokens !== undefined && tokens.documents > 0) {
    const each = (n: number): string => Math.round(n / tokens.documents).toLocaleString('en-US').replace(/,/g, ' ');
    out.push(`tokens per document:       prompt ${each(tokens.prompt)} (cached ${each(tokens.cached)}), completion ${each(tokens.completion)} (reasoning ${each(tokens.reasoning)}), ${tokens.documents} documents`);
    out.push(`tokens in all:             prompt ${tokens.prompt} (cached ${tokens.cached}), completion ${tokens.completion} (reasoning ${tokens.reasoning})`);
  }
  const failed = result.documents.filter((d) => d.failed).length;
  if (failed > 0) out.push(`extractor failures:        ${failed} of ${result.documents.length} documents (counted as missing)`);
  return out;
}

export interface ReasonRow {
  readonly reason: string;
  readonly count: number;
  readonly correct: number;
}

/**
 * Per reason code: how many labelled fields carried it and how many of those were correct.
 * Fields without a label (outcome "unlabelled") are skipped; reasons are codes, never values.
 */
export function reasonStats(result: BenchResult): ReasonRow[] {
  const rows = new Map<string, { count: number; correct: number }>();
  for (const doc of result.documents) {
    for (const name of FIELD_NAMES) {
      const f = doc.fields[name];
      if (f.reasons === undefined || f.outcome === 'unlabelled') continue;
      for (const reason of new Set(f.reasons)) {
        const row = rows.get(reason) ?? { count: 0, correct: 0 };
        row.count += 1;
        if (f.outcome === 'correct') row.correct += 1;
        rows.set(reason, row);
      }
    }
  }
  return [...rows.entries()].map(([reason, r]) => ({ reason, ...r })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function reasonRows(result: BenchResult): string[][] {
  return reasonStats(result).map((r) => [r.reason, String(r.count), `${r.correct}`, pct(r.count === 0 ? null : r.correct / r.count)]);
}

function limitedText(result: BenchResult): string | null {
  return result.limited === undefined ? null : `LIMITED RUN: first ${result.limited.limit} of ${result.limited.selected} documents of the selection, not the full set`;
}

function overallLines(m: Metrics): string[] {
  return [
    `documents:                 ${m.documents}`,
    `weighted field accuracy:   ${pct(m.weightedFieldAccuracy)}`,
    `document accuracy:         ${pct(m.documentAccuracy)}${
      m.documentAccuracyPartial ? ` (PARTIAL: labelled booking-critical fields only, ${m.documentAccuracyDocuments} of ${m.documents} documents)` : ''
    }`,
    `tax breakdown accuracy:    ${pct(m.taxBreakdownAccuracy)}`,
    `ANLS supplier name:        ${pct(m.anls.supplierName)}`,
    `ANLS supplier address:     ${pct(m.anls.supplierAddress)}`,
    `calibration error (ECE):   ${m.calibration.ece === null ? 'n/a' : m.calibration.ece.toFixed(3)} (${m.calibration.items} fields with confidence)`,
    `automation, fields:        ${automationText(m.automation.fields)}`,
    `automation, documents:     ${automationText(m.automation.documents)}`,
  ];
}

function fieldRows(m: Metrics): string[][] {
  return FIELD_NAMES.map((name) => {
    const f = m.fields[name];
    return [name, pct(f.accuracy), `${f.correct}/${f.total}`, pct(f.presentAccuracy), `${f.presentCorrect}/${f.presentTotal}`, `${f.unlabelled}`];
  });
}

function groupRows(groups: Readonly<Record<string, Metrics>>): string[][] {
  return Object.entries(groups).map(([name, m]) => [name, String(m.documents), pct(m.weightedFieldAccuracy), pct(m.documentAccuracy), pct(m.taxBreakdownAccuracy)]);
}

export function formatText(result: BenchResult): string {
  const out = [
    `${result.dataset.name} ${result.dataset.version} (${result.dataset.privacy}, ${labelsText(result.dataset)}) | ${result.extractor.id} ${result.extractor.version} (${result.extractor.location}) | split ${result.split} | ${result.date}`,
    '',
    ...(limitedText(result) === null ? [] : [limitedText(result) as string, '']),
    ...overallLines(result.metrics.overall),
    ...extraLines(result),
    '',
    ...table(['field', 'accuracy', 'correct', 'acc. if present', 'present', 'unlabelled'], fieldRows(result.metrics.overall)),
    '',
    ...table(['tag', 'docs', 'weighted', 'doc acc.', 'tax breakdown'], groupRows(result.metrics.byTag)),
    '',
    ...table(['split', 'docs', 'weighted', 'doc acc.', 'tax breakdown'], groupRows(result.metrics.bySplit)),
    ...(reasonRows(result).length === 0 ? [] : ['', ...table(['confidence reason', 'fields', 'correct', 'share correct'], reasonRows(result))]),
  ];
  return out.join('\n') + '\n';
}

function markdownTable(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
}

export function formatMarkdown(result: BenchResult): string {
  const keepContent = result.dataset.privacy === 'synthetic';
  const out: string[] = [
    `# ${result.dataset.name} ${result.dataset.version}: ${result.extractor.id} ${result.extractor.version}`,
    '',
    `Data set privacy: ${result.dataset.privacy}. Labels: ${labelsText(result.dataset)}. Extractor location: ${result.extractor.location}. Split: ${result.split}. Date: ${result.date}.`,
    '',
    ...(limitedText(result) === null ? [] : [`**${limitedText(result) as string}.**`, '']),
    '## Overall',
    '',
    ...[...overallLines(result.metrics.overall), ...extraLines(result)].map((l) => `- ${l.replace(/:\s+/, ': ')}`),
    '',
    '## Per field',
    '',
    ...markdownTable(['field', 'accuracy', 'correct', 'accuracy if present', 'present', 'unlabelled'], fieldRows(result.metrics.overall)),
    '',
    '## Per tag',
    '',
    ...markdownTable(['tag', 'docs', 'weighted', 'doc acc.', 'tax breakdown'], groupRows(result.metrics.byTag)),
    '',
    '## Per split',
    '',
    ...markdownTable(['split', 'docs', 'weighted', 'doc acc.', 'tax breakdown'], groupRows(result.metrics.bySplit)),
    '',
    ...(reasonRows(result).length === 0
      ? []
      : ['## Confidence reasons vs. correctness', '', 'Per reason code (a field can carry several): labelled fields with the code, and how many of them were correct.', '', ...markdownTable(['reason', 'fields', 'correct', 'share correct'], reasonRows(result)), '']),
    ...(result.extractor.details === undefined ? [] : ['## Extractor details', '', '```json', JSON.stringify(result.extractor.details, null, 2), '```', '']),
    '## Failures',
    '',
  ];
  const failures = result.documents.filter((d) => Object.values(d.fields).some((f) => f.outcome !== 'correct' && f.outcome !== 'unlabelled') || d.failed);
  if (failures.length === 0) out.push('None.');
  for (const doc of failures) {
    out.push(`- ${doc.id}${doc.failed ? ' (extractor failed)' : ''}`);
    for (const name of FIELD_NAMES) {
      const f = doc.fields[name];
      if (f.outcome === 'correct' || f.outcome === 'unlabelled') continue;
      out.push(
        keepContent
          ? `  - ${name}: ${f.outcome}; expected ${JSON.stringify(f.truth)}, got ${JSON.stringify(f.predicted)}`
          : `  - ${name}: ${f.outcome}`,
      );
    }
  }
  return out.join('\n') + '\n';
}

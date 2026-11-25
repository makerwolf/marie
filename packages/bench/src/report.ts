/** Plain-text table for the terminal and a Markdown report next to the result file. */
import { FIELD_NAMES } from './schema.js';
import type { Automation, Metrics } from './metrics.js';
import type { BenchResult } from './run.js';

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
    `${result.dataset.name} ${result.dataset.version} (${result.dataset.privacy}, labels ${result.dataset.labelStatus}) | ${result.extractor.id} ${result.extractor.version} (${result.extractor.location}) | split ${result.split} | ${result.date}`,
    '',
    ...overallLines(result.metrics.overall),
    '',
    ...table(['field', 'accuracy', 'correct', 'acc. if present', 'present', 'unlabelled'], fieldRows(result.metrics.overall)),
    '',
    ...table(['tag', 'docs', 'weighted', 'doc acc.', 'tax breakdown'], groupRows(result.metrics.byTag)),
    '',
    ...table(['split', 'docs', 'weighted', 'doc acc.', 'tax breakdown'], groupRows(result.metrics.bySplit)),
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
    `Data set privacy: ${result.dataset.privacy}. Label status: ${result.dataset.labelStatus}. Extractor location: ${result.extractor.location}. Split: ${result.split}. Date: ${result.date}.`,
    '',
    '## Overall',
    '',
    ...overallLines(result.metrics.overall).map((l) => `- ${l.replace(/:\s+/, ': ')}`),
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

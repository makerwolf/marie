import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDataset } from './dataset.js';
import { createExtractor } from './extractors/index.js';
import { formatMarkdown, formatText } from './report.js';
import { runBenchmark } from './run.js';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'synthetic');
const DATE = '2026-11-25T12:00:00.000Z';

describe('harness end to end on the committed synthetic set', () => {
  it('the oracle scores 100 % everywhere', async () => {
    const dataset = await loadDataset(FIXTURES);
    const result = await runBenchmark({ dataset, extractor: createExtractor('oracle', dataset), date: DATE });
    const m = result.metrics.overall;
    expect(m.weightedFieldAccuracy).toBe(1);
    expect(m.documentAccuracy).toBe(1);
    expect(m.taxBreakdownAccuracy).toBe(1);
    expect(m.anls).toEqual({ supplierName: 1, supplierAddress: 1 });
    expect(m.calibration.ece).toBe(0);
    expect(m.automation.fields.share).toBe(1);
    for (const tagged of Object.values(result.metrics.byTag)) expect(tagged.weightedFieldAccuracy).toBe(1);
    expect(result.documents.every((d) => !d.failed && d.documentCorrect)).toBe(true);
  });

  it('the PDF text baseline runs and yields numbers in [0, 1]', async () => {
    const dataset = await loadDataset(FIXTURES);
    const result = await runBenchmark({ dataset, extractor: createExtractor('pdf-text-baseline', dataset), date: DATE });
    expect(result.documents).toHaveLength(dataset.documents.length);
    expect(result.documents.some((d) => d.failed)).toBe(false);
    const m = result.metrics.overall;
    for (const value of [m.weightedFieldAccuracy, m.documentAccuracy, m.taxBreakdownAccuracy, m.anls.supplierName, m.anls.supplierAddress, m.automation.fields.share, m.automation.documents.share]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(m.calibration.ece).toBeGreaterThanOrEqual(0);
    expect(formatText(result)).toContain('pdf-text-baseline');
    expect(formatMarkdown(result)).toContain('## Failures');
  });

  it('rejects unknown extractor ids', async () => {
    const dataset = await loadDataset(FIXTURES);
    expect(() => createExtractor('nope', dataset)).toThrow(/Unknown extractor/);
  });
});

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { runBenchmark } from '../run.js';
import { createExtractor } from './index.js';
import { mostCommonVatId } from './text-rules.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic');

describe('text-rules as an extractor of the benchmark', () => {
  it('reads the synthetic set without a model and states no wrong amount', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    const result = await runBenchmark({ dataset, extractor: createExtractor('text-rules', dataset), date: '2026-12-16T00:00:00.000Z' });
    expect(result.extractor.id).toBe('text-rules');
    for (const document of result.documents) {
      for (const name of ['net', 'tax', 'gross', 'taxBreakdown'] as const) expect(document.fields[name]?.outcome).not.toBe('wrong');
    }
    expect(result.metrics.overall.fields['documentNumber']?.correct).toBeGreaterThan(15);
  }, 60_000);

  it('switches the company name off', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    const result = await runBenchmark({ dataset, extractor: createExtractor('text-rules', dataset, { textRules: { companyName: false } }), date: '2026-12-16T00:00:00.000Z' });
    expect(result.documents.every((d) => d.fields['supplierName']?.outcome !== 'correct')).toBe(true);
  }, 60_000);

  it('finds the VAT id that occurs in most PDFs of a split, in memory', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    expect(await mostCommonVatId(dataset, 'all')).toMatch(/^[A-Z]{2}[A-Z0-9]+$/);
  }, 60_000);
});

import { describe, expect, it, vi } from 'vitest';
import { loadDataset } from './dataset.js';
import type { Extractor } from './extractor.js';
import { assertPrivacyAllowed, PrivacyViolationError, runBenchmark } from './run.js';
import { predictionFromReceipt } from './schema.js';
import { makeDataset, sampleReceipt } from './testing.js';

const DATE = '2026-11-25T12:00:00.000Z';

function stub(location: 'local' | 'cloud', extract?: Extractor['extract']): Extractor & { extract: ReturnType<typeof vi.fn> } {
  const fn = vi.fn(extract ?? (async () => predictionFromReceipt(sampleReceipt(), 0.9)));
  return { id: `stub-${location}`, version: '9', location, extract: fn };
}

describe('privacy guard', () => {
  it('refuses cloud extractors on anything but synthetic data, and never calls them', async () => {
    const dataset = await loadDataset(await makeDataset('private'));
    const cloud = stub('cloud');
    await expect(runBenchmark({ dataset, extractor: cloud, date: DATE })).rejects.toThrow(PrivacyViolationError);
    expect(cloud.extract).not.toHaveBeenCalled();
  });
  it('allows cloud extractors on synthetic data and local ones everywhere', async () => {
    const synthetic = await loadDataset(await makeDataset('synthetic'));
    const priv = await loadDataset(await makeDataset('private'));
    await expect(runBenchmark({ dataset: synthetic, extractor: stub('cloud'), date: DATE })).resolves.toBeDefined();
    await expect(runBenchmark({ dataset: priv, extractor: stub('local'), date: DATE })).resolves.toBeDefined();
  });
  it('treats an unknown location like cloud', () => {
    expect(() => assertPrivacyAllowed('on-prem' as never, 'private')).toThrow(PrivacyViolationError);
    expect(() => assertPrivacyAllowed('cloud', 'synthetic')).not.toThrow();
  });
});

describe('result file', () => {
  it('has metadata, the given date, per-field outcomes and durations', async () => {
    const dataset = await loadDataset(await makeDataset('synthetic'));
    let clock = 0;
    const result = await runBenchmark({ dataset, extractor: stub('local'), date: DATE, now: () => (clock += 5) });
    expect(result).toMatchObject({
      schemaVersion: 1,
      date: DATE,
      split: 'all',
      dataset: { name: 'test-set', version: '1', privacy: 'synthetic', labelStatus: 'verified', labels: 'original', verified: { count: 1, total: 1 } },
      extractor: { id: 'stub-local', version: '9', location: 'local' },
    });
    const doc = result.documents[0];
    expect(doc?.durationMs).toBe(5);
    expect(doc?.documentCorrect).toBe(true);
    expect(doc?.fields.gross).toMatchObject({ outcome: 'correct', confidence: 0.9, truth: 12000, predicted: 12000 });
    expect(result.metrics.overall.documentAccuracy).toBe(1);
    expect(Object.keys(result.metrics.byTag)).toEqual(['digital_pdf']);
    expect(Object.keys(result.metrics.bySplit)).toEqual(['dev']);
  });

  it('contains no document content for private data sets', async () => {
    const dataset = await loadDataset(await makeDataset('private'));
    const wrong = sampleReceipt({ supplierName: 'Falschname Handel GmbH' });
    const result = await runBenchmark({ dataset, extractor: stub('local', async () => predictionFromReceipt(wrong, 0.8)), date: DATE });
    const json = JSON.stringify(result);
    expect(json).not.toContain('Probehandel');
    expect(json).not.toContain('Falschname');
    expect(json).not.toContain('ATU12345675');
    expect(json).not.toContain('"truth"');
    expect(json).not.toContain('"predicted"');
    expect(result.documents[0]?.fields.supplierName.outcome).toBe('wrong');
  });

  it('does not copy error text of private runs, and counts a failed extraction as missing', async () => {
    const dataset = await loadDataset(await makeDataset('private'));
    const result = await runBenchmark({
      dataset,
      extractor: stub('local', async () => {
        throw new Error('could not read Probehandel GmbH');
      }),
      date: DATE,
    });
    expect(JSON.stringify(result)).not.toContain('Probehandel');
    expect(result.documents[0]).toMatchObject({ failed: true, documentCorrect: false });
    expect(result.documents[0]?.fields.gross.outcome).toBe('missing');
  });

  it('treats an invalid prediction as a failure', async () => {
    const dataset = await loadDataset(await makeDataset('synthetic'));
    const result = await runBenchmark({ dataset, extractor: stub('local', async () => ({ fields: { gross: { value: 1.5 } } }) as never), date: DATE });
    expect(result.documents[0]?.failed).toBe(true);
  });

  it('filters by split', async () => {
    const dataset = await loadDataset(await makeDataset('synthetic'));
    expect((await runBenchmark({ dataset, extractor: stub('local'), date: DATE, split: 'heldout' })).documents).toHaveLength(0);
    expect((await runBenchmark({ dataset, extractor: stub('local'), date: DATE, split: 'dev' })).documents).toHaveLength(1);
  });
});

import { describe, expect, it } from 'vitest';
import { loadDataset } from './dataset.js';
import { predictionFromReceipt } from './schema.js';
import { durationStats, formatMarkdown, formatText } from './report.js';
import { runBenchmark } from './run.js';
import { makeDataset, sampleReceipt } from './testing.js';

describe('timing and limited runs in the report', () => {
  it('median and p90 by nearest rank', async () => {
    const dataset = await loadDataset(await makeDataset('synthetic'));
    const result = await runBenchmark({ dataset, extractor: { id: 'x', version: '1', location: 'local', extract: async () => predictionFromReceipt(sampleReceipt()) }, date: 'd' });
    const make = (secs: number[]): typeof result => ({ ...result, documents: secs.map((s) => ({ ...(result.documents[0] as (typeof result.documents)[number]), durationMs: s * 1000 })) });
    expect(durationStats(make([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toEqual({ medianSeconds: 5.5, p90Seconds: 9 });
    expect(durationStats(make([4]))).toEqual({ medianSeconds: 4, p90Seconds: 4 });
    expect(durationStats(make([]))).toBeNull();
  });

  it('states that a run was limited, in the text and Markdown reports', async () => {
    const dataset = await loadDataset(await makeDataset('synthetic'));
    const extractor = { id: 'x', version: '1', location: 'local' as const, extract: async () => predictionFromReceipt(sampleReceipt()) };
    const limited = await runBenchmark({ dataset, extractor, limit: 1, date: 'd' });
    expect(limited.limited).toBeUndefined(); // the whole selection is one document: nothing was cut off
    const forced = { ...limited, limited: { limit: 1, selected: 20 } };
    expect(formatText(forced)).toContain('LIMITED RUN: first 1 of 20 documents');
    expect(formatMarkdown(forced)).toContain('LIMITED RUN: first 1 of 20 documents');
    expect(formatText(limited)).not.toContain('LIMITED');
    expect(formatText(limited)).toContain('seconds per document:');
  });
});

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DatasetError, loadDataset } from '../dataset.js';
import { runBenchmark } from '../run.js';
import { createExtractor } from '../extractors/index.js';
import { formatText } from '../report.js';
import { ReviewStoreError, readAllReviews, readReview, writeReview, type Review } from './store.js';
import { copySyntheticSet } from './test-support.js';

async function review(dir: string, id: string, patch: Partial<Review> = {}): Promise<Review> {
  const truth = JSON.parse(await readFile(join(dir, 'truth', `${id}.json`), 'utf8')) as Review['truth'];
  return { documentId: id, status: 'verified', reviewer: 'tester', reviewedAt: '2026-11-25T10:00:00.000Z', truth, changedFields: [], ...patch };
}

describe('review store', () => {
  it('writes atomically, leaves no temporary file, and reads back', async () => {
    const dir = await copySyntheticSet();
    const r = await review(dir, 'plain-1');
    await writeReview(dir, r);
    expect(await readReview(dir, 'plain-1')).toEqual(r);
    expect(await readReview(dir, 'plain-2')).toBeNull();
    expect((await readdir(join(dir, 'reviews'))).sort()).toEqual(['history', 'plain-1.json']);
    expect(await readdir(join(dir, 'reviews', 'history'))).toEqual([]);
  });
  it('keeps the previous review as history and numbers it', async () => {
    const dir = await copySyntheticSet();
    for (const reviewer of ['one', 'two', 'three']) await writeReview(dir, await review(dir, 'plain-1', { reviewer }));
    expect((await readReview(dir, 'plain-1'))?.reviewer).toBe('three');
    expect((await readdir(join(dir, 'reviews', 'history'))).sort()).toEqual(['plain-1.1.json', 'plain-1.2.json']);
    expect(JSON.parse(await readFile(join(dir, 'reviews', 'history', 'plain-1.1.json'), 'utf8')).reviewer).toBe('one');
    expect(JSON.parse(await readFile(join(dir, 'reviews', 'history', 'plain-1.2.json'), 'utf8')).reviewer).toBe('two');
  });
  it('accepts old review files without derivedFields, stores the list when given, and rejects other paths', async () => {
    const dir = await copySyntheticSet();
    const plain = await review(dir, 'plain-1');
    expect(plain).not.toHaveProperty('derivedFields');
    await writeReview(dir, plain);
    expect(await readReview(dir, 'plain-1')).toEqual(plain);
    const derived = await review(dir, 'plain-2', { derivedFields: ['net', 'taxBreakdown[0].rateBp'] });
    await writeReview(dir, derived);
    expect((await readReview(dir, 'plain-2'))?.derivedFields).toEqual(['net', 'taxBreakdown[0].rateBp']);
    await expect(writeReview(dir, await review(dir, 'plain-3', { derivedFields: ['iban'] }))).rejects.toThrow();
    await expect(writeReview(dir, await review(dir, 'plain-3', { derivedFields: ['taxBreakdown[0].gross'] }))).rejects.toThrow();
  });
  it('rejects invalid reviews and unsafe ids', async () => {
    const dir = await copySyntheticSet();
    await expect(writeReview(dir, await review(dir, 'plain-1', { status: 'excluded' }))).rejects.toThrow();
    await expect(writeReview(dir, await review(dir, 'plain-1', { documentId: '../x' }))).rejects.toThrow();
    await expect(readReview(dir, '../x')).rejects.toThrow(ReviewStoreError);
    await writeReview(dir, await review(dir, 'plain-1'));
    await writeFile(join(dir, 'reviews', 'plain-2.json'), '{}');
    await expect(readAllReviews(dir)).rejects.toThrow(/plain-2 is invalid/);
  });
});

describe('loader label modes', () => {
  async function prepared() {
    const dir = await copySyntheticSet({ privateSet: true });
    const original = JSON.parse(await readFile(join(dir, 'truth', 'plain-1.json'), 'utf8')) as Review['truth'];
    await writeReview(dir, await review(dir, 'plain-1', { truth: { ...original, supplierName: 'Corrected GmbH' }, changedFields: ['supplierName'] }));
    await writeReview(dir, await review(dir, 'plain-3', { status: 'excluded', excludeReason: 'duplicate' }));
    return dir;
  }
  it('original ignores reviews; the default is original', async () => {
    const dir = await prepared();
    const dataset = await loadDataset(dir);
    expect(dataset.labels).toBe('original');
    expect(dataset.documents).toHaveLength(20);
    expect(dataset.documents.find((d) => d.entry.id === 'plain-1')?.truth.supplierName).not.toBe('Corrected GmbH');
    expect(dataset.documents.some((d) => d.verified)).toBe(false);
  });
  it('reviewed overlays review truth and drops excluded documents', async () => {
    const dataset = await loadDataset(await prepared(), { labels: 'reviewed' });
    expect(dataset.documents).toHaveLength(19);
    expect(dataset.documents.find((d) => d.entry.id === 'plain-1')).toMatchObject({ verified: true, truth: { supplierName: 'Corrected GmbH' } });
    expect(dataset.documents.some((d) => d.entry.id === 'plain-3')).toBe(false);
    expect(dataset.documents.filter((d) => d.verified)).toHaveLength(1);
  });
  it('verified-only keeps only verified documents; an empty result is an error', async () => {
    const dir = await prepared();
    const dataset = await loadDataset(dir, { labels: 'verified-only' });
    expect(dataset.documents.map((d) => d.entry.id)).toEqual(['plain-1']);
    await expect(loadDataset(await copySyntheticSet({ privateSet: true }), { labels: 'verified-only' })).rejects.toThrow(DatasetError);
    // a verified manifest (the synthetic set) counts every document as verified
    expect((await loadDataset(await copySyntheticSet(), { labels: 'verified-only' })).documents).toHaveLength(20);
  });
  it('rejects a review of an unknown document', async () => {
    const dir = await prepared();
    await writeFile(join(dir, 'reviews', 'ghost.json'), JSON.stringify(await review(dir, 'plain-1', { documentId: 'ghost' })));
    await expect(loadDataset(dir, { labels: 'reviewed' })).rejects.toThrow(/unknown document|names another/);
  });
  it('the oracle scores 100 % with the labels in use, and the report says which and how many are verified', async () => {
    const dir = await prepared();
    const dataset = await loadDataset(dir, { labels: 'reviewed' });
    const result = await runBenchmark({ dataset, extractor: createExtractor('oracle', dataset), date: '2026-11-25T00:00:00.000Z' });
    expect(result.metrics.overall.weightedFieldAccuracy).toBe(1);
    expect(result.dataset).toMatchObject({ labels: 'reviewed', verified: { count: 1, total: 19 } });
    expect(formatText(result)).toContain('scoring reviewed labels, 1 of 19 documents verified (5.3 %)');
  });
});

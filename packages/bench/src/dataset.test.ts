import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DatasetError, loadDataset, selectSplit } from './dataset.js';
import { makeDataset, sampleReceipt } from './testing.js';

describe('loadDataset', () => {
  it('loads a valid data set', async () => {
    const dataset = await loadDataset(await makeDataset('synthetic'));
    expect(dataset.manifest.name).toBe('test-set');
    expect(dataset.documents).toHaveLength(1);
    expect(selectSplit(dataset, 'heldout')).toHaveLength(0);
    expect(selectSplit(dataset, 'all')).toHaveLength(1);
  });
  it('fails if a document file is missing', async () => {
    await expect(loadDataset(await makeDataset('synthetic', { skipFile: true }))).rejects.toThrow(/document file missing/);
  });
  it('fails on an invalid truth file', async () => {
    await expect(loadDataset(await makeDataset('synthetic', { truth: { supplierName: 'x' } }))).rejects.toThrow(DatasetError);
  });
  it('fails on a missing manifest and on an invalid one', async () => {
    await expect(loadDataset(await mkdtemp(join(tmpdir(), 'bench-empty-')))).rejects.toThrow(/manifest.json not found/);
    await expect(loadDataset(await makeDataset('synthetic', { manifest: { privacy: 'public' } }))).rejects.toThrow(/invalid manifest/);
  });
  it('rejects paths that leave the data set and duplicate ids', async () => {
    const escaping = { documents: [{ id: 'a', file: '../x.pdf', truth: 'truth/a.json', tags: [], split: 'dev' }] };
    await expect(loadDataset(await makeDataset('synthetic', { manifest: escaping }))).rejects.toThrow(/invalid manifest/);
    const twice = {
      documents: [
        { id: 'a', file: 'documents/a.pdf', truth: 'truth/a.json', tags: [], split: 'dev' },
        { id: 'a', file: 'documents/a.pdf', truth: 'truth/a.json', tags: [], split: 'heldout' },
      ],
    };
    await expect(loadDataset(await makeDataset('synthetic', { manifest: twice }))).rejects.toThrow(/unique/);
  });
});

describe('partially labelled truth files and label status', () => {
  it('reads unlabelled from the truth file and defaults the label status to verified', async () => {
    const dir = await makeDataset('private', { truth: { ...sampleReceipt(), unlabelled: ['iban', 'lines'] } });
    const dataset = await loadDataset(dir);
    expect(dataset.documents[0]?.unlabelled).toEqual(['iban', 'lines']);
    expect(dataset.documents[0]?.truth).not.toHaveProperty('unlabelled');
    expect(dataset.manifest.labelStatus).toBe('verified');
  });
  it('accepts labelStatus unverified, rejects unknown values, unknown fields and duplicates', async () => {
    expect((await loadDataset(await makeDataset('private', { manifest: { labelStatus: 'unverified' } }))).manifest.labelStatus).toBe('unverified');
    await expect(loadDataset(await makeDataset('private', { manifest: { labelStatus: 'maybe' } }))).rejects.toThrow(/invalid manifest/);
    await expect(loadDataset(await makeDataset('private', { truth: { ...sampleReceipt(), unlabelled: ['colour'] } }))).rejects.toThrow(/invalid truth/);
    await expect(loadDataset(await makeDataset('private', { truth: { ...sampleReceipt(), unlabelled: ['iban', 'iban'] } }))).rejects.toThrow(/invalid truth/);
  });
});

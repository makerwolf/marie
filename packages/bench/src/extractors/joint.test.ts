import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startMockOllama, type MockOllama } from '@marie/extraction/testing';
import { loadDataset } from '../dataset.js';
import { runBenchmark } from '../run.js';
import { createExtractor } from './index.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic');
const TILL = join(SYNTHETIC, 'documents', 'till-1.pdf');

/** What a good model reads from till-1.pdf. */
const TILL_ANSWER = {
  documentKind: 'till_receipt', supplierName: 'Nimmerhandel OG', supplierAddress: 'Phantasiering 3, 8848 Musterhausen', supplierVatId: 'UID: ATU71430908', documentNumber: '766605',
  issueDate: '21.07.2026', dueDate: '', serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '39,13', taxTotal: '3,91', grossTotal: '43,04',
  taxLines: [{ rate: 'A 10 %', base: '39,13', tax: '3,91' }], iban: '', paymentReference: '',
};

let mock: MockOllama | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

async function input() {
  return { path: TILL, bytes: new Uint8Array(await readFile(TILL)), mimeType: 'application/pdf' };
}

describe('joint extractor of the benchmark (ADR-0060 slice 3)', () => {
  it('merges the rules and the model: the model\'s name, agreeing values confirmed, what only the rules read marked', async () => {
    mock = await startMockOllama({ chat: JSON.stringify({ ...TILL_ANSWER, documentNumber: '999999' }) });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('joint', dataset, { ollama: { model: 'vision-test:8b', baseUrl: mock.url } });
    expect(extractor.id).toBe('joint');
    expect(extractor.version).toMatch(/^text-rules-\d+\+prompt\d+-schema\d+-post\d+\+joint-\d+$/);
    const { fields } = await extractor.extract(await input());
    expect(fields.supplierName?.value).toBe('Nimmerhandel OG');
    expect(fields.supplierName?.reasons).not.toContain('readers_agree');
    expect(fields.gross?.value).toBe(4304);
    expect(fields.gross?.reasons).toEqual(expect.arrayContaining(['readers_agree']));
    // the readers differ on the document number: the rules' value and the mark
    expect(fields.documentNumber?.value).not.toBe('999999');
    expect(fields.documentNumber?.reasons).toContain('readers_differ');
    expect(mock.requests.filter((r) => r.path === '/api/chat')).toHaveLength(1);
  });

  it('reads on with the rules when the model fails, and fails the document when neither read anything', async () => {
    mock = await startMockOllama({ chat: '{"documentKind": "invoice", "supplierN' });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('joint', dataset, { ollama: { model: 'vision-test:8b', baseUrl: mock.url } });
    const { fields } = await extractor.extract(await input());
    expect(fields.gross?.reasons).not.toContain('readers_agree');
    expect(fields.supplierName).toBeUndefined();
    await expect(extractor.extract({ path: 'x.pdf', bytes: new Uint8Array([1, 2, 3]), mimeType: 'application/pdf' })).rejects.toThrow();
  });

  it('runs through the benchmark over the synthetic set and describes both parts', async () => {
    mock = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER) });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('joint', dataset, { ollama: { model: 'vision-test:8b', baseUrl: mock.url } });
    const result = await runBenchmark({ dataset, extractor, limit: 3, date: '2026-12-17T00:00:00.000Z' });
    expect(result.extractor.id).toBe('joint');
    expect(result.extractor.details).toMatchObject({ jointVersion: expect.any(String), rules: { rulesVersion: expect.any(String) } });
    expect(result.documents.length).toBe(3);
  }, 60_000);
});

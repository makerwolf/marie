import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { runBenchmark } from '../run.js';
import { createExtractor } from './index.js';
import { createOllamaVision, EXTRACTOR_VERSION, INTERMEDIATE_JSON_SCHEMA, OllamaRefusal, renderPdfPage } from '@marie/extraction';
import { startMockOllama, type MockOllama } from '@marie/extraction/testing';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic');
const TILL = join(SYNTHETIC, 'documents', 'till-1.pdf');

/** What a good model reads from till-1.pdf. */
const TILL_ANSWER = {
  documentKind: 'till_receipt',
  supplierName: 'Nimmerhandel OG',
  supplierAddress: 'Phantasiering 3, 8848 Musterhausen',
  supplierVatId: 'UID: ATU71430908',
  documentNumber: '766605',
  issueDate: '21.07.2026',
  dueDate: '',
  serviceDateFrom: '',
  serviceDateTo: '',
  currency: 'EUR',
  netTotal: '39,13',
  taxTotal: '3,91',
  grossTotal: '43,04',
  taxLines: [{ rate: 'A 10 %', base: '39,13', tax: '3,91' }],
  iban: '',
  paymentReference: '',
};

let mock: MockOllama | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

async function input(path = TILL): Promise<{ path: string; bytes: Uint8Array; mimeType: string }> {
  return { path, bytes: new Uint8Array(await readFile(path)), mimeType: 'application/pdf' };
}

describe('ollama-vision extractor', () => {
  it('turns the model answer into a typed, grounded prediction', async () => {
    mock = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER) });
    const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url });
    const { fields } = await extractor.extract(await input());
    expect(fields.gross).toEqual({ value: 4304, confidence: 0.97, reasons: ['grounded', 'role_confirmed', 'arithmetic_ok'] });
    expect(fields.net?.value).toBe(3913);
    expect(fields.taxBreakdown?.value).toEqual([{ rateBp: 1000, base: 3913, tax: 391 }]);
    expect(fields.issueDate).toMatchObject({ value: '2026-07-21', confidence: 0.95, reasons: ['grounded', 'role_confirmed'] });
    expect(fields.supplierVatId).toMatchObject({ value: 'ATU71430908', confidence: 0.95, reasons: ['grounded', 'role_confirmed', 'format_ok'] });
    expect(fields.iban?.value).toBeNull();
    expect(fields.documentKind?.value).toBe('till_receipt');
    expect(fields.lines).toBeUndefined(); // line items are not requested in this version
  });

  it('asks the text recognition only for a document without text, and goes on when it fails', async () => {
    mock = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER) });
    const asked: string[] = [];
    let fail = false;
    const ocr = {
      version: 'test-1',
      read: async (document: { mimeType: string }) => {
        asked.push(document.mimeType);
        if (fail) throw new Error('no memory');
        return { lines: ['Nimmerhandel OG Kassabon', 'Innergemeinschaftliche Lieferung', 'SUMME EUR 43,04'], layout: [] };
      },
    };
    const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url, ocr });
    expect(extractor.version).toBe(`${EXTRACTOR_VERSION}-ocr:test-1`);
    await extractor.extract(await input());
    expect(asked).toEqual([]);
    const image = { bytes: new Uint8Array(await renderPdfPage((await input()).bytes, 1, 800)), mimeType: 'image/png' };
    const scanned = (await extractor.extract(image)).fields;
    expect(scanned.gross?.reasons).toContain('ocr_grounded');
    expect(scanned.taxNote).toBeUndefined(); // a tax note comes from a text layer only: recognised text checks, it proposes nothing
    expect(asked).toEqual(['image/png']);
    fail = true;
    expect((await extractor.extract(image)).fields.gross?.reasons).toContain('no_text_layer');
  });

  it('aborts and awaits in-flight OCR when Ollama chat or parsing fails (H-4)', async () => {
    mock = await startMockOllama({ chat: '{"documentKind": "invoice", "broken' });
    let signalSeen: AbortSignal | undefined;
    let ocrSettled = false;
    const ocr = {
      version: 'test-1',
      read: (_document: { mimeType: string }, signal?: AbortSignal) =>
        new Promise<{ lines: string[]; layout: [] }>((_resolve, reject) => {
          signalSeen = signal;
          signal?.addEventListener(
            'abort',
            () => {
              setTimeout(() => {
                ocrSettled = true;
                reject(new Error('aborted'));
              }, 30);
            },
            { once: true },
          );
        }),
    };
    const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url, ocr });
    const image = { bytes: new Uint8Array(await renderPdfPage((await input()).bytes, 1, 800)), mimeType: 'image/png' };
    await expect(extractor.extract(image)).rejects.toThrow(/valid JSON/);
    expect(signalSeen?.aborted).toBe(true);
    expect(ocrSettled).toBe(true);
  });

  it('sends the prompt of the chosen version, the current one by default', async () => {
    const started = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER) });
    mock = started;
    const system = (): string => ((started.requests.filter((r) => r.path === '/api/chat').at(-1)?.body?.['messages'] as { role: string; content: string }[])[0] as { content: string }).content;
    await createOllamaVision({ model: 'vision-test:8b', baseUrl: started.url }).extract(await input());
    expect(system()).toContain('Never copy the issue date');
    const old = createOllamaVision({ model: 'vision-test:8b', baseUrl: started.url, promptVersion: '1' });
    await old.extract(await input());
    expect(system()).not.toContain('Never copy the issue date');
    expect(old.version).toBe('prompt1-schema2-post6');
    expect(() => createOllamaVision({ model: 'vision-test:8b', baseUrl: started.url, promptVersion: '9' })).toThrow(/prompt version/);
  });

  it('sends one chat call with images, schema, temperature 0, a fixed seed, and no pull', async () => {
    mock = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER), show: { capabilities: ['vision', 'thinking'], thinking: { values: [false, true] } } });
    const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url, maxPages: 2 });
    await extractor.extract(await input());
    const chats = mock.requests.filter((r) => r.path === '/api/chat');
    expect(chats).toHaveLength(1);
    const body = chats[0]?.body as Record<string, any>;
    expect(body['model']).toBe('vision-test:8b');
    expect(body['format']).toEqual(INTERMEDIATE_JSON_SCHEMA);
    expect(body['think']).toBe(false);
    expect(body['options']).toMatchObject({ temperature: 0, seed: 42 });
    expect(body['keep_alive']).toBe('10m');
    expect(body['messages'][1].images).toHaveLength(1);
    expect(Buffer.from(body['messages'][1].images[0], 'base64').subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(mock.requests.map((r) => r.path)).toEqual(['/api/version', '/api/tags', '/api/show', '/api/chat']);
  });

  it('does not send think for a model without a thinking switch', async () => {
    mock = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER) });
    await createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url }).extract(await input());
    expect(mock.requests.find((r) => r.path === '/api/chat')?.body).not.toHaveProperty('think');
  });

  it('fails the document (not the run) on malformed JSON', async () => {
    mock = await startMockOllama({ chat: '{"documentKind": "invoice", "supplierN' });
    await expect(createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url }).extract(await input())).rejects.toThrow(/not valid JSON/);
  });

  it('fails the document when the JSON does not match the schema', async () => {
    mock = await startMockOllama({ chat: JSON.stringify({ ...TILL_ANSWER, grossTotal: 43.04 }) });
    await expect(createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url }).extract(await input())).rejects.toThrow(/does not match the schema.*grossTotal/);
  });

  it('fails the document when the output was cut off', async () => {
    mock = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER), doneReason: 'length' });
    await expect(createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url }).extract(await input())).rejects.toThrow(/cut off/);
  });

  it('times out a stuck model', async () => {
    mock = await startMockOllama({ chat: () => undefined });
    const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url, timeoutMs: 200 });
    await expect(extractor.extract(await input())).rejects.toThrow(/no complete answer within/);
  });

  it('accepts JSON wrapped in prose or a code fence', async () => {
    mock = await startMockOllama({ chat: '```json\n' + JSON.stringify(TILL_ANSWER) + '\n```' });
    const { fields } = await createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url }).extract(await input());
    expect(fields.gross?.value).toBe(4304);
  });

  it('refuses bad configuration at construction, before any document', () => {
    expect(() => createOllamaVision({ model: 'gemma4:cloud' })).toThrow(OllamaRefusal);
    expect(() => createOllamaVision({ model: 'qwen3-vl:8b', baseUrl: 'http://192.168.0.5:11434' })).toThrow(OllamaRefusal);
  });

  it('refuses a non-local model before sending the first document', async () => {
    mock = await startMockOllama({ chat: JSON.stringify(TILL_ANSWER), tags: [{ name: 'vision-test:8b', model: 'vision-test:8b', digest: 'x', remote_host: 'https://ollama.com:443' }] });
    const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url });
    await expect(extractor.prepare()).rejects.toThrow(OllamaRefusal);
    await expect(extractor.extract(await input())).rejects.toThrow(OllamaRefusal);
    expect(mock.requests.some((r) => r.path === '/api/chat')).toBe(false);
  });

  it('is registered with the model in its id, a version with the prompt/schema constants, and location local', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('ollama-vision', dataset, { ollama: { model: 'vision-test:8b' } });
    expect(extractor).toMatchObject({ id: 'ollama-vision:vision-test:8b', version: EXTRACTOR_VERSION, location: 'local' });
    expect(() => createExtractor('ollama-vision', dataset)).toThrow(/--model/);
    expect(() => createExtractor('ollama-vision', dataset, { ollama: { model: 'vision-test:8b', network: 'any' as never } })).toThrow(/loopback/);
  });
});

describe('ollama-vision in the runner', () => {
  it('records model, digest, versions, options and durations, and honours --limit', async () => {
    mock = await startMockOllama({ version: '0.40.18', chat: JSON.stringify(TILL_ANSWER) });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('ollama-vision', dataset, { ollama: { model: 'vision-test:8b', baseUrl: mock.url } });
    const result = await runBenchmark({ dataset, extractor, limit: 2, date: '2026-11-25T00:00:00.000Z' });
    expect(result.documents).toHaveLength(2);
    expect(result.limited).toEqual({ limit: 2, selected: 20 });
    expect(result.extractor.details).toMatchObject({
      modelTag: 'vision-test:8b',
      modelDigest: 'sha256:abc123',
      ollamaVersion: '0.40.18',
      promptVersion: '3',
      schemaVersion: '2',
      postprocessVersion: '6',
      options: { temperature: 0, seed: 42 },
      render: { maxPages: 3, maxLongSide: 1600 },
    });
    expect(mock.requests.filter((r) => r.path === '/api/chat')).toHaveLength(2);
  });

  it('counts a malformed answer as a failed document and goes on', async () => {
    mock = await startMockOllama({ chat: 'nonsense' });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('ollama-vision', dataset, { ollama: { model: 'vision-test:8b', baseUrl: mock.url } });
    const result = await runBenchmark({ dataset, extractor, limit: 2, date: '2026-11-25T00:00:00.000Z' });
    expect(result.documents.map((d) => d.failed)).toEqual([true, true]);
    expect(result.documents[0]?.error).toMatch(/not valid JSON/);
  });

  it('aborts the whole run when the model is refused', async () => {
    mock = await startMockOllama({ tags: [] });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('ollama-vision', dataset, { ollama: { model: 'vision-test:8b', baseUrl: mock.url } });
    await expect(runBenchmark({ dataset, extractor, limit: 1, date: '2026-11-25T00:00:00.000Z' })).rejects.toThrow(/not installed locally/);
  });
});

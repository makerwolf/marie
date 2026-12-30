import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startMockOpenAi, type MockOpenAi } from '@marie/extraction/testing';
import { loadDataset } from '../dataset.js';
import { formatMarkdown, formatText } from '../report.js';
import { assertPrivacyAllowed, PrivacyViolationError, runBenchmark } from '../run.js';
import { makeDataset } from '../testing.js';
import { createExtractor } from './index.js';
import { networkOf } from './openai-vision.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic');
const TILL = join(SYNTHETIC, 'documents', 'till-1.pdf');
const TOKEN = 'sk-bench-SECRET-456';
const DATE = '2026-12-19T00:00:00.000Z';

const ANSWER = {
  documentKind: 'till_receipt', supplierName: 'Nimmerhandel OG', supplierAddress: 'Phantasiering 3, 8848 Musterhausen', supplierVatId: 'UID: ATU71430908', documentNumber: '766605',
  issueDate: '21.07.2026', dueDate: '', serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '39,13', taxTotal: '3,91', grossTotal: '43,04',
  taxLines: [{ rate: 'A 10 %', base: '39,13', tax: '3,91', subject: '' }], iban: '', paymentReference: '', subject: '',
};
const USAGE = { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 200 }, completion_tokens_details: { reasoning_tokens: 10 } };

let mock: MockOpenAi | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

const config = (m: MockOpenAi) => ({ openai: { model: 'vision-test', baseUrl: m.url, token: TOKEN, reasoningEffort: 'low', sleep: async () => undefined } });

describe('openai-vision of the benchmark', () => {
  it('reads documents, records usage per document and a performance block, and keeps the token out of every output', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify(ANSWER), usage: USAGE } });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('openai-vision', dataset, config(mock));
    expect(extractor).toMatchObject({ id: 'openai-vision:vision-test', location: 'local' });
    const result = await runBenchmark({ dataset, extractor, limit: 3, date: DATE });
    expect(result.documents.every((d) => d.usage?.promptTokens === 1000 && d.usage.cachedTokens === 200 && d.usage.reasoningTokens === 10)).toBe(true);
    expect(result.performance?.tokens).toEqual({ documents: 3, prompt: 3000, cached: 600, completion: 300, reasoning: 30 });
    expect(result.performance?.durationMs.median).toBeGreaterThanOrEqual(0);
    expect(result.extractor.details).toMatchObject({ model: 'vision-test', reasoningEffort: 'low' });
    const everything = JSON.stringify(result) + formatText(result) + formatMarkdown(result);
    expect(everything).not.toContain(TOKEN);
    expect(formatText(result)).toContain('tokens per document:');
    expect(formatText(result)).toContain('prompt 1 000 (cached 200), completion 100 (reasoning 10)');
    expect(formatMarkdown(result)).toContain('tokens per document');
    expect(mock.requests.filter((r) => r.path === '/v1/models')).toHaveLength(1); // prepare
    expect(mock.requests.filter((r) => r.path === '/v1/chat/completions').every((r) => r.body?.['reasoning_effort'] === 'low')).toBe(true);
  }, 60_000);

  it('a failed document counts as failed, has no usage, and the run goes on', async () => {
    mock = await startMockOpenAi({ chat: [{ status: 400, json: { error: { message: 'no images here' } } }, { content: JSON.stringify(ANSWER), usage: USAGE }] });
    const dataset = await loadDataset(SYNTHETIC);
    const result = await runBenchmark({ dataset, extractor: createExtractor('openai-vision', dataset, config(mock)), limit: 2, date: DATE });
    expect(result.documents.map((d) => d.failed)).toEqual([true, false]);
    expect(result.documents[0]?.usage).toBeUndefined();
    expect(result.documents[0]?.error).toContain('bad_request');
    expect(result.performance?.tokens.documents).toBe(1);
  }, 60_000);

  it('stops before any document when the model is not in the list', async () => {
    mock = await startMockOpenAi({ models: ['other'] });
    const dataset = await loadDataset(SYNTHETIC);
    await expect(runBenchmark({ dataset, extractor: createExtractor('openai-vision', dataset, config(mock)), limit: 1, date: DATE })).rejects.toThrow(/model_unavailable/);
    expect(mock.requests.map((r) => r.path)).toEqual(['/v1/models']);
  });

  it('needs the base URL, the model and the token, with clear errors', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    expect(() => createExtractor('openai-vision', dataset, { openai: { model: 'm', token: 't' } })).toThrow(/--base-url/);
    expect(() => createExtractor('openai-vision', dataset, { openai: { baseUrl: 'https://x.example/v1', token: 't' } })).toThrow(/--model/);
    expect(() => createExtractor('openai-vision', dataset, { openai: { baseUrl: 'https://x.example/v1', model: 'm' } })).toThrow(/MARIE_BENCH_TOKEN/);
    expect(() => createExtractor('openai-vision', dataset, { openai: { baseUrl: 'https://x.example/v1', model: 'm', token: '' } })).toThrow(/MARIE_BENCH_TOKEN/);
  });

  it('classes a base URL as loopback, private or public', () => {
    expect(networkOf('http://127.0.0.1:8000/v1')).toBe('loopback');
    expect(networkOf('http://localhost:8000/v1')).toBe('loopback');
    expect(networkOf('http://192.168.1.4:8000/v1')).toBe('private');
    expect(networkOf('http://100.100.1.1:8000/v1')).toBe('private');
    expect(networkOf('https://inference.hetzner.com/v1')).toBe('public');
    expect(networkOf('http://8.8.8.8/v1')).toBe('public');
    expect(networkOf('http://[fd12::1]/v1')).toBe('private');
    // names that only begin like an address of the own network are public hosts
    for (const host of ['10.example.com', '127.0.0.1.nip.io', '192.168.1.4.example.com', '172.16.0.1.example.com', '100.64.0.1.example.com']) expect(networkOf(`http://${host}/v1`), host).toBe('public');
    expect(() => networkOf('nope')).toThrow(/--base-url/);
  });
});

describe('joint with the openai reader', () => {
  it('merges the rules with the API model and carries its usage', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify(ANSWER), usage: USAGE } });
    const dataset = await loadDataset(SYNTHETIC);
    const extractor = createExtractor('joint', dataset, { ...config(mock), reader: 'openai' });
    expect(extractor.id).toBe('joint');
    expect(extractor.version).toMatch(/\+openai-prompt\d+-schema\d+-post\d+\+joint-\d+$/);
    const reading = await extractor.extractWithUsage?.({ path: TILL, bytes: new Uint8Array(await readFile(TILL)), mimeType: 'application/pdf' });
    expect(reading?.usage?.promptTokens).toBe(1000);
    expect(reading?.prediction.fields.gross?.value).toBe(4304);
    expect(reading?.prediction.fields.gross?.reasons).toContain('readers_agree');
    expect(extractor.describe?.()).toMatchObject({ model: { model: 'vision-test' } });
  }, 60_000);

  it('the default reader stays the Ollama one, which has no usage', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    expect(createExtractor('joint', dataset, { ollama: { model: 'x' } }).extractWithUsage).toBeUndefined();
  });
});

describe('the privacy guard for an API in the cloud', () => {
  // The document file is removed after loading: a run that read it before the guard would fail with another error.
  async function privateDatasetWithoutFile() {
    const dir = await makeDataset('private');
    const dataset = await loadDataset(dir);
    await rm(join(dir, 'documents', 'a.pdf'));
    return dataset;
  }

  const publicConfig = (resolved: string[]) => ({
    openai: { model: 'zai-org/GLM-5.3-Flash', baseUrl: 'https://inference.example.com/v1', token: TOKEN, resolve: ((host: string) => void resolved.push(host)) as never, sleep: async () => undefined },
  });

  it('refuses openai-vision with a public host on a private set before any document is read and before any request', async () => {
    const dataset = await privateDatasetWithoutFile();
    const resolved: string[] = [];
    const extractor = createExtractor('openai-vision', dataset, publicConfig(resolved));
    expect(extractor.location).toBe('cloud');
    await expect(runBenchmark({ dataset, extractor, date: DATE })).rejects.toThrow(PrivacyViolationError);
    expect(resolved).toEqual([]);
  });

  it('refuses joint --reader openai with a public host on a private set the same way', async () => {
    const dataset = await privateDatasetWithoutFile();
    const resolved: string[] = [];
    const extractor = createExtractor('joint', dataset, { ...publicConfig(resolved), reader: 'openai' });
    expect(extractor.location).toBe('cloud');
    await expect(runBenchmark({ dataset, extractor, date: DATE })).rejects.toThrow(PrivacyViolationError);
    expect(resolved).toEqual([]);
  });

  it('states the public host, and joint passes it on; a manifest that names it lets the run start', async () => {
    const dataset = await privateDatasetWithoutFile();
    const resolved: string[] = [];
    expect(createExtractor('openai-vision', dataset, publicConfig(resolved)).host).toBe('inference.example.com');
    expect(createExtractor('joint', dataset, { ...publicConfig(resolved), reader: 'openai' }).host).toBe('inference.example.com');
    const extractor = createExtractor('openai-vision', dataset, publicConfig(resolved));
    expect(() => assertPrivacyAllowed(extractor.location, 'private', { host: extractor.host, allowedHosts: ['inference.example.com'] })).not.toThrow();
    expect(() => assertPrivacyAllowed(extractor.location, 'private', { host: extractor.host, allowedHosts: ['inference.example.org'] })).toThrow(PrivacyViolationError);
  });

  it('lets a server in the own network read a private set', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify(ANSWER), usage: USAGE } });
    const dataset = await loadDataset(await makeDataset('private'));
    const result = await runBenchmark({ dataset, extractor: createExtractor('openai-vision', dataset, config(mock)), date: DATE });
    expect(result.documents).toHaveLength(1);
  });
});

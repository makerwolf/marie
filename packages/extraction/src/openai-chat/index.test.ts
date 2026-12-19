import { createCanvas } from '@napi-rs/canvas';
import { afterEach, describe, expect, it } from 'vitest';
import { INTERMEDIATE_JSON_SCHEMA } from '../ollama-vision/spec.js';
import { collapseModelIds } from './check.js';
import { createOpenAiVision, OpenAiChatError } from './index.js';
import { startMockOpenAi, type MockOpenAi } from './mock-openai.js';

const TOKEN = 'sk-test-SECRET-token-123';
const ANSWER = {
  documentKind: 'till_receipt', supplierName: 'Nimmerhandel OG', supplierAddress: 'Phantasiering 3, 8848 Musterhausen', supplierVatId: 'ATU71430908', documentNumber: '766605',
  issueDate: '21.07.2026', dueDate: '', serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '39,13', taxTotal: '3,91', grossTotal: '43,04',
  taxLines: [{ rate: '10 %', base: '39,13', tax: '3,91', subject: 'Diesel' }], iban: '', paymentReference: '', subject: 'Diesel',
};

let mock: MockOpenAi | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

function png(): { bytes: Uint8Array; mimeType: string } {
  const canvas = createCanvas(300, 200);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, 300, 200);
  return { bytes: new Uint8Array(canvas.toBuffer('image/png')), mimeType: 'image/png' };
}

const make = (m: MockOpenAi, extra: Record<string, unknown> = {}) => createOpenAiVision({ baseUrl: m.url, model: 'vision-test', token: TOKEN, network: 'loopback', sleep: async () => undefined, ...extra });
const chatBody = (m: MockOpenAi): Record<string, any> => m.requests.find((r) => r.path === '/v1/chat/completions')?.body as Record<string, any>;

describe('openai-vision', () => {
  it('sends system prompt, text and data-URL pages, a strict schema, temperature 0 and a seed; no reasoning level by default', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify(ANSWER) } });
    const extractor = make(mock);
    const { prediction } = await extractor.extractWithUsage(png());
    expect(prediction.fields.gross?.value).toBe(4304);
    const body = chatBody(mock);
    expect(body).toMatchObject({ model: 'vision-test', temperature: 0, seed: 42, max_tokens: 4096, stream: false });
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body['messages'][0].role).toBe('system');
    const parts = body['messages'][1].content as { type: string; text?: string; image_url?: { url: string } }[];
    expect(parts[0]).toMatchObject({ type: 'text' });
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(1);
    const url = parts[1]?.image_url?.url ?? '';
    expect(url).toMatch(/^data:image\/png;base64,/);
    expect(Buffer.from(url.split(',')[1] as string, 'base64').subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(body['response_format']).toMatchObject({ type: 'json_schema', json_schema: { name: 'receipt_reading', strict: true } });
    const schema = body['response_format'].json_schema.schema;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.taxLines.items.additionalProperties).toBe(false);
    expect(schema.required).toEqual(INTERMEDIATE_JSON_SCHEMA.required);
    expect(mock.requests.map((r) => r.path)).toEqual(['/v1/chat/completions']);
  });

  it('sends the reasoning level when set', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify(ANSWER) } });
    await make(mock, { reasoningEffort: 'low' }).extract(png());
    expect(chatBody(mock)['reasoning_effort']).toBe('low');
  });

  it('returns the usage and the token is only in the header', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify(ANSWER), usage: { prompt_tokens: 900, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 300 }, completion_tokens_details: { reasoning_tokens: 0 } } } });
    const extractor = make(mock);
    const reading = await extractor.extractWithUsage(png());
    expect(reading.usage).toEqual({ promptTokens: 900, cachedTokens: 300, completionTokens: 80, reasoningTokens: 0 });
    expect(mock.requests.every((r) => r.headers['authorization'] === `Bearer ${TOKEN}` && !JSON.stringify(r.body ?? {}).includes(TOKEN))).toBe(true);
    expect(JSON.stringify(extractor.describe())).not.toContain(TOKEN);
    expect(JSON.stringify(reading)).not.toContain(TOKEN);
  });

  it('is local on the own network and cloud on a public host; the id and version name the reader', () => {
    expect(createOpenAiVision({ baseUrl: 'https://inference.hetzner.com/v1', model: 'zai-org/GLM-5.3-Flash', token: TOKEN, network: 'public' })).toMatchObject({ id: 'openai-vision:zai-org/GLM-5.3-Flash', location: 'cloud' });
    const local = createOpenAiVision({ baseUrl: 'http://127.0.0.1:8000/v1', model: 'm', network: 'loopback' });
    expect(local.location).toBe('local');
    expect(local.version).toMatch(/^openai-prompt\d+-schema\d+-post\d+$/);
    expect(() => createOpenAiVision({ baseUrl: 'http://127.0.0.1:8000/v1', model: 'm', network: 'public' })).toThrow(OpenAiChatError);
  });

  it('prepare reads the model list and refuses a model that is not in it', async () => {
    mock = await startMockOpenAi({ models: ['vision-test', 'other'] });
    await expect(make(mock).prepare()).resolves.toBeUndefined();
    await expect(make(mock, { model: 'missing' }).prepare()).rejects.toThrow(/model_unavailable/);
  });

  it('describes model, host, reasoning level and options, never the token', async () => {
    mock = await startMockOpenAi();
    const description = make(mock, { reasoningEffort: 'none' }).describe();
    expect(description).toMatchObject({ model: 'vision-test', reasoningEffort: 'none', host: new URL(mock.url).host, network: 'loopback', options: { temperature: 0, seed: 42 } });
    expect(JSON.stringify(description)).not.toContain(TOKEN);
  });

  it('fails a document on a cut answer, on text that is no JSON and on a wrong shape', async () => {
    mock = await startMockOpenAi({ chat: { content: '{"documentKind":', finishReason: 'length' } });
    await expect(make(mock).extract(png())).rejects.toThrow(/answer_cut/);
    await mock.close();
    mock = await startMockOpenAi({ chat: { content: 'I cannot read this.' } });
    await expect(make(mock).extract(png())).rejects.toThrow(/not_json/);
    await mock.close();
    mock = await startMockOpenAi({ chat: { content: JSON.stringify({ ...ANSWER, grossTotal: 43.04 }) } });
    await expect(make(mock).extract(png())).rejects.toThrow(/does not match the schema.*grossTotal/);
  });

  it('accepts JSON in a code fence and refuses other file types', async () => {
    mock = await startMockOpenAi({ chat: { content: '```json\n' + JSON.stringify(ANSWER) + '\n```' } });
    expect((await make(mock).extract(png())).fields.supplierName?.value).toBe('Nimmerhandel OG');
    await expect(make(mock).extract({ bytes: new Uint8Array([1]), mimeType: 'text/plain' })).rejects.toThrow(/unsupported file type/);
  });

  it('retries a rate limit and reports the attempts', async () => {
    mock = await startMockOpenAi({ chat: [{ status: 429, headers: { 'Retry-After': '1' }, text: 'rate limit exceeded' }, { content: JSON.stringify(ANSWER) }] });
    expect((await make(mock).extractWithUsage(png())).attempts).toBe(2);
  });
});

describe('openai-vision assign', () => {
  const candidates = [{ id: 'c-office', name: 'Büro', examples: 'Papier' }, { id: 'c-car', name: 'Kfz', examples: null }];

  it('asks with the same prompt, a strict schema over the candidates and the reasoning level, reports the usage, and maps the numbers to ids', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify({ categories: [2, 1] }), usage: { prompt_tokens: 50, completion_tokens: 7 } } });
    const seen: unknown[] = [];
    const extractor = make(mock, { reasoningEffort: 'low' });
    const answer = await extractor.assign(['Diesel', null, 'Papier'], candidates, null, (usage) => seen.push(usage));
    // the second subject has no text and no hint: it is not asked, so the answer has two numbers
    expect(answer).toEqual(['c-car', null, 'c-office']);
    const body = chatBody(mock);
    expect(body['messages'][0].content).toContain('expense category');
    expect(body['response_format'].json_schema.schema.additionalProperties).toBe(false);
    expect(body['response_format'].json_schema.schema.properties.categories.items.enum).toEqual([0, 1, 2]);
    expect(body['reasoning_effort']).toBe('low');
    expect(JSON.stringify(body['messages'])).not.toContain('image_url');
    expect(seen).toEqual([{ promptTokens: 50, cachedTokens: null, completionTokens: 7, reasoningTokens: null }]);
    expect(extractor.assignVersion).toMatch(/^\d+$/);
  });

  it('returns the ids in the order of the subjects, null for none and for a subject without a text', async () => {
    mock = await startMockOpenAi({ chat: { content: JSON.stringify({ categories: [2, 0] }) } });
    expect(await make(mock).assign(['Diesel', null, 'unclear'], candidates)).toEqual(['c-car', null, null]);
    await mock.close();
    mock = await startMockOpenAi({ chat: { content: JSON.stringify({ categories: [1, 1] }) } });
    // the hint of the person is the subject of a row the model read none for
    expect(await make(mock).assign([null, null], candidates, 'Parkbeleg')).toEqual(['c-office', 'c-office']);
  });

  it('fails with a code, and the usage of an answer that was no use is on the error and reported', async () => {
    mock = await startMockOpenAi({ chat: { content: 'nonsense', usage: { prompt_tokens: 9, completion_tokens: 1 } } });
    const seen: unknown[] = [];
    const error = await make(mock).assign(['Diesel'], candidates, null, (usage) => seen.push(usage)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OpenAiChatError);
    expect((error as OpenAiChatError).code).toBe('not_json');
    expect(seen).toHaveLength(1);
    expect((error as OpenAiChatError).usage?.promptTokens).toBe(9);
  });

  it('asks nothing when there is no subject and no hint', async () => {
    mock = await startMockOpenAi();
    expect(await make(mock).assign([null, ''], candidates)).toEqual([null, null]);
    expect(mock.requests).toHaveLength(0);
  });
});

describe('collapseModelIds', () => {
  it('shows the id MARIE knows for a model with two ids, else the first, and keeps entries without a root', () => {
    const entries = [
      { id: 'z-ai/glm', root: 'zai-org/GLM' },
      { id: 'zai-org/GLM', root: 'zai-org/GLM' },
      { id: 'a/one', root: 'x/shared' },
      { id: 'b/one', root: 'x/shared' },
      { id: 'solo', root: null },
      { id: 'other', root: null },
    ];
    expect(collapseModelIds(entries, ['zai-org/GLM'])).toEqual(['zai-org/GLM', 'a/one', 'solo', 'other']);
    expect(collapseModelIds(entries)).toEqual(['z-ai/glm', 'a/one', 'solo', 'other']);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { OllamaClient, verifyLocalModel } from '../ollama-vision/client.js';
import { startMockOllama, VISION_MODEL, type MockOllama, type MockOptions } from '../ollama-vision/mock-ollama.js';
import { OpenAiClient } from '../openai-chat/client.js';
import { startMockOpenAi } from '../openai-chat/mock-openai.js';
import { askCalculation, askCalculationOpenAi, CALCULATE_SYSTEM_PROMPT, calculateSchema, calculateUserPrompt, readAnswer } from './ask.js';
import type { CatalogueItem } from './items.js';

let mock: MockOllama | undefined;
afterEach(async () => {
  await mock?.close();
  mock = undefined;
});

const ITEMS: CatalogueItem[] = [
  { number: '7', name: 'Schleif\narbeiten', unit: 'hour', unitPriceNet: 5500 },
  { number: '12', name: 'Zimmer', unit: 'own', unitName: 'Nacht', unitPriceNet: 9000 },
];
const EMPTY = JSON.stringify({ lines: [], questions: [], total: null });

async function ask(chat: MockOptions['chat'], items: readonly CatalogueItem[] | null = ITEMS) {
  mock = await startMockOllama({ ...VISION_MODEL, show: { capabilities: ['completion'] }, chat: chat ?? EMPTY });
  const client = new OllamaClient(mock.url);
  await expect(verifyLocalModel(client, 'vision-test:8b')).rejects.toThrow('no vision capability');
  const model = await verifyLocalModel(client, 'vision-test:8b', { vision: false });
  const result = await askCalculation(client, model, { text: 'Drei Türen', items, rules: ['Mindestens 3 Stunden.'] });
  return { result, bodies: mock.requests.filter((request) => request.path === '/api/chat').map((request) => request.body as { messages: { content: string }[]; format: unknown; options: { seed: number } }) };
}

describe('asking a model', () => {
  it('sends names, units and rules, never a price', () => {
    const prompt = calculateUserPrompt({ text: 'Drei "Türen"\nschleifen', items: ITEMS, rules: ['Mindestens 3 Stunden.'] });
    expect(prompt).toContain('7 | Schleif arbeiten | hour\n12 | Zimmer | Nacht');
    expect(prompt).toContain('- Mindestens 3 Stunden.');
    expect(prompt).toContain('"Drei \\"Türen\\" schleifen"');
    expect(prompt).not.toMatch(/5500|55|9000/u);
    expect(calculateUserPrompt({ text: 'x', items: null, rules: [] })).not.toMatch(/Rules|Schleif/u);
  });

  it('lets only the items of the list be chosen, and none without a list', () => {
    expect(JSON.stringify(calculateSchema(ITEMS))).toContain('"enum":["7","12"]');
    expect(JSON.stringify(calculateSchema(null))).toContain('"item":{"type":"null"}');
    expect(JSON.stringify(calculateSchema(ITEMS))).not.toMatch(/maxLength|\$schema/u);
  });

  it('shows an example that is an answer', () => {
    const example = CALCULATE_SYSTEM_PROMPT.slice(CALCULATE_SYSTEM_PROMPT.indexOf('{"lines"'));
    expect(readAnswer(example).lines).toHaveLength(7);
  });

  it('asks once when the answer can be used, twice at most when not', async () => {
    const good = await ask(EMPTY);
    expect(good.result).toMatchObject({ answer: { lines: [], questions: [], total: null }, attempts: 1, failure: null, tokensIn: 10, tokensOut: 20 });
    expect(good.bodies[0]?.format).toEqual(calculateSchema(ITEMS));
    await mock?.close();
    const bad = await ask('{"lines":');
    expect(bad.result).toMatchObject({ answer: null, attempts: 2, failure: 'model output is not valid JSON', tokensOut: 40 });
    expect(bad.bodies.map((body) => body.options.seed)).toEqual([42, 43]);
  });

  it('asks an OpenAI-compatible host the same, and counts an answer that was cut off', async () => {
    const host = await startMockOpenAi({ chat: [{ content: '{"lines":', finishReason: 'length' }, { content: EMPTY }] });
    try {
      const client = new OpenAiClient({ baseUrl: host.url, network: 'loopback', token: 'not-a-token' });
      const input = { text: 'Drei Türen', items: ITEMS, rules: [] };
      const result = await askCalculationOpenAi(client, 'vision-test', input, { effort: 'low' });
      expect(result).toMatchObject({ answer: { lines: [] }, attempts: 2, failure: 'model output was cut off (token limit)', tokensIn: 20, tokensOut: 40 });
      expect(host.requests.map((request) => request.body?.['seed'])).toEqual([42, 43]);
      expect(host.requests[0]?.body).toMatchObject({
        reasoning_effort: 'low',
        messages: [{ role: 'system', content: CALCULATE_SYSTEM_PROMPT }, { role: 'user', content: calculateUserPrompt(input) }],
        response_format: { json_schema: { schema: calculateSchema(ITEMS), strict: true } },
      });
      expect(JSON.stringify(host.requests.map((request) => request.body))).not.toContain('not-a-token');
    } finally {
      await host.close();
    }
  });

  it('names what does not fit the schema', () => {
    expect(() => readAnswer('{"lines":[],"questions":[]}')).toThrow(/does not match the schema: total/u);
  });
});

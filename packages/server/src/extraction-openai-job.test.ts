/**
 * The check and the reading job for the state `openai_compatible` (ADR-0063 tickets 7 and 8): the three steps of the check, a receipt read through a mock provider and stored with its host and
 * token counts, the failure codes, the pause of the model lane and what lifts it, the usage of the month, and the isolation of clients (two organizations, a new token). Over in-memory
 * stores and `mock-openai.ts` on a loopback port; no real provider.
 */
import { encodeBase64 } from '@marie/files';
import { createOpenAiVision } from '@marie/extraction';
import { startMockOpenAi, type MockOpenAi } from '@marie/extraction/testing';
import { EXTRACTION_DESTINATIONS } from '@marie/receipts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { samplePdf } from '@marie/files/testing';
import { ExtractionJob, classifyFailure, type JobExtractor } from './extraction-job.js';
import { ORG, refused, run, setup, type Env } from './invoicing-setup.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic', 'documents');
const TOKEN = 'hz-test-token-SECRET-0123456789';

const ANSWER = {
  documentKind: 'invoice', supplierName: 'Papier GmbH', supplierAddress: '', supplierVatId: '', documentNumber: 'R-1', issueDate: '10.07.2026', dueDate: '',
  serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '100,00', taxTotal: '20,00', grossTotal: '120,00', taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00', subject: '' }], iban: '', paymentReference: '', subject: '',
};
/** The invented page of the check: its gross total is 47,60 Euro. */
const CHECK_ANSWER = { ...ANSWER, supplierName: 'Probe Handel GmbH', documentNumber: '2026-0042', issueDate: '15.01.2026', netTotal: '39,67', taxTotal: '7,93', grossTotal: '47,60', taxLines: [{ rate: '20 %', base: '39,67', tax: '7,93', subject: 'Beratung' }] };
const USAGE = { prompt_tokens: 900, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 300 }, completion_tokens_details: { reasoning_tokens: 5 } };

const mocks: MockOpenAi[] = [];
afterEach(async () => {
  await Promise.all(mocks.splice(0).map((mock) => mock.close()));
});
const mock = async (options: Parameters<typeof startMockOpenAi>[0] = {}) => {
  const started = await startMockOpenAi({ chat: { content: JSON.stringify(ANSWER), usage: USAGE }, ...options });
  mocks.push(started);
  return started;
};
const chatCalls = (m: MockOpenAi): number => m.requests.filter((r) => r.path === '/v1/chat/completions').length;

/** The job with the real OpenAI extractor over the in-process PDF reader (the default one starts a child process); counts the clients it builds. */
function jobFor(builds: { token: (string | undefined)[] } = { token: [] }) {
  return new ExtractionJob({
    openAiExtractorFor: (request) => {
      builds.token.push(request.openai?.token);
      return createOpenAiVision({ baseUrl: request.url, model: request.model, network: request.openai?.network ?? 'loopback', ...(request.openai?.token === undefined ? {} : { token: request.openai.token }), ...(request.openai?.reasoningEffort ? { reasoningEffort: request.openai.reasoningEffort } : {}), timeoutMs: 10_000, sleep: async () => undefined });
    },
    probeTimeoutMs: 3000,
  });
}

const setUp = async (m: MockOpenAi, extra: Record<string, unknown> = {}, job: ExtractionJob = jobFor()) => {
  const env = setup({ extraction: job });
  await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: m.url, model: 'vision-test', ...extra });
  return { env, job };
};

const capture = (env: Env, name = 'plain-1') => {
  const path = join(SYNTHETIC, `${name}.pdf`);
  return run(env, 'receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(existsSync(path) ? readFileSync(path) : samplePdf(name)) });
};

const got = (env: Env) => run(env, 'extraction_settings.get', {});

describe('the check of an OpenAI-compatible provider', () => {
  const check = (env: Env) => run(env, 'extraction_settings.check', {});

  it('says no_token for a public host without a stored token, without any call', async () => {
    const env = setup({ extraction: jobFor() });
    await run(env, 'extraction_consent.give', { host: 'inference.hetzner.com', agreementConcluded: true });
    await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'https://inference.hetzner.com/v1', model: 'zai-org/GLM-5.3-Flash' });
    expect(await check(env)).toMatchObject({ provider: 'openai_compatible', status: 'failed', reason: 'no_token', steps: { models: 'no_token', model: 'skipped', reading: 'skipped' }, models: [], storedModelUsable: null, usage: null, onThisMachine: false });
  });

  it('says provider_auth for a token the provider does not accept', async () => {
    const m = await mock({ models: { status: 401, json: { error: { message: 'Invalid token' } } } });
    const { env } = await setUp(m);
    await run(env, 'extraction_token.set', { token: TOKEN });
    expect(await check(env)).toMatchObject({ status: 'failed', reason: 'provider_auth', steps: { models: 'provider_auth', model: 'skipped', reading: 'skipped' } });
    expect(chatCalls(m)).toBe(0);
    expect(m.requests[0]?.headers['authorization']).toBe(`Bearer ${TOKEN}`);
  });

  it('says unreachable when nothing answers', async () => {
    const m = await mock();
    const { env } = await setUp(m);
    await m.close();
    mocks.pop();
    expect(await check(env)).toMatchObject({ status: 'failed', reason: 'unreachable', steps: { models: 'unreachable' } });
  });

  it('says model_unavailable when the stored model is not in the list, and lists what is', async () => {
    const m = await mock({ models: ['other-model', 'third'] });
    const { env } = await setUp(m);
    expect(await check(env)).toMatchObject({ status: 'failed', reason: 'model_unavailable', steps: { models: 'ok', model: 'model_unavailable', reading: 'skipped' }, models: [{ name: 'other-model' }, { name: 'third' }], storedModelUsable: false });
    expect(chatCalls(m)).toBe(0);
  });

  it('says model_no_vision when the reading does not contain the invented amount, and schema_ignored when the answer is not the schema', async () => {
    const m = await mock({ chat: { content: JSON.stringify({ ...CHECK_ANSWER, grossTotal: '1,00' }), usage: USAGE } });
    const { env } = await setUp(m);
    expect(await check(env)).toMatchObject({ status: 'failed', reason: 'model_no_vision', steps: { models: 'ok', model: 'ok', reading: 'model_no_vision' }, storedModelUsable: true, usage: { prompt: 900, cached: 300, completion: 80, reasoning: 5 } });
    const ignoring = await mock({ chat: { content: 'I am sorry, I cannot read images.', usage: USAGE } });
    const second = await setUp(ignoring);
    expect(await check(second.env)).toMatchObject({ status: 'failed', reason: 'schema_ignored', steps: { reading: 'schema_ignored' }, usage: { prompt: 900 } });
    const wrongShape = await mock({ chat: { content: JSON.stringify({ ...CHECK_ANSWER, grossTotal: 47.6 }) } });
    expect(await check((await setUp(wrongShape)).env)).toMatchObject({ reason: 'schema_ignored' });
  });

  it('passes with the real prompt, the strict schema and the reasoning effort; shows each model once and the tokens of the test; nothing of the token', async () => {
    const hetzner = EXTRACTION_DESTINATIONS[0]?.models[0]?.id as string;
    const m = await mock({
      models: {
        json: {
          object: 'list',
          data: [
            { id: 'z-ai/glm-5.3-flash', object: 'model', root: hetzner },
            { id: hetzner, object: 'model', root: hetzner },
            { id: 'Qwen/Qwen4-35B-A3B', object: 'model', root: 'Qwen/Qwen4-35B-A3B' },
            { id: 'qwen/qwen4-35b-a3b', object: 'model', root: 'Qwen/Qwen4-35B-A3B' },
            { id: 'plain-model', object: 'model' },
          ],
        },
      },
      chat: { content: JSON.stringify(CHECK_ANSWER), usage: USAGE },
    });
    const env = setup({ extraction: jobFor() });
    await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: m.url, model: 'z-ai/glm-5.3-flash', reasoningEffort: 'low' });
    await run(env, 'extraction_token.set', { token: TOKEN });
    const result = await check(env);
    expect(result).toEqual({
      provider: 'openai_compatible',
      status: 'ok',
      reason: null,
      onThisMachine: true,
      models: [{ name: hetzner }, { name: 'Qwen/Qwen4-35B-A3B' }, { name: 'plain-model' }],
      storedModelUsable: true,
      steps: { models: 'ok', model: 'ok', reading: 'ok' },
      usage: { prompt: 900, cached: 300, completion: 80, reasoning: 5 },
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    const body = m.requests.find((r) => r.path === '/v1/chat/completions')?.body as Record<string, any>;
    expect(body).toMatchObject({ model: 'z-ai/glm-5.3-flash', reasoning_effort: 'low', temperature: 0, response_format: { type: 'json_schema', json_schema: { strict: true } } });
    expect(body['messages'][1].content.some((part: { type: string; image_url?: { url: string } }) => part.type === 'image_url' && part.image_url?.url.startsWith('data:image/jpeg;base64,'))).toBe(true);
    expect(JSON.stringify(env.audit.events(ORG))).not.toContain(TOKEN);
  });

  it('takes no token as input, and checks Ollama as before when an address is given', async () => {
    const m = await mock();
    const { env } = await setUp(m);
    const wrong = await env.executor.execute('extraction_settings.check', { token: 'x' }, { actor: { type: 'user', id: 'u1', scopes: new Set(['extraction_settings:write']) }, channel: 'api', organizationId: ORG, now: new Date() });
    // an unknown key is ignored by the schema (never read): the check uses the stored token only
    expect(JSON.stringify(wrong)).not.toContain('"token":"x"');
    expect(await run(env, 'extraction_settings.check', { url: 'https://127.0.0.1:11434' })).toMatchObject({ status: 'failed', reason: 'address_not_allowed' });
  });
});

describe('a receipt read through an OpenAI-compatible provider', () => {
  it('is stored with the host and the token counts, and the month shows them', async () => {
    const m = await mock();
    const { env, job } = await setUp(m);
    await run(env, 'extraction_token.set', { token: TOKEN });
    const captured = await capture(env);
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'applied', provider: 'openai_compatible', model: 'vision-test', providerHost: new URL(m.url).host, tokens: { prompt: 900, cached: 300, completion: 80, reasoning: 5 } });
    expect(receipt['extractionState']).toMatchObject({ providerOn: true, provider: 'openai_compatible', providerHost: new URL(m.url).host, setting: 'openai_compatible' });
    expect(m.requests.every((r) => r.headers['authorization'] === `Bearer ${TOKEN}`)).toBe(true);
    expect(await got(env)).toMatchObject({ paused: null, usageThisMonth: { runs: 1, prompt: 900, cached: 300, completion: 80, reasoning: 5 } });
    expect(JSON.stringify(env.audit.events(ORG))).not.toContain(TOKEN);
    // the audit says where it went and how much, never what was read
    const stored = env.audit.events(ORG).find((event) => event.command === 'receipt.store_extraction');
    expect(stored?.input).toMatchObject({ provider: 'openai_compatible', providerHost: new URL(m.url).host, tokens: { prompt: 900 } });
  });

  it('is not read by the model without a token on a public host, with the consent withdrawn, or with another state: nothing is sent', async () => {
    const m = await mock();
    const job = jobFor();
    const env = setup({ extraction: job });
    await run(env, 'extraction_consent.give', { host: 'llm.example.com', providerName: 'Example AG', country: 'CH', storageStatement: 'Nothing is stored.', agreementConcluded: true });
    await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'https://llm.example.com/v1', model: 'vision-test' });
    const captured = await capture(env);
    await job.idle();
    // the rules read it (or nothing did); no model run exists and the provider was never asked (the host has no consent-and-token pair that opens)
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect((receipt['extraction'] as { method?: string } | null)?.method ?? 'rules').toBe('rules');
    expect(m.requests).toHaveLength(0);
    expect(await refused(env, 'receipt.extract_inbox', {})).toMatchObject({ code: 'no_provider' });
    // with a token the same setting would read: the consent withdrawn turns the state off and nothing is read by a model again
    await run(env, 'extraction_token.set', { token: TOKEN });
    await run(env, 'extraction_consent.withdraw', {});
    expect(await got(env)).toMatchObject({ state: 'off', tokenConfigured: true });
    expect(await refused(env, 'receipt.extract_inbox', {})).toMatchObject({ code: 'no_provider' });
  });

  it.each([
    ['provider_auth', { models: { status: 401, text: 'unauthorized' }, chat: { status: 401, text: 'unauthorized' } }, true],
    ['model_unavailable', { chat: { status: 401, text: 'unauthorized' } }, true],
    ['provider_budget', { chat: { status: 429, text: 'Your monthly token limit is reached' } }, true],
    ['request_too_large', { chat: { status: 413, text: 'too large' } }, false],
    ['rate_limited', { chat: { status: 429, headers: { 'Retry-After': '0' }, text: 'rate limit, slow down' } }, false],
    ['provider_unreachable', { chat: { status: 503, headers: { 'Retry-After': '0' }, text: 'busy' } }, false],
    ['invalid_output', { chat: { content: 'no json here', usage: USAGE } }, false],
  ] as const)('stores the reading of the rules and says %s when the provider fails that way (paused: %s)', async (code, options, pauses) => {
    const m = await mock(options as Parameters<typeof startMockOpenAi>[0]);
    const { env, job } = await setUp(m);
    const captured = await capture(env);
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    const extraction = receipt['extraction'] as { method: string; problems: { code: string }[]; providerHost?: string; tokens?: unknown };
    expect(extraction.problems.map((problem) => problem.code)).toContain(code);
    // a reading by the rules when they found something, else the failed run of the model with the code
    expect(['rules', 'model']).toContain(extraction.method);
    if (extraction.method === 'model') expect(extraction).toMatchObject({ outcome: 'failed', providerHost: new URL(m.url).host });
    if (code === 'invalid_output' && extraction.method === 'model') expect(extraction.tokens).toMatchObject({ prompt: 900 });
    // billed all the same, also when the run that was kept is the one of the rules
    if (code === 'invalid_output') expect((await got(env))['usageThisMonth']).toEqual({ runs: 1, prompt: 900, cached: 300, completion: 80, reasoning: 5 });
    expect((await got(env))['paused']).toEqual(pauses ? { code, since: expect.any(String) } : null);
  });

  it('pauses the model lane after a dead token: later receipts are read by the rules, no request goes out, the run says why; a save, a token or a passed check lifts it', async () => {
    let healthy = false;
    const m = await mock({
      models: { json: { object: 'list', data: [{ id: 'vision-test', object: 'model' }] } },
      chat: (body, res) => {
        res.writeHead(healthy ? 200 : 401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(healthy ? { choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(CHECK_ANSWER) }, finish_reason: 'stop' }], usage: USAGE } : { error: { message: 'nope' } }));
      },
    });
    const { env, job } = await setUp(m);
    // the models list works, so the 401 of the chat is a model that is gone
    await capture(env);
    await job.idle();
    expect(await got(env)).toMatchObject({ paused: { code: 'model_unavailable' } });
    const before = chatCalls(m);
    const second = await capture(env, 'plain-2');
    await job.idle();
    expect(chatCalls(m)).toBe(before);
    const read = await run(env, 'receipt.get', { id: second['receipt'].id });
    const secondRun = read['extraction'] as { method: string; problems: { code: string }[] };
    expect(secondRun.problems.map((problem) => problem.code)).toContain('model_unavailable');
    expect(secondRun.method).toBe('rules');
    // a paused lane is no refusal any more: the rules read again, so a receipt that was read needs replace (ADR-0065 section 4)
    expect(await refused(env, 'receipt.extract', { id: second['receipt'].id })).toMatchObject({ code: 'replace_required' });

    // a save lifts it
    await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: m.url, model: 'vision-test' });
    expect(await got(env)).toMatchObject({ paused: null });
    healthy = false;
    await capture(env, 'plain-3');
    await job.idle();
    expect(await got(env)).toMatchObject({ paused: { code: 'model_unavailable' } });
    // a token lifts it
    await run(env, 'extraction_token.set', { token: TOKEN });
    expect(await got(env)).toMatchObject({ paused: null });
    await capture(env, 'plain-4');
    await job.idle();
    expect(await got(env)).toMatchObject({ paused: { code: 'model_unavailable' } });
    // a check that fails keeps it, one that passes lifts it
    expect(await run(env, 'extraction_settings.check', {})).toMatchObject({ status: 'failed' });
    expect(await got(env)).toMatchObject({ paused: { code: 'model_unavailable' } });
    healthy = true;
    expect(await run(env, 'extraction_settings.check', {})).toMatchObject({ status: 'ok' });
    expect(await got(env)).toMatchObject({ paused: null });
  }, 20_000);
});

describe('classifyFailure for the OpenAI-compatible client', () => {
  const named = (code: string) => Object.assign(new Error(`${code}: x`), { name: 'OpenAiChatError', code });
  it('maps every code of the client to a code of a run', () => {
    expect(classifyFailure(named('provider_auth'))).toBe('provider_auth');
    expect(classifyFailure(named('model_unavailable'))).toBe('model_unavailable');
    expect(classifyFailure(named('provider_budget'))).toBe('provider_budget');
    expect(classifyFailure(named('rate_limited'))).toBe('rate_limited');
    expect(classifyFailure(named('request_too_large'))).toBe('request_too_large');
    expect(classifyFailure(named('timeout'))).toBe('timeout');
    expect(classifyFailure(named('provider_unavailable'))).toBe('provider_unreachable');
    expect(classifyFailure(named('answer_cut'))).toBe('invalid_output');
    expect(classifyFailure(named('not_json'))).toBe('invalid_output');
    expect(classifyFailure(named('address_not_allowed'))).toBe('provider_refused');
    expect(classifyFailure(named('bad_request'))).toBe('provider_error');
  });
});

describe('the job on its own: clients, tokens, usage', () => {
  const request = (organizationId: string, token: string | undefined, tokenSetAt: string | null, extra: Record<string, unknown> = {}) => ({
    kind: 'model' as const, organizationId, receiptId: `r-${Math.random()}`, fileId: 'f1', storageKey: 'k', mimeType: 'application/pdf', userId: 'u1', own: { vatIds: [], ibans: [], names: [] },
    provider: 'openai_compatible' as const, url: 'https://llm.example.com/v1', model: 'm', openai: { network: 'public' as const, reasoningEffort: 'low', token, tokenSetAt }, ...extra,
  });
  const reading = { prediction: { fields: { gross: { value: 100, confidence: 1, reasons: [] } } }, usage: { promptTokens: 10, cachedTokens: null, completionTokens: 5, reasoningTokens: null } };

  function stubbed(extractor: () => JobExtractor) {
    const stored: Record<string, any>[] = [];
    const builds: string[] = [];
    const job = new ExtractionJob({
      openAiExtractorFor: (asked) => {
        builds.push(`${asked.organizationId}|${asked.openai?.token}|${asked.openai?.tokenSetAt}`);
        return extractor();
      },
      pdfText: async () => ({ lines: [], layout: [] }) as never,
    });
    job.attach({
      files: { read: async () => new Uint8Array([1, 2, 3]) } as never,
      executor: {
        execute: async (name: string, input: Record<string, any>) => {
          if (name === 'receipt.category_candidates') return { status: 'executed', output: { categories: [{ id: 'c1', name: 'Büro', examples: null }], extractionHint: null } };
          stored.push({ name, ...input });
          return { status: 'executed', output: { outcome: 'applied' } };
        },
      } as never,
    });
    return { job, stored, builds };
  }
  const run1 = async (job: ExtractionJob, asked: ReturnType<typeof request>) => {
    expect(job.reserve(asked.organizationId, asked.receiptId)).toBe(true);
    job.start(asked);
    await job.idle();
  };

  it('never shares a client between two organizations, and builds a new one for a new token or another reasoning effort', async () => {
    const { job, builds } = stubbed(() => ({ version: 'v', extract: async () => reading.prediction as never, extractWithUsage: async () => reading as never }));
    await run1(job, request('org-a', 'tok-1', '2026-12-19T10:00:00Z'));
    await run1(job, request('org-a', 'tok-1', '2026-12-19T10:00:00Z'));
    expect(builds).toHaveLength(1);
    await run1(job, request('org-b', 'tok-1', '2026-12-19T10:00:00Z'));
    expect(builds).toHaveLength(2);
    await run1(job, request('org-a', 'tok-2', '2026-12-19T11:00:00Z'));
    expect(builds).toHaveLength(3);
    await run1(job, request('org-a', 'tok-2', '2026-12-19T11:00:00Z', { openai: { network: 'public', reasoningEffort: 'none', token: 'tok-2', tokenSetAt: '2026-12-19T11:00:00Z' } }));
    expect(builds).toHaveLength(4);
    // a change of the setting of one organization removes its clients (they hold its token), not the other's
    job.drop('org-a');
    await run1(job, request('org-b', 'tok-1', '2026-12-19T10:00:00Z'));
    expect(builds).toHaveLength(4);
    await run1(job, request('org-a', 'tok-2', '2026-12-19T11:00:00Z'));
    expect(builds).toHaveLength(5);
  });

  it('adds the tokens of the reading and of the assigning, also for a call that failed after an answer', async () => {
    const usage = { promptTokens: 3, cachedTokens: 1, completionTokens: 2, reasoningTokens: null };
    const { job, stored } = stubbed(() => ({
      version: 'v',
      assignVersion: '2',
      extract: async () => reading.prediction as never,
      extractWithUsage: async () => ({ prediction: { fields: { gross: { value: 100, confidence: 1, reasons: [] }, net: { value: 83, confidence: 1, reasons: [] }, tax: { value: 17, confidence: 1, reasons: [] }, taxBreakdown: { value: [{ rateBp: 2000, base: 83, tax: 17, subject: 'Papier' }], confidence: 1, reasons: ['arithmetic_ok'] } } }, usage: reading.usage }) as never,
      assign: async (_subjects, _candidates, _hint, onUsage) => {
        onUsage?.(usage);
        return ['c1'];
      },
    }));
    await run1(job, request('org-a', 'tok', '2026-12-19T10:00:00Z'));
    const run = stored.find((entry) => entry['name'] === 'receipt.store_extraction');
    expect(run).toMatchObject({ provider: 'openai_compatible', providerHost: 'llm.example.com', tokens: { prompt: 13, cached: 1, completion: 7, reasoning: null } });
  });

  it('pauses only the organization whose provider failed, and a lift before the failure ended makes it count for nothing', async () => {
    let fail = true;
    const { job, stored } = stubbed(() => ({
      version: 'v',
      extract: async () => reading.prediction as never,
      extractWithUsage: async () => {
        if (fail) throw Object.assign(new Error('provider_budget: cap'), { name: 'OpenAiChatError', code: 'provider_budget' });
        return reading as never;
      },
    }));
    await run1(job, request('org-a', 'tok', null));
    expect(job.paused('org-a')).toMatchObject({ code: 'provider_budget' });
    expect(job.paused('org-b')).toBeNull();
    expect(stored.some((entry) => entry['result']?.failure === 'provider_budget' || entry['modelFailure'] === 'provider_budget')).toBe(true);
    job.liftPause('org-a');
    expect(job.paused('org-a')).toBeNull();
    fail = false;
    await run1(job, request('org-a', 'tok', null));
    expect(job.paused('org-a')).toBeNull();
  });
});

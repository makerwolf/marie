/**
 * The setting of extraction per organization (ADR-0056): states, refusals, the probe against a mock Ollama on a loopback port, an agent that needs a
 * person's approval, the owner-only scope, dropping waiting reads when the setting changes, and `receipt.extract_inbox`. Over in-memory stores with the
 * real job; never a real Ollama.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { createOllamaVision } from '@marie/extraction';
import { VISION_MODEL, startMockOllama, type MockOllama } from '@marie/extraction/testing';
import type { Actor } from '@marie/core';
import type { ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionJob, classifyProbeFailure } from './extraction-job.js';
import { ExternalCallGate } from './external-calls.js';
import { ORG, agent, context, refused, run, setup } from './invoicing-setup.js';
import { ignoredExtractionVariables } from './web/config.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic', 'documents');

const ANSWER = JSON.stringify({
  documentKind: 'invoice',
  supplierName: 'Papier GmbH',
  supplierAddress: '',
  supplierVatId: '',
  documentNumber: 'R-1',
  issueDate: '10.07.2026',
  dueDate: '',
  serviceDateFrom: '',
  serviceDateTo: '',
  currency: 'EUR',
  netTotal: '100,00',
  taxTotal: '20,00',
  grossTotal: '120,00',
  taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00' }],
  iban: '',
  paymentReference: '',
});

describe('the extraction setting of an organization', () => {
  const mocks: MockOllama[] = [];
  afterEach(async () => {
    await Promise.all(mocks.splice(0).map((mock) => mock.close()));
  });
  const mock = async (options: Parameters<typeof startMockOllama>[0] = {}) => {
    const started = await startMockOllama({ ...VISION_MODEL, chat: ANSWER, ...options });
    mocks.push(started);
    return started;
  };
  const jobFor = (options: ConstructorParameters<typeof ExtractionJob>[0] = {}) =>
    new ExtractionJob({ extractorFor: (url, model) => createOllamaVision({ model, baseUrl: url, timeoutMs: 5000 }), probeTimeoutMs: 1500, ...options });
  /** A synthetic document of the benchmark when `name` is one (the extractor renders it); otherwise a sample PDF that is only stored. */
  const capture = (env: ReturnType<typeof setup>, name: string) => {
    const path = join(SYNTHETIC, `${name}.pdf`);
    return run(env, 'receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(existsSync(path) ? readFileSync(path) : samplePdf(name)) });
  };
  const member: Actor = { type: 'user', id: 'u2', scopes: new Set(['receipts:read', 'receipts:write']) };

  it('is not decided at first, and tells the page how many receipts wait', async () => {
    const job = jobFor();
    const env = setup({ extraction: job });
    expect(await run(env, 'extraction_settings.get', {})).toEqual({ state: 'undecided', url: null, model: null, onThisMachine: false, trustedNetwork: false, textRecognition: false, inboxWaiting: 0, reasoningEffort: null, externalConsent: null, tokenConfigured: false, tokenSetAt: null, paused: null, usageThisMonth: null, destinations: expect.any(Array) });
    const captured = await capture(env, 'one');
    // no model: the rules read the text layer of the PDF (ADR-0060); a PDF without text leaves the receipt in the inbox
    expect(captured['receipt'].extractionState).toMatchObject({ providerOn: false, setting: 'undecided', jobRunning: true });
    await capture(env, 'two');
    await job.idle();
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided', inboxWaiting: 2 });
    // a person who may read receipts reads the setting
    expect(await run(env, 'extraction_settings.get', {}, member)).toMatchObject({ state: 'undecided' });
  });

  it('stores off, reads nothing and says so on the receipts', async () => {
    const env = setup({ extraction: jobFor() });
    const out = await run(env, 'extraction_settings.set', { state: 'off' });
    expect(out).toEqual({ previous: { state: 'undecided', url: null, model: null, trustedNetwork: false, reasoningEffort: null }, current: { state: 'off', url: null, model: null, trustedNetwork: false, reasoningEffort: null } });
    // off is the question about the model only: the rules still read the text layer (ADR-0060)
    expect((await capture(env, 'off'))['receipt'].extractionState).toEqual({ providerOn: false, provider: null, model: null, providerHost: null, setting: 'off', jobRunning: true });
    // without a model `receipt.extract` asks the rules (ADR-0065 section 4): the receipt just captured is being read by them already
    expect(await refused(env, 'receipt.extract', { id: (await capture(env, 'off2'))['receipt'].id })).toMatchObject({ code: 'job_running' });
    expect(await refused(env, 'extraction_settings.set', { state: 'off', url: 'http://127.0.0.1:11434' })).toMatchObject({ code: 'invalid_input' });
  });

  it('checks an address without storing anything, and lists the models that read images', async () => {
    const ollama = await mock({ tags: [...VISION_MODEL.tags, { name: 'text-only:1b', model: 'text-only:1b', digest: 'x' }, { name: 'cloud-thing:cloud', model: 'cloud-thing:cloud', remote_host: 'https://ollama.com' }] });
    // the mock answers /api/show for every model with a vision model: make the text-only one different
    const env = setup({ extraction: jobFor() });
    const checked = await run(env, 'extraction_settings.check', { url: ollama.url });
    expect(checked).toMatchObject({ status: 'ok', onThisMachine: true, storedModelUsable: null });
    expect((checked['models'] as { name: string }[]).map((entry) => entry.name)).toEqual(expect.arrayContaining(['vision-test:8b']));
    expect((checked['models'] as { name: string }[]).map((entry) => entry.name)).not.toContain('cloud-thing:cloud');
    expect(ollama.requests.every((request) => ['/api/version', '/api/tags', '/api/show'].includes(request.path))).toBe(true);
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided' });
    // without an address and nothing stored there is nothing to ask
    expect(await refused(env, 'extraction_settings.check', {})).toMatchObject({ code: 'extraction_not_set_up' });
  });

  it('names a failed check by a code: address, unreachable, timeout, provider, no vision model', async () => {
    const env = setup({ extraction: jobFor({ probeTimeoutMs: 300 }) });
    const check = (url: string) => run(env, 'extraction_settings.check', { url });
    expect(await check('http://93.184.216.34:11434')).toMatchObject({ status: 'failed', reason: 'address_not_allowed' });
    expect(await check('https://127.0.0.1:11434')).toMatchObject({ status: 'failed', reason: 'address_not_allowed' });
    expect(await check('http://user:pw@127.0.0.1:11434')).toMatchObject({ status: 'failed', reason: 'address_not_allowed' });
    expect(await check('not a url')).toMatchObject({ status: 'failed', reason: 'address_not_allowed' });
    const gone = await mock();
    const goneUrl = gone.url;
    await gone.close();
    mocks.pop();
    expect(await check(goneUrl)).toMatchObject({ status: 'failed', reason: 'unreachable', onThisMachine: true });
    // an Ollama that does not answer in time: /api/version never ends
    const hanging = await startHanging();
    expect(await check(hanging.url)).toMatchObject({ status: 'failed', reason: 'timeout' });
    await hanging.close();
    const notOllama = await mock({ tags: [] });
    expect(await check(notOllama.url)).toMatchObject({ status: 'failed', reason: 'no_vision_model' });
    const textOnly = await mock({ show: { capabilities: ['completion'] } });
    expect(await check(textOnly.url)).toMatchObject({ status: 'failed', reason: 'no_vision_model' });
    const broken = await mock({ show: 404, tags: [{ name: 'a:1' }] });
    expect(await check(broken.url)).toMatchObject({ status: 'failed', reason: 'no_vision_model' });
    // the probe never writes the text of the provider anywhere
    expect(JSON.stringify(env.audit.events(ORG))).not.toMatch(/model not found/);
  });

  it('classifies a probe failure by its code only', () => {
    const named = (name: string, message: string) => Object.assign(new Error(message), { name });
    expect(classifyProbeFailure(named('OllamaRefusal', 'x'))).toBe('address_not_allowed');
    expect(classifyProbeFailure(named('OllamaTimeout', 'x'))).toBe('timeout');
    expect(classifyProbeFailure(named('OllamaError', 'Ollama request failed: ECONNREFUSED'))).toBe('unreachable');
    expect(classifyProbeFailure(named('OllamaError', 'Ollama /api/tags answered 500: Papier GmbH'))).toBe('provider_error');
    expect(classifyProbeFailure(new Error('weird'))).toBe('provider_error');
  });

  it('answers busy when the slots for calls to other servers are taken', async () => {
    const ollama = await mock();
    const gate = new ExternalCallGate(1);
    const env = setup({ extraction: jobFor({ gate }) });
    const hold = gate.run(2000, () => new Promise<void>((resolve) => setTimeout(resolve, 150)));
    expect(await run(env, 'extraction_settings.check', { url: ollama.url })).toMatchObject({ status: 'failed', reason: 'busy' });
    await hold;
    expect(await run(env, 'extraction_settings.check', { url: ollama.url })).toMatchObject({ status: 'ok' });
  });

  it('stores ollama only after the same check passes, and then reads documents with that model', async () => {
    const ollama = await mock();
    const job = jobFor();
    const env = setup({ extraction: job });
    const set = await run(env, 'extraction_settings.set', { state: 'ollama', url: `${ollama.url}/`, model: 'vision-test:8b' });
    expect(set).toEqual({
      previous: { state: 'undecided', url: null, model: null, trustedNetwork: false, reasoningEffort: null },
      current: { state: 'ollama', url: ollama.url, model: 'vision-test:8b', trustedNetwork: false, reasoningEffort: null },
    });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'ollama', url: ollama.url, model: 'vision-test:8b', onThisMachine: true, trustedNetwork: false });
    const captured = await capture(env, 'plain-1');
    expect(captured['receipt'].extractionState).toMatchObject({ providerOn: true, provider: 'ollama', model: 'vision-test:8b', providerHost: null, setting: 'ollama', jobRunning: true });
    await job.idle();
    expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'needs_review', extraction: { method: 'model', provider: 'ollama', model: 'vision-test:8b' } });
    // the stored model is still usable, said by the check of the stored address
    expect(await run(env, 'extraction_settings.check', {})).toMatchObject({ status: 'ok', storedModelUsable: true });
    const audit = env.audit.events(ORG).find((event) => event.command === 'extraction_settings.set');
    expect(audit?.output).toMatchObject({ previous: { state: 'undecided' }, current: { state: 'ollama', url: ollama.url, model: 'vision-test:8b' } });
    expect(audit?.input).toMatchObject({ state: 'ollama', url: `${ollama.url}/`, model: 'vision-test:8b' });
  });

  it('refuses a setting with a coded error and stores nothing', async () => {
    const ollama = await mock();
    const env = setup({ extraction: jobFor() });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: ollama.url })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', model: 'vision-test:8b' })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: 'http://8.8.8.8:11434', model: 'vision-test:8b' })).toMatchObject({ code: 'extraction_address_not_allowed' });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: ollama.url, model: 'not-installed:7b' })).toMatchObject({ code: 'extraction_model_unavailable' });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: ollama.url, model: 'x-cloud:cloud' })).toMatchObject({ code: 'extraction_model_unavailable' });
    const none = await mock({ tags: [] });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: none.url, model: 'vision-test:8b' })).toMatchObject({ code: 'extraction_no_vision_model' });
    const gone = await mock();
    const goneUrl = gone.url;
    await gone.close();
    mocks.pop();
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: goneUrl, model: 'vision-test:8b' })).toMatchObject({ code: 'extraction_unreachable' });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided' });
  });

  it('needs the statement of a trusted network for an address that is not this machine', async () => {
    const ollama = await mock();
    // an address in a private range that the mock does not listen on is unreachable; the statement is checked after the probe, so use a probe that answers
    const probed: string[] = [];
    const job = jobFor();
    const real = job.probe.bind(job);
    job.probe = async (url) => {
      probed.push(url);
      const result = await real(ollama.url);
      return { ...result, onThisMachine: false };
    };
    const env = setup({ extraction: job });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: 'http://192.168.1.20:11434', model: 'vision-test:8b' })).toMatchObject({ code: 'extraction_trust_needed' });
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: 'http://192.168.1.20:11434', model: 'vision-test:8b', trustedNetwork: false })).toMatchObject({ code: 'extraction_trust_needed' });
    const set = await run(env, 'extraction_settings.set', { state: 'ollama', url: 'http://192.168.1.20:11434', model: 'vision-test:8b', trustedNetwork: true });
    expect(set['current']).toEqual({ state: 'ollama', url: 'http://192.168.1.20:11434', model: 'vision-test:8b', trustedNetwork: true, reasoningEffort: null });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ onThisMachine: false, trustedNetwork: true });
    expect(probed).toHaveLength(3);
  });

  it('is for the owner only: a member is refused, an agent needs a person to approve', async () => {
    const ollama = await mock();
    const env = setup({ extraction: jobFor() });
    expect(await env.executor.execute('extraction_settings.set', { state: 'off' }, context(member))).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(await env.executor.execute('extraction_settings.check', { url: ollama.url }, context(member))).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided' });

    const holding: Actor = { ...agent, scopes: new Set(['receipts:read', 'extraction_settings:write']) };
    expect(env.registry.get('extraction_settings.set')).toMatchObject({ risk: 'irreversible', scope: 'extraction_settings:write' });
    const held = await env.executor.execute('extraction_settings.set', { state: 'ollama', url: ollama.url, model: 'vision-test:8b' }, context(holding, 'mcp'));
    expect(held).toMatchObject({ status: 'confirmation_required', preview: { wouldChange: { from: { state: 'undecided' }, to: { state: 'ollama', url: ollama.url, model: 'vision-test:8b' } } } });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided' });
    // the agent can read and check
    expect((await env.executor.execute('extraction_settings.get', {}, context(holding, 'mcp'))).status).toBe('executed');
    expect((await env.executor.execute('extraction_settings.check', { url: ollama.url }, context(holding, 'mcp'))).status).toBe('executed');
  });

  it('drops the reads that still wait when the setting changes, and lets the one being read finish', async () => {
    let release: () => void = () => undefined;
    const open = new Promise<void>((resolve) => (release = resolve));
    const ollama = await mock({
      chat: (_body, res: ServerResponse) => {
        void open.then(() => {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.end(JSON.stringify({ message: { role: 'assistant', content: ANSWER }, done: true, done_reason: 'stop' }) + '\n');
        });
      },
    });
    const lines: string[] = [];
    const job = jobFor({ log: (line) => lines.push(line) });
    const env = setup({ extraction: job, extractionSetting: { url: ollama.url, model: 'vision-test:8b' } });
    const first = await capture(env, 'plain-1');
    const second = await capture(env, 'plain-2');
    const third = await capture(env, 'plain-3');
    while (ollama.requests.every((request) => request.path !== '/api/chat')) await new Promise((resolve) => setTimeout(resolve, 5));
    expect([first, second, third].map((captured) => job.isBusy(ORG, captured['receipt'].id))).toEqual([true, true, true]);
    await run(env, 'extraction_settings.set', { state: 'off' });
    expect([first, second, third].map((captured) => job.isBusy(ORG, captured['receipt'].id))).toEqual([true, false, false]);
    release();
    await job.idle();
    expect(await run(env, 'receipt.get', { id: first['receipt'].id })).toMatchObject({ status: 'needs_review', extraction: { method: 'model' } });
    for (const dropped of [second, third]) expect(await run(env, 'receipt.get', { id: dropped['receipt'].id })).toMatchObject({ status: 'inbox', extraction: null, extractionState: { jobRunning: false, setting: 'off' } });
    expect(lines.filter((line) => line.includes('dropped'))).toEqual(['[extraction] 2 waiting reads dropped (the setting changed)']);
  });

  it('does not drop anything when the same setting is stored again, nor for another organization', async () => {
    const ollama = await mock();
    const dropped: string[] = [];
    const job = jobFor();
    const original = job.drop.bind(job);
    job.drop = (organizationId) => {
      dropped.push(organizationId);
      original(organizationId);
    };
    const env = setup({ extraction: job });
    await run(env, 'extraction_settings.set', { state: 'ollama', url: ollama.url, model: 'vision-test:8b' });
    await run(env, 'extraction_settings.set', { state: 'ollama', url: ollama.url, model: 'vision-test:8b' });
    expect(dropped).toEqual([ORG]);
    await run(env, 'extraction_settings.set', { state: 'off' });
    expect(dropped).toEqual([ORG, ORG]);
  });

  it('queues the receipts that wait in the inbox, with the setting of the organization', async () => {
    const ollama = await mock();
    // as if the PDFs had no text layer: the rules (ADR-0060) read nothing of them and they wait in the inbox for the model
    const job = jobFor({ pdfText: async () => ({ lines: [], layout: [] }) });
    const env = setup({ extraction: job });
    const ids = [(await capture(env, 'plain-1'))['receipt'].id, (await capture(env, 'plain-2'))['receipt'].id];
    await job.idle();
    // a file a model cannot read, and a receipt that was entered by hand, wait for nothing
    await run(env, 'receipt.capture', { fileName: 'note.xml', contentBase64: encodeBase64(new TextEncoder().encode('<?xml version="1.0"?><note>x</note>')) });
    expect(await refused(env, 'receipt.extract_inbox', {})).toMatchObject({ code: 'no_provider' });
    await run(env, 'extraction_settings.set', { state: 'ollama', url: ollama.url, model: 'vision-test:8b' });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ inboxWaiting: 2 });
    expect(await run(env, 'receipt.extract_inbox', {})).toEqual({ queued: 2, left: 0 });
    // those are in the job now: asked again at once, nothing more is queued
    expect(await run(env, 'receipt.extract_inbox', {})).toEqual({ queued: 0, left: 0 });
    await job.idle();
    for (const id of ids) expect(await run(env, 'receipt.get', { id })).toMatchObject({ status: 'needs_review', extraction: { method: 'model' } });
    // nothing waits any more: the XML file is not a document a model reads
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ inboxWaiting: 0 });
    expect(await run(env, 'receipt.extract_inbox', {})).toEqual({ queued: 0, left: 0 });
  });

  // Captures five receipts, each read in a child process: over 5 s on a slow CI machine.
  it('builds one extractor per address and model and keeps at most the cap', { timeout: 20_000 }, async () => {
    const built: string[] = [];
    const job = new ExtractionJob({
      maxExtractors: 2,
      extractorFor: (url, model) => {
        built.push(`${url} ${model}`);
        return { version: 'v', extract: async () => ({ fields: {} }) as never };
      },
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm1' } });
    for (const salt of ['x1', 'x2', 'x3']) await capture(env, salt);
    await job.idle();
    expect(built).toEqual(['http://127.0.0.1:1 m1']);
    for (const model of ['m2', 'm3']) {
      await env.extractionSettings.save({ state: 'ollama', url: 'http://127.0.0.1:1', model, trustedNetwork: false });
      await capture(env, `y-${model}`);
      await job.idle();
    }
    expect(built).toEqual(['http://127.0.0.1:1 m1', 'http://127.0.0.1:1 m2', 'http://127.0.0.1:1 m3']);
    expect(job.extractorCount).toBe(2);
  });

  it('knows the variables of the time before the web app, never their values', () => {
    expect(ignoredExtractionVariables({})).toEqual([]);
    expect(ignoredExtractionVariables({ MARIE_EXTRACTION: 'ollama', MARIE_OLLAMA_MODEL: ' ', MARIE_OLLAMA_URL: 'http://10.0.0.5:11434' })).toEqual(['MARIE_EXTRACTION', 'MARIE_OLLAMA_URL']);
  });
});

/** An Ollama that accepts a connection and never answers. */
async function startHanging(): Promise<{ url: string; close(): Promise<void> }> {
  const { createServer } = await import('node:http');
  const server = createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as import('node:net').AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

/**
 * `receipt.capture` with a local model (ADR-0030): a synthetic PDF goes in, the job reads it through the mock Ollama on a loopback port, and the
 * values come out as a proposal with a level per field; a failing provider ends in a stored failed run; a receipt that was changed meanwhile is
 * left alone. Over in-memory stores with the real Austrian module; never a real Ollama.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { createOllamaVision } from '@marie/extraction';
import { VISION_MODEL, startMockOllama, type MockOllama } from '@marie/extraction/testing';
import { renderHybridInvoice } from '@marie/einvoice';
import { domesticStandard, labelsDeAt } from '@marie/einvoice/samples';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionJob, classifyFailure } from './extraction-job.js';
import { ORG, refused, run, setup } from './invoicing-setup.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic');
const pdf = (name: string) => readFileSync(join(SYNTHETIC, 'documents', `${name}.pdf`));
const truth = (name: string) => JSON.parse(readFileSync(join(SYNTHETIC, 'truth', `${name}.json`), 'utf8')) as Record<string, any>;

const amount = (minor: number): string => {
  const text = String(Math.abs(minor)).padStart(3, '0');
  const whole = text.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, '.');
  return `${minor < 0 ? '-' : ''}${whole},${text.slice(-2)}`;
};

/** What a model would answer for the truth of a synthetic document: the strings of the intermediate schema, as printed. */
function answerFor(name: string): string {
  const t = truth(name);
  const date = (iso: string | null) => (iso === null ? '' : iso.split('-').reverse().join('.'));
  return JSON.stringify({
    documentKind: t['documentKind'],
    supplierName: t['supplierName'] ?? '',
    supplierAddress: t['supplierAddress'] ?? '',
    supplierVatId: t['supplierVatId'] ?? '',
    documentNumber: t['documentNumber'] ?? '',
    issueDate: date(t['issueDate']),
    dueDate: date(t['dueDate']),
    serviceDateFrom: date(t['serviceDate']?.from ?? null),
    serviceDateTo: date(t['serviceDate']?.to ?? null),
    currency: t['currency'] ?? '',
    netTotal: amount(t['net']),
    taxTotal: amount(t['tax']),
    grossTotal: amount(t['gross']),
    taxLines: t['taxBreakdown'].map((row: { rateBp: number; base: number; tax: number }) => ({ rate: `${row.rateBp / 100} %`, base: amount(row.base), tax: amount(row.tax) })),
    iban: t['iban'] ?? '',
    paymentReference: t['paymentReference'] ?? '',
  });
}

describe('receipt.capture with a local model', () => {
  const mocks: MockOllama[] = [];
  afterEach(async () => {
    await Promise.all(mocks.splice(0).map((mock) => mock.close()));
  });

  /** A job over the mock Ollama. `options` is read for every request, so a test can change what the mock answers. */
  async function withModel(options: Parameters<typeof startMockOllama>[0] & object, joint = false) {
    const config = { ...VISION_MODEL, ...options };
    const mock = await startMockOllama(config);
    mocks.push(mock);
    const lines: string[] = [];
    // The rules read no text unless a test asks for it: these tests are about the model alone (ADR-0060 slice 3 has its own file, receipt-joint-reading.test.ts).
    const job = new ExtractionJob({
      ...(!joint && { pdfText: async () => ({ lines: [], layout: [] }) }),
      extractorFor: (url, model) => createOllamaVision({ model, baseUrl: url, timeoutMs: 5000 }),
      log: (line) => lines.push(line),
    });
    return { mock, config, job, lines, env: setup({ extraction: job, extractionSetting: { url: mock.url, model: 'vision-test:8b' } }) };
  }
  const chats = (mock: MockOllama) => mock.requests.filter((request) => request.path === '/api/chat');
  const capture = (env: ReturnType<typeof setup>, bytes: Uint8Array, name = 'scan.pdf') => run(env, 'receipt.capture', { fileName: name, contentBase64: encodeBase64(bytes) });
  const fieldsOf = (receipt: Record<string, any>) => Object.fromEntries((receipt['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));

  it('ends in needs_review with the values and a level per field', async () => {
    const { mock, job, lines, env } = await withModel({ chat: answerFor('de-invoice-1') });
    const captured = await capture(env, pdf('de-invoice-1'));
    // the command did not wait for the model
    expect(captured['receipt']).toMatchObject({ status: 'inbox', extraction: null, extractionState: { providerOn: true, provider: 'ollama', model: 'vision-test:8b', setting: 'ollama', jobRunning: true } });
    expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ extractionState: { jobRunning: true } });
    await job.idle();

    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({
      status: 'needs_review',
      kind: 'invoice',
      supplierName: 'Zwirbel & Nimmer Bürobedarf GmbH',
      supplierVatId: 'DE540625650',
      documentNumber: '2026491',
      issueDate: '2026-10-18',
      dueDate: '2026-11-01',
      currency: 'EUR',
      netTotal: 156963,
      taxTotal: 29823,
      grossTotal: 186786,
      extractionState: { providerOn: true, jobRunning: false },
    });
    expect(receipt['paymentHints']).toMatchObject({ iban: 'DE95127806204002465756', reference: '0315241578' });
    expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'applied', provider: 'ollama', model: 'vision-test:8b', modelDigest: 'sha256:abc123', problems: [] });
    expect(receipt['extraction'].pipelineVersion).toMatch(/^prompt\d+-schema\d+-post\d+$/);
    expect(receipt['extraction'].durationMs).toBeGreaterThanOrEqual(0);
    const fields = fieldsOf(receipt);
    expect(Object.keys(fields)).toEqual(expect.arrayContaining(['kind', 'supplierName', 'documentNumber', 'issueDate', 'netTotal', 'grossTotal', 'iban']));
    for (const field of Object.values(fields) as unknown as { level: string; unchanged: boolean; reasons: string[] }[]) {
      expect(['supported', 'check', 'doubt']).toContain(field.level);
      expect(field.unchanged).toBe(true);
    }
    // nothing of the document is in the output of the extraction
    expect(JSON.stringify(receipt['extraction'])).not.toMatch(/Zwirbel|2026491|DE95/);
    // one request to the model, with the page as an image
    expect(chats(mock)).toHaveLength(1);
    expect((chats(mock)[0]?.body?.['messages'] as { images?: string[] }[])[1]?.images?.length).toBeGreaterThan(0);
    expect(lines).toEqual(['[extraction] run stored (applied)']);
    // the receipt is still only a proposal
    expect(receipt['checks'].some((check: { severity: string }) => check.severity === 'error')).toBe(true);
  });

  it('readLater: no model starts by itself; receipt.extract starts it, with the hint given then', async () => {
    const { mock, job, env } = await withModel({ chat: answerFor('de-invoice-1') });
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(pdf('de-invoice-1')), readLater: true });
    await job.idle();
    expect(captured['receipt']).toMatchObject({ status: 'inbox', extraction: null, extractionState: { providerOn: true, jobRunning: false } });
    expect(chats(mock)).toHaveLength(0);

    await run(env, 'receipt.extract', { id: captured['receipt'].id, extractionHint: 'Büromaterial' });
    await job.idle();
    expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'needs_review', extractionHint: 'Büromaterial', extraction: { outcome: 'applied' } });
  });

  it('turns the amounts of a credit note into the positive amounts credited', async () => {
    const { job, env } = await withModel({ chat: answerFor('credit-note-1') });
    const captured = await capture(env, pdf('credit-note-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({ status: 'needs_review', kind: 'credit_note', grossTotal: 54020 });
  });

  it('stores a failed run when the provider fails, and logs a code only', async () => {
    const { job, lines, env } = await withModel({ chat: (_body, res: ServerResponse) => { res.writeHead(500); res.end('boom: Papier GmbH secret'); } });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({
      status: 'inbox',
      supplierName: null,
      lines: [],
      extraction: { method: 'model', outcome: 'failed', provider: 'ollama', fields: [], problems: [{ code: 'provider_error' }] },
      extractionState: { jobRunning: false },
    });
    expect(JSON.stringify(receipt['extraction'])).not.toMatch(/boom|secret|Papier/);
    expect(lines.join('\n')).not.toMatch(/boom|secret|Papier/);
    expect(lines).toEqual(['[extraction] run stored (failed, provider_error)']);
  });

  it('can be asked again by hand: after a failure, and after the model was installed', async () => {
    const { mock, config, job, env } = await withModel({ tags: [], chat: answerFor('de-invoice-1') });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const id = captured['receipt'].id as string;
    expect((await run(env, 'receipt.get', { id }))['extraction']).toMatchObject({ outcome: 'failed', problems: [{ code: 'provider_refused' }] });
    expect(chats(mock)).toHaveLength(0);

    config.tags = VISION_MODEL.tags; // the operator installed the model; no restart
    const asked = await run(env, 'receipt.extract', { id });
    expect(asked).toMatchObject({ status: 'inbox', extractionState: { jobRunning: true } });
    const extractEvent = env.audit.events(ORG).find((e) => e.command === 'receipt.extract');
    expect(extractEvent?.output).toMatchObject({ id, status: 'inbox', extractionState: { jobRunning: true } });
    expect(extractEvent?.output).not.toHaveProperty('supplierName');
    expect(extractEvent?.output).not.toHaveProperty('paymentHints');
    await job.idle();
    expect(await run(env, 'receipt.get', { id })).toMatchObject({ status: 'needs_review', supplierName: 'Zwirbel & Nimmer Bürobedarf GmbH', extraction: { method: 'model', outcome: 'applied' } });
    // a receipt in needs_review is read again only with `replace`
    await expect(refused(env, 'receipt.extract', { id })).resolves.toMatchObject({ code: 'replace_required' });
  });

  it('leaves a receipt alone that a person changed while the model was working', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answer = answerFor('de-invoice-1');
    const { mock, job, env } = await withModel({
      chat: (_body, res: ServerResponse) => {
        void gate.then(() => {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.end(JSON.stringify({ message: { role: 'assistant', content: answer }, done: true, done_reason: 'stop' }) + '\n');
        });
      },
    });
    const captured = await capture(env, pdf('de-invoice-1'));
    const id = captured['receipt'].id as string;
    while (chats(mock).length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await refused(env, 'receipt.extract', { id })).toMatchObject({ code: 'job_running' });
    await run(env, 'receipt.update', { id, supplierName: 'By hand' });
    release();
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id });
    expect(receipt).toMatchObject({ status: 'needs_review', supplierName: 'By hand', documentNumber: null, grossTotal: null, lines: [] });
    expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'not_applied', problems: [{ code: 'not_applied' }] });
    expect(fieldsOf(receipt)['supplierName']).toMatchObject({ unchanged: false });
    expect(fieldsOf(receipt)['grossTotal']).toMatchObject({ unchanged: false });
  });

  it('reads one document at a time, in the order they were captured', async () => {
    let working = 0;
    let most = 0;
    const answer = answerFor('de-invoice-1');
    const { job, env } = await withModel({
      chat: (_body, res: ServerResponse) => {
        most = Math.max(most, ++working);
        setTimeout(() => {
          working--;
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.end(JSON.stringify({ message: { role: 'assistant', content: answer }, done: true, done_reason: 'stop' }) + '\n');
        }, 40);
      },
    });
    const ids = [(await capture(env, pdf('de-invoice-1')))['receipt'].id, (await capture(env, pdf('de-invoice-2')))['receipt'].id];
    await job.idle();
    expect(most).toBe(1);
    for (const id of ids) expect(await run(env, 'receipt.get', { id })).toMatchObject({ status: 'needs_review' });
  });

  it('does not ask for a job for the same bytes again, for a structured e-invoice or for a type a model cannot read', async () => {
    const { mock, job, env } = await withModel({ chat: answerFor('de-invoice-1') });
    const first = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const again = await capture(env, pdf('de-invoice-1'));
    expect(again).toMatchObject({ created: false, duplicateOf: first['receipt'].id });
    expect(again['receipt'].extractionState.jobRunning).toBe(false);

    const hybrid = await renderHybridInvoice(domesticStandard, { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' });
    const structured = await capture(env, hybrid, 'rechnung.pdf');
    expect(structured['receipt']).toMatchObject({ status: 'needs_review', extraction: { method: 'structured' }, extractionState: { jobRunning: false } });
    const xml = await capture(env, new TextEncoder().encode('<?xml version="1.0"?><note>not an invoice</note>'), 'note.xml');
    expect(xml['receipt']).toMatchObject({ status: 'inbox', extractionState: { jobRunning: false } });
    await job.idle();
    expect(chats(mock)).toHaveLength(1);
  });

  it('refuses receipt.extract without a provider, and is refused by the receipt that a structured run or a person has', async () => {
    const plain = setup();
    const captured = await capture(plain, samplePdf('plain'));
    expect(captured['receipt']).toMatchObject({ status: 'inbox', extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided', jobRunning: false } });
    expect(await refused(plain, 'receipt.extract', { id: captured['receipt'].id })).toMatchObject({ code: 'no_provider' });
    expect((await run(plain, 'receipt.get', { id: captured['receipt'].id }))['extractionState']).toMatchObject({ providerOn: false });

    const { job, env } = await withModel({ chat: answerFor('de-invoice-1') });
    const hybrid = await renderHybridInvoice(domesticStandard, { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' });
    const structured = await capture(env, hybrid, 'rechnung.pdf');
    expect(await refused(env, 'receipt.extract', { id: structured['receipt'].id })).toMatchObject({ code: 'structured_run' });
    await job.idle();
  });

  it('stores a model run only for the job', async () => {
    const { env } = await withModel({ chat: answerFor('de-invoice-1') });
    const captured = await capture(env, pdf('de-invoice-1'));
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    const input = { receiptId: receipt['id'], fileId: receipt['files'][0].id, provider: 'ollama', model: 'm', modelDigest: null, pipelineVersion: 'v', durationMs: 1, result: { status: 'failed', failure: 'timeout' } };
    expect(await refused(env, 'receipt.store_extraction', input)).toMatchObject({ reason: 'forbidden' });
  });
});

describe('the job', () => {
  it('names the failure by a code, never by the text of the error', () => {
    const named = (name: string, message: string) => Object.assign(new Error(message), { name });
    expect(classifyFailure(named('OllamaTimeout', 'no complete answer'))).toBe('timeout');
    expect(classifyFailure(named('OllamaRefusal', 'not installed'))).toBe('provider_refused');
    expect(classifyFailure(named('OllamaError', 'model output is not valid JSON'))).toBe('invalid_output');
    expect(classifyFailure(named('OllamaError', 'Ollama request failed: ECONNREFUSED'))).toBe('provider_unreachable');
    expect(classifyFailure(named('OllamaError', 'Ollama /api/chat answered 500'))).toBe('provider_error');
    expect(classifyFailure(named('ZodError', 'x'))).toBe('invalid_output');
    expect(classifyFailure(new Error('canvas broke'))).toBe('extraction_error');
  });

  it('stop() rejects new reservations, clears queued items, and awaits an in-flight extraction', async () => {
    let finishExtract!: () => void;
    const extractDone = new Promise<void>((resolve) => {
      finishExtract = resolve;
    });
    let started = false;
    const job = new ExtractionJob({
      extractorFor: () => ({
        version: '1',
        extract: async () => {
          started = true;
          await extractDone;
          return { fields: {} } as never;
        },
      }),
    });
    const env = setup();
    job.attach({ executor: env.executor, files: env.files });
    const blob = await env.files.put(ORG, samplePdf('drain'));
    expect(job.reserve(ORG, '00000000-0000-7000-8000-000000000001')).toBe(true);
    expect(job.reserve(ORG, '00000000-0000-7000-8000-000000000002')).toBe(true);
    job.start({ kind: 'model', organizationId: ORG, receiptId: '00000000-0000-7000-8000-000000000001', fileId: 'f1', storageKey: blob.storageKey, mimeType: 'application/pdf', userId: 'u1', own: { vatIds: [], ibans: [], names: [] }, provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'test:1b' });
    job.start({ kind: 'model', organizationId: ORG, receiptId: '00000000-0000-7000-8000-000000000002', fileId: 'f2', storageKey: blob.storageKey, mimeType: 'application/pdf', userId: 'u1', own: { vatIds: [], ibans: [], names: [] }, provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'test:1b' });
    while (!started) await new Promise((r) => setTimeout(r, 5));

    let stopped = false;
    const stopPromise = job.stop(5000).then(() => {
      stopped = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(stopped).toBe(false);
    expect(job.reserve(ORG, '00000000-0000-7000-8000-000000000003')).toBe(false);
    expect(job.isBusy(ORG, '00000000-0000-7000-8000-000000000002')).toBe(false);

    finishExtract();
    await stopPromise;
    expect(stopped).toBe(true);
  });

  it('start() after stop() starts nothing and releases the reservation (L-2)', async () => {
    let calls = 0;
    const job = new ExtractionJob({ extractorFor: () => ({ version: '1', extract: async () => ((calls += 1), { fields: {} } as never) }) });
    const env = setup();
    job.attach({ executor: env.executor, files: env.files });
    const blob = await env.files.put(ORG, samplePdf('late'));
    const receiptId = '00000000-0000-7000-8000-000000000009';
    expect(job.reserve(ORG, receiptId)).toBe(true);
    await job.stop(100);
    job.start({ kind: 'model', organizationId: ORG, receiptId, fileId: 'f1', storageKey: blob.storageKey, mimeType: 'application/pdf', userId: 'u1', own: { vatIds: [], ibans: [], names: [] }, provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'test:1b' });
    job.start({ kind: 'rules', organizationId: ORG, receiptId, fileId: 'f1', storageKey: blob.storageKey, mimeType: 'application/pdf', userId: 'u1', own: { vatIds: [], ibans: [], names: [] } });
    await Promise.race([job.idle(), new Promise((_, reject) => setTimeout(() => reject(new Error('idle() never returned')), 1000))]);
    expect(job.isBusy(ORG, receiptId)).toBe(false);
    expect(calls).toBe(0);
  });
});

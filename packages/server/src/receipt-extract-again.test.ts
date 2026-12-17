/**
 * `receipt.extract` with `replace` (a second reading of a receipt in needs_review, ADR-0030 section 3 and following): the refusals, what the new run
 * overwrites and what it leaves, a receipt that changed while the model read, a failed second run, and the marks of the newest run. Over in-memory
 * stores with the real Austrian module and the mock Ollama; never a real Ollama. The two stored runs of the database are in
 * packages/db/src/receipt-model-extraction.db.test.ts.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { createOllamaVision } from '@marie/extraction';
import { VISION_MODEL, startMockOllama, type MockOllama } from '@marie/extraction/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionJob } from './extraction-job.js';
import { ORG, refused, run, setup, user } from './invoicing-setup.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic');
const pdf = (name: string) => readFileSync(join(SYNTHETIC, 'documents', `${name}.pdf`));
const truth = (name: string) => JSON.parse(readFileSync(join(SYNTHETIC, 'truth', `${name}.json`), 'utf8')) as Record<string, any>;

const amount = (minor: number): string => {
  const text = String(Math.abs(minor)).padStart(3, '0');
  const whole = text.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, '.');
  return `${minor < 0 ? '-' : ''}${whole},${text.slice(-2)}`;
};

/** What a model would answer for the truth of a synthetic document; `change` overrides single strings of the answer. */
function answerFor(name: string, change: Record<string, unknown> = {}): string {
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
    ...change,
  });
}

describe('receipt.extract with replace', () => {
  const mocks: MockOllama[] = [];
  afterEach(async () => {
    await Promise.all(mocks.splice(0).map((mock) => mock.close()));
  });

  async function withModel(options: Parameters<typeof startMockOllama>[0] & object) {
    const config = { ...VISION_MODEL, ...options };
    const mock = await startMockOllama(config);
    mocks.push(mock);
    const lines: string[] = [];
    const job = new ExtractionJob({ // the rules read no text here: these tests are about the model alone (the joint reading has its own file)
      pdfText: async () => ({ lines: [], layout: [] }), extractorFor: (url, model) => createOllamaVision({ model, baseUrl: url, timeoutMs: 5000 }), log: (line) => lines.push(line) });
    return { mock, config, job, lines, env: setup({ extraction: job, extractionSetting: { url: mock.url, model: 'vision-test:8b' } }) };
  }
  const chats = (mock: MockOllama) => mock.requests.filter((request) => request.path === '/api/chat');
  const capture = (env: ReturnType<typeof setup>, bytes: Uint8Array, name = 'scan.pdf') => run(env, 'receipt.capture', { fileName: name, contentBase64: encodeBase64(bytes) });
  const fieldsOf = (receipt: Record<string, any>) => Object.fromEntries((receipt['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));
  const MINE = { description: 'My own line', accountId: null, taxCodeKey: null, net: 1000, tax: 200 };
  /** A receipt that was read once and is in needs_review. */
  async function readOnce() {
    const setupResult = await withModel({ chat: answerFor('de-invoice-1') });
    const captured = await capture(setupResult.env, pdf('de-invoice-1'));
    await setupResult.job.idle();
    return { ...setupResult, id: captured['receipt'].id as string };
  }
  const answerOf = (content: string) => (_body: unknown, res: ServerResponse) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(JSON.stringify({ message: { role: 'assistant', content }, done: true, done_reason: 'stop' }) + '\n');
  };

  it('refuses a receipt in needs_review without replace, and says what replace does', async () => {
    const { env, id } = await readOnce();
    const result = await refused(env, 'receipt.extract', { id });
    expect(result).toMatchObject({ code: 'replace_required' });
    expect(JSON.stringify(result)).toMatch(/replace: true/);
    expect(await refused(env, 'receipt.extract', { id, replace: false })).toMatchObject({ code: 'replace_required' });
  });

  it('refuses a rejected receipt, a structured one, a receipt of a series and a file a model cannot read; and ignores replace in the inbox', async () => {
    const { env, job, mock, id } = await readOnce();
    await run(env, 'receipt.reject', { id, reason: 'not mine' });
    expect(await refused(env, 'receipt.extract', { id, replace: true })).toMatchObject({ code: 'wrong_status' });

    const { renderHybridInvoice } = await import('@marie/einvoice');
    const { domesticStandard, labelsDeAt } = await import('@marie/einvoice/samples');
    const hybrid = await renderHybridInvoice(domesticStandard, { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' });
    const structured = await capture(env, hybrid, 'rechnung.pdf');
    expect(structured['receipt']).toMatchObject({ status: 'needs_review', extraction: { method: 'structured' } });
    expect(await refused(env, 'receipt.extract', { id: structured['receipt'].id, replace: true })).toMatchObject({ code: 'structured_run' });

    // a receipt of a series: a captured one that joined a period
    const NOW = '2026-12-08T10:00:00Z';
    const series = await run(
      env,
      'receipt_series.create',
      { name: 'Miete', kind: 'per_period', intervalMonths: 1, firstPeriod: '2026-10-15', template: { currency: 'EUR', dueDays: 7, lines: [{ description: 'Miete', accountId: null, taxCodeKey: null, net: 50000, tax: 10000 }] } },
      user,
      NOW,
    );
    const plain = await run(env, 'receipt.capture', { fileName: 'b.pdf', contentBase64: encodeBase64(pdf('de-invoice-2')) }, user, NOW);
    await job.idle();
    await run(env, 'receipt_series.assign_receipt', { seriesId: series['id'], period: '2026-10-15', receiptId: plain['receipt'].id }, user, NOW);
    expect(await refused(env, 'receipt.extract', { id: plain['receipt'].id, replace: true })).toMatchObject({ code: 'series_receipt' });

    // a file a model cannot read stays in the inbox and is refused as before
    const xml = await capture(env, new TextEncoder().encode('<?xml version="1.0"?><note>not an invoice</note>'), 'note.xml');
    expect(await refused(env, 'receipt.extract', { id: xml['receipt'].id, replace: true })).toMatchObject({ code: 'invalid_input' });

    // an inbox receipt: replace changes nothing (the same path as without it)
    const before = chats(mock).length;
    const failedFirst = await withModel({ tags: [], chat: answerFor('de-invoice-1') });
    const inbox = await capture(failedFirst.env, pdf('de-invoice-1'));
    await failedFirst.job.idle();
    failedFirst.config.tags = VISION_MODEL.tags;
    expect(await run(failedFirst.env, 'receipt.extract', { id: inbox['receipt'].id, replace: true })).toMatchObject({ status: 'inbox', extractionState: { jobRunning: true } });
    await failedFirst.job.idle();
    expect(await run(failedFirst.env, 'receipt.get', { id: inbox['receipt'].id })).toMatchObject({ status: 'needs_review', extraction: { outcome: 'applied' } });
    expect(chats(mock)).toHaveLength(before);
  });

  it('is refused without a provider', async () => {
    const plain = setup();
    const captured = await capture(plain, samplePdf('plain'));
    await run(plain, 'receipt.update', { id: captured['receipt'].id, supplierName: 'By hand' });
    expect(await refused(plain, 'receipt.extract', { id: captured['receipt'].id, replace: true })).toMatchObject({ code: 'no_provider' });
  });

  it('overwrites the header the new run reads, keeps what it does not read, and replaces the lines', async () => {
    const { env, job, config, mock, id } = await readOnce();
    const first = await run(env, 'receipt.get', { id });
    expect(first['documentNumber']).toBe('2026491');
    await run(env, 'receipt.update', { id, supplierName: 'By hand', dueDate: '2030-01-01', lines: [MINE] });
    // the second run reads another supplier and no document number
    config.chat = answerFor('de-invoice-1', { supplierName: 'Neuer Lieferant GmbH', documentNumber: '' }) as never;
    const asked = await run(env, 'receipt.extract', { id, replace: true });
    expect(asked).toMatchObject({ status: 'needs_review', extractionState: { jobRunning: true } });
    expect(env.audit.events(ORG).find((event) => event.command === 'receipt.extract')?.input).not.toHaveProperty('supplierName');
    await job.idle();

    const receipt = await run(env, 'receipt.get', { id });
    expect(chats(mock)).toHaveLength(2);
    expect(receipt).toMatchObject({
      status: 'needs_review',
      supplierName: 'Neuer Lieferant GmbH',
      documentNumber: '2026491', // not read by the new run: stays
      dueDate: '2026-11-01', // read: overwritten
      grossTotal: 186786,
      extraction: { method: 'model', outcome: 'applied' },
      extractionState: { jobRunning: false },
    });
    expect(receipt['lines']).toHaveLength(first['lines'].length);
    expect(receipt['lines'].some((line: { description: string }) => line.description === 'My own line')).toBe(false);
    // the marks follow the newest run only: it did not read the document number, and the supplier it read is still held
    const fields = fieldsOf(receipt);
    expect(fields['documentNumber']).toBeUndefined();
    expect(fields['supplierName']).toMatchObject({ unchanged: true });
    // nothing of the document in the log of the job
    expect(JSON.stringify(env.audit.events(ORG).filter((event) => event.command === 'receipt.store_extraction'))).not.toMatch(/Neuer Lieferant|2026491|replaces/);
    await run(env, 'receipt.update', { id, supplierName: 'Changed again' });
    expect(fieldsOf(await run(env, 'receipt.get', { id }))['supplierName']).toMatchObject({ unchanged: false });
  });

  it('leaves the lines alone when the new run proposes none', async () => {
    const { env, job, config, id } = await readOnce();
    await run(env, 'receipt.update', { id, lines: [MINE] });
    config.chat = answerFor('de-invoice-1', { supplierName: 'Neuer Lieferant GmbH', taxLines: [], netTotal: '', taxTotal: '' }) as never;
    await run(env, 'receipt.extract', { id, replace: true });
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id });
    expect(receipt).toMatchObject({ status: 'needs_review', supplierName: 'Neuer Lieferant GmbH', extraction: { outcome: 'applied' }, lines: [{ description: 'My own line', net: 1000, tax: 200 }] });
    expect(fieldsOf(receipt)['lines']).toBeUndefined();
  });

  it('is not applied when the receipt was changed while the model read', async () => {
    const { env, job, config, mock, id } = await readOnce();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const second = answerFor('de-invoice-1', { supplierName: 'Neuer Lieferant GmbH' });
    config.chat = ((_body: unknown, res: ServerResponse) => {
      void gate.then(() => answerOf(second)(_body, res));
    }) as never;
    await run(env, 'receipt.extract', { id, replace: true });
    while (chats(mock).length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await refused(env, 'receipt.extract', { id, replace: true })).toMatchObject({ code: 'job_running' });
    await run(env, 'receipt.update', { id, documentNumber: 'A-1' });
    release();
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id });
    expect(receipt).toMatchObject({ status: 'needs_review', supplierName: 'Zwirbel & Nimmer Bürobedarf GmbH', documentNumber: 'A-1' });
    expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'not_applied', problems: [{ code: 'not_applied' }] });
  });

  it('is not applied when the receipt was sent back and forth, or rejected, while the model read', async () => {
    const { env, job, config, mock, id } = await readOnce();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const second = answerFor('de-invoice-1', { supplierName: 'Neuer Lieferant GmbH' });
    config.chat = ((_body: unknown, res: ServerResponse) => {
      void gate.then(() => answerOf(second)(_body, res));
    }) as never;
    await run(env, 'receipt.extract', { id, replace: true });
    while (chats(mock).length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    await run(env, 'receipt.reject', { id, reason: 'not mine' });
    release();
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id });
    expect(receipt).toMatchObject({ status: 'rejected', supplierName: 'Zwirbel & Nimmer Bürobedarf GmbH', extraction: { outcome: 'not_applied' } });
  });

  it('changes nothing when the second run fails, and stores the failed run', async () => {
    const { env, job, config, lines, id } = await readOnce();
    await run(env, 'receipt.update', { id, supplierName: 'By hand', lines: [MINE] });
    const before = await run(env, 'receipt.get', { id });
    config.chat = ((_body: unknown, res: ServerResponse) => {
      res.writeHead(500);
      res.end('boom: Papier GmbH secret');
    }) as never;
    await run(env, 'receipt.extract', { id, replace: true });
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id });
    expect(receipt).toMatchObject({ status: 'needs_review', supplierName: 'By hand', documentNumber: before['documentNumber'], lines: before['lines'], extraction: { method: 'model', outcome: 'failed', fields: [], problems: [{ code: 'provider_error' }] } });
    expect(lines.at(-1)).toBe('[extraction] run stored (failed, provider_error)');
    expect(lines.join('\n')).not.toMatch(/boom|secret|Papier/);
    // a receipt whose newest run failed can be read again
    config.chat = answerFor('de-invoice-1') as never;
    await run(env, 'receipt.extract', { id, replace: true });
    await job.idle();
    expect(await run(env, 'receipt.get', { id })).toMatchObject({ supplierName: 'Zwirbel & Nimmer Bürobedarf GmbH', extraction: { outcome: 'applied' } });
  });
});

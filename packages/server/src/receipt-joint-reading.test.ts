/**
 * A PDF that a model reads is read by the rules first and the two readings are merged per field (ADR-0060 slice 3). Real PDFs with a text layer through the
 * isolated PDF process, the mock Ollama for the model; where the model must fail or be fake, a job extractor of the test. Over in-memory stores with the real
 * Austrian module and its chart.
 */
import { encodeBase64 } from '@marie/files';
import { sampleJpeg } from '@marie/files/testing';
import { createOllamaVision } from '@marie/extraction';
import { VISION_MODEL, startMockOllama, type MockOllama } from '@marie/extraction/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionJob, type JobExtractor } from './extraction-job.js';
import { ORG, run, setup } from './invoicing-setup.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic');
const pdf = (name: string) => readFileSync(join(SYNTHETIC, 'documents', `${name}.pdf`));
const truth = (name: string) => JSON.parse(readFileSync(join(SYNTHETIC, 'truth', `${name}.json`), 'utf8')) as Record<string, any>;

const amount = (minor: number): string => {
  const text = String(Math.abs(minor)).padStart(3, '0');
  return `${text.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, '.')},${text.slice(-2)}`;
};

/** What a model would answer for the truth of a synthetic document, with changes. */
function answerFor(name: string, change: Record<string, unknown> = {}, subject?: string): string {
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
    taxLines: t['taxBreakdown'].map((row: { rateBp: number; base: number; tax: number }) => ({ rate: `${row.rateBp / 100} %`, base: amount(row.base), tax: amount(row.tax), ...(subject === undefined ? {} : { subject }) })),
    iban: t['iban'] ?? '',
    paymentReference: t['paymentReference'] ?? '',
    ...(subject === undefined ? {} : { subject }),
    ...change,
  });
}

const fieldsOf = (receipt: Record<string, any>): Record<string, any> => Object.fromEntries((receipt['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));
const capture = (env: ReturnType<typeof setup>, bytes: Uint8Array, name = 'scan.pdf', extra: Record<string, unknown> = {}) => run(env, 'receipt.capture', { fileName: name, contentBase64: encodeBase64(bytes), ...extra });
const chats = (mock: MockOllama) => mock.requests.filter((request) => request.path === '/api/chat');

describe('a model and the rules read the same PDF (ADR-0060 slice 3)', () => {
  const mocks: MockOllama[] = [];
  afterEach(async () => {
    await Promise.all(mocks.splice(0).map((mock) => mock.close()));
  });

  async function withModel(options: Parameters<typeof startMockOllama>[0] & object, jobOptions: ConstructorParameters<typeof ExtractionJob>[0] = {}) {
    const mock = await startMockOllama({ ...VISION_MODEL, ...options });
    mocks.push(mock);
    const lines: string[] = [];
    const job = new ExtractionJob({ extractorFor: (url, model) => createOllamaVision({ model, baseUrl: url, timeoutMs: 5000 }), log: (line) => lines.push(line), ...jobOptions });
    const env = setup({ extraction: job, extractionSetting: { url: mock.url, model: 'vision-test:8b' } });
    return { mock, job, lines, env };
  }
  /** A model of the test: its prediction is given, it fails on demand. */
  const fake = (prediction: () => unknown, assign?: JobExtractor['assign']): ((url: string, model: string) => JobExtractor) => () => ({
    version: 'fake-1',
    extract: async () => prediction() as never,
    ...(assign !== undefined && { assign, assignVersion: '1' }),
  });
  const failing = (error: Error): ((url: string, model: string) => JobExtractor) => () => ({ version: 'fake-1', extract: async () => { throw error; } });

  it('stores one model run with both versions, the values agreeing as supported, the model\'s name and no name of the reader', async () => {
    const { mock, job, lines, env } = await withModel({ chat: answerFor('de-invoice-1') });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({ status: 'needs_review', supplierName: 'Zwirbel & Nimmer Bürobedarf GmbH', documentNumber: '2026491', grossTotal: 186786, netTotal: 156963 });
    expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'applied', provider: 'ollama', problems: [] });
    expect(receipt['extraction'].pipelineVersion).toMatch(/^prompt\d+-schema\d+-post\d+\+text-rules-\d+-joint-\d+$/);
    const fields = fieldsOf(receipt);
    for (const name of ['documentNumber', 'grossTotal', 'netTotal', 'issueDate']) {
      expect(fields[name], name).toMatchObject({ level: 'supported', unchanged: true });
      expect(fields[name].reasons, name).toContain('readers_agree');
    }
    // the model's name, never marked as read by the rules
    expect(fields['supplierName'].reasons).not.toEqual(expect.arrayContaining(['readers_agree']));
    expect(chats(mock)).toHaveLength(1);
    expect(lines).toEqual(['[extraction] run stored (applied)']);
    expect(JSON.stringify(receipt['extraction'])).not.toMatch(/Zwirbel|2026491/);
    // the guess of the rules never reaches the audit log
    expect(JSON.stringify(env.audit.events(ORG))).not.toMatch(/supplierNameGuess|Zwirbel/);
    expect(JSON.stringify(env.audit.events(ORG).filter((event) => event.command === 'receipt.store_extraction'))).toMatch(/rulesVersion/);
  });

  it('takes the rules\' value where the readers differ, and asks for a look', async () => {
    const { job, env } = await withModel({ chat: answerFor('de-invoice-1', { documentNumber: '2026-999', paymentReference: '' }) });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['documentNumber']).toBe('2026491');
    expect(fieldsOf(receipt)['documentNumber']).toMatchObject({ level: 'check' });
    expect(fieldsOf(receipt)['documentNumber'].reasons).toContain('readers_differ');
    // what the rules read and the model did not: read_by_rules
    expect(fieldsOf(receipt)['paymentReference'].reasons).toContain('read_by_rules');
  });

  it('puts the books\' name for the VAT id before the model\'s, and marks a name that has nothing to do with it', async () => {
    const { job, env } = await withModel({ chat: answerFor('de-invoice-1', { supplierName: 'Ganz Andere AG' }) });
    await run(env, 'contact.create', { kind: 'company', isBusiness: true, name: 'Zwirbel und Nimmer Bürobedarf', vatId: 'DE540625650', isSupplier: true });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['supplierName']).toBe('Zwirbel und Nimmer Bürobedarf');
    expect(fieldsOf(receipt)['supplierName']).toMatchObject({ level: 'check' });
    expect(fieldsOf(receipt)['supplierName'].reasons).toEqual(['name_by_vat_id', 'readers_differ']);

    // a related name of the model: the books win, quietly
    const second = await withModel({ chat: answerFor('de-invoice-1', { supplierName: 'Zwirbel & Nimmer Bürobedarf GmbH' }) });
    await run(second.env, 'contact.create', { kind: 'company', isBusiness: true, name: 'Zwirbel und Nimmer Bürobedarf', vatId: 'DE540625650', isSupplier: true });
    const again = await capture(second.env, pdf('de-invoice-1'));
    await second.job.idle();
    const quiet = await run(second.env, 'receipt.get', { id: again['receipt'].id });
    expect(quiet['supplierName']).toBe('Zwirbel und Nimmer Bürobedarf');
    expect(fieldsOf(quiet)['supplierName']).toMatchObject({ level: 'supported', reasons: ['name_by_vat_id'] });
  });

  it('leaves the model\'s name when the books know none, and the rules\' guess is never a value', async () => {
    const { job, env } = await withModel({ chat: answerFor('de-invoice-1', { supplierName: '' }) });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['supplierName']).toBeNull();
  });

  it('lets the assigning step see the lines of the merged reading: the amounts of the rules, the subject of the model', async () => {
    const seen: (string | null)[][] = [];
    const model = {
      fields: {
        documentNumber: { value: '2026491', confidence: 0.9, reasons: ['grounded'] },
        // another rate and other amounts than the document's: the rules' breakdown wins, and the model's subject is carried to its row
        taxBreakdown: { value: [{ rateBp: 2000, base: 10000, tax: 2000, subject: 'Büromaterial' }], confidence: 0.9, reasons: ['grounded', 'arithmetic_ok'] },
        gross: { value: 12000, confidence: 0.9, reasons: ['grounded'] },
      },
    };
    const job = new ExtractionJob({
      extractorFor: fake(() => model, async (subjects) => {
        seen.push([...subjects]);
        return subjects.map(() => null);
      }),
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-01-01' });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    expect(seen).toEqual([['Büromaterial']]);
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['lines']).toMatchObject([{ description: 'Büromaterial', net: 156963, tax: 29823 }]);
    expect(fieldsOf(receipt)['grossTotal'].reasons).toContain('readers_differ');
  });

  it('reads an image by the model alone: the rules do not run and the run has no rules version', async () => {
    let asked = 0;
    const lines: string[] = [];
    const job = new ExtractionJob({
      extractorFor: fake(() => ({ fields: { documentNumber: { value: 'A-1', confidence: 0.9, reasons: ['grounded'] }, gross: { value: 1200, confidence: 0.9, reasons: ['grounded'] } } })),
      pdfText: async () => {
        asked += 1;
        throw new Error('not for an image');
      },
      log: (line) => lines.push(line),
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
    const captured = await capture(env, sampleJpeg(3), 'photo.jpg');
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(asked).toBe(0);
    expect(receipt).toMatchObject({ documentNumber: 'A-1', extraction: { method: 'model', outcome: 'applied', pipelineVersion: 'fake-1' } });
    expect(lines).toEqual(['[extraction] run stored (applied)']);
  });

  it('reads with the model alone, as before, when the rules throw (a code in the log) or find no text layer', async () => {
    const { job, env, lines } = await withModel(
      { chat: answerFor('de-invoice-1') },
      {
        pdfText: async () => {
          throw new Error('Secret 2026491 of the document');
        },
      },
    );
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'applied' });
    expect(receipt['extraction'].pipelineVersion).not.toContain('+');
    expect(fieldsOf(receipt)['documentNumber'].reasons).not.toContain('readers_agree');
    expect(lines).toEqual(['[extraction] rules next to the model: the PDF could not be read', '[extraction] run stored (applied)']);
    expect(lines.join('\n')).not.toMatch(/Secret|2026491/);

    const empty = await withModel({ chat: answerFor('de-invoice-1') }, { pdfText: async () => ({ lines: [], layout: [] }) });
    const scan = await capture(empty.env, pdf('de-invoice-1'));
    await empty.job.idle();
    expect((await run(empty.env, 'receipt.get', { id: scan['receipt'].id }))['extraction'].pipelineVersion).not.toContain('+');
  });

  describe('when the model fails', () => {
    it('stores the values of the rules on a first reading, with the cause as a problem, and the receipt waits in review', async () => {
      const { job, env, lines } = await withModel({ chat: (_body, res: ServerResponse) => { res.writeHead(500); res.end('boom: Papier GmbH secret'); } });
      const captured = await capture(env, pdf('de-invoice-1'));
      await job.idle();
      const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
      expect(receipt).toMatchObject({ status: 'needs_review', documentNumber: '2026491', grossTotal: 186786, supplierName: null, extractionState: { jobRunning: false } });
      expect(receipt['extraction']).toMatchObject({ method: 'rules', outcome: 'applied', problems: [{ code: 'provider_error' }] });
      expect(receipt['extraction'].pipelineVersion).toMatch(/^text-rules-\d+$/);
      expect(lines).toEqual(['[extraction] run stored (applied, provider_error)']);
      expect(JSON.stringify(env.audit.events(ORG))).toMatch(/modelFailure/);
      expect(lines.join('\n') + JSON.stringify(receipt['extraction'])).not.toMatch(/boom|secret|Papier/);
    });

    it('takes the name of the books for the rules run, as without a model', async () => {
      const { job, env } = await withModel({ chat: (_body, res: ServerResponse) => { res.writeHead(500); res.end('x'); } });
      await run(env, 'contact.create', { kind: 'company', isBusiness: true, name: 'Zwirbel und Nimmer Bürobedarf', vatId: 'DE540625650', isSupplier: true });
      const captured = await capture(env, pdf('de-invoice-1'));
      await job.idle();
      expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ supplierName: 'Zwirbel und Nimmer Bürobedarf', extraction: { method: 'rules' } });
    });

    it('stores the failed run of the model when the rules found nothing useful, as before', async () => {
      const { job, env } = await withModel({ chat: (_body, res: ServerResponse) => { res.writeHead(500); res.end('x'); } }, { pdfText: async () => ({ lines: [], layout: [] }) });
      const captured = await capture(env, pdf('de-invoice-1'));
      await job.idle();
      expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'inbox', extraction: { method: 'model', outcome: 'failed', problems: [{ code: 'provider_error' }] } });
    });

    it('stores the failed run of the model for a second reading and leaves the receipt as it is', async () => {
      let fail = false;
      const model = { fields: { documentNumber: { value: '2026491', confidence: 0.9, reasons: ['grounded'] }, gross: { value: 186786, confidence: 0.9, reasons: ['grounded'] } } };
      const job = new ExtractionJob({ extractorFor: () => ({ version: 'fake-1', extract: async () => { if (fail) throw new Error('down'); return model as never; } }) });
      const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
      const captured = await capture(env, pdf('de-invoice-1'));
      await job.idle();
      const id = captured['receipt'].id as string;
      await run(env, 'receipt.update', { id, supplierName: 'By hand' });
      fail = true;
      await run(env, 'receipt.extract', { id, replace: true });
      await job.idle();
      const receipt = await run(env, 'receipt.get', { id });
      expect(receipt).toMatchObject({ status: 'needs_review', supplierName: 'By hand', documentNumber: '2026491' });
      expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'failed', problems: [{ code: 'extraction_error' }] });
    });

    it('also stores the values of the rules when the model\'s answer is one the command refuses', async () => {
      const bad = { fields: { supplierName: { value: 'N'.repeat(2500), confidence: 0.9, reasons: ['grounded'] } } };
      const job = new ExtractionJob({ extractorFor: fake(() => bad) });
      const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
      const captured = await capture(env, pdf('de-invoice-1'));
      await job.idle();
      const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
      // a name longer than the command takes is refused: the values of the rules are stored instead, with the cause
      expect(receipt).toMatchObject({ status: 'needs_review', documentNumber: '2026491', extraction: { method: 'rules', problems: [{ code: 'invalid_output' }] } });
    });

    it('classifies a failed extractor too (a thrown error of the provider)', async () => {
      const job = new ExtractionJob({ extractorFor: failing(Object.assign(new Error('x'), { name: 'OllamaTimeout' })) });
      const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
      const captured = await capture(env, pdf('de-invoice-1'));
      await job.idle();
      expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'needs_review', extraction: { method: 'rules', problems: [{ code: 'timeout' }] } });
    });
  });
});

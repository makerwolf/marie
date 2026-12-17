/**
 * The second step of the extraction job (ADR-0057 section 3): what was bought, in words, to a category of the organization. Over in-memory
 * stores with the real Austrian module and its chart; the mock Ollama answers the reading (with an image) and the assigning (text only).
 */
import { encodeBase64 } from '@marie/files';
import { createOllamaVision } from '@marie/extraction';
import { VISION_MODEL, startMockOllama, type MockOllama } from '@marie/extraction/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionJob } from './extraction-job.js';
import { ORG, run, setup } from './invoicing-setup.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic');
const pdf = (name: string) => readFileSync(join(SYNTHETIC, 'documents', `${name}.pdf`));

/** What a model would read: 100,00 net, 20 % tax; `subject` of the row and of the document. */
const reading = (subject: string): string =>
  JSON.stringify({
    documentKind: 'invoice', supplierName: 'Tankstelle Muster GmbH', supplierAddress: '', supplierVatId: '', documentNumber: 'T-1', issueDate: '18.10.2026', dueDate: '',
    serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '100,00', taxTotal: '20,00', grossTotal: '120,00',
    taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00', subject }], iban: '', paymentReference: '', subject,
  });

const textOnly = (body: Record<string, unknown>): boolean => (body['messages'] as { images?: unknown }[]).every((message) => message.images === undefined);

describe('the extraction job assigns a category from the subject', () => {
  const mocks: MockOllama[] = [];
  afterEach(async () => {
    await Promise.all(mocks.splice(0).map((mock) => mock.close()));
  });

  async function withModel(options: Parameters<typeof startMockOllama>[0] & object, chart = true) {
    const mock = await startMockOllama({ ...VISION_MODEL, ...options });
    mocks.push(mock);
    const lines: string[] = [];
    const job = new ExtractionJob({ // the rules read no text here: these tests are about the model alone (the joint reading has its own file)
      pdfText: async () => ({ lines: [], layout: [] }), extractorFor: (url, model) => createOllamaVision({ model, baseUrl: url, timeoutMs: 5000 }), log: (line) => lines.push(line) });
    const env = setup({ extraction: job, extractionSetting: { url: mock.url, model: 'vision-test:8b' } });
    if (chart) {
      await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await run(env, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-01-01' });
    }
    return { mock, job, lines, env };
  }
  const capture = (env: ReturnType<typeof setup>) => run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(pdf('de-invoice-1')) });
  const chats = (mock: MockOllama) => mock.requests.filter((request) => request.path === '/api/chat');
  const accountOf = async (env: ReturnType<typeof setup>, templateKey: string): Promise<Record<string, any>> =>
    ((await run(env, 'account.list', { activeOnly: true }))['accounts'] as Record<string, any>[]).find((account) => account['templateKey'] === templateKey) as Record<string, any>;

  /** Answers the assigning call with the number of the category whose name starts with `name`. */
  const chooses = (name: string) => (body: Record<string, unknown>, res: ServerResponse) => {
    const user = (body['messages'] as { role: string; content: string }[]).find((message) => message.role === 'user')?.content ?? '';
    const number = new RegExp(`^(\\d+)\\. ${name}`, 'mu').exec(user)?.[1];
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ categories: [Number(number ?? 0)] }) }, done: true, done_reason: 'stop' }) + '\n');
  };

  it('proposes the category and its default tax code, with the subject as the description, and says so in the run', async () => {
    const { mock, job, lines, env } = await withModel({ chat: reading('Diesel'), assign: chooses('Kfz-Kosten') });
    const captured = await capture(env);
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    const vehicle = await accountOf(env, 'AT:ea.vehicle_costs');
    expect(receipt['lines']).toMatchObject([{ description: 'Diesel', accountId: vehicle['id'], taxCodeKey: vehicle['defaultTaxCode'], net: 10_000, tax: 2_000 }]);
    const fields = Object.fromEntries((receipt['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));
    expect(fields['lineCategories']).toMatchObject({ level: 'check', unchanged: true, reasons: ['assigned_from_subject'], held: [{ position: 1, reason: 'assigned_from_subject' }] });
    expect(fields['lineTaxCodes']).toMatchObject({ level: 'check', unchanged: true, held: [{ position: 1, reason: 'category_default' }] });
    expect(receipt['extraction'].pipelineVersion).toMatch(/^prompt\d+-schema\d+-post\d+-assign\d+$/);
    expect(receipt['extraction'].problems).toEqual([]);
    // two calls: the reading with the page, then the assigning without it
    expect(chats(mock).map((request) => textOnly(request.body ?? {}))).toEqual([false, true]);
    expect(lines).toEqual(['[extraction] run stored (applied)']);
    // the subject is document content: only the description of the line has it, no run field, no audit entry
    expect(JSON.stringify(receipt['extraction'])).not.toContain('Diesel');
    expect(JSON.stringify(env.audit.events(ORG))).not.toContain('Diesel');
  });

  it('changes a line again after a person edited its category: the mark data says the line no longer holds it', async () => {
    const { job, env } = await withModel({ chat: reading('Diesel'), assign: chooses('Kfz-Kosten') });
    const captured = await capture(env);
    await job.idle();
    const id = captured['receipt'].id as string;
    const other = await accountOf(env, 'AT:ea.office_supplies');
    const before = await run(env, 'receipt.get', { id });
    await run(env, 'receipt.update', { id, lines: [{ description: 'Diesel', accountId: other['id'], taxCodeKey: before['lines'][0].taxCodeKey, net: 10_000, tax: 2_000 }] });
    const after = await run(env, 'receipt.get', { id });
    const fields = Object.fromEntries((after['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));
    expect(fields['lineCategories']).toMatchObject({ unchanged: false, held: [] });
    expect(fields['lineTaxCodes']).toMatchObject({ unchanged: true, held: [{ position: 1 }] });
  });

  it('stores the run without categories and says so when the assigning fails, however it fails', async () => {
    const failures: Record<string, (body: Record<string, unknown>, res: ServerResponse) => void> = {
      error: (_body, res) => { res.writeHead(500); res.end('boom: Diesel'); },
      invalid: (_body, res) => { res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); res.end(JSON.stringify({ message: { role: 'assistant', content: '{"categories":[999]}' }, done: true, done_reason: 'stop' }) + '\n'); },
    };
    for (const [name, assign] of Object.entries(failures)) {
      const { job, lines, env } = await withModel({ chat: reading('Diesel'), assign });
      const captured = await capture(env);
      await job.idle();
      const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
      expect(receipt, name).toMatchObject({ status: 'needs_review', supplierName: 'Tankstelle Muster GmbH', lines: [{ description: 'Diesel', accountId: null, taxCodeKey: null }] });
      expect(receipt['extraction'], name).toMatchObject({ outcome: 'applied', problems: [{ code: 'categories_not_assigned' }] });
      expect((receipt['extraction'].fields as { name: string }[]).map((field) => field.name), name).not.toContain('lineCategories');
      expect(lines.join('\n'), name).not.toMatch(/boom|Diesel/);
    }
  });

  it('asks nothing a second time when the document has no subject, and without categories to choose from', async () => {
    const none = await withModel({ chat: reading(''), assign: chooses('Kfz-Kosten') });
    const captured = await capture(none.env);
    await none.job.idle();
    expect(chats(none.mock)).toHaveLength(1);
    expect(await run(none.env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ lines: [{ description: '20 %', accountId: null }] });

    const bare = await withModel({ chat: reading('Diesel'), assign: chooses('Kfz-Kosten') }, false);
    const second = await capture(bare.env);
    await bare.job.idle();
    // no chart installed: no candidates, so the model is not asked
    expect(chats(bare.mock)).toHaveLength(1);
    expect(await run(bare.env, 'receipt.get', { id: second['receipt'].id })).toMatchObject({ lines: [{ description: 'Diesel', accountId: null }], extraction: { problems: [] } });
  });

  it('answers none for a subject no category fits, and leaves the line without one', async () => {
    const { job, env } = await withModel({ chat: reading('Spende'), assign: chooses('Nichts davon') });
    const captured = await capture(env);
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['lines']).toMatchObject([{ description: 'Spende', accountId: null }]);
    expect(receipt['extraction'].problems).toEqual([]);
  });

  describe('the hint of the person (ADR-0057, assigning step only)', () => {
    const userOf = (request: { body?: Record<string, unknown> }): string => ((request.body?.['messages'] ?? []) as { role: string; content: string }[]).find((message) => message.role === 'user')?.content ?? '';
    const captureWith = (env: ReturnType<typeof setup>, hint: string) => run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(pdf('de-invoice-1')), extractionHint: hint });

    it('is in the assigning prompt as data and not in the reading prompt, and the pipeline version names assign 2', async () => {
      const { mock, job, env } = await withModel({ chat: reading('Diesel'), assign: chooses('Kfz-Kosten') });
      const captured = await captureWith(env, 'Tankrechnung Firmenauto');
      await job.idle();
      const [read, assign] = chats(mock);
      expect(userOf(read as never)).not.toContain('Tankrechnung Firmenauto');
      expect(JSON.stringify(read?.body)).not.toContain('Tankrechnung Firmenauto');
      expect(userOf(assign as never)).toContain('The person says about this receipt');
      expect(userOf(assign as never)).toContain('"Tankrechnung Firmenauto"');
      expect(userOf(assign as never)).toContain('["Diesel"]');
      const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
      expect(receipt['extraction'].pipelineVersion).toMatch(/-assign2$/);
      expect(receipt['extractionHint']).toBe('Tankrechnung Firmenauto');
      expect(JSON.stringify(env.audit.events(ORG))).not.toContain('Tankrechnung');
    });

    it('serves as the subject of a row the model read none for, so assigning still runs', async () => {
      const { mock, job, env } = await withModel({ chat: reading(''), assign: chooses('Kfz-Kosten') });
      const captured = await captureWith(env, 'Tankrechnung Firmenauto');
      await job.idle();
      expect(chats(mock)).toHaveLength(2);
      expect(userOf(chats(mock)[1] as never)).toContain('["Tankrechnung Firmenauto"]');
      const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
      const vehicle = await accountOf(env, 'AT:ea.vehicle_costs');
      expect(receipt['lines'][0]).toMatchObject({ accountId: vehicle['id'] });
    });

    it('is stored by a second reading before the run starts, applies the run, and an empty one clears it', async () => {
      const { mock, job, env } = await withModel({ chat: reading('Diesel'), assign: chooses('Kfz-Kosten') });
      const captured = await capture(env);
      await job.idle();
      const id = captured['receipt'].id;
      const started = await run(env, 'receipt.extract', { id, replace: true, extractionHint: ' Hosting ' });
      expect(started).toMatchObject({ extractionHint: 'Hosting' });
      await job.idle();
      expect(await run(env, 'receipt.get', { id })).toMatchObject({ extractionHint: 'Hosting', extraction: { outcome: 'applied' } });
      expect(userOf(chats(mock).at(-1) as never)).toContain('"Hosting"');
      await run(env, 'receipt.extract', { id, replace: true });
      await job.idle();
      expect(await run(env, 'receipt.get', { id })).toMatchObject({ extractionHint: 'Hosting', extraction: { outcome: 'applied' } });
      const cleared = await run(env, 'receipt.extract', { id, replace: true, extractionHint: null });
      expect(cleared).toMatchObject({ extractionHint: null });
      await job.idle();
      expect(await run(env, 'receipt.get', { id })).toMatchObject({ extractionHint: null, extraction: { outcome: 'applied' } });
      expect(userOf(chats(mock).at(-1) as never)).not.toContain('The person says');
    });
  });

  it('is not offered to any channel but the job', async () => {
    const { env } = await withModel({ chat: reading('Diesel') });
    const result = await env.executor.execute('receipt.category_candidates', { receiptId: '00000000-0000-4000-8000-000000000000' }, { actor: { type: 'user', id: 'u', scopes: new Set(['receipts:read']) }, channel: 'api', organizationId: 'x', now: new Date() } as never);
    expect(result.status).not.toBe('executed');
  });
});

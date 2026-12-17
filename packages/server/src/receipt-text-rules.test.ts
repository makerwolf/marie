/**
 * `receipt.capture` without a model (ADR-0060 slice 2): a real PDF with a text layer is read by the rules through the isolated PDF process, and the values
 * come out as a proposal. The job keeps the rules in a lane of their own, a change of the setting does not drop them, a reading that finds nothing leaves
 * the receipt in the inbox without a run, and nothing of the document reaches the log. Over in-memory stores with the real Austrian module.
 */
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExtractionJob } from './extraction-job.js';
import { ORG, PROFILE, run, setup, type Env } from './invoicing-setup.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic', 'documents');
const pdf = (name: string) => readFileSync(join(SYNTHETIC, `${name}.pdf`));
const capture = (env: Env, bytes: Uint8Array, extra: Record<string, unknown> = {}) => run(env, 'receipt.capture', { fileName: 'doc.pdf', contentBase64: encodeBase64(bytes), ...extra });
const fieldsOf = (receipt: Record<string, any>) => Object.fromEntries((receipt['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
};

describe('receipt.capture reads the text layer of a PDF by rules, without a model (ADR-0060)', () => {
  it('ends in needs_review with the values read from a real PDF, a run of the method rules and no name of the reader', async () => {
    const lines: string[] = [];
    const job = new ExtractionJob({ log: (line) => lines.push(line) });
    const env = setup({ extraction: job });
    const captured = await capture(env, pdf('de-invoice-1'));
    // the command did not wait for the job
    expect(captured['receipt']).toMatchObject({ status: 'inbox', extraction: null, extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided', jobRunning: true } });
    await job.idle();

    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({
      status: 'needs_review',
      supplierVatId: 'DE540625650',
      documentNumber: '2026491',
      issueDate: '2026-10-18',
      currency: 'EUR',
      netTotal: 156963,
      taxTotal: 29823,
      grossTotal: 186786,
      supplierName: null,
      extractionState: { providerOn: false, jobRunning: false },
    });
    expect(receipt['extraction']).toMatchObject({ method: 'rules', outcome: 'applied', problems: [] });
    expect(receipt['extraction'].pipelineVersion).toMatch(/^text-rules-\d+$/);
    expect(receipt['extraction']).not.toHaveProperty('provider');
    expect(receipt['lines']).toEqual([expect.objectContaining({ net: 156963, tax: 29823, accountId: null, taxCodeKey: null })]);
    const fields = fieldsOf(receipt);
    expect(fields).toHaveProperty('grossTotal');
    expect(fields).not.toHaveProperty('supplierName');
    // nothing of the document in the output or the log; the job says that it stored a run
    expect(JSON.stringify(receipt['extraction'])).not.toMatch(/Zwirbel|2026491|DE540625650/);
    expect(lines).toEqual(['[extraction] rules run stored (applied)']);
    // a proposal only: not ready, not booked
    expect(receipt['checks'].some((check: { severity: string }) => check.severity === 'error')).toBe(true);
  });

  it('takes the supplier name from the contact with the VAT id, or the guess as a search key, and never the guess itself', async () => {
    const job = new ExtractionJob();
    const env = setup({ extraction: job });
    await run(env, 'contact.create', { kind: 'company', isBusiness: true, name: 'Zwirbel und Nimmer Bürobedarf', vatId: 'DE540625650', isSupplier: true });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt['supplierName']).toBe('Zwirbel und Nimmer Bürobedarf');
    expect(fieldsOf(receipt)['supplierName']).toMatchObject({ level: 'supported', reasons: ['name_by_vat_id'], unchanged: true });
  });

  it('leaves the receipt in the inbox without a run when the file cannot be read as text or nothing useful is read, and logs a code only', async () => {
    const lines: string[] = [];
    // a file that is no PDF the reader can open, a PDF without text, and a failing reader
    const job = new ExtractionJob({ log: (line) => lines.push(line) });
    const env = setup({ extraction: job });
    const bare = await capture(env, samplePdf('bare'));
    await job.idle();
    expect(await run(env, 'receipt.get', { id: bare['receipt'].id })).toMatchObject({ status: 'inbox', extraction: null, extractionState: { jobRunning: false } });
    expect(lines).toEqual(['[extraction] rules: the PDF could not be read']);

    const empty = new ExtractionJob({ log: (line) => lines.push(line), pdfText: async () => ({ lines: [], layout: [] }) });
    const third = setup({ extraction: empty });
    const scan = await capture(third, pdf('de-invoice-1'));
    await empty.idle();
    expect(await run(third, 'receipt.get', { id: scan['receipt'].id })).toMatchObject({ status: 'inbox', extraction: null });
    expect(lines.at(-1)).toBe('[extraction] rules: nothing useful read');

    const failing = new ExtractionJob({
      log: (line) => lines.push(line),
      pdfText: async () => {
        throw new Error('Secret 2026491 content of the document');
      },
    });
    const second = setup({ extraction: failing });
    const captured = await capture(second, pdf('de-invoice-1'));
    await failing.idle();
    expect(await run(second, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'inbox', extraction: null, extractionState: { jobRunning: false } });
    expect(lines.at(-1)).toBe('[extraction] rules: the PDF could not be read');
    expect(lines.join('\n')).not.toMatch(/Secret|2026491|Zwirbel/);
  });

  it('keeps its own lane: a reading by rules does not wait behind a model reading, and the setting changing does not drop it', async () => {
    const modelGate = gate();
    const job = new ExtractionJob({
      extractorFor: () => ({
        version: 'v',
        extract: async () => {
          await modelGate.opened;
          return { fields: {} } as never;
        },
      }),
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
    const waiting = await capture(env, pdf('plain-1'));
    expect(waiting['receipt'].extractionState.jobRunning).toBe(true);
    // the person turns the model off meanwhile; the model reading in progress is not touched, and a new capture asks for the rules
    await run(env, 'extraction_settings.set', { state: 'off' });
    const other = await capture(env, pdf('de-invoice-1'));
    for (let waited = 0; waited < 200; waited += 1) {
      if ((await run(env, 'receipt.get', { id: other['receipt'].id }))['status'] === 'needs_review') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await run(env, 'receipt.get', { id: other['receipt'].id })).toMatchObject({ status: 'needs_review', extraction: { method: 'rules' } });
    // the model reading is still waiting for its gate
    expect(await run(env, 'receipt.get', { id: waiting['receipt'].id })).toMatchObject({ status: 'inbox', extractionState: { jobRunning: true } });
    modelGate.open();
    await job.idle();
  });

  it('does not drop waiting readings by rules when the setting changes, and reads them one at a time', async () => {
    const pdfGate = gate();
    let reading = 0;
    let most = 0;
    const job = new ExtractionJob({
      pdfText: async (bytes) => {
        reading += 1;
        most = Math.max(most, reading);
        await pdfGate.opened;
        reading -= 1;
        const { readPdfText } = await import('@marie/extraction');
        return readPdfText(bytes);
      },
    });
    const env = setup({ extraction: job });
    const first = await capture(env, pdf('de-invoice-1'));
    const second = await capture(env, pdf('de-invoice-2'));
    job.drop(ORG);
    await run(env, 'extraction_settings.set', { state: 'off' });
    expect(job.isBusy(ORG, second['receipt'].id)).toBe(true);
    pdfGate.open();
    await job.idle();
    expect(most).toBe(1);
    for (const captured of [first, second]) expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'needs_review', extraction: { method: 'rules' } });
  });

  it('stops: queued readings by rules give their place back', async () => {
    const pdfGate = gate();
    const job = new ExtractionJob({ pdfText: async () => (await pdfGate.opened, { lines: [], layout: [] }) });
    const env = setup({ extraction: job });
    const first = await capture(env, pdf('de-invoice-1'));
    const second = await capture(env, pdf('de-invoice-2'));
    const stopping = job.stop(1000);
    expect(job.isBusy(ORG, second['receipt'].id)).toBe(false);
    pdfGate.open();
    await stopping;
    expect(first['receipt'].extractionState.jobRunning).toBe(true);
  });

  it('asks the organization for its own identity: its VAT id is never the supplier', async () => {
    const job = new ExtractionJob();
    const env = setup({ extraction: job });
    await run(env, 'organization_profile.set', { ...PROFILE, vatId: 'ATU13585627' });
    // an invoice of this supplier addressed to an organization whose id is the supplier's: it is own, so not proposed
    await run(env, 'organization_profile.set', { ...PROFILE, vatId: 'DE540625650' });
    const captured = await capture(env, pdf('de-invoice-1'));
    await job.idle();
    expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ supplierVatId: null });
  });
});

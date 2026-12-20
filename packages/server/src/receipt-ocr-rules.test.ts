/**
 * Scans and photos read by the rules over the recognised text (ADR-0060 slice 4): without a model (the rules lane), and next to a model (one recognition per
 * document, beside the model's call, the same text for the rules and for the check of the model's values). The recognition itself is handed in
 * (`ocrText`); the one with the real model files is in `ocr-isolation.test.ts`. Over in-memory stores with the real Austrian module.
 */
import { encodeBase64 } from '@marie/files';
import { sampleJpeg } from '@marie/files/testing';
import { createOllamaVision, type PdfTextEvidence } from '@marie/extraction';
import { VISION_MODEL, layoutFromStrings, startMockOllama } from '@marie/extraction/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExtractionJob, type JobExtractor } from './extraction-job.js';
import { run, setup } from './invoicing-setup.js';

const pdf = (name: string) => readFileSync(join(import.meta.dirname, '..', '..', 'bench', 'fixtures', 'synthetic', 'documents', `${name}.pdf`));
const capture = (env: ReturnType<typeof setup>, bytes: Uint8Array, fileName: string) => run(env, 'receipt.capture', { fileName, contentBase64: encodeBase64(bytes) });
const fieldsOf = (receipt: Record<string, any>): Record<string, any> => Object.fromEntries((receipt['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));

/** What a recognition of a till receipt gives: lines with positions (two spaces separate columns). */
async function recognised(lines: readonly string[]): Promise<PdfTextEvidence> {
  return { lines: [...lines], layout: layoutFromStrings(lines) };
}
const TILL = ['Bäckerei Mustermann GmbH', 'Kassenbon', 'Datum: 21.07.2026', 'Semmeln  4,50', 'Brot  3,20', 'Gesamtbetrag  7,70', 'UID: ATU71430908', 'Bestellnummer: 99887766'];
const EMPTY_TEXT = async (): Promise<PdfTextEvidence> => ({ lines: [], layout: [] });

describe('a photo or scan is read by the rules over the recognised text, without a model', () => {
  it('ends in needs_review with a run of the method rules over recognised text, no document number, values marked as read once', async () => {
    const lines: string[] = [];
    const calls: string[] = [];
    const job = new ExtractionJob({
      log: (line) => lines.push(line),
      ocrText: async (_bytes, mimeType) => {
        calls.push(mimeType);
        return recognised(TILL);
      },
    });
    const env = setup({ extraction: job });
    const captured = await capture(env, sampleJpeg(3), 'photo.jpg');
    // the page is told that something reads (the job is asked for)
    expect(captured['receipt']).toMatchObject({ status: 'inbox', extractionState: { providerOn: false, jobRunning: true } });
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({ status: 'needs_review', grossTotal: 770, issueDate: '2026-07-21', supplierVatId: 'ATU71430908', documentNumber: null, extractionState: { jobRunning: false } });
    expect(receipt['extraction']).toMatchObject({ method: 'rules', outcome: 'applied' });
    // a lone total gives no lines (as for a text PDF)
    expect(receipt['extraction'].problems.map((problem: { code: string }) => problem.code)).toEqual(['lines_no_breakdown']);
    expect(receipt['extraction'].pipelineVersion).toMatch(/^text-rules-\d+-ocr:ppocrv5/);
    const fields = fieldsOf(receipt);
    expect(fields).not.toHaveProperty('documentNumber');
    expect(fields['grossTotal'].level).toBe('check');
    expect(fields['grossTotal'].reasons).toEqual(expect.arrayContaining(['ocr_grounded', 'recognised_once']));
    expect(fields['issueDate']).toMatchObject({ level: 'check' });
    expect(fields['issueDate'].reasons).toContain('recognised_once');
    expect(calls).toEqual(['image/jpeg']);
    expect(lines).toEqual(['[extraction] rules run stored (applied)']);
    expect(JSON.stringify(receipt['extraction'])).not.toMatch(/Mustermann|99887766|ATU71430908/);
  });

  it('reads a PDF without usable text by recognition, and never recognises a PDF that has text, also when the text gave nothing useful', async () => {
    const calls: string[] = [];
    const lines: string[] = [];
    const ocrText = async (_bytes: Uint8Array, mimeType: string) => {
      calls.push(mimeType);
      return recognised(TILL);
    };
    const scanned = new ExtractionJob({ pdfText: EMPTY_TEXT, ocrText, log: (line) => lines.push(line) });
    const env = setup({ extraction: scanned });
    const captured = await capture(env, pdf('plain-1'), 'scan.pdf');
    await scanned.idle();
    expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'needs_review', grossTotal: 770, extraction: { method: 'rules' } });
    expect(calls).toEqual(['application/pdf']);

    calls.length = 0;
    const withText = new ExtractionJob({ ocrText, log: (line) => lines.push(line) });
    const second = setup({ extraction: withText });
    const text = await capture(second, pdf('de-invoice-1'), 'invoice.pdf');
    await withText.idle();
    expect(await run(second, 'receipt.get', { id: text['receipt'].id })).toMatchObject({ status: 'needs_review', grossTotal: 186786 });
    const useless = new ExtractionJob({ pdfText: async () => recognised(['Seite 1 von 1', 'Allgemeine Geschäftsbedingungen und Hinweise zum Datenschutz']), ocrText, log: (line) => lines.push(line) });
    const third = setup({ extraction: useless });
    const nothing = await capture(third, pdf('de-invoice-1'), 'terms.pdf');
    await useless.idle();
    expect(await run(third, 'receipt.get', { id: nothing['receipt'].id })).toMatchObject({ status: 'inbox', extraction: null });
    expect(calls).toEqual([]);
    expect(lines.at(-1)).toBe('[extraction] rules: nothing useful read');
  });

  it('leaves a photo alone when the model files are not there: nothing is asked for, nothing runs', async () => {
    const lines: string[] = [];
    const job = new ExtractionJob({ log: (line) => lines.push(line) });
    const env = setup({ extraction: job });
    const captured = await capture(env, sampleJpeg(3), 'photo.jpg');
    expect(captured['receipt']).toMatchObject({ status: 'inbox', extractionState: { jobRunning: false } });
    await job.idle();
    expect(lines).toEqual([]);
    // a scanned PDF is asked for as before and says that nothing useful was read
    const scan = await capture(env, pdf('plain-1'), 'scan.pdf');
    expect(scan['receipt']).toMatchObject({ extractionState: { jobRunning: true } });
    await job.idle();
  });

  it('leaves the receipt in the inbox without a run when the recognition fails (a code in the log) or reads nothing useful', async () => {
    const lines: string[] = [];
    const failing = new ExtractionJob({
      log: (line) => lines.push(line),
      ocrText: async () => {
        throw new Error('Secret 99887766 content of the document');
      },
    });
    const env = setup({ extraction: failing });
    const captured = await capture(env, sampleJpeg(3), 'photo.jpg');
    await failing.idle();
    expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ status: 'inbox', extraction: null, extractionState: { jobRunning: false } });
    expect(lines).toEqual(['[extraction] rules: the text recognition could not read the document']);
    expect(lines.join('\n')).not.toMatch(/Secret|99887766/);

    const empty = new ExtractionJob({ log: (line) => lines.push(line), ocrText: async () => recognised(['Tisch 4', 'Danke für Ihren Besuch bei uns heute']) });
    const second = setup({ extraction: empty });
    const photo = await capture(second, sampleJpeg(5), 'other.jpg');
    await empty.idle();
    expect(await run(second, 'receipt.get', { id: photo['receipt'].id })).toMatchObject({ status: 'inbox', extraction: null });
    expect(lines.at(-1)).toBe('[extraction] rules: nothing useful read');
  });
});

describe('a model and the rules read a photo or scan together', () => {
  const answer = {
    fields: {
      gross: { value: 770, confidence: 0.9, reasons: ['ocr_grounded'] },
      issueDate: { value: '2026-07-21', confidence: 0.9, reasons: ['ocr_grounded'] },
      supplierName: { value: 'Bäckerei Mustermann GmbH', confidence: 0.6, reasons: ['ocr_grounded'] },
    },
  };

  it('recognises once, beside the model, hands the same text to the extractor and merges the two readings', async () => {
    let recognitions = 0;
    let started!: () => void;
    const ocrStarted = new Promise<void>((resolve) => (started = resolve));
    let handedText: unknown;
    const extractor: JobExtractor = {
      version: 'fake-1',
      extract: async (_file, options) => {
        // the model's call waits until the recognition has begun: if the recognition ran before the model, this never ends
        await ocrStarted;
        handedText = await options?.text;
        return answer as never;
      },
    };
    const job = new ExtractionJob({
      extractorFor: () => extractor,
      ocrText: async () => {
        recognitions += 1;
        started();
        return recognised(TILL);
      },
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
    const captured = await capture(env, sampleJpeg(3), 'photo.jpg');
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(recognitions).toBe(1);
    expect(handedText).toMatchObject({ source: 'ocr' });
    expect(receipt['extraction']).toMatchObject({ method: 'model', outcome: 'applied' });
    expect(receipt['extraction'].pipelineVersion).toBe('fake-1+text-rules-10-ocr-joint-3');
    const fields = fieldsOf(receipt);
    // agreeing values reach the level supported although the rules cap them at 0.8
    expect(fields['issueDate']).toMatchObject({ level: 'supported' });
    expect(fields['issueDate'].reasons).toEqual(expect.arrayContaining(['readers_agree', 'recognised_once']));
    expect(fields['grossTotal']).toMatchObject({ level: 'supported' });
    // what only the rules read stays theirs; the document number is nobody's here
    expect(fields['supplierVatId'].reasons).toContain('read_by_rules');
    expect(fields).not.toHaveProperty('documentNumber');
  });

  it('keeps the values of the rules when the model fails on a first reading, exactly as for a text PDF', async () => {
    const lines: string[] = [];
    const job = new ExtractionJob({
      extractorFor: () => ({ version: 'fake-1', extract: async () => { throw Object.assign(new Error('x'), { name: 'OllamaTimeout' }); } }),
      ocrText: async () => recognised(TILL),
      log: (line) => lines.push(line),
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
    const captured = await capture(env, sampleJpeg(3), 'photo.jpg');
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({ status: 'needs_review', grossTotal: 770, extraction: { method: 'rules' } });
    expect(receipt['extraction'].problems.map((problem: { code: string }) => problem.code)).toContain('timeout');
    expect(receipt['extraction'].pipelineVersion).toMatch(/^text-rules-\d+-ocr:/);
    expect(lines).toEqual(['[extraction] run stored (applied, timeout)']);
  });

  it('reads the text layer of a PDF once too, and hands it to the extractor', async () => {
    let layers = 0;
    let handedText: unknown;
    const job = new ExtractionJob({
      extractorFor: () => ({
        version: 'fake-1',
        extract: async (_file, options) => {
          handedText = await options?.text;
          return { fields: {} } as never;
        },
      }),
      pdfText: async () => {
        layers += 1;
        return recognised(['Rechnung', 'Rechnungsnummer: RE-1', 'Datum: 21.07.2026', 'Gesamtbetrag  120,00']);
      },
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
    await capture(env, pdf('de-invoice-1'), 'invoice.pdf');
    await job.idle();
    expect(layers).toBe(1);
    expect(handedText).toMatchObject({ source: 'text_layer' });
  });

  it('without the model files a photo is read by the model alone, as before', async () => {
    let handedText: unknown = 'unset';
    const job = new ExtractionJob({
      extractorFor: () => ({
        version: 'fake-1',
        extract: async (_file, options) => {
          handedText = await options?.text;
          return answer as never;
        },
      }),
    });
    const env = setup({ extraction: job, extractionSetting: { url: 'http://127.0.0.1:1', model: 'm:1' } });
    const captured = await capture(env, sampleJpeg(3), 'photo.jpg');
    await job.idle();
    expect(handedText).toBeNull();
    expect(await run(env, 'receipt.get', { id: captured['receipt'].id })).toMatchObject({ extraction: { method: 'model', pipelineVersion: 'fake-1' } });
  });
});

describe('the extractor checks the model against the text it is handed (ADR-0060 slice 4)', () => {
  const ANSWER = {
    documentKind: 'till_receipt', supplierName: 'Bäckerei Mustermann GmbH', supplierAddress: '', supplierVatId: 'ATU71430908', documentNumber: '', issueDate: '21.07.2026', dueDate: '',
    serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '', taxTotal: '', grossTotal: '7,70', taxLines: [], iban: '', paymentReference: '',
  };

  it('reads no text of its own: the handed text is the evidence, a null is none, and the PDF text is not read again', async () => {
    const mock = await startMockOllama({ ...VISION_MODEL, chat: JSON.stringify(ANSWER) });
    try {
      let asked = 0;
      const extractor = createOllamaVision({
        model: 'vision-test:8b',
        baseUrl: mock.url,
        timeoutMs: 5000,
        pdf: {
          render: async () => ({ images: [Buffer.from(sampleJpeg(3))], pageCount: 1 }) as never,
          text: async () => {
            asked += 1;
            throw new Error('must not be asked');
          },
        },
      });
      const evidence = await recognised(TILL);
      const checked = await extractor.extract({ bytes: pdf('plain-1'), mimeType: 'application/pdf' }, { text: Promise.resolve({ source: 'ocr', lines: evidence.lines, layout: evidence.layout }) });
      expect(checked.fields.gross?.reasons).toContain('ocr_grounded');
      const unchecked = await extractor.extract({ bytes: pdf('plain-1'), mimeType: 'application/pdf' }, { text: Promise.resolve(null) });
      expect(unchecked.fields.gross?.reasons).toContain('no_text_layer');
      const failed = await extractor.extract({ bytes: pdf('plain-1'), mimeType: 'application/pdf' }, { text: Promise.reject(new Error('x')) });
      expect(failed.fields.gross?.reasons).toContain('no_text_layer');
      expect(asked).toBe(0);
    } finally {
      await mock.close();
    }
  });
});

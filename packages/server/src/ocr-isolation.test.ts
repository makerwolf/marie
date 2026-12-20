/**
 * The text recognition with its real models, in the real child process (ADR-0059). The model files are not in the repository: without them
 * (`pnpm ocr:models`) these tests are skipped. The documents are synthetic.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createOllamaVision, OCR_VERSION, ocrModelsPresent, renderPdf } from '@marie/extraction';
import { startMockOllama } from '@marie/extraction/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { encodeBase64 } from '@marie/files';
import { ExtractionJob } from './extraction-job.js';
import { run, setup } from './invoicing-setup.js';
import { isolatedOcr, isolatedPdf, ocrMemoryLimitBytes, stopPdfIsolation } from './pdf-isolation.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const MODELS = join(ROOT, '.tools', 'ocr');
const present = await ocrModelsPresent(MODELS);
const till = readFileSync(join(ROOT, 'packages', 'bench', 'fixtures', 'synthetic', 'documents', 'till-1.pdf'));

/** The page as a phone would take it: on a table, not level, in weak light, as a JPEG; turned by quarter turns. */
async function photo(quarters = 0): Promise<Uint8Array> {
  const page = await loadImage((await renderPdf(till, { maxPages: 1, maxLongSide: 1500 })).images[0] as Buffer);
  const canvas = createCanvas(1700, 1700);
  const context = canvas.getContext('2d');
  context.fillStyle = '#8a7f70';
  context.fillRect(0, 0, 1700, 1700);
  context.translate(850, 850);
  context.rotate((quarters * Math.PI) / 2 + 0.05);
  context.drawImage(page, -page.width / 2, -page.height / 2);
  context.resetTransform();
  context.fillStyle = 'rgba(0,0,0,0.25)';
  context.fillRect(0, 0, 1700, 1700);
  return new Uint8Array(canvas.toBuffer('image/jpeg', 60));
}

const ANSWER = {
  documentKind: 'till_receipt', supplierName: 'Nimmerhandel OG', supplierAddress: '', supplierVatId: 'ATU71430908', documentNumber: '766605', issueDate: '21.07.2026', dueDate: '',
  serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '39,13', taxTotal: '3,91', grossTotal: '43,04', taxLines: [{ rate: '10 %', base: '39,13', tax: '3,91' }], iban: '', paymentReference: '',
};

afterAll(() => stopPdfIsolation());

describe('the limit of the text recognition', () => {
  it('is a setting of its own', () => {
    expect(ocrMemoryLimitBytes({})).toBe(1280 * 1024 * 1024);
    expect(ocrMemoryLimitBytes({ MARIE_OCR_MEMORY_MB: '2048' })).toBe(2048 * 1024 * 1024);
    expect(ocrMemoryLimitBytes({ MARIE_OCR_MEMORY_MB: '' })).toBe(1280 * 1024 * 1024);
    expect(ocrMemoryLimitBytes({ MARIE_OCR_MEMORY_MB: '100' })).toBe(1280 * 1024 * 1024);
  });
});

describe.skipIf(!present)('a photo, read in the child process', () => {
  const ocr = isolatedOcr(MODELS, OCR_VERSION);

  it.each([0, 1, 2, 3])('reads the rows of a photo lying %i quarter turns over', async (quarters) => {
    const { lines } = await ocr.read({ bytes: await photo(quarters), mimeType: 'image/jpeg', maxPages: 3 });
    const text = lines.join('\n');
    expect(text).toContain('Nimmerhandel OG');
    expect(text).toMatch(/SUMME EUR\s+43,04/);
    expect(text).toMatch(/Datum:\s*21\.07\.2026/);
    expect(text).toContain('ATU71430908');
  }, 60_000);

  it('confirms what the model read, and leaves what it misread unconfirmed instead of wrong', async () => {
    const mock = await startMockOllama({ chat: JSON.stringify({ ...ANSWER, documentNumber: '766606' }) });
    try {
      const extractor = createOllamaVision({ model: 'vision-test:8b', baseUrl: mock.url, pdf: isolatedPdf, ocr });
      expect(extractor.version).toMatch(/-ocr:ppocrv5-latin-mobile-3$/);
      const { fields } = await extractor.extract({ bytes: await photo(), mimeType: 'image/jpeg' });
      expect(fields.gross).toEqual({ value: 4304, confidence: 0.97, reasons: ['ocr_grounded', 'role_confirmed', 'arithmetic_ok'] });
      expect(fields.issueDate).toMatchObject({ confidence: 0.95, reasons: ['ocr_grounded', 'role_confirmed'] });
      expect(fields.documentNumber).toMatchObject({ value: '766606', confidence: 0.5, reasons: ['ocr_not_found', 'format_ok'] });
    } finally {
      await mock.close();
    }
  }, 60_000);

  it('takes a photo through the rules without a model: values of the recognised text, no document number, nothing sure on a lone date', async () => {
    const job = new ExtractionJob({ ocrDirectory: MODELS });
    const env = setup({ extraction: job });
    expect(await job.textRecognition()).toBe(true);
    const captured = await run(env, 'receipt.capture', { fileName: 'photo.jpg', contentBase64: encodeBase64(await photo()) });
    expect(captured['receipt']).toMatchObject({ extractionState: { jobRunning: true } });
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({ status: 'needs_review', grossTotal: 4304, issueDate: '2026-07-21', documentNumber: null, extraction: { method: 'rules', outcome: 'applied' } });
    expect(receipt['extraction'].pipelineVersion).toBe(`text-rules-10-ocr:${OCR_VERSION}`);
    const fields = Object.fromEntries((receipt['extraction'].fields as { name: string; reasons: string[] }[]).map((field) => [field.name, field]));
    expect(fields).not.toHaveProperty('documentNumber');
    expect(fields['issueDate']?.reasons).toEqual(expect.arrayContaining(['ocr_grounded', 'recognised_once']));
  }, 120_000);

  it('two photos of one receipt are read as one document: the date of the first, the total of the second (ADR-0065)', async () => {
    const sheet = (lines: readonly string[]): string => {
      const canvas = createCanvas(1000, 1400);
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 1000, 1400);
      context.fillStyle = '#000000';
      context.font = '34px Helvetica, Arial, sans-serif';
      lines.forEach((line, index) => context.fillText(line, 80, 120 + index * 70));
      return encodeBase64(new Uint8Array(canvas.toBuffer('image/png')));
    };
    const job = new ExtractionJob({ ocrDirectory: MODELS });
    const env = setup({ extraction: job });
    const id = (await run(env, 'receipt.capture', { fileName: 'seite-1.png', contentBase64: sheet(['Muster Papier GmbH', 'Rechnung', 'Rechnungsdatum: 12.07.2026', 'UID: ATU12345675']) }))['receipt'].id as string;
    await job.idle();
    await run(env, 'receipt.attach_file', { receiptId: id, file: { fileName: 'seite-2.png', contentBase64: sheet(['Nettobetrag 100,00', '20 % USt 20,00', 'Gesamtbetrag EUR 120,00']) } });
    const before = await run(env, 'receipt.get', { id });
    expect(before).toMatchObject({ grossTotal: null, unreadPages: 1 });
    await run(env, 'receipt.extract', { id, replace: true });
    await job.idle();
    expect(await run(env, 'receipt.get', { id })).toMatchObject({ grossTotal: 12_000, issueDate: '2026-07-12', unreadPages: 0, extraction: { method: 'rules', outcome: 'applied' } });
  }, 120_000);

  it('an unreadable file is an error of the text recognition only', async () => {
    await expect(ocr.read({ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png', maxPages: 1 })).rejects.toThrow();
  }, 60_000);
});

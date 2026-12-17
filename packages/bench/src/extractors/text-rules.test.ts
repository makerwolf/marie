import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderPdf, type OcrPort } from '@marie/extraction';
import { layoutFromStrings } from '@marie/extraction/testing';
import { describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { runBenchmark } from '../run.js';
import { createExtractor } from './index.js';
import { mostCommonVatId } from './text-rules.js';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic');

describe('text-rules as an extractor of the benchmark', () => {
  it('reads the synthetic set without a model and states no wrong amount', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    const result = await runBenchmark({ dataset, extractor: createExtractor('text-rules', dataset), date: '2026-12-16T00:00:00.000Z' });
    expect(result.extractor.id).toBe('text-rules');
    for (const document of result.documents) {
      for (const name of ['net', 'tax', 'gross', 'taxBreakdown'] as const) expect(document.fields[name]?.outcome).not.toBe('wrong');
    }
    expect(result.metrics.overall.fields['documentNumber']?.correct).toBeGreaterThan(15);
  }, 60_000);

  it('switches the company name off', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    const result = await runBenchmark({ dataset, extractor: createExtractor('text-rules', dataset, { textRules: { companyName: false } }), date: '2026-12-16T00:00:00.000Z' });
    expect(result.documents.every((d) => d.fields['supplierName']?.outcome !== 'correct')).toBe(true);
  }, 60_000);

  it('finds the VAT id that occurs in most PDFs of a split, in memory', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    expect(await mostCommonVatId(dataset, 'all')).toMatch(/^[A-Z]{2}[A-Z0-9]+$/);
  }, 60_000);
});

describe('text-rules over recognised text (ADR-0060 slice 4)', () => {
  const lines = ['Nimmerhandel OG', 'Kassenbon', 'Datum: 21.07.2026', 'Brot  43,04', 'UID: ATU71430908'];
  /** A recognition of the test: it counts its calls and gives the same lines. */
  function ocrOf(): { port: OcrPort; calls: () => number } {
    let calls = 0;
    return {
      calls: () => calls,
      port: {
        version: 'test-ocr-1',
        read: async () => {
          calls += 1;
          return { lines, layout: layoutFromStrings(lines) };
        },
      },
    };
  }
  const png = async () => (await renderPdf(new Uint8Array(await readFile(join(SYNTHETIC, 'documents', 'till-1.pdf'))), { maxPages: 1, maxLongSide: 600 })).images[0] as Uint8Array;

  it('reads an image through the recognition, and a PDF with text never', async () => {
    const dataset = await loadDataset(SYNTHETIC);
    const ocr = ocrOf();
    const extractor = createExtractor('text-rules', dataset, { ocr: ocr.port });
    expect(extractor.version).toMatch(/-ocr:test-ocr-1$/);
    const { fields } = await extractor.extract({ path: 'x.png', bytes: await png(), mimeType: 'image/png' });
    expect(fields.gross).toMatchObject({ value: 4304, confidence: 0.7, reasons: ['ocr_grounded', 'only_on_document', 'recognised_once'] });
    expect(fields.documentNumber).toBeUndefined();
    expect(ocr.calls()).toBe(1);
    const pdf = await readFile(join(SYNTHETIC, 'documents', 'till-1.pdf'));
    await extractor.extract({ path: 'till-1.pdf', bytes: new Uint8Array(pdf), mimeType: 'application/pdf' });
    expect(ocr.calls()).toBe(1);
    // without a recognition an image gives nothing
    const plain = createExtractor('text-rules', dataset);
    expect((await plain.extract({ path: 'x.png', bytes: await png(), mimeType: 'image/png' })).fields).toEqual({});
  }, 60_000);
});

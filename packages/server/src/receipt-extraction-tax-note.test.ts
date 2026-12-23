/**
 * A note on the document that says "intra-Community supply" (ADR-0057 "A tax note on the document"): the job gives the acquisition tax code of the
 * organization's country to the lines without tax. Over in-memory stores with the real Austrian module; the mock Ollama answers the reading (invented
 * data) and, where a test asks for it, the assigning; the PDF is written here, with a text layer.
 */
import { encodeBase64 } from '@marie/files';
import { createOllamaVision } from '@marie/extraction';
import { VISION_MODEL, startMockOllama, type MockOllama } from '@marie/extraction/testing';
import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ExtractionJob } from './extraction-job.js';
import { run, setup } from './invoicing-setup.js';

/** A one-page PDF with a text layer of Helvetica lines (ASCII only). */
function pdfWithText(lines: readonly string[]): Buffer {
  const escape = (text: string): string => text.replace(/[\\()]/g, (char) => `\\${char}`);
  const content = `BT /F1 11 Tf 14 TL 50 780 Td ${lines.map((line) => `(${escape(line)}) Tj T*`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const NOTE = 'Steuerfrei - Innergemeinschaftliche Lieferung - Artikel 138 Richtlinie 2006/112/EC';
const INVOICE_LINES = (note: string | null, taxed = false): string[] => [
  'Muster Elektronik B.V.', 'Musterstraat 1, Amsterdam', 'Rechnung R-2026-77 vom 18.10.2026', 'Kunde: Beispiel e.U.',
  'Position 1: Kabelset, Menge 10, Summe 100,00 EUR', taxed ? 'Nettobetrag 100,00 EUR  USt 20 % 20,00 EUR  Gesamt 120,00 EUR' : 'Nettobetrag 100,00 EUR  USt 0 % 0,00 EUR  Gesamt 100,00 EUR', ...(note === null ? [] : [note]),
];

/** What a model would read: 100,00 net, no tax. */
const reading = (vatId: string, subject = 'Kabelset'): string =>
  JSON.stringify({
    documentKind: 'invoice', supplierName: 'Muster Elektronik B.V.', supplierAddress: '', supplierVatId: vatId, documentNumber: 'R-2026-77', issueDate: '18.10.2026', dueDate: '',
    serviceDateFrom: '', serviceDateTo: '', currency: 'EUR', netTotal: '100,00', taxTotal: '0,00', grossTotal: '100,00',
    taxLines: [{ rate: '0 %', base: '100,00', tax: '0,00', subject }], iban: '', paymentReference: '', subject,
  });

describe('the extraction job reads a tax note of the document', () => {
  const mocks: MockOllama[] = [];
  afterEach(async () => {
    await Promise.all(mocks.splice(0).map((mock) => mock.close()));
  });

  async function withModel(options: Parameters<typeof startMockOllama>[0] & object) {
    const mock = await startMockOllama({ ...VISION_MODEL, ...options });
    mocks.push(mock);
    // The text layer is read once and goes to the extractor (the note of the document) and to the rules beside it (ADR-0060 slices 3 and 4).
    const job = new ExtractionJob({
      extractorFor: (url, model) => createOllamaVision({ model, baseUrl: url, timeoutMs: 5000 }), log: () => undefined });
    const env = setup({ extraction: job, extractionSetting: { url: mock.url, model: 'vision-test:8b' } });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'chart.install_country_template', { vatScheme: 'AT:standard', on: '2026-01-01' });
    return { job, env };
  }
  const read = async (env: ReturnType<typeof setup>, job: ExtractionJob, note: string | null, direction: 'expense' | 'income' = 'expense', taxed = false) => {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(pdfWithText(INVOICE_LINES(note, taxed))), direction });
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    const fields = Object.fromEntries((receipt['extraction'].fields as { name: string }[]).map((field) => [field.name, field]));
    return { receipt, fields };
  };
  const chooses = (name: string) => (body: Record<string, unknown>, res: ServerResponse) => {
    const user = (body['messages'] as { role: string; content: string }[]).find((message) => message.role === 'user')?.content ?? '';
    const number = new RegExp(`^(\\d+)\\. ${name}`, 'mu').exec(user)?.[1];
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ categories: [Number(number ?? 0)] }) }, done: true, done_reason: 'stop' }) + '\n');
  };
  const CODE = 'AT:vat.intra_community_acquisition';

  it('proposes the acquisition code on the line without tax when the assigning step failed or did not run, with no category', async () => {
    const { job, env } = await withModel({ chat: reading('NL123456789B01') });
    const { receipt, fields } = await read(env, job, NOTE);
    expect(receipt['lines']).toMatchObject([{ description: 'Kabelset', accountId: null, taxCodeKey: CODE, net: 10_000, tax: 0 }]);
    expect(fields['lineTaxCodes']).toMatchObject({ level: 'check', unchanged: true, reasons: ['from_document_note'], held: [{ position: 1, reason: 'from_document_note' }] });
    expect(fields['lineCategories']).toBeUndefined();
    expect(receipt['extraction'].problems).toMatchObject([{ code: 'categories_not_assigned' }]);
  });

  it('keeps the code next to a category the model assigned, takes the side without deduction there, and the line keeps its amounts', async () => {
    const { job, env } = await withModel({ chat: reading('NL123456789B01'), assign: chooses('Kfz-Kosten') });
    const { receipt, fields } = await read(env, job, NOTE);
    // the car category excludes the input tax deduction (ADR-0070 section 2)
    expect(receipt['lines']).toMatchObject([{ taxCodeKey: `${CODE}_non_deductible`, net: 10_000, tax: 0 }]);
    expect(receipt['lines'][0].accountId).not.toBeNull();
    expect(fields['lineCategories']).toMatchObject({ held: [{ position: 1, reason: 'assigned_from_subject' }] });
    expect(fields['lineTaxCodes']).toMatchObject({ reasons: ['from_document_note'], held: [{ position: 1, reason: 'from_document_note' }] });
  });

  it('proposes the code also when the model found no category', async () => {
    const { job, env } = await withModel({ chat: reading('NL123456789B01'), assign: chooses('Nichts davon') });
    const { receipt } = await read(env, job, NOTE);
    expect(receipt['lines']).toMatchObject([{ accountId: null, taxCodeKey: CODE }]);
  });

  it('proposes nothing without the note', async () => {
    const { job, env } = await withModel({ chat: reading('NL123456789B01') });
    const { receipt, fields } = await read(env, job, null);
    expect(receipt['lines']).toMatchObject([{ taxCodeKey: null }]);
    expect(fields['lineTaxCodes']).toBeUndefined();
  });

  it('proposes nothing for a domestic supplier (its VAT id starts with the own country code)', async () => {
    const { job, env } = await withModel({ chat: reading('ATU12345678') });
    const { receipt, fields } = await read(env, job, NOTE);
    expect(receipt['lines']).toMatchObject([{ taxCodeKey: null }]);
    expect(fields['lineTaxCodes']).toBeUndefined();
  });

  it('proposes nothing on an income receipt', async () => {
    const { job, env } = await withModel({ chat: reading('NL123456789B01') });
    const { receipt, fields } = await read(env, job, NOTE, 'income');
    expect(receipt['lines']).toMatchObject([{ taxCodeKey: null }]);
    expect(fields['lineTaxCodes']).toBeUndefined();
  });

  it('proposes nothing when the text has a reverse-charge note as well', async () => {
    const { job, env } = await withModel({ chat: reading('NL123456789B01') });
    const { receipt } = await read(env, job, `${NOTE} - Reverse charge`);
    expect(receipt['lines']).toMatchObject([{ taxCodeKey: null }]);
  });

  it('proposes reverse charge for an invoice from outside the EU without tax, though the model took the subtotal for the net amount', async () => {
    const text = [
      'Invoice', 'Invoice number: ABCD1234-0001', 'Date of issue: 20.10.2026', 'Example AI, Inc.', '1 Sample Street', 'San Francisco, California 94107', 'United States',
      'Pro plan (per seat)', 'Subtotal: 144.00 EUR', 'Partner code: -15.00 EUR', 'Total: 129.00 EUR', 'Amount due: 129.00 EUR',
    ];
    const answer = JSON.stringify({
      ...JSON.parse(reading('', 'Pro plan')), supplierName: 'Example AI, Inc.', documentNumber: 'ABCD1234-0001', issueDate: '20.10.2026', netTotal: '144,00', taxTotal: '', grossTotal: '129,00', taxLines: [],
    });
    const { job, env } = await withModel({ chat: answer });
    const captured = await run(env, 'receipt.capture', { fileName: 'us.pdf', contentBase64: encodeBase64(pdfWithText(text)), direction: 'expense' });
    await job.idle();
    const receipt = await run(env, 'receipt.get', { id: captured['receipt'].id });
    expect(receipt).toMatchObject({ netTotal: 12_900, taxTotal: 0, grossTotal: 12_900, lines: [{ description: 'Pro plan', taxCodeKey: 'AT:vat.reverse_charge.foreign_service', net: 12_900, tax: 0 }] });
  });

  it('leaves the line with tax to the usual rules', async () => {
    const taxed = JSON.stringify({ ...JSON.parse(reading('NL123456789B01')), taxTotal: '20,00', grossTotal: '120,00', taxLines: [{ rate: '20 %', base: '100,00', tax: '20,00', subject: 'Kabelset' }] });
    const { job, env } = await withModel({ chat: taxed });
    const { receipt, fields } = await read(env, job, NOTE, 'expense', true);
    expect(receipt['lines']).toMatchObject([{ taxCodeKey: null, tax: 2_000 }]);
    expect(fields['lineTaxCodes']).toBeUndefined();
  });
});

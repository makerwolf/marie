/**
 * `receipt.capture` with the real reader (ADR-0029): a hybrid PDF made by the writer of @marie/einvoice goes in, the values of its
 * attached CII come out, over in-memory stores with the real Austrian module.
 */
import { renderHybridInvoice } from '@marie/einvoice';
import { domesticStandard, labelsDeAt } from '@marie/einvoice/samples';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { describe, expect, it } from 'vitest';
import { run, setup } from './invoicing-setup.js';

describe('receipt.capture reads a structured e-invoice', () => {
  it('proposes the values of a hybrid PDF and keeps the file', async () => {
    const env = setup();
    const pdf = await renderHybridInvoice(domesticStandard, { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' });
    const captured = await run(env, 'receipt.capture', { fileName: 'rechnung.pdf', contentBase64: encodeBase64(pdf) });
    const receipt = captured['receipt'];
    expect(captured['created']).toBe(true);
    expect(receipt).toMatchObject({
      status: 'needs_review',
      kind: 'invoice',
      supplierName: domesticStandard.seller.name,
      documentNumber: domesticStandard.number,
      issueDate: domesticStandard.issueDate,
      currency: 'EUR',
      netTotal: 960_00,
      taxTotal: 192_00,
      grossTotal: 1152_00,
    });
    expect(receipt['lines'].length).toBeGreaterThan(0);
    expect(receipt['lines'].reduce((sum: number, line: { net: number }) => sum + line.net, 0)).toBe(960_00);
    expect(receipt['lines'].every((line: { accountId: unknown; taxCodeKey: unknown }) => line.accountId === null && line.taxCodeKey === null)).toBe(true);
    expect(receipt['extraction']).toMatchObject({ method: 'structured', syntax: 'cii', container: 'pdf' });
    expect(receipt['files']).toHaveLength(1);
  });

  it('leaves a plain PDF in the inbox', async () => {
    const env = setup();
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf('plain')) });
    expect(captured['receipt']).toMatchObject({ status: 'inbox', extraction: null, lines: [] });
  });
});

import { describe, expect, it } from 'vitest';
import { buildPlan, type ImportPlan } from './plan.js';
import { samplePdf } from '@marie/files/testing';
import { fileChecksOf, syntheticExport, toExportData, type ExportBuilder } from './testing.js';
import { toyContactChecks } from './contact-testing.js';

const shared = samplePdf('shared-archive');

function invoices(b: ExportBuilder): void {
  b.transaction(401, 201, '2025-03-10', { amount: 12000 }).transaction(402, 201, '2025-12-10', { amount: 5000 }).transaction(403, 201, '2026-02-10', { amount: 7000 });
  b.invoice({ id: 9001, date: '2025-03-01', positions: [{ rate: 20, net: 10000, text: '<p>Beratung <b>März</b></p>' }], file: shared });
  b.link({ object: 'Invoice', documentId: 9001, transaction: 401, amount: 12000, date: '2025-03-10' });
  b.invoice({ id: 9002, date: '2025-04-01', status: '200', positions: [{ rate: 20, net: 1000 }] });
  b.invoice({ id: 9003, date: '2025-05-01', status: '200', positions: [{ rate: 20, net: 2000 }] });
  b.invoice({ id: 9004, date: '2025-05-02', type: 'SR', status: '200', origin: 9003, positions: [{ rate: 20, net: -2000 }] });
  b.invoice({ id: 9005, date: '2025-06-01', status: '200', positions: [{ rate: 0, net: 9000 }], extra: { currency: 'USD', sumNetForeignCurrency: '100.00', sumTaxForeignCurrency: '0.00', sumGrossForeignCurrency: '100.00' } });
  b.invoice({ id: 9006, date: '2025-07-01', status: '200', positions: [], number: null, extra: { sumNet: '-50.00', sumTax: '0.00', sumGross: '-50.00' } });
  b.invoice({ id: 9007, date: '2025-12-01', status: '750', positions: [{ rate: 20, net: 10000 }] });
  b.link({ object: 'Invoice', documentId: 9007, transaction: 402, amount: 5000, date: '2025-12-10' });
  b.link({ object: 'Invoice', documentId: 9007, transaction: 403, amount: 7000, date: '2026-02-10' });
  b.invoice({ id: 9008, date: '2026-03-01', status: '200', positions: [{ rate: 20, net: 1000 }] });
  b.invoice({ id: 9009, date: '2025-08-01', status: '200', positions: [{ rate: 20, net: 1000 }], file: shared });
  b.invoice({ id: 9010, date: '2025-08-02', status: '200', positions: [{ rate: 20, net: 1000 }], extra: { invoiceDate: 'nonsense' } });
  b.invoice({ id: 9011, date: '2025-08-03', status: '100', positions: [{ rate: 20, net: 1000 }] });
}

const planOf = (closedThroughYear: number | null = 2025): ImportPlan => {
  const exported = syntheticExport(invoices);
  return buildPlan(toExportData(exported), fileChecksOf(exported), { cutover: '2026-11-30', closedThroughYear, today: '2026-11-26', contactChecks: toyContactChecks });
};

describe('the invoice archive of the plan (ADR-0067)', () => {
  const plan = planOf();
  const of = (sourceId: string) => plan.archivedInvoices.find((invoice) => invoice.sourceId === sourceId);

  it('takes paid, unpaid, cancelled and cancellation invoices of closed years, never a draft, an open-year or an undatable one', () => {
    const ids = plan.archivedInvoices.map((invoice) => invoice.sourceId);
    expect(ids).toEqual(expect.arrayContaining(['9001', '9002', '9003', '9004', '9005', '9006', '9007', '9009']));
    for (const id of ['9008', '9010', '9011', '6003']) expect(ids).not.toContain(id);
    expect(plan.problems.find((problem) => problem.reason === 'invoice_archive_undatable')).toMatchObject({ kind: 'invoice', count: 1 });
  });

  it('keeps what the old system said, with the payment entries of closed years', () => {
    expect(of('9001')).toMatchObject({ number: 'RE-9001', sourceType: 'RE', issueDate: '2025-03-01', serviceFrom: '2025-03-01', grossTotal: 12000, currency: 'EUR', relatesTo: '2025-03-10' });
    expect(of('9001')?.entries).toHaveLength(1);
    expect(of('9001')?.lines).toEqual([expect.objectContaining({ description: expect.stringContaining('Beratung März'), net: 10000, tax: 2000, rateBp: 2000 })]);
    expect(of('9002')?.entries).toEqual([]);
    expect(of('9004')).toMatchObject({ sourceType: 'SR', grossTotal: -2400 });
    expect(of('9005')).toMatchObject({ currency: 'USD', grossTotal: 10000 });
    expect(of('9006')).toMatchObject({ number: null, grossTotal: -5000, lines: [] });
    // paid in part before the boundary and in part after it: the entry of the closed year
    expect(of('9007')?.entries).toHaveLength(1);
  });

  it('gives a file that two records hold to one of them only', () => {
    expect([of('9001')?.fileName, of('9009')?.fileName].filter((name) => name !== null)).toHaveLength(1);
  });

  it('is empty when no year is imported as closed', () => {
    expect(planOf(null).archivedInvoices).toEqual([]);
  });
});

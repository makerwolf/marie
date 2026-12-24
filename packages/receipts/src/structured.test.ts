import { describe, expect, it } from 'vitest';
import { proposeFromStructured, type StructuredInvoice, vatCategoryOfLine } from './structured.js';

const invoice = (extra: Partial<StructuredInvoice> = {}): StructuredInvoice => ({
  syntax: 'cii',
  specification: 'urn:cen.eu:en16931:2017',
  container: 'xml',
  creditNote: false,
  number: 'RE-2026-17',
  issueDate: '2026-11-20',
  currency: 'EUR',
  seller: { name: 'Muster GmbH', vatId: 'ATU12345678' },
  deliveryDate: null,
  servicePeriod: null,
  dueDate: '2026-12-20',
  payment: { iban: 'AT611904300234573201', reference: 'RE-2026-17' },
  lines: [
    { name: 'Paper', vatCategory: 'S', vatRateBp: 2000 },
    { name: 'Pens', vatCategory: 'S', vatRateBp: 2000 },
    { name: 'Books', vatCategory: 'S', vatRateBp: 1000 },
  ],
  vatBreakdown: [
    { category: 'S', rateBp: 2000, basis: 10000, tax: 2000 },
    { category: 'S', rateBp: 1000, basis: 5000, tax: 500 },
  ],
  totals: { net: 15000, tax: 2500, gross: 17500, payable: 17500 },
  problems: [],
  ...extra,
});

describe('proposeFromStructured', () => {
  it('proposes the header, payment hints and one line per rate', () => {
    const proposal = proposeFromStructured(invoice(), 'invoice');
    expect(proposal.kind).toBe('invoice');
    expect(proposal.patch).toMatchObject({
      supplierName: 'Muster GmbH',
      supplierVatId: 'ATU12345678',
      documentNumber: 'RE-2026-17',
      issueDate: '2026-11-20',
      dueDate: '2026-12-20',
      currency: 'EUR',
      netTotal: 15000,
      taxTotal: 2500,
      grossTotal: 17500,
      paymentHints: { iban: 'AT611904300234573201', reference: 'RE-2026-17' },
    });
    expect(proposal.patch.serviceDateFrom).toBeUndefined();
    expect(proposal.lines).toEqual([
      { description: 'Paper, Pens', accountId: null, taxCodeKey: null, net: 10000, tax: 2000, asset: null },
      { description: 'Books', accountId: null, taxCodeKey: null, net: 5000, tax: 500, asset: null },
    ]);
    expect(proposal.extraProblems).toEqual([]);
  });

  it('takes the service period, else the delivery date as a period of one day', () => {
    expect(proposeFromStructured(invoice({ servicePeriod: { from: '2026-10-01', to: '2026-10-31' }, deliveryDate: '2026-10-15' }), 'invoice').patch).toMatchObject({
      serviceDateFrom: '2026-10-01',
      serviceDateTo: '2026-10-31',
    });
    expect(proposeFromStructured(invoice({ deliveryDate: '2026-10-15' }), 'invoice').patch).toMatchObject({ serviceDateFrom: '2026-10-15', serviceDateTo: '2026-10-15' });
  });

  it('marks an invoice paid already when nothing is payable', () => {
    const proposal = proposeFromStructured(invoice({ totals: { net: 15000, tax: 2500, gross: 17500, payable: 0 } }), 'invoice');
    expect(proposal.patch.paymentHints).toMatchObject({ alreadyPaid: true });
    expect(proposeFromStructured(invoice({ totals: { net: 0, tax: 0, gross: 0, payable: 0 }, vatBreakdown: [] }), 'invoice').patch.paymentHints).not.toHaveProperty('alreadyPaid');
  });

  it('turns a credit note into the kind credit_note with the amounts as they are', () => {
    const proposal = proposeFromStructured(invoice({ creditNote: true }), 'invoice');
    expect(proposal.kind).toBe('credit_note');
    expect(proposal.patch).toMatchObject({ kind: 'credit_note', grossTotal: 17500 });
    expect(proposal.lines[0]).toMatchObject({ net: 10000, tax: 2000 });
  });

  it('enters an invoice with negative totals as a credit note with positive amounts', () => {
    const proposal = proposeFromStructured(
      invoice({
        vatBreakdown: [{ category: 'S', rateBp: 2000, basis: -10000, tax: -2000 }],
        totals: { net: -10000, tax: -2000, gross: -12000, payable: -12000 },
      }),
      'invoice',
    );
    expect(proposal.kind).toBe('credit_note');
    expect(proposal.patch).toMatchObject({ netTotal: 10000, taxTotal: 2000, grossTotal: 12000 });
    expect(proposal.lines).toHaveLength(1);
    expect(proposal.lines[0]).toMatchObject({ net: 10000, tax: 2000 });
  });

  it('keeps the kind of the input for a normal invoice', () => {
    expect(proposeFromStructured(invoice(), 'other').kind).toBe('other');
  });

  it('takes no lines when the breakdown differs from the totals', () => {
    const proposal = proposeFromStructured(invoice({ problems: [{ code: 'breakdown_differs_from_totals', message: 'x' }] }), 'invoice');
    expect(proposal.lines).toEqual([]);
    expect(proposal.extraProblems.map((problem) => problem.code)).toEqual(['lines_not_taken']);
    expect(proposal.patch.grossTotal).toBe(17500);
  });

  it('takes no lines when a row lacks basis or tax, or there is no row', () => {
    expect(proposeFromStructured(invoice({ vatBreakdown: [{ category: 'S', rateBp: 2000, basis: 10000, tax: null }] }), 'invoice').extraProblems).toHaveLength(1);
    expect(proposeFromStructured(invoice({ vatBreakdown: [] }), 'invoice').lines).toEqual([]);
  });

  it('skips a row with basis 0 and falls back to the number for a description', () => {
    const proposal = proposeFromStructured(
      invoice({
        lines: [],
        vatBreakdown: [
          { category: 'S', rateBp: 2000, basis: 10000, tax: 2000 },
          { category: 'E', rateBp: 0, basis: 0, tax: 0 },
        ],
      }),
      'invoice',
    );
    expect(proposal.lines).toEqual([{ description: 'RE-2026-17', accountId: null, taxCodeKey: null, net: 10000, tax: 2000, asset: null }]);
  });

  it('leaves out what the file does not carry or the command would refuse, and cuts long strings', () => {
    const proposal = proposeFromStructured(
      invoice({
        currency: 'euro',
        number: null,
        issueDate: null,
        dueDate: null,
        seller: { name: 'N'.repeat(400), vatId: null },
        payment: { iban: null, reference: 'R'.repeat(200) },
        totals: { net: null, tax: null, gross: null, payable: null },
        vatBreakdown: [],
      }),
      'invoice',
    );
    expect(proposal.patch).not.toHaveProperty('currency');
    expect(proposal.patch).not.toHaveProperty('documentNumber');
    expect(proposal.patch).not.toHaveProperty('issueDate');
    expect(proposal.patch).not.toHaveProperty('grossTotal');
    expect(proposal.patch.supplierName).toHaveLength(300);
    expect(proposal.patch.paymentHints).toEqual({ reference: 'R'.repeat(140) });
  });

  it('takes a credit note, or a file that calls itself self-billed, on an income receipt as self-billing (ADR-0045)', () => {
    expect(proposeFromStructured(invoice({ creditNote: true }), 'other', 'income')).toMatchObject({ kind: 'self_billing', patch: { kind: 'self_billing' } });
    for (const typeCode of ['389', '261', 'SelfBilling']) {
      expect(proposeFromStructured(invoice({ typeCode }), 'other', 'income').kind).toBe('self_billing');
      expect(proposeFromStructured(invoice({ typeCode }), 'invoice').kind).toBe('invoice');
    }
    expect(proposeFromStructured(invoice({ typeCode: '380' }), 'other', 'income').kind).toBe('other');
  });

  it('never gives an income receipt a kind its direction does not offer (ADR-0045)', () => {
    expect(proposeFromStructured(invoice(), 'self_billing', 'income')).toMatchObject({ kind: 'self_billing' });
    expect(proposeFromStructured(invoice(), 'invoice', 'income')).toMatchObject({ kind: 'other' });
    expect(proposeFromStructured(invoice({ creditNote: true }), 'invoice')).toMatchObject({ kind: 'credit_note' });
  });
});

describe('vatCategoryOfLine', () => {
  const result = (...rows: unknown[]) => ({ vatBreakdown: rows });
  const ae = { category: 'AE', rateBp: 0, basis: 10000, tax: 0 };

  it('gives the category of the row with the basis and tax of the line, upper case and trimmed', () => {
    expect(vatCategoryOfLine(result({ category: 'S', rateBp: 2000, basis: 500, tax: 100 }, { ...ae, category: ' ae ' }), { net: 10000, tax: 0 })).toBe('AE');
  });

  it('matches a negative document that was turned at capture', () => {
    expect(vatCategoryOfLine(result({ ...ae, basis: -10000 }), { net: 10000, tax: 0 })).toBe('AE');
    expect(vatCategoryOfLine(result({ category: 'S', basis: -500, tax: 100 }), { net: 500, tax: 100 })).toBeNull();
  });

  it('gives none without a matching row, for rows that differ, and for a row without a category', () => {
    expect(vatCategoryOfLine(result(ae), { net: 999, tax: 0 })).toBeNull();
    expect(vatCategoryOfLine(result(ae, { ...ae, category: 'K' }), { net: 10000, tax: 0 })).toBeNull();
    expect(vatCategoryOfLine(result(ae, { ...ae, category: null }), { net: 10000, tax: 0 })).toBeNull();
    expect(vatCategoryOfLine(result(ae, ae), { net: 10000, tax: 0 })).toBe('AE');
  });

  it('gives none for anything of another shape', () => {
    for (const value of [null, undefined, {}, 'x', { vatBreakdown: 'x' }, result(null, 7, { category: 5, basis: 10000, tax: 0 }, { category: 'AE', basis: '10000', tax: 0 })]) {
      expect(vatCategoryOfLine(value, { net: 10000, tax: 0 })).toBeNull();
    }
  });
});

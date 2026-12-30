import { describe, expect, it } from 'vitest';
import { en16931Of, printableOf, type PrintInput } from './snapshot.js';

const line = (position: number, net: number, documentDiscountNet: number) => ({
  position,
  name: `Position ${position}`,
  description: null,
  quantityMilli: 1000,
  unit: 'piece',
  unitPriceNet: net + documentDiscountNet,
  discountNet: 0,
  documentDiscountNet,
  net,
  taxCodeKey: 'AT:vat.standard',
  rateBp: 2000,
});

function input(lines: ReturnType<typeof line>[]): PrintInput {
  return {
    view: {
      type: 'invoice',
      number: '2026-0001',
      issueDate: '2026-03-01',
      serviceFrom: '2026-03-01',
      serviceTo: '2026-03-01',
      dueDate: null,
      currency: 'EUR',
      language: 'de-AT',
      priceMode: 'net',
      headerText: null,
      footerText: null,
      paymentTerms: null,
      totals: { net: 0, tax: 0, gross: 0, byRate: [], discountNet: lines.reduce((sum, l) => sum + l.documentDiscountNet, 0) },
      lines,
      cancels: null,
    },
    organization: { legalName: 'Seller', addressLine1: 'Street 1', postalCode: '1010', city: 'Wien', country: 'XX', vatId: 'XX12345678' },
    contact: { name: 'Buyer', country: 'XX' },
    notes: [],
    labels: {},
    isDraft: false,
  } as unknown as PrintInput;
}

describe('the unit of a line', () => {
  const codes = [{ key: 'AT:vat.standard', en16931Category: 'S' } as never];
  const own = { ...line(1, 1000, 0), unit: 'own', unitName: 'Nacht' };

  it('has its code in the e-invoice; an own unit is counted and named', () => {
    const area = { ...line(2, 1000, 0), unit: 'm2' };
    const lines = en16931Of({ ...input([own, area]), labels: { unit: 'Einheit' } }, codes).invoice?.lines;
    expect(lines?.[0]).toMatchObject({ unitCode: 'C62', properties: [{ name: 'Einheit', value: 'Nacht' }] });
    expect(lines?.[1]?.unitCode).toBe('MTK');
    expect(lines?.[1]).not.toHaveProperty('properties');
  });

  it('is printed by its label, an own unit by its name', () => {
    const lines = [own, line(2, 1000, 0)].map((entry) => ({ ...entry, unitPrice: 1000, discountBp: null, discountAmount: null }));
    expect(printableOf({ ...input(lines), labels: { 'unit.piece': 'Stk.' } }).lines.map((entry) => entry.unitLabel)).toEqual(['Nacht', 'Stk.']);
  });
});

describe('the document allowance of an e-invoice (BG-20)', () => {
  it('takes every line of the VAT group as its base, also a line whose share rounds to 0', () => {
    // 1 cent of discount over three lines of one rate: only the first line carries a share
    const result = en16931Of(input([line(1, 999, 1), line(2, 5000, 0), line(3, 2000, 0)]), [{ key: 'AT:vat.standard', en16931Category: 'S' } as never]);
    expect(result.skippedReason).toBeUndefined();
    expect(result.invoice?.documentAllowances).toEqual([expect.objectContaining({ amount: 1, baseAmount: 8000, vatCategory: 'S', vatRate: 2000 })]);
  });

  it('has no allowance for a group without any share', () => {
    const result = en16931Of(input([line(1, 1000, 0)]), [{ key: 'AT:vat.standard', en16931Category: 'S' } as never]);
    expect(result.invoice?.documentAllowances).toBeUndefined();
  });
});

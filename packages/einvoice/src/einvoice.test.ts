import { describe, expect, it } from 'vitest';
import { domesticStandard, euReverseCharge, labelsDeAt, smallBusiness } from '../samples/invoices.js';
import {
  computeTotals,
  formatAmount,
  formatQuantity,
  formatRate,
  lineNet,
  renderHybridInvoice,
  writeCii,
  type Invoice,
} from './index.js';

describe('totals', () => {
  it('computes tax per category on the summed lines', () => {
    const totals = computeTotals(domesticStandard);
    expect(totals.lineNets).toEqual([540_00, 420_00]);
    expect(totals.lineTotal).toBe(960_00);
    expect(totals.taxTotal).toBe(192_00);
    expect(totals.grandTotal).toBe(1152_00);
  });

  it('rounds a line amount half away from zero to the cent', () => {
    const line = { ...domesticStandard.lines[0]!, quantityMilli: 333, unitPrice: 10_05 };
    // 0.333 x 10.05 = 3.34665
    expect(lineNet(line)).toBe(3_35);
    expect(lineNet({ ...line, quantityMilli: -333 })).toBe(-3_35);
  });

  it('avoids the rounding difference of per-line tax', () => {
    const line = { ...domesticStandard.lines[0]!, quantityMilli: 1000, unitPrice: 1_02 };
    const invoice: Invoice = { ...domesticStandard, lines: [line, { ...line, id: '2' }, { ...line, id: '3' }] };
    // Per line: 3 x round(0.204) = 0.60. On the sum: round(3.06 x 0.2) = 0.61.
    expect(computeTotals(invoice).taxTotal).toBe(61);
  });

  it('charges no tax under reverse charge and carries the reason', () => {
    const totals = computeTotals(euReverseCharge);
    expect(totals.taxTotal).toBe(0);
    expect(totals.vatBreakdown[0]).toMatchObject({ category: 'AE', rate: 0, basis: 950_00 });
    expect(totals.vatBreakdown[0]?.exemptionReason).toContain('Reverse Charge');
  });

  it('refuses a tax-free category without a reason or with a rate', () => {
    expect(() => computeTotals({ ...euReverseCharge, exemptionReasons: {} })).toThrow(RangeError);
    const line = { ...euReverseCharge.lines[0]!, vatRate: 2000 };
    expect(() => computeTotals({ ...euReverseCharge, lines: [line] })).toThrow(RangeError);
  });

  it('refuses an invoice without lines', () => {
    expect(() => computeTotals({ ...domesticStandard, lines: [] })).toThrow(RangeError);
  });
});

describe('formatting', () => {
  it('formats amounts, quantities and rates without floating point', () => {
    expect(formatAmount(1152_00)).toBe('1152.00');
    expect(formatAmount(-5)).toBe('-0.05');
    expect(formatQuantity(4500)).toBe('4.5');
    expect(formatQuantity(12000)).toBe('12');
    expect(formatRate(2000)).toBe('20');
    expect(formatRate(490)).toBe('4.9');
  });
});

describe('CII XML', () => {
  it('declares the EN 16931 profile and the document totals', () => {
    const xml = writeCii(domesticStandard);
    expect(xml).toContain('<ram:ID>urn:cen.eu:en16931:2017</ram:ID>');
    expect(xml).toContain('<ram:GrandTotalAmount>1152.00</ram:GrandTotalAmount>');
    expect(xml).toContain('<ram:TaxTotalAmount currencyID="EUR">192.00</ram:TaxTotalAmount>');
    expect(xml).toContain('<ram:IBANID>AT611904300234573201</ram:IBANID>');
  });

  it('escapes text', () => {
    const xml = writeCii({ ...domesticStandard, notes: ['A & B <C>'] });
    expect(xml).toContain('<ram:Content>A &amp; B &lt;C&gt;</ram:Content>');
  });

  it('writes the tax number of a seller without VAT ID', () => {
    const xml = writeCii(smallBusiness);
    expect(xml).toContain('<ram:ID schemeID="FC">91 123/4567</ram:ID>');
    expect(xml).toContain('<ram:SellerTradeParty><ram:ID>91 123/4567</ram:ID>');
    expect(xml).not.toContain('schemeID="VA">ATU');
  });
});

describe('hybrid PDF', () => {
  it('produces a PDF that carries the XML and declares PDF/A-3', async () => {
    const options = { labels: labelsDeAt, createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'test' };
    const pdf = Buffer.from(await renderHybridInvoice(domesticStandard, options));
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.7')).toBe(true);
    expect(text).toContain('factur-x.xml');
    expect(text).toContain('/AFRelationship /Alternative');
    expect(text).toContain('<pdfaid:part>3</pdfaid:part>');
    expect(text).toContain('<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>');
  });
});

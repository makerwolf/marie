import { XMLValidator } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { advanceDated, advanceNoTime, finalCovered, finalTwoAdvances } from '../samples/advance-final.js';
import { discountAmountGrossMode, discountCancellation, discountPercentTwoRates } from '../samples/discount.js';
import { OWN_UNIT, everyUnit } from '../samples/units.js';
import { domesticStandard, euIntraCommunitySupply, euReverseCharge, labelsDeAt, smallBusiness } from '../samples/invoices.js';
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

  it('charges no tax on an intra-community supply (category K) and carries the reason', () => {
    const totals = computeTotals(euIntraCommunitySupply);
    expect(totals.taxTotal).toBe(0);
    expect(totals.grandTotal).toBe(1020_00);
    expect(totals.vatBreakdown[0]).toMatchObject({ category: 'K', rate: 0, basis: 1020_00 });
    expect(totals.vatBreakdown[0]?.exemptionReason).toContain('innergemeinschaftliche Lieferung');
    expect(writeCii(euIntraCommunitySupply)).toContain('<ram:CategoryCode>K</ram:CategoryCode>');
  });

  it('names the deliver-to country and the delivery date for category K only (BR-IC-11, BR-IC-12)', () => {
    const xml = writeCii(euIntraCommunitySupply);
    expect(xml).toContain('<ram:ApplicableHeaderTradeDelivery><ram:ShipToTradeParty><ram:PostalTradeAddress><ram:CountryID>DE</ram:CountryID></ram:PostalTradeAddress></ram:ShipToTradeParty><ram:ActualDeliverySupplyChainEvent>');
    expect(writeCii(domesticStandard)).not.toContain('ShipToTradeParty');
    expect(writeCii(euReverseCharge)).not.toContain('ShipToTradeParty');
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

  it('names a unit of one\'s own as a property of the item, after its description', () => {
    const xml = writeCii(everyUnit);
    expect(xml).toContain('<ram:BilledQuantity unitCode="MTK">2.5</ram:BilledQuantity>');
    expect(xml).toContain(`<ram:Name>Leistung je ${OWN_UNIT}</ram:Name><ram:ApplicableProductCharacteristic><ram:Description>Einheit</ram:Description><ram:Value>${OWN_UNIT}</ram:Value></ram:ApplicableProductCharacteristic>`);
    expect(xml.match(/ApplicableProductCharacteristic>/g)).toHaveLength(2);
  });

  it('strips illegal XML 1.0 control characters while preserving tab, LF and CR', () => {
    const xml = writeCii({
      ...domesticStandard,
      currency: 'E\u0000UR',
      notes: ['Line1\tTabbed\nNewline\rCR\u0000\u0008\u000B\u000C\u001F\uFFFE\uFFFFEnd'],
      lines: [{ ...domesticStandard.lines[0]!, unitCode: 'HU\u0007R' }],
    });
    expect(xml).toContain('<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>');
    expect(xml).toContain('<ram:BilledQuantity unitCode="HUR">');
    expect(xml).toContain('<ram:Content>Line1\tTabbed\nNewline\rCREnd</ram:Content>');
    expect(XMLValidator.validate(xml)).toBe(true);
  });

  it('validates preceding invoice issueDate and rejects malformed dates', () => {
    const valid = writeCii({
      ...domesticStandard,
      precedingInvoice: { number: '2025-0001', issueDate: '2025-12-31' },
    });
    expect(valid).toContain('<ram:FormattedIssueDateTime><qdt:DateTimeString format="102">20251231</qdt:DateTimeString></ram:FormattedIssueDateTime>');
    for (const bad of ['2026-01-01</qdt:DateTimeString><evil/>', '2026/01/01', 'not-a-date']) {
      expect(() => writeCii({ ...domesticStandard, precedingInvoice: { number: '2026-0001', issueDate: bad } })).toThrow(RangeError);
      expect(() => writeCii({ ...domesticStandard, precedingInvoices: [{ number: '2026-0001', issueDate: bad }] })).toThrow(RangeError);
    }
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

describe('advance and final invoices (EN 16931)', () => {
  it('writes an advance invoice as type 386 with its expected period', () => {
    const xml = writeCii(advanceDated);
    expect(xml).toContain('<ram:TypeCode>386</ram:TypeCode>');
    expect(xml).toContain('<ram:BillingSpecifiedPeriod><ram:StartDateTime><udt:DateTimeString format="102">20261201</udt:DateTimeString></ram:StartDateTime><ram:EndDateTime><udt:DateTimeString format="102">20270131</udt:DateTimeString>');
    expect(xml).toContain('<ram:ActualDeliverySupplyChainEvent>');
    expect(xml).not.toContain('TotalPrepaidAmount');
  });

  it('writes an advance invoice with no agreed time of supply without a delivery date and without a period', () => {
    const xml = writeCii(advanceNoTime);
    expect(xml).toContain('<ram:TypeCode>386</ram:TypeCode>');
    expect(xml).toContain('<ram:ApplicableHeaderTradeDelivery/>');
    expect(xml).not.toContain('ActualDeliverySupplyChainEvent');
    expect(xml).not.toContain('BillingSpecifiedPeriod');
  });

  it('writes a final invoice as 380 with a reference per advance invoice, the prepaid amount and the amount due', () => {
    const xml = writeCii(finalTwoAdvances.invoice);
    expect(xml).toContain('<ram:TypeCode>380</ram:TypeCode>');
    expect(xml.match(/<ram:InvoiceReferencedDocument>/g)).toHaveLength(2);
    expect(xml).toContain('<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>2026-0011</ram:IssuerAssignedID><ram:FormattedIssueDateTime><qdt:DateTimeString format="102">20260901</qdt:DateTimeString>');
    expect(xml).toContain('<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>2026-0014</ram:IssuerAssignedID>');
    expect(xml).toContain('<ram:GrandTotalAmount>1750.00</ram:GrandTotalAmount><ram:TotalPrepaidAmount>1000.00</ram:TotalPrepaidAmount><ram:DuePayableAmount>750.00</ram:DuePayableAmount>');
    // the VAT breakdown stays that of the whole supply
    expect(xml).toContain('<ram:BasisAmount>1000.00</ram:BasisAmount>');
    expect(xml).toContain('<ram:BasisAmount>500.00</ram:BasisAmount>');
    expect(computeTotals(finalTwoAdvances.invoice)).toMatchObject({ grandTotal: 1750_00, prepaid: 1000_00, duePayable: 750_00 });
  });

  it('writes an amount due of zero when the deductions cover the total', () => {
    const xml = writeCii(finalCovered.invoice);
    expect(xml).toContain('<ram:TotalPrepaidAmount>1200.00</ram:TotalPrepaidAmount><ram:DuePayableAmount>0.00</ram:DuePayableAmount>');
    expect(xml.match(/<ram:InvoiceReferencedDocument>/g)).toHaveLength(3);
  });

  it('writes no prepaid amount on an ordinary invoice', () => {
    expect(writeCii(domesticStandard)).not.toContain('TotalPrepaidAmount');
    expect(computeTotals(domesticStandard).duePayable).toBe(1152_00);
  });
});

describe('a discount on the whole document (BG-20, ADR-0037)', () => {
  it('writes one allowance per rate with the percentage, the base and the amount, and the allowance total', () => {
    const xml = writeCii(discountPercentTwoRates);
    expect(xml.match(/<ram:SpecifiedTradeAllowanceCharge>/g)).toHaveLength(2);
    expect(xml).toContain('<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:CalculationPercent>10</ram:CalculationPercent><ram:BasisAmount>1000.00</ram:BasisAmount><ram:ActualAmount>100.00</ram:ActualAmount><ram:ReasonCode>95</ram:ReasonCode><ram:Reason>Rabatt</ram:Reason><ram:CategoryTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>20</ram:RateApplicablePercent></ram:CategoryTradeTax></ram:SpecifiedTradeAllowanceCharge>');
    expect(xml).toContain('<ram:LineTotalAmount>1500.00</ram:LineTotalAmount><ram:AllowanceTotalAmount>150.00</ram:AllowanceTotalAmount><ram:TaxBasisTotalAmount>1350.00</ram:TaxBasisTotalAmount>');
    expect(xml).toContain('<ram:GrandTotalAmount>1575.00</ram:GrandTotalAmount>');
  });

  it('reduces the basis of each rate by its allowance, so the tax is that of the reduced net', () => {
    const totals = computeTotals(discountPercentTwoRates);
    expect(totals).toMatchObject({ lineTotal: 1500_00, allowanceTotal: 150_00, taxBasisTotal: 1350_00, taxTotal: 225_00, grandTotal: 1575_00 });
    expect(totals.vatBreakdown.map((g) => [g.rate, g.basis, g.tax])).toEqual([[2000, 900_00, 180_00], [1000, 450_00, 45_00]]);
  });

  it('writes an amount without a percentage or a base, and a credit note with the same positive amounts', () => {
    const amount = writeCii(discountAmountGrossMode);
    expect(amount).toContain('<ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>100.00</ram:ActualAmount>');
    expect(amount).not.toContain('CalculationPercent');
    expect(computeTotals(discountAmountGrossMode)).toMatchObject({ taxBasisTotal: 900_00, taxTotal: 180_00, grandTotal: 1080_00 });
    const credit = writeCii(discountCancellation);
    expect(credit).toContain('<ram:TypeCode>381</ram:TypeCode>');
    expect(credit).toContain('<ram:AllowanceTotalAmount>150.00</ram:AllowanceTotalAmount>');
  });

  it('refuses an allowance for a rate no line has, and writes nothing without allowances', () => {
    expect(() => computeTotals({ ...discountAmountGrossMode, documentAllowances: [{ amount: 1, vatCategory: 'S', vatRate: 1000, reason: 'Rabatt' }] })).toThrow(RangeError);
    expect(writeCii(domesticStandard)).not.toContain('AllowanceTotalAmount');
  });
});

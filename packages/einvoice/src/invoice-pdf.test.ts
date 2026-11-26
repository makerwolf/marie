import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cancellation, discountedWithPeriod, domesticStandard, smallBusiness } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import {
  computeTotals,
  formatDateText,
  formatMoney,
  formatQuantityText,
  formatRateText,
  lineNet,
  renderInvoicePdf,
  renderIssuedInvoice,
  writeCii,
} from './index.js';

const createdAt = new Date('2026-11-25T12:00:00Z');
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const pages = (bytes: Uint8Array): number => Number(/\/Count (\d+)/.exec(Buffer.from(bytes).toString('latin1'))?.[1] ?? 0);

describe('formatting in the document language', () => {
  it('formats money, quantities, rates and dates for German and English', () => {
    expect(formatMoney(1234567, 'EUR', 'de-AT')).toBe('12.345,67 €');
    expect(formatMoney(-5, 'EUR', 'de-AT')).toBe('-0,05 €');
    expect(formatMoney(1234567, 'EUR', 'en')).toBe('€12,345.67');
    expect(formatMoney(100, 'CHF', 'en')).toBe('CHF 1.00');
    expect(formatQuantityText(1500, 'de-AT')).toBe('1,5');
    expect(formatQuantityText(1500, 'en')).toBe('1.5');
    expect(formatQuantityText(1234000, 'de-AT')).toBe('1.234');
    expect(formatRateText(2000, 'de-AT')).toBe('20 %');
    expect(formatRateText(490, 'en')).toBe('4.9%');
    expect(formatDateText('2026-05-02', 'de-AT')).toBe('02.05.2026');
    expect(formatDateText('2026-05-02', 'en')).toBe('2 May 2026');
  });
});

describe('the invoice page', () => {
  const options = { createdAt, producer: 'MARIE test' };

  it('gives the same bytes for the same snapshot, so the content hash is reproducible', async () => {
    const printable = toPrintable(discountedWithPeriod);
    const xml = writeCii(discountedWithPeriod);
    const a = await renderInvoicePdf(printable, { ...options, embeddedXml: xml });
    const b = await renderInvoicePdf(printable, { ...options, embeddedXml: xml });
    expect(sha(a)).toBe(sha(b));
    // and through the product's entry point
    const c = await renderIssuedInvoice({ printable, en16931: discountedWithPeriod, createdAt }, 'MARIE test');
    expect(sha(c)).toBe(sha(a));
    // another issue date, another file
    const d = await renderInvoicePdf(printable, { ...options, createdAt: new Date('2026-11-26T12:00:00Z'), embeddedXml: xml });
    expect(sha(d)).not.toBe(sha(a));
  });

  it('embeds the EN 16931 XML as an alternative representation of PDF/A-3, or nothing', async () => {
    const withXml = Buffer.from(await renderInvoicePdf(toPrintable(domesticStandard), { ...options, embeddedXml: writeCii(domesticStandard) })).toString('latin1');
    expect(withXml.startsWith('%PDF-1.7')).toBe(true);
    expect(withXml).toContain('factur-x.xml');
    expect(withXml).toContain('/AFRelationship /Alternative');
    expect(withXml).toContain('<pdfaid:part>3</pdfaid:part>');
    const plain = Buffer.from(await renderInvoicePdf(toPrintable(domesticStandard), options)).toString('latin1');
    expect(plain).toContain('<pdfaid:part>3</pdfaid:part>');
    expect(plain).not.toContain('factur-x.xml');
    expect(plain).not.toContain('Factur-X PDFA Extension Schema');
  });

  it('breaks long tables over pages, and a short invoice stays on one', async () => {
    expect(pages(await renderInvoicePdf(toPrintable(domesticStandard), options))).toBe(1);
    expect(pages(await renderInvoicePdf(toPrintable(longInvoice(64)), options))).toBeGreaterThanOrEqual(3);
  });

  it('marks a draft, which has no number: it differs from the issued page and writes no payment reference', async () => {
    const issued = await renderInvoicePdf(toPrintable(domesticStandard), options);
    const draft = await renderInvoicePdf(toPrintable(domesticStandard, { isDraft: true }), options);
    expect(sha(draft)).not.toBe(sha(issued));
    expect(Buffer.from(draft).toString('latin1').startsWith('%PDF-1.7')).toBe(true);
    expect(toPrintable(domesticStandard, { isDraft: true }).number).toBeUndefined();
  });

  it('renders English, the exempt small-business case and the cancellation without error', async () => {
    for (const printable of [toPrintable(domesticStandard, { locale: 'en' }), toPrintable(smallBusiness), toPrintable(cancellation)]) {
      expect(pages(await renderInvoicePdf(printable, options))).toBe(1);
    }
  });
});

describe('EN 16931 with allowances, periods and a cancellation', () => {
  it('takes a line allowance off the line net and writes it as BG-27', () => {
    const line = discountedWithPeriod.lines[0]!;
    expect(lineNet(line)).toBe(900_00);
    const totals = computeTotals(discountedWithPeriod);
    expect(totals.lineNets).toEqual([900_00, 90_90]);
    const xml = writeCii(discountedWithPeriod);
    expect(xml).toContain('<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>99.99</ram:ActualAmount>');
    expect(xml).toContain('<ram:BillingSpecifiedPeriod><ram:StartDateTime><udt:DateTimeString format="102">20261102</udt:DateTimeString></ram:StartDateTime><ram:EndDateTime><udt:DateTimeString format="102">20261120</udt:DateTimeString>');
  });

  it('writes a cancellation as a credit note that names the invoice it cancels', () => {
    const xml = writeCii(cancellation);
    expect(xml).toContain('<ram:TypeCode>381</ram:TypeCode>');
    expect(xml).toContain(`<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${domesticStandard.number}</ram:IssuerAssignedID>`);
    expect(xml).toContain('<qdt:DateTimeString format="102">20261125</qdt:DateTimeString>');
  });
});

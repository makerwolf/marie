import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import PDFDocument from 'pdfkit';
import { describe, expect, it, vi } from 'vitest';
import { cancellation, discountedWithPeriod, domesticStandard, smallBusiness } from '../samples/invoices.js';
import { advanceDated, advanceNoTime, advancePrintable, finalCovered, finalPrintable, finalTwoAdvances } from '../samples/advance-final.js';
import { discountAmountGrossMode, discountPercentTwoRates, discountPrintable } from '../samples/discount.js';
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
  type PrintableInvoice,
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

/** A real, decodable PNG built in code (8-bit RGB); the repository holds no images. */
function tinyPng(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x33)]);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]));
}

describe('the logo on the invoice page', () => {
  const options = { createdAt, producer: 'MARIE test' };
  const printable = toPrintable(domesticStandard);
  const logo = { bytes: tinyPng(120, 40), mimeType: 'image/png' };

  it('leaves the page without a logo exactly as it was', async () => {
    expect(sha(await renderInvoicePdf(printable, options))).toBe('ce2e8c52b67630e4f6cf556b781699733e1d28f0296a66d178e49e823f7d54ad');
    expect(sha(await renderInvoicePdf(toPrintable(discountedWithPeriod), { ...options, embeddedXml: writeCii(discountedWithPeriod) }))).toBe('f8dc19c283ad0d0464e5f8f0c17a54139703ec0b4c53ce4f799577266077f454');
    expect(sha(await renderInvoicePdf(printable, { ...options, logo: undefined }))).toBe(sha(await renderInvoicePdf(printable, options)));
  });

  it('draws the logo once, top left of the first page inside 60 by 20 mm, and still prints the name; the same bytes every time', async () => {
    const image = vi.spyOn(PDFDocument.prototype, 'image');
    const text = vi.spyOn(PDFDocument.prototype, 'text');
    try {
      const a = await renderInvoicePdf(printable, { ...options, logo, embeddedXml: writeCii(domesticStandard) });
      expect(image).toHaveBeenCalledTimes(1);
      const [, x, y, box] = image.mock.calls[0] as unknown as [unknown, number, number, { fit: [number, number] }];
      expect([x, y]).toEqual([20 * (72 / 25.4), 36]);
      expect(box.fit[0]).toBeCloseTo(60 * (72 / 25.4));
      expect(box.fit[1]).toBeCloseTo(20 * (72 / 25.4));
      expect(text.mock.calls.some((call) => String(call[0]).includes(printable.seller.name))).toBe(true);
      expect(pages(a)).toBe(1);
      const raw = Buffer.from(a).toString('latin1');
      expect(raw).toContain('/Subtype /Image');
      expect(raw).toContain('<pdfaid:part>3</pdfaid:part>');
      expect(sha(await renderInvoicePdf(printable, { ...options, logo, embeddedXml: writeCii(domesticStandard) }))).toBe(sha(a));
      expect(sha(a)).not.toBe(sha(await renderInvoicePdf(printable, { ...options, embeddedXml: writeCii(domesticStandard) })));
    } finally {
      image.mockRestore();
      text.mockRestore();
    }
  });
});

describe('the estimate page', () => {
  const options = { createdAt, producer: 'MARIE test' };
  const labels = { ...toPrintable(domesticStandard).labels, estimateNumber: 'Angebotsnummer', estimateDate: 'Angebotsdatum', validUntil: 'Gültig bis' };
  const estimate = { ...toPrintable(domesticStandard), title: 'Angebot', kind: 'estimate' as const, validUntil: '2026-12-31', labels };

  /** Every string the renderer draws, in order. */
  async function drawn(printable: ReturnType<typeof toPrintable>): Promise<string[]> {
    const spy = vi.spyOn(PDFDocument.prototype, 'text');
    try {
      await renderInvoicePdf(printable, options);
      return spy.mock.calls.map((call) => String(call[0]));
    } finally {
      spy.mockRestore();
    }
  }

  it('says estimate number, date and validity; it has no date of supply, no due date and no payment reference', async () => {
    const texts = await drawn(estimate);
    for (const wanted of ['Angebotsnummer', 'Angebotsdatum', 'Gültig bis', '31.12.2026']) expect(texts).toContain(wanted);
    for (const unwanted of ['Leistungsdatum', 'Leistungszeitraum', 'Zahlbar bis', 'Rechnungsnummer', 'Rechnungsdatum']) expect(texts).not.toContain(unwanted);
    expect(texts.some((text) => text.includes('Zahlungsreferenz'))).toBe(false);
    // the same data as an invoice still shows all of them, and renders to other bytes
    const invoiceTexts = await drawn(toPrintable(domesticStandard));
    expect(invoiceTexts.some((text) => text.includes('Zahlungsreferenz'))).toBe(true);
    expect(invoiceTexts).toContain('Rechnungsnummer');
    expect(sha(await renderInvoicePdf(estimate, options))).not.toBe(sha(await renderInvoicePdf(toPrintable(domesticStandard), options)));
    expect(pages(await renderInvoicePdf(estimate, options))).toBe(1);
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

describe('advance and final invoices (ADR-0023)', () => {
  const options = { createdAt, producer: 'MARIE test' };

  /** Every string the renderer draws, in order. */
  async function drawn(printable: PrintableInvoice, embeddedXml?: string): Promise<{ texts: string[]; pages: number; bytes: Uint8Array }> {
    const spy = vi.spyOn(PDFDocument.prototype, 'text');
    try {
      const bytes = await renderInvoicePdf(printable, { ...options, ...(embeddedXml !== undefined && { embeddedXml }) });
      return { texts: spy.mock.calls.map((call) => String(call[0])), pages: pages(bytes), bytes };
    } finally {
      spy.mockRestore();
    }
  }

  it('prints the expected period of an advance invoice where the date of supply stands, under its own title', async () => {
    const { texts, bytes } = await drawn(advancePrintable(advanceDated, 'dated'), writeCii(advanceDated));
    expect(texts).toContain('Anzahlungsrechnung 2026-0011');
    expect(texts).toContain('Voraussichtliche Leistung');
    expect(texts).toContain('01.12.2026 – 31.01.2027');
    expect(texts).not.toContain('Leistungszeitraum');
    expect(texts).not.toContain('Leistungsdatum');
    expect(texts.some((text) => text.includes('Abzug erhaltener'))).toBe(false);
    expect(Buffer.from(bytes).toString('latin1')).toContain('<pdfaid:part>3</pdfaid:part>');
  });

  it('states that no time of supply is agreed, in both languages, and prints no date', async () => {
    for (const [locale, caption, statement] of [['de-AT', 'Voraussichtliche Leistung', 'Ein Zeitpunkt der Leistung ist nicht vereinbart.'], ['en', 'Expected supply', 'No time of supply has been agreed.']] as const) {
      const { texts } = await drawn(advancePrintable(advanceNoTime, 'none_agreed', { locale }));
      expect(texts).toContain(caption);
      expect(texts).toContain(statement);
      expect(texts.some((text) => /Leistungsdatum|Date of supply|Leistungszeitraum|Service period/.test(text))).toBe(false);
    }
  });

  it('prints the deduction block of a final invoice: a row per advance invoice and rate, the total deducted and the amount due last', async () => {
    const { texts, pages: count } = await drawn(finalPrintable(finalTwoAdvances));
    expect(count).toBe(1);
    for (const wanted of ['Schlussrechnung 2026-0030', 'Abzug erhaltener Anzahlungen', 'Anzahlungsrechnung 2026-0011 (01.09.2026)', 'Anzahlungsrechnung 2026-0014 (05.10.2026)', '200,00 €', '20,00 €', '400,00 €', '80,00 €', '250,00 €', '50,00 €', 'Abzüglich erhaltener Anzahlungen (brutto)', '-1.000,00 €', 'Noch zu zahlen', '750,00 €']) {
      expect(texts).toContain(wanted);
    }
    // the provisional lines are gone, and the amount due is the last figure of the body
    expect(texts.some((text) => text.includes('Abzug erhaltener Anzahlungen:'))).toBe(false);
    expect(texts.indexOf('Gesamtbetrag')).toBeLessThan(texts.indexOf('Abzug erhaltener Anzahlungen'));
    expect(texts.indexOf('-1.000,00 €')).toBeLessThan(texts.indexOf('750,00 €'));
    expect(texts.indexOf('750,00 €')).toBeLessThan(texts.indexOf('Zahlbar innerhalb von 14 Tagen ohne Abzug.'));
  });

  it('prints the same block under the title of an ordinary invoice when it deducts advance invoices in parts (ADR-0047)', async () => {
    const regular = { ...finalPrintable(finalTwoAdvances), title: 'Rechnung', advanceFinal: { ...finalTwoAdvances.advanceFinal, kind: 'regular' as const } };
    const { texts } = await drawn(regular);
    for (const wanted of ['Rechnung 2026-0030', 'Abzug erhaltener Anzahlungen', 'Abzüglich erhaltener Anzahlungen (brutto)', '-1.000,00 €', 'Noch zu zahlen', '750,00 €']) {
      expect(texts).toContain(wanted);
    }
    expect(texts.some((text) => text.startsWith('Schlussrechnung'))).toBe(false);
  });

  it('lists an advance invoice with nothing received with zero, and shows an amount due of zero in English', async () => {
    const { texts } = await drawn(finalPrintable(finalCovered, { locale: 'en' }));
    expect(texts).toContain('Advance invoice 2026-0017 (21 October 2026)');
    expect(texts.filter((text) => text === '€0.00').length).toBeGreaterThanOrEqual(4);
    expect(texts).toContain('Less advance payments received (gross)');
    expect(texts).toContain('-€1,200.00');
    expect(texts).toContain('Amount due');
  });

  it('holds over a page break: many lines, and so many advance invoices that the block itself breaks; the amount due stays with the total deducted', async () => {
    const lines = longInvoice(64).lines;
    const many = Array.from({ length: 40 }, (_, index) => ({
      number: `2026-${String(100 + index)}`,
      issueDate: '2026-03-01',
      byRate: [{ rateBp: 2000, net: 1_00, tax: 20 }],
      net: 1_00,
      tax: 20,
      gross: 1_20,
    }));
    const sample = { invoice: { ...finalTwoAdvances.invoice, lines }, advanceFinal: { ...finalTwoAdvances.advanceFinal, deductions: many, deductedNet: 40_00, deductedTax: 8_00, deductedGross: 48_00, amountDue: 5_00 } };
    const printable = finalPrintable(sample, { lines });
    const { texts, pages: count, bytes } = await drawn(printable, writeCii(sample.invoice));
    expect(count).toBeGreaterThanOrEqual(4);
    expect(texts.filter((text) => text === 'Abzug erhaltener Anzahlungen').length).toBeGreaterThanOrEqual(2);
    expect(texts.filter((text) => text.startsWith('Anzahlungsrechnung 2026-1')).length).toBe(40);
    expect(texts.indexOf('Abzüglich erhaltener Anzahlungen (brutto)')).toBeGreaterThan(texts.lastIndexOf('Anzahlungsrechnung 2026-139 (01.03.2026)'));
    expect(texts.indexOf('Noch zu zahlen')).toBeGreaterThan(texts.indexOf('Abzüglich erhaltener Anzahlungen (brutto)'));
    expect(Buffer.from(bytes).toString('latin1')).toContain('<pdfaid:part>3</pdfaid:part>');
  });

  it('is reproducible: the same snapshot gives the same bytes', async () => {
    const printable = finalPrintable(finalTwoAdvances);
    expect(sha(await renderInvoicePdf(printable, { ...options, embeddedXml: writeCii(finalTwoAdvances.invoice) }))).toBe(sha(await renderInvoicePdf(printable, { ...options, embeddedXml: writeCii(finalTwoAdvances.invoice) })));
  });
});

describe('the page of an invoice with a discount on the whole document', () => {
  it('renders in German and English, differs from the page without it, and gives the same bytes every time', async () => {
    const options = { createdAt, producer: 'MARIE' };
    const german = discountPrintable(discountPercentTwoRates, { percentBp: 1000 });
    const first = await renderInvoicePdf(german, options);
    expect(Buffer.from(first).toString('latin1').startsWith('%PDF-1.')).toBe(true);
    expect(sha(await renderInvoicePdf(german, options))).toBe(sha(first));
    const without = await renderInvoicePdf({ ...german, documentDiscount: undefined }, options);
    expect(sha(without)).not.toBe(sha(first));
    const english = await renderInvoicePdf(discountPrintable(discountAmountGrossMode, { locale: 'en' }), options);
    expect(pages(english)).toBe(1);
  });
});

describe('the payment code "Zahlen mit Code" (ADR-0039)', () => {
  const options = { createdAt, producer: 'MARIE test' };
  const invoice: PrintableInvoice = { ...toPrintable(domesticStandard), scanToPay: true };

  /** The frames drawn and the strings written, for a render. */
  async function render(printable: PrintableInvoice): Promise<{ frames: number; texts: string[]; pages: number; bytes: Uint8Array }> {
    const frame = vi.spyOn(PDFDocument.prototype, 'roundedRect');
    const text = vi.spyOn(PDFDocument.prototype, 'text');
    try {
      const bytes = await renderInvoicePdf(printable, options);
      return { frames: frame.mock.calls.length, texts: text.mock.calls.map((call) => String(call[0])), pages: pages(bytes), bytes };
    } finally {
      frame.mockRestore();
      text.mockRestore();
    }
  }

  it('prints the code with its frame and the mark on an issued invoice, and nothing without the switch', async () => {
    const on = await render(invoice);
    expect(on.frames).toBe(1);
    expect(on.texts).toContain('Zahlen mit Code');
    expect(on.pages).toBe(1);
    const off = await render({ ...invoice, scanToPay: false });
    expect(off.frames).toBe(0);
    expect(off.texts).not.toContain('Zahlen mit Code');
    // a snapshot from before the feature has no value at all and renders as it did
    const { scanToPay: _omitted, ...old } = invoice;
    const before = await render(old);
    expect(before.frames).toBe(0);
    expect(sha(before.bytes)).toBe(sha(off.bytes));
    expect(sha(on.bytes)).not.toBe(sha(off.bytes));
  });

  it('gives the same bytes for the same snapshot and the English mark in English', async () => {
    expect(sha((await render(invoice)).bytes)).toBe(sha((await render(invoice)).bytes));
    const english = await render({ ...toPrintable(domesticStandard, { locale: 'en' }), scanToPay: true });
    expect(english.texts).toContain('Scan to pay');
  });

  it('prints none on a draft, an estimate, another currency, without a bank account or when nothing is to pay', async () => {
    expect((await render({ ...invoice, isDraft: true })).frames).toBe(0);
    expect((await render({ ...invoice, kind: 'estimate' })).frames).toBe(0);
    expect((await render({ ...invoice, currency: 'USD' })).frames).toBe(0);
    const { bank: _bank, ...seller } = invoice.seller;
    expect((await render({ ...invoice, seller })).frames).toBe(0);
    expect((await render({ ...invoice, grossTotal: 0 })).frames).toBe(0);
    expect((await render({ ...invoice, grossTotal: -100 })).frames).toBe(0);
    // a final invoice is paid by its amount due: 0 here, more than 0 there
    expect((await render({ ...finalPrintable(finalCovered), scanToPay: true })).frames).toBe(0);
    expect((await render({ ...finalPrintable(finalTwoAdvances), scanToPay: true })).frames).toBe(1);
    // a regular invoice that deducts advance invoices is paid by its amount due as well (ADR-0047)
    expect((await render({ ...finalPrintable(finalCovered), advanceFinal: { ...finalCovered.advanceFinal, kind: 'regular' }, scanToPay: true })).frames).toBe(0);
  });

  it('draws the code on the last page of a long invoice, and on a page of its own when the content reaches into its corner', async () => {
    const long = { ...toPrintable(longInvoice(64)), scanToPay: true };
    expect((await render(long)).frames).toBe(1);
    const crowded = { ...invoice, notes: Array.from({ length: 12 }, (_, index) => `Hinweis ${index + 1}`) };
    const crowdedOff = await render({ ...crowded, scanToPay: false });
    const crowdedOn = await render(crowded);
    expect(crowdedOn.frames).toBe(1);
    expect(crowdedOn.pages).toBe(crowdedOff.pages + 1);
  });
});

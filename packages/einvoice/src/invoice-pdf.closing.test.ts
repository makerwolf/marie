/** The closing text of a document: printed below the totals and above the payment details, in every layout, over as many pages as it needs. */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { finalPrintable, finalTwoAdvances } from '../samples/advance-final.js';
import { domesticStandard } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, renderInvoicePdf, writeCii, type DocumentLayoutV1, type LayoutFrameReport, type PrintableInvoice } from './index.js';

const options = { createdAt: new Date('2026-12-30T12:00:00Z'), producer: 'MARIE closing test' };
const invoice = toPrintable(domesticStandard);
const IBAN = invoice.seller.bank?.iban as string;
const draw = async (printable: PrintableInvoice, layout: DocumentLayoutV1 | undefined = MARIE_STANDARD_LAYOUT): Promise<{ pages: string[]; report: LayoutFrameReport }> => {
  const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
  const task = getDocument({ data: new Uint8Array(await renderInvoicePdf(printable, { ...options, report, ...(layout !== undefined && { layout }) })), verbosity: 0, useSystemFonts: false, disableFontFace: true });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const items = (await (await pdf.getPage(number)).getTextContent()).items;
    pages.push(items.map((item) => ('str' in item ? item.str : '')).join(' ').replace(/\s+/gu, ' '));
  }
  await task.destroy();
  return { pages, report };
};
const words = (count: number): string[] => Array.from({ length: count }, (_, index) => `Wort${index + 1}`);
const found = (pages: readonly string[]): string[] => pages.join(' ').match(/Wort\d+/gu) ?? [];
/** The lowest edge of what the body of a page holds, in millimetres (the body ends at 742 pt). */
const BODY_BOTTOM_MM = (742 / 72) * 25.4;

const large: DocumentLayoutV1 = { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, baseFont: 'lora', sizes: { text: 11, payment: 10, totals: 11 } }, table: { columns: ['description', 'amount'] } };

describe('the closing text', () => {
  it.each([
    ['the standard layout', MARIE_STANDARD_LAYOUT],
    ['the page with the older table', LEGACY_PAGE_LAYOUT],
    ['the page without a layout', undefined],
    ['an own layout', large],
  ])('stands below the total and above the payment details with %s, and once', async (_name, layout) => {
    const { pages } = await draw({ ...invoice, closingText: 'Danke für den Auftrag.\nBis bald!' }, layout);
    expect(pages).toHaveLength(1);
    const page = pages[0] as string;
    expect(page.split('Danke für den Auftrag.')).toHaveLength(2);
    const order = ['Vielen Dank für Ihren Auftrag', 'Gesamtbetrag', 'Danke für den Auftrag. Bis bald!', invoice.paymentTerms as string, 'Gerichtsstand Salzburg.'].map((part) => page.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('is printed on an estimate, a final invoice and a draft too', async () => {
    const closingText = 'Dieses Angebot ist unverbindlich.';
    for (const printable of [{ ...invoice, kind: 'estimate' as const, title: 'Angebot' }, finalPrintable(finalTwoAdvances), toPrintable(domesticStandard, { isDraft: true })]) {
      expect((await draw({ ...printable, closingText })).pages.join(' ')).toContain(closingText);
    }
  });

  it.each([['the standard layout', MARIE_STANDARD_LAYOUT], ['an own layout with a large text', large]])('goes on over the following pages without losing a word: %s', async (_name, layout) => {
    const list = words(1400);
    const { pages, report } = await draw({ ...invoice, closingText: list.join(' ') }, layout);
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(found(pages)).toEqual(list);
    // it starts right below the totals, and the payment details follow the last word on the last page
    expect(pages[0]).toContain('Wort1 ');
    expect((pages.at(-1) as string).indexOf(IBAN.slice(0, 4), (pages.at(-1) as string).indexOf('Wort1400'))).toBeGreaterThan(0);
    for (const frame of report.frames.filter((entry) => entry.element === 'text' || entry.element === 'payment')) expect(frame.yMm + frame.heightMm).toBeLessThanOrEqual(BODY_BOTTOM_MM + 0.1);
  });

  it('keeps a short text together and never runs into the footer, wherever the table ends', async () => {
    const closing = ['Wort1', 'Wort2', 'Wort3', 'Wort4', 'Wort5', 'Wort6'];
    for (let count = 8; count <= 34; count += 1) {
      const { pages, report } = await draw({ ...toPrintable(longInvoice(count)), closingText: closing.join('\n') });
      expect(pages.filter((page) => /Wort\d/u.test(page))).toHaveLength(1);
      expect(found(pages)).toEqual(closing);
      for (const frame of report.frames.filter((entry) => entry.element === 'text' || entry.element === 'payment')) expect(frame.yMm + frame.heightMm).toBeLessThanOrEqual(BODY_BOTTOM_MM + 0.1);
    }
  });

  it('draws two thousand line breaks', async () => {
    expect((await draw({ ...invoice, closingText: `Wort1${'\n'.repeat(1990)}Wort2` })).pages.join(' ')).toMatch(/Wort1.*Wort2/u);
  });

  // 2000 characters is the most the commands take; pdfkit is slow with a word that has no place to break (about 2 s here), so the test has a limit of its own.
  it('cuts one word that is longer than the rest of the page, and loses nothing', { timeout: 20_000 }, async () => {
    const { pages } = await draw({ ...invoice, closingText: 'Q'.repeat(2000) });
    expect(pages).toHaveLength(2);
    expect(pages.join('').match(/Q/gu)).toHaveLength(2000);
  });

  it('changes nothing when it is empty', async () => {
    const bytes = async (printable: PrintableInvoice) => Buffer.from(await renderInvoicePdf(printable, { ...options, layout: MARIE_STANDARD_LAYOUT }));
    expect((await bytes({ ...invoice, closingText: ' \n ' })).equals(await bytes(invoice))).toBe(true);
  });

  it('is written as a note of the XML with its line breaks', () => {
    expect(writeCii({ ...domesticStandard, notes: ['Danke & bis bald!\nZweite Zeile'] })).toContain('<ram:IncludedNote><ram:Content>Danke &amp; bis bald!\nZweite Zeile</ram:Content></ram:IncludedNote>');
  });
});

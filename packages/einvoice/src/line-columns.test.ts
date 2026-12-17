/** The line table since 2026-12-16 (ADR-0050 "Three columns for the numbers"): quantity with its unit, unit price, total price. */
import { describe, expect, it } from 'vitest';
import { domesticStandard, discountedWithPeriod } from '../samples/invoices.js';
import { toPrintable } from '../samples/printable.js';
import { LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, checkLayout, renderInvoicePdf, withCurrentColumns, type DocumentLayoutV1, type PrintableInvoice } from './index.js';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const read = async (printable: PrintableInvoice, layout: DocumentLayoutV1): Promise<string> => {
  const bytes = await renderInvoicePdf(printable, { createdAt: new Date('2026-12-16T12:00:00Z'), producer: 'MARIE test', layout });
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const parts: string[] = [];
  for (let page = 1; page <= pdf.numPages; page += 1) parts.push((await (await pdf.getPage(page)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join(' '));
  return parts.join(' ').replace(/\s+/gu, ' ');
};
const oneRate = toPrintable(domesticStandard);
const twoRates = toPrintable(discountedWithPeriod);
const unitOf = (printable: PrintableInvoice): string => printable.lines[0]!.unitLabel;

describe('the line table', () => {
  it('prints the unit behind the quantity under "Menge", a total price, and neither a unit nor a tax column', async () => {
    const text = await read({ ...oneRate, lines: [{ ...oneRate.lines[0]!, quantityMilli: 6_500, unitLabel: 'Std.' }] }, MARIE_STANDARD_LAYOUT);
    expect(text).toContain('Menge Einzelpreis Gesamtpreis');
    expect(text).toContain('6,5 Std.');
    expect(text).not.toContain('Einheit');
    expect(text).not.toMatch(/USt 20/u);
  });

  it('names the rate below each line only when the document has several', async () => {
    const rates = [...new Set(twoRates.lines.map((line) => line.rateBp))];
    expect(rates.length).toBeGreaterThan(1);
    const text = await read(twoRates, MARIE_STANDARD_LAYOUT);
    for (const rate of rates) expect(text).toContain(`USt ${rate / 100}`);
    expect((await read(oneRate, MARIE_STANDARD_LAYOUT))).not.toMatch(/USt \d/u);
  });

  it('makes the row higher when a long quantity wraps', async () => {
    const table = async (unitLabel: string): Promise<number> => {
      const report = { frames: [] as Array<{ element: string; heightMm: number }>, pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
      await renderInvoicePdf({ ...oneRate, lines: [{ ...oneRate.lines[0]!, description: 'Kurz', quantityMilli: 1_234_567_890, unitLabel }] }, { createdAt: new Date(0), producer: 'MARIE test', layout: MARIE_STANDARD_LAYOUT, report: report as never });
      return report.frames.find((frame) => frame.element === 'table')!.heightMm;
    };
    expect(await table('Monat(e)')).toBeGreaterThan(await table(''));
  });

  it('still draws the columns an issued document froze', async () => {
    const text = await read(oneRate, LEGACY_PAGE_LAYOUT);
    for (const wanted of ['Einheit', 'USt', 'Betrag', unitOf(oneRate)]) expect(text).toContain(wanted);
    expect(text).not.toContain('Gesamtpreis');
  });
});

describe('withCurrentColumns', () => {
  it('turns the old columns of the base and of a deviation into the present ones, in their order, and gives a valid layout', () => {
    const old = { ...MARIE_STANDARD_LAYOUT, table: { columns: ['quantity', 'unit', 'description', 'amount', 'vatRate', 'unitPrice'] }, deviations: { estimate: { table: { columns: ['position', 'description', 'quantity', 'unitPrice', 'vatRate', 'amount'] } } } } as DocumentLayoutV1;
    const current = withCurrentColumns(old);
    expect(current.table.columns).toEqual(['quantityUnit', 'description', 'amount', 'unitPrice']);
    expect(current.deviations?.estimate?.table?.columns).toEqual(['position', 'description', 'quantityUnit', 'unitPrice', 'amount']);
    expect(checkLayout(current, { requiredSellerStatements: [], hasLogo: false })).toEqual([]);
    expect(checkLayout(old, { requiredSellerStatements: [], hasLogo: false }).map((problem) => problem.code)).toContain('unknown_value');
    expect(withCurrentColumns(LEGACY_PAGE_LAYOUT)).toEqual(MARIE_STANDARD_LAYOUT);
  });

  it('leaves a present layout and data of any shape as they are', () => {
    expect(withCurrentColumns(MARIE_STANDARD_LAYOUT)).toEqual(MARIE_STANDARD_LAYOUT);
    for (const value of [{}, { table: 3 }, { table: { columns: 'x' } }, { deviations: [1] }, { deviations: { estimate: 4 } }]) expect(withCurrentColumns(value)).toEqual(value);
  });
});

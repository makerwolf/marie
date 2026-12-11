import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { printLabelsDe, printLabelsEn } from '../samples/printable.js';
import { LAYOUT_SAMPLE_IDS, MARIE_STANDARD_LAYOUT, layoutSampleInvoice, renderInvoicePdf, type DocumentLayoutV1, type LayoutSampleId } from './index.js';

const seller = {
  name: 'Beispiel Atelier e.U.',
  addressLines: ['Atelierweg 3', '1020 Wien'],
  vatId: 'ATU12345678',
  email: 'office@example.invalid',
  bank: { iban: 'AT611904300234573201', bic: 'BKAUATWW' },
};
const other: DocumentLayoutV1 = {
  ...MARIE_STANDARD_LAYOUT,
  type: { baseFont: 'lora', headingFont: 'source-sans-3', baseSizePt: 10, accentColor: '#224488' },
  addressField: { form: 'B', window: 'right', returnAddressLine: true, foldMarks: false },
  letterhead: { logo: { place: 'right', widthMm: 50, heightMm: 15 }, contact: { visible: true, place: 'left' } },
  table: { columns: ['description', 'quantity', 'unitPrice', 'vatRate', 'amount'] },
};
const make = (sample: LayoutSampleId, language: 'de-AT' | 'en' = 'de-AT') =>
  layoutSampleInvoice({ sample, language, seller, labels: language === 'en' ? printLabelsEn : printLabelsDe, rateBp: 2000, today: '2026-12-11', footerText: 'Fiktives Beispiel' });
const render = (sample: LayoutSampleId, layout: DocumentLayoutV1, language: 'de-AT' | 'en' = 'de-AT') =>
  renderInvoicePdf(make(sample, language), { createdAt: new Date('2026-12-11T12:00:00Z'), producer: 'MARIE sample test', layout });
async function pageCount(bytes: Uint8Array): Promise<number> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: false, disableFontFace: true });
  const pdf = await task.promise;
  const pages = pdf.numPages;
  await task.destroy();
  return pages;
}

describe('layout samples', () => {
  it.each(LAYOUT_SAMPLE_IDS)('draws %s with the standard layout and with another one, in both languages', async (sample) => {
    for (const language of ['de-AT', 'en'] as const) {
      for (const layout of [MARIE_STANDARD_LAYOUT, other]) {
        const bytes = await render(sample, layout, language);
        expect(Buffer.from(bytes.slice(0, 4)).toString()).toBe('%PDF');
      }
    }
  });

  it('has three pages in several_pages and one in short', async () => {
    expect(await pageCount(await render('several_pages', MARIE_STANDARD_LAYOUT))).toBeGreaterThanOrEqual(3);
    expect(await pageCount(await render('short', MARIE_STANDARD_LAYOUT))).toBe(1);
  });

  it('gives the same bytes for the same input', async () => {
    expect(Buffer.from(await render('discount_advance', other)).equals(Buffer.from(await render('discount_advance', other)))).toBe(true);
  });

  it('carries what each sample is for', () => {
    expect(make('estimate').kind).toBe('estimate');
    expect(make('payment_code')).toMatchObject({ scanToPay: true, isDraft: false, currency: 'EUR' });
    expect(make('discount_advance').documentDiscount?.discountNet).toBeGreaterThan(0);
    const advance = make('discount_advance').advanceFinal;
    expect(advance?.deductions).toHaveLength(1);
    expect(make('discount_advance').grossTotal - (advance?.deductedGross ?? 0)).toBe(advance?.amountDue);
    expect(make('long_recipient').buyer.name).toContain('Łukasz');
    expect(make('short').lines).toHaveLength(2);
  });
});

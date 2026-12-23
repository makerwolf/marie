/** The invoice renderer drawing from a layout (ADR-0050 slice 1): fonts, glyphs, places, table columns, footer and switches. */
import { crc32, deflateSync } from 'node:zlib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import PDFDocument from 'pdfkit';
import { describe, expect, it, vi } from 'vitest';
import { finalPrintable, finalTwoAdvances } from '../samples/advance-final.js';
import { domesticStandard } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { LAYOUT_FONT_IDS, LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, layoutSampleInvoice, renderInvoicePdf, type DocumentLayoutV1, type LayoutFrameReport, type PrintableInvoice } from './index.js';

const createdAt = new Date('2026-11-25T12:00:00Z');
const options = { createdAt, producer: 'MARIE layout test' };
const MM = 72 / 25.4;

interface Item {
  readonly str: string;
  /** From the left edge of the page, in points. */
  readonly x: number;
  /** From the top edge of the page, in points. */
  readonly y: number;
  readonly page: number;
}

/** Every text item of the PDF with its position (the baseline, from the top-left corner). */
async function readItems(bytes: Uint8Array): Promise<{ items: Item[]; pages: number }> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: false, disableFontFace: true });
  const pdf = await task.promise;
  const items: Item[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const height = page.view[3] ?? 841.89;
    const content = await page.getTextContent();
    for (const item of content.items) {
      if ('str' in item && item.str.trim() !== '') items.push({ str: item.str, x: item.transform[4] ?? 0, y: height - (item.transform[5] ?? 0), page: number });
    }
  }
  const pages = pdf.numPages;
  await task.destroy();
  return { items, pages };
}
const flat = (items: readonly Item[]): string => items.map((item) => item.str).join('').replace(/\s+/g, '');
const find = (items: readonly Item[], needle: string, region: 'any' | 'footer' = 'any'): Item => {
  const found = items.find((item) => item.str.includes(needle) && (region === 'any' || item.y > 700));
  if (found === undefined) throw new Error(`no text "${needle}" in the PDF`);
  return found;
};

const withLayout = (change: (layout: DocumentLayoutV1) => Partial<DocumentLayoutV1>): DocumentLayoutV1 => ({ ...MARIE_STANDARD_LAYOUT, ...change(MARIE_STANDARD_LAYOUT) });
const render = (printable: PrintableInvoice, layout: DocumentLayoutV1 | undefined, extra: object = {}): Promise<Uint8Array> => renderInvoicePdf(printable, { ...options, ...(layout !== undefined && { layout }), ...extra });
const invoice = toPrintable(domesticStandard);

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

describe('fonts and glyphs', () => {
  for (const font of LAYOUT_FONT_IDS) {
    it(`draws a page in ${font}, with a heading font of another family`, async () => {
      const layout = withLayout((base) => ({ type: { ...base.type, baseFont: font, headingFont: font === 'lora' ? 'inter' : 'lora' } }));
      const { items, pages } = await readItems(await render(invoice, layout));
      expect(pages).toBe(1);
      expect(flat(items)).toContain(flat([{ str: invoice.buyer.name, x: 0, y: 0, page: 1 }]));
      expect(flat(items)).toContain('Gesamtbetrag');
    });
  }

  it('reads names outside the basic Latin range back as text', async () => {
    const printable: PrintableInvoice = { ...invoice, buyer: { ...invoice.buyer, name: 'Łukasz Kovač', addressLines: ['Őri utca 5', 'Yılmaz Çiftliği'] } };
    for (const baseFont of LAYOUT_FONT_IDS) {
      const { items } = await readItems(await render(printable, withLayout((base) => ({ type: { ...base.type, baseFont } }))));
      const text = flat(items);
      for (const wanted of ['ŁukaszKovač', 'Őriutca5', 'YılmazÇiftliği']) expect(text, `${baseFont}: ${wanted}`).toContain(wanted);
    }
  });
});

describe('the standard layout of the legacy page given explicitly', () => {
  it('draws the same pages and the same text as the legacy rendering (other font files, other bytes)', async () => {
    const cases: PrintableInvoice[] = [invoice, toPrintable(longInvoice(64)), finalPrintable(finalTwoAdvances), toPrintable(domesticStandard, { locale: 'en', isDraft: true })];
    for (const printable of cases) {
      const legacy = await readItems(await render(printable, undefined));
      const standard = await readItems(await render(printable, LEGACY_PAGE_LAYOUT));
      expect(standard.pages).toBe(legacy.pages);
      expect(flat(standard.items)).toBe(flat(legacy.items));
    }
  });
});

describe('the line table', () => {
  it('leaves out the position column and gives its room to the description', async () => {
    const layout = withLayout(() => ({ table: { columns: ['description', 'quantityUnit', 'unitPrice', 'amount'] } }));
    const full = await readItems(await render(invoice, MARIE_STANDARD_LAYOUT));
    const slim = await readItems(await render(invoice, layout));
    const text = flat(slim.items);
    expect(text).not.toContain('Pos.');
    for (const wanted of ['Bezeichnung', 'Menge', 'Einzelpreis', 'Gesamtpreis']) expect(text).toContain(wanted);
    expect(find(slim.items, 'Bezeichnung').x).toBeCloseTo(20 * MM, 0);
    // the fixed columns keep their x
    expect(find(slim.items, 'Einzelpreis').x).toBeCloseTo(find(full.items, 'Einzelpreis').x, 0);
  });

  it('draws the columns in the order of the layout (the columns of a frozen layout)', async () => {
    const layout = withLayout(() => ({ table: { columns: ['position', 'description', 'amount', 'vatRate', 'unitPrice', 'unit', 'quantity'] } }));
    const { items } = await readItems(await render(invoice, layout));
    const x = (needle: string): number => find(items, needle).x;
    expect(x('Bezeichnung')).toBeLessThan(x('Betrag'));
    expect(x('Betrag')).toBeLessThan(x('USt'));
    expect(x('USt')).toBeLessThan(x('Einzelpreis'));
    // pdfjs joins the two neighbours "Einzelpreis" and "Einheit" into one item
    expect(x('Einzelpreis')).toBeLessThan(x('Menge'));
    expect(find(items, 'Einzelpreis Einheit').str).toContain('Einheit');
  });
});

describe('the address field', () => {
  it('stands 18 mm higher in form A, and the information block does not move with the margin', async () => {
    const b = await readItems(await render(invoice, MARIE_STANDARD_LAYOUT));
    const a = await readItems(await render(invoice, withLayout((base) => ({ addressField: { ...base.addressField, form: 'A' } }))));
    const name = invoice.buyer.name;
    expect(find(b.items, name).y - find(a.items, name).y).toBeCloseTo(18 * MM, 0);
    expect(find(b.items, 'Rechnungsnummer').y - find(a.items, 'Rechnungsnummer').y).toBeCloseTo(18 * MM, 0);
    // the title is not above 80.5 mm, so a short information block lets it rise
    expect(find(a.items, `${invoice.title} ${invoice.number}`).y).toBeLessThan(find(b.items, `${invoice.title} ${invoice.number}`).y);
    expect(find(a.items, `${invoice.title} ${invoice.number}`).y).toBeGreaterThan(80.5 * MM);
  });

  it('puts the recipient at 120 mm with the window on the right, and the information block at the left margin', async () => {
    const layout = withLayout((base) => ({ addressField: { ...base.addressField, window: 'right' }, page: { marginMm: 25 } }));
    const { items } = await readItems(await render(invoice, layout));
    expect(find(items, invoice.buyer.name).x).toBeCloseTo(120 * MM, 0);
    expect(find(items, 'Rechnungsnummer').x).toBeCloseTo(25 * MM, 0);
    // the default: the window at 20 mm whatever the margin
    const left = await readItems(await render(invoice, withLayout(() => ({ page: { marginMm: 25 } }))));
    expect(find(left.items, invoice.buyer.name).x).toBeCloseTo(20 * MM, 0);
    expect(find(left.items, 'Rechnungsnummer').x).toBeCloseTo(125 * MM, 0);
  });

  it('leaves out the return address line when the layout says so', async () => {
    const layout = withLayout((base) => ({ addressField: { ...base.addressField, returnAddressLine: false } }));
    const { items } = await readItems(await render(invoice, layout));
    const returnLine = (list: readonly Item[]): boolean => list.some((item) => item.str.includes(' · ') && item.y < 140);
    expect(returnLine(items)).toBe(false);
    expect(returnLine((await readItems(await render(invoice, MARIE_STANDARD_LAYOUT))).items)).toBe(true);
  });
});

describe('the letterhead', () => {
  it('puts the name on the chosen side when there is no logo, and the contact block on its own', async () => {
    const layout = withLayout(() => ({ letterhead: { logo: { place: 'right', widthMm: 60, heightMm: 20 }, contact: { visible: true, place: 'left' } } }));
    const { items } = await readItems(await render(invoice, layout));
    const name = items.filter((item) => item.str.includes(invoice.seller.name)).sort((p, q) => p.y - q.y)[0]!;
    expect(name.y).toBeLessThan(60);
    expect(name.x).toBeGreaterThan(300);
    expect(find(items, invoice.seller.addressLines[0]!).x).toBeCloseTo(20 * MM, 0);
    const hidden = await readItems(await render(invoice, withLayout(() => ({ letterhead: { logo: MARIE_STANDARD_LAYOUT.letterhead.logo, contact: { visible: false, place: 'right' } } }))));
    expect(hidden.items.some((item) => item.str.includes('Tel.') && item.y < 80)).toBe(false);
  });

  it('draws a small logo at the top right of the pages after the first', async () => {
    const logo = { bytes: tinyPng(120, 40), mimeType: 'image/png' };
    const on = withLayout(() => ({ followingPages: { logo: true } }));
    const longPrintable = toPrintable(longInvoice(64));
    const image = vi.spyOn(PDFDocument.prototype, 'image');
    try {
      const withIt = await readItems(await render(longPrintable, on, { logo }));
      const drawn = image.mock.calls.map((call) => call.slice(1) as unknown as [number, number, { fit: [number, number] }]);
      expect(withIt.pages).toBeGreaterThanOrEqual(3);
      // the logo of the letterhead, then the small one on every following page: 30 by 10 mm, at the right margin
      expect(drawn.length).toBe(withIt.pages);
      for (const [x, , box] of drawn.slice(1)) {
        expect(box.fit[0]).toBeCloseTo(30 * MM);
        expect(box.fit[1]).toBeCloseTo(10 * MM);
        expect(x).toBeCloseTo(595.28 - 20 * MM - 30 * MM);
      }
      image.mockClear();
      await render(longPrintable, MARIE_STANDARD_LAYOUT, { logo });
      expect(image.mock.calls.length).toBe(1);
    } finally {
      image.mockRestore();
    }
  });
});

describe('type size', () => {
  it('base size 11 needs at least as many pages as base size 8 for sixty lines, and in fact more', async () => {
    const printable = toPrintable(longInvoice(60));
    const small = await readItems(await render(printable, withLayout((base) => ({ type: { ...base.type, baseSizePt: 8 } }))));
    const large = await readItems(await render(printable, withLayout((base) => ({ type: { ...base.type, baseSizePt: 11 } }))));
    expect(large.pages).toBeGreaterThanOrEqual(small.pages);
    expect(large.pages).toBeGreaterThan(small.pages);
  });
});

describe('the footer', () => {
  const footerLayout = (columns: DocumentLayoutV1['footer']['columns'], more: Partial<DocumentLayoutV1['footer']> = {}): DocumentLayoutV1 =>
    withLayout((base) => ({ footer: { ...base.footer, columns, ...more } }));

  it('prints four columns of fields and free text; a field the business does not have is skipped', async () => {
    const layout = footerLayout([
      [{ field: 'name' }, { field: 'address' }],
      [{ field: 'phone' }, { field: 'email' }, { field: 'web' }],
      [{ text: 'Kanzlei im Hof, 2. Stock' }, { field: 'accountHolder' }, { field: 'iban' }],
      [{ field: 'companyRegister' }, { field: 'vatId' }, { field: 'footerText' }],
    ]);
    const { items } = await readItems(await render(invoice, layout));
    const text = flat(items);
    expect(text).toContain('KanzleiimHof,2.Stock');
    expect(text).toContain(flat([{ str: `IBAN ${invoice.seller.bank!.iban}`, x: 0, y: 0, page: 1 }]));
    expect(text).not.toContain('Firmenbuchnr.');
    // the footer text stands in the fourth column, not below the columns
    const footerText = find(items, 'Gerichtsstand');
    expect(footerText.x).toBeGreaterThan(400);
    expect(footerText.y).toBeLessThan(find(items, 'Seite 1/1').y);
  });

  it('draws a centred and a right-aligned column further right than a left one; without a value nothing changes', async () => {
    const columns: DocumentLayoutV1['footer']['columns'] = [[{ text: 'Eins' }], [{ text: 'Zwei' }], [{ text: 'Drei' }]];
    const plain = await render(invoice, footerLayout(columns));
    const before = (await readItems(plain)).items;
    const after = (await readItems(await render(invoice, footerLayout(columns, { columnAlign: ['left', 'center', 'right'] })))).items;
    expect(find(after, 'Eins').x).toBeCloseTo(find(before, 'Eins').x, 1);
    expect(find(after, 'Zwei').x).toBeGreaterThan(find(before, 'Zwei').x + 50);
    expect(find(after, 'Drei').x).toBeGreaterThan(find(before, 'Drei').x + 100);
    expect(find(after, 'Drei').y).toBeCloseTo(find(before, 'Drei').y, 2);
    expect(Buffer.from(await render(invoice, footerLayout(columns, { columnAlign: [null, null, null] }))).equals(Buffer.from(plain))).toBe(true);
  });

  it('applies the chosen alignment in a free frame instead of the anchor side', async () => {
    const columns: DocumentLayoutV1['footer']['columns'] = [[{ field: 'name' }], [{ text: 'Frei' }]];
    const columnFrames = [null, { anchor: 'right' as const, xMm: 20, yMm: 260, widthMm: 60, maxHeightMm: 20 }];
    const anchored = find((await readItems(await render(invoice, footerLayout(columns, { columnFrames })))).items, 'Frei');
    const left = find((await readItems(await render(invoice, footerLayout(columns, { columnFrames, columnAlign: [null, 'left'] })))).items, 'Frei');
    expect(left.x).toBeCloseTo((210 - 20 - 60) * MM, 0);
    expect(anchored.x).toBeGreaterThan(left.x + 100);
  });

  it('puts the page number below a long right-aligned last column, and nowhere else', async () => {
    const long = Array.from({ length: 5 }, (_, at) => ({ text: `Zeile ${at + 1}` }));
    const columns: DocumentLayoutV1['footer']['columns'] = [[{ field: 'name' }, { field: 'address' }], [{ field: 'vatId' }], long];
    const left = (await readItems(await render(invoice, footerLayout(columns)))).items;
    const right = (await readItems(await render(invoice, footerLayout(columns, { columnAlign: [null, null, 'right'] })))).items;
    expect(find(right, 'Seite 1/1').y).toBeGreaterThan(find(right, 'Zeile 5').y + 5);
    expect(find(right, 'Seite 1/1').y).toBeGreaterThan(find(left, 'Seite 1/1').y);
    expect(find(right, 'Zeile 1').y).toBeCloseTo(find(left, 'Zeile 1').y, 2);
  });

  it('prints the footer text below the columns when no column holds it, as before', async () => {
    const { items } = await readItems(await render(invoice, MARIE_STANDARD_LAYOUT));
    expect(find(items, 'Gerichtsstand').x).toBeCloseTo(20 * MM, 0);
    expect(find(items, 'Gerichtsstand').y).toBeCloseTo(find(items, 'Seite 1/1').y, 0);
  });

  it('moves the footer up when a column needs more than today\'s room, and keeps it at 770 pt otherwise', async () => {
    const longText = 'Ein langer freier Text der Fußzeile, der in der schmalen Spalte mehrere Zeilen braucht. ';
    const crowded = footerLayout([[{ field: 'name' }, { field: 'address' }, ...Array.from({ length: 6 }, () => ({ text: longText }))], [{ field: 'phone' }], [{ field: 'iban' }], [{ field: 'bic' }]]);
    const standard = await readItems(await render(invoice, MARIE_STANDARD_LAYOUT));
    const tall = await readItems(await render(invoice, crowded));
    // the first footer line of the standard page is at 770 pt; the tall one starts higher
    const standardTop = find(standard.items, 'Tel.', 'footer').y;
    expect(standardTop).toBeGreaterThan(770);
    const tallFirst = tall.items.filter((item) => item.x < 100 && item.y > 600 && item.y < 800 && item.str.includes('Ein langer')).sort((p, q) => p.y - q.y)[0]!;
    expect(tallFirst.y).toBeLessThan(770);
    // the page number row does not move
    expect(find(tall.items, 'Seite 1/1').y).toBeCloseTo(find(standard.items, 'Seite 1/1').y, 0);
    // and the standard content is not shifted by the check: the first footer line sits at the same place with the layout as without
    const legacy = await readItems(await render(invoice, undefined));
    expect(find(standard.items, 'Tel.', 'footer').y).toBeCloseTo(find(legacy.items, 'Tel.', 'footer').y, 0);
  });

  it('holds a footer of many long items back so that the page count stays bounded and reports the cut column as overflowing', async () => {
    const heavy = Array.from({ length: 8 }, () => ({ text: `${'Sehr langer Text der Fußzeile. '.repeat(7).slice(0, 200)}\nZweite Zeile\nDritte Zeile` }));
    const layout = footerLayout([heavy, [{ field: 'phone' }], [{ field: 'iban' }], [{ field: 'bic' }]]);
    const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
    const bytes = await renderInvoicePdf(invoice, { ...options, layout, report });
    const { pages, items } = await readItems(bytes);
    // the sample invoice has a handful of lines: without the clamp every line broke the page
    expect(pages).toBeLessThanOrEqual(4);
    expect(report.frames.some((frame) => frame.element === 'footerColumn' && frame.index === 0 && frame.overflow === true)).toBe(true);
    // nothing of the footer is drawn above 120 pt below the continuation top, and nothing runs off the bottom of the page
    expect(Math.min(...items.filter((item) => item.str.includes('Sehr langer')).map((item) => item.y))).toBeGreaterThan(60 + 120);
    expect(Math.max(...items.map((item) => item.y))).toBeLessThan(842);
  });

  it('prints the footer on the first page only and leaves out the page numbers when asked', async () => {
    const printable = toPrintable(longInvoice(64));
    const layout = footerLayout(MARIE_STANDARD_LAYOUT.footer.columns, { onEveryPage: false, pageNumbers: false });
    const { items, pages } = await readItems(await render(printable, layout));
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(items.some((item) => /Seite \d+\/\d+/.test(item.str))).toBe(false);
    const footerLines = items.filter((item) => item.y > 700 && (item.str.includes('Gerichtsstand') || item.str.includes('Tel.')));
    expect(footerLines.length).toBeGreaterThan(0);
    expect(footerLines.every((item) => item.page === 1)).toBe(true);
    const every = await readItems(await render(printable, footerLayout(MARIE_STANDARD_LAYOUT.footer.columns)));
    expect(every.items.filter((item) => item.y > 700 && item.str.includes('Tel.')).length).toBe(every.pages);
    expect(every.items.some((item) => /Seite \d+\/\d+/.test(item.str))).toBe(true);
  });
});

describe('the payment code place and the accent colour', () => {
  it('puts the code box at the left margin when the layout asks for it', async () => {
    const printable: PrintableInvoice = { ...invoice, scanToPay: true };
    const frame = vi.spyOn(PDFDocument.prototype, 'roundedRect');
    try {
      await render(printable, withLayout(() => ({ payment: { scanToPayPlace: 'left' } })));
      await render(printable, MARIE_STANDARD_LAYOUT);
      const [leftBox, rightBox] = frame.mock.calls.map((call) => call as unknown as [number, number, number]);
      expect(leftBox![0]).toBeCloseTo(20 * MM);
      expect(rightBox![0] + rightBox![2]).toBeCloseTo(595.28 - 20 * MM);
    } finally {
      frame.mockRestore();
    }
  });

  it('draws the title, the rules and the amount due in the accent colour, and the frame of the code in ink', async () => {
    const accent = '#0b3d91';
    const colors = vi.spyOn(PDFDocument.prototype, 'strokeColor');
    const fills = vi.spyOn(PDFDocument.prototype, 'fillColor');
    try {
      await render(finalPrintable(finalTwoAdvances), withLayout((base) => ({ type: { ...base.type, accentColor: accent } })));
      // the strong rules: under the table header, above the total, under the deductions header, above the amount due
      expect(colors.mock.calls.filter((call) => call[0] === accent).length).toBe(4);
      expect(fills.mock.calls.some((call) => call[0] === accent)).toBe(true);
      colors.mockClear();
      await render(finalPrintable(finalTwoAdvances), MARIE_STANDARD_LAYOUT);
      expect(colors.mock.calls.some((call) => call[0] === accent)).toBe(false);
    } finally {
      colors.mockRestore();
      fills.mockRestore();
    }
  });
});

describe('layout frames (ADR-0050 slice 3)', () => {
  const sampleOf = (sample: 'short' | 'several_pages'): PrintableInvoice =>
    layoutSampleInvoice({
      sample,
      language: 'de-AT',
      seller: toPrintable(domesticStandard).seller,
      footerText: undefined,
      labels: toPrintable(domesticStandard).labels,
      rateBp: 2000,
      today: '2026-12-11',
    });
  const collect = async (printable: PrintableInvoice, layout: DocumentLayoutV1 | undefined, extra: object = {}): Promise<{ report: LayoutFrameReport; bytes: Uint8Array }> => {
    const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
    const bytes = await render(printable, layout, { report, ...extra });
    return { report, bytes };
  };

  it('reports plausible frames for the standard layout, all inside the page', async () => {
    const { report } = await collect(sampleOf('short'), MARIE_STANDARD_LAYOUT);
    expect(report.pageCount).toBe(1);
    expect(report.pageWidthMm).toBeCloseTo(210, 0);
    expect(report.pageHeightMm).toBeCloseTo(297, 0);
    for (const f of report.frames) {
      expect(f.page).toBe(1);
      expect(f.xMm).toBeGreaterThanOrEqual(0);
      expect(f.yMm).toBeGreaterThanOrEqual(0);
      expect(f.xMm + f.widthMm).toBeLessThanOrEqual(report.pageWidthMm + 0.01);
      expect(f.yMm + f.heightMm).toBeLessThanOrEqual(report.pageHeightMm + 0.01);
    }
    const one = (element: string) => report.frames.find((f) => f.element === element)!;
    expect(one('logo')).toMatchObject({ kind: 'name' });
    expect(one('logo').xMm).toBeCloseTo(20, 0);
    expect(one('table').yMm).toBeGreaterThan(one('addressField').yMm + one('addressField').heightMm);
    expect(one('footer').yMm).toBeGreaterThan(250);
    expect(report.frames.filter((f) => f.element === 'footerColumn').map((f) => f.index)).toEqual([0, 1, 2]);
    expect(report.frames.some((f) => f.element === 'paymentCode')).toBe(false);
  });

  it('moves the logo frame with the place, and reports the logo image box', async () => {
    const logo = { bytes: tinyPng(40, 20), mimeType: 'image/png' };
    const left = (await collect(sampleOf('short'), MARIE_STANDARD_LAYOUT, { logo })).report.frames.find((f) => f.element === 'logo')!;
    expect(left).toMatchObject({ kind: 'logo' });
    expect(left.xMm).toBeCloseTo(20, 0);
    const placed = withLayout((l) => ({ letterhead: { ...l.letterhead, logo: { ...l.letterhead.logo, place: 'right' } } }));
    const right = (await collect(sampleOf('short'), placed, { logo })).report.frames.find((f) => f.element === 'logo')!;
    expect(right.xMm).toBeGreaterThan(105);
    expect(right.xMm + right.widthMm).toBeCloseTo(190, 0);
  });

  it('reports table and footer frames on every page of a long document', async () => {
    const { report } = await collect(sampleOf('several_pages'), MARIE_STANDARD_LAYOUT);
    expect(report.pageCount).toBeGreaterThanOrEqual(3);
    for (const element of ['table', 'footer']) {
      const pages = report.frames.filter((f) => f.element === element).map((f) => f.page);
      expect(pages.slice(0, 3)).toEqual([1, 2, 3]);
    }
  });

  it('draws the same bytes with and without collecting', async () => {
    for (const sample of ['short', 'several_pages'] as const) {
      const withReport = (await collect(sampleOf(sample), MARIE_STANDARD_LAYOUT)).bytes;
      const without = await render(sampleOf(sample), MARIE_STANDARD_LAYOUT);
      expect(Buffer.from(withReport).equals(Buffer.from(without))).toBe(true);
    }
  });
});

describe('guides (ADR-0050, guides)', () => {
  it('are never printed: the bytes are the same with and without them', async () => {
    const guided = withLayout(() => ({ guides: [{ axis: 'vertical', atMm: 105 }, { axis: 'horizontal', atMm: 148.5 }] }));
    for (const printable of [invoice, toPrintable(longInvoice())]) {
      const withGuides = await render(printable, guided);
      const without = await render(printable, MARIE_STANDARD_LAYOUT);
      expect(Buffer.from(withGuides).equals(Buffer.from(without))).toBe(true);
    }
  });
});

/** The formatted description of a line in the PDF (ADR-0054 section 6). */
import type { RichText } from '@marie/richtext';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { toPrintable } from '../samples/printable.js';
import { LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, renderInvoicePdf, withCurrentColumns, type DocumentLayoutV1, type LayoutFrameReport, type PrintableInvoice, type PrintableLine } from './index.js';

const options = { createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'MARIE richline test' };
const base = toPrintable(domesticStandard);
const regularName: DocumentLayoutV1 = { ...MARIE_STANDARD_LAYOUT, type: { ...MARIE_STANDARD_LAYOUT.type, nameBold: false } };
const first = base.lines[0] as PrintableLine;
const withLines = (lines: readonly PrintableLine[]): PrintableInvoice => ({ ...base, lines });
const render = (printable: PrintableInvoice, layout?: DocumentLayoutV1, report?: LayoutFrameReport): Promise<Uint8Array> =>
  renderInvoicePdf(printable, { ...options, ...(layout !== undefined && { layout }), ...(report !== undefined && { report }) });

async function readPdf(bytes: Uint8Array): Promise<{ text: string; pages: number; fonts: string[] }> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: false, disableFontFace: true });
  const pdf = await task.promise;
  let text = '';
  const fonts = new Set<string>();
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const content = await (await pdf.getPage(number)).getTextContent();
    for (const item of content.items) if ('str' in item) text += item.str;
    for (const style of Object.values(content.styles)) fonts.add(style.fontFamily);
  }
  const pages = pdf.numPages;
  await task.destroy();
  return { text: text.replace(/\s+/g, ''), pages, fonts: [...fonts] };
}

const everything: RichText = {
  blocks: [
    { type: 'paragraph', runs: [{ text: 'Plain, ' }, { text: 'bolded', bold: true }, { text: ' ' }, { text: 'slanted', italic: true }, { text: ' ' }, { text: 'both', bold: true, italic: true }, { text: ' ' }, { text: 'underlined', underline: true }, { text: ' ' }, { text: 'tiny', size: 'small' }, { text: ' ' }, { text: 'huge', size: 'large' }, { text: ' ' }, { text: 'red', color: '#cc0000' }, { text: '.\nSecondline' }] },
    { type: 'bulletList', items: [{ runs: [{ text: 'bulletone ' }, { text: 'strong', bold: true }] }, { runs: [{ text: 'bullettwo' }] }] },
    { type: 'numberedList', items: [{ runs: [{ text: 'numberone' }] }, { runs: [{ text: 'numbertwo' }] }] },
  ],
};
const named = (name: string, richDescription: RichText | null, extra: Partial<PrintableLine> = {}): PrintableLine => ({ ...first, name, description: name, richDescription, ...extra });

describe('a line of the new model without a description', () => {
  it.each([
    ['without a layout', undefined],
    ['with a layout that prints the name regular', regularName],
  ])('is drawn byte for byte as a legacy line with the same text (%s)', async (_, layout) => {
    for (const extra of [{}, { discountText: '-10 %' }]) {
      const legacy = await render(withLines([{ ...first, ...extra }]), layout);
      const modern = await render(withLines([{ ...first, ...extra, name: first.description, richDescription: null }]), layout);
      expect(Buffer.from(modern).equals(Buffer.from(legacy))).toBe(true);
    }
    const empty = await render(withLines([{ ...first, name: first.description, richDescription: { blocks: [] } }]), layout);
    expect(Buffer.from(empty).equals(Buffer.from(await render(withLines([first]), layout)))).toBe(true);
  });

  it('is drawn in bold when the layout asks for it, and only then', async () => {
    const line = { ...first, name: first.description, richDescription: null };
    const plain = await render(withLines([line]), regularName);
    const bold = await render(withLines([line]), MARIE_STANDARD_LAYOUT);
    expect(Buffer.from(bold).equals(Buffer.from(plain))).toBe(false);
    // A legacy line is not touched by the setting.
    const legacy = await render(withLines([first]), MARIE_STANDARD_LAYOUT);
    expect(Buffer.from(legacy).equals(Buffer.from(await render(withLines([first]), regularName)))).toBe(true);
  });

  it('is bold in the standard layout and in a stored layout that says nothing, not on the page of an old document', () => {
    const { nameBold: _drop, ...type } = MARIE_STANDARD_LAYOUT.type;
    expect(MARIE_STANDARD_LAYOUT.type.nameBold).toBe(true);
    expect(LEGACY_PAGE_LAYOUT.type.nameBold).toBeUndefined();
    expect(withCurrentColumns({ ...MARIE_STANDARD_LAYOUT, type }).type).toEqual({ ...type, nameBold: true });
    expect(withCurrentColumns(regularName).type.nameBold).toBe(false);
  });
});

describe('a line with a formatted description', () => {
  it('draws every mark and both kinds of list, and the text is in the PDF', async () => {
    const report: LayoutFrameReport = { frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 };
    const bytes = await render(withLines([named('Workshop', everything, { discountText: '-10 %' })]), MARIE_STANDARD_LAYOUT, report);
    const { text, pages, fonts } = await readPdf(bytes);
    expect(pages).toBe(1);
    for (const word of ['Workshop', 'Plain,', 'bolded', 'slanted', 'both', 'underlined', 'tiny', 'huge', 'red', 'Secondline', 'bulletone', 'strong', 'bullettwo', 'numberone', 'numbertwo', '-10%', '1.', '2.', '•']) expect(text).toContain(word);
    // The order on the page: name, description, discount.
    expect(text.indexOf('Workshop')).toBeLessThan(text.indexOf('Plain,'));
    expect(text.indexOf('numbertwo')).toBeLessThan(text.indexOf('-10%'));
    // Four faces of the base font (regular, bold, italic, bold italic) are in the file.
    expect(new Set(fonts).size).toBeGreaterThanOrEqual(1);
    const names = Buffer.from(bytes).toString('latin1').match(/\/BaseFont \/[A-Z]{6}\+[A-Za-z0-9-]+/g) ?? [];
    expect(names.length).toBeGreaterThanOrEqual(4);
    expect(report.frames.some((frame) => frame.element === 'table')).toBe(true);
  });

  it('draws the same without a layout (the faces of the old look)', async () => {
    const { text } = await readPdf(await render(withLines([named('Workshop', everything)])));
    for (const word of ['Workshop', 'bolded', 'slanted', 'both', 'numbertwo']) expect(text).toContain(word);
  });

  it('is deterministic', async () => {
    const line = named('Workshop', everything);
    expect(Buffer.from(await render(withLines([line]), MARIE_STANDARD_LAYOUT)).equals(Buffer.from(await render(withLines([line]), MARIE_STANDARD_LAYOUT)))).toBe(true);
  });

  it('runs over page breaks with the table head repeated and loses no word; a text taller than a page ends', async () => {
    const words = Array.from({ length: 700 }, (_, index) => `word${index + 1}x`);
    const paragraphs = Array.from({ length: 14 }, (_, block) => ({ type: 'paragraph' as const, runs: [{ text: words.slice(block * 50, block * 50 + 50).join(' ') }] }));
    const huge: RichText = { blocks: [...paragraphs, { type: 'numberedList', items: [{ runs: [{ text: 'lastitem' }] }] }] };
    const bytes = await render(withLines([named('Before', null), named('Long text', huge), named('After', null, { discountText: '-5 %' })]), MARIE_STANDARD_LAYOUT);
    const { text, pages } = await readPdf(bytes);
    expect(pages).toBeGreaterThan(2);
    for (const word of words) expect(text).toContain(word);
    expect(text).toContain('lastitem');
    expect(text.indexOf('Longtext')).toBeLessThan(text.indexOf('word1x'));
    expect(text.indexOf('lastitem')).toBeLessThan(text.indexOf('After'));
    // The table head of every page after the first, and the carried-over line.
    const heads = text.split(base.labels['description'] ?? 'description').length - 1;
    expect(heads).toBeGreaterThanOrEqual(pages);
  });

  it('keeps the name with the first line of its description', async () => {
    // Many short lines, then a line with a name and a description: where it starts, the first description line is on the same page.
    const filler = Array.from({ length: 30 }, (_, index) => named(`Filler ${index + 1}`, null));
    for (let extra = 0; extra < 12; extra += 1) {
      const lines = [...filler.slice(0, 22 + extra), named('Keepname', { blocks: [{ type: 'paragraph', runs: [{ text: 'Firstdescriptionline' }] }, { type: 'paragraph', runs: [{ text: 'second' }] }] })];
      const task = getDocument({ data: new Uint8Array(await render(withLines(lines), MARIE_STANDARD_LAYOUT)), verbosity: 0, useSystemFonts: false, disableFontFace: true });
      const pdf = await task.promise;
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const page = (await (await pdf.getPage(number)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join('');
        expect(page.includes('Keepname')).toBe(page.includes('Firstdescriptionline'));
      }
      await task.destroy();
    }
  });
});

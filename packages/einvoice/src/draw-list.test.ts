/** The draw list of the fast preview (ADR-0050 "As built (fast preview, 2026-12-16)"): the same code draws, the calls are recorded. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { withoutExif } from './draw-list.js';
import { LAYOUT_FONTS, MARIE_STANDARD_LAYOUT, drawInvoice, renderIssuedInvoice, type DocumentLayoutV1, type Drawing, type LayoutFrameReport, type OwnFontFiles, type PrintableInvoice } from './index.js';

const createdAt = new Date('2026-11-25T12:00:00Z');
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const layout: DocumentLayoutV1 = MARIE_STANDARD_LAYOUT;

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
const logo = { bytes: tinyPng(120, 40), mimeType: 'image/png' };

const emptyReport = (): LayoutFrameReport => ({ frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 });

/** The start of every text item of the PDF (baseline, from the top-left corner), per page. */
async function pdfStarts(bytes: Uint8Array): Promise<Array<Array<[number, number]>>> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: false, disableFontFace: true });
  const pdf = await task.promise;
  const pages: Array<Array<[number, number]>> = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const height = page.view[3] ?? 841.89;
    const content = await page.getTextContent();
    pages.push(content.items.flatMap((item) => ('str' in item && item.str.trim() !== '' ? [[item.transform[4] ?? 0, height - (item.transform[5] ?? 0)] as [number, number]] : [])));
  }
  await task.destroy();
  return pages;
}

const runsOf = (drawing: Drawing, page: number) => drawing.pages[page]!.ops.flatMap((op) => (op.t === 'x' ? [op] : []));
/** pdf.js starts an item at a glyph inside a run where the run holds a gap (a no-break space): any glyph of a run may start an item. */
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.06;

describe('drawInvoice', () => {
  it('draws the same pages, with the text where the PDF has it', async () => {
    for (const printable of [toPrintable(domesticStandard), toPrintable(longInvoice(64)), toPrintable(domesticStandard, { locale: 'en' })]) {
      const report = emptyReport();
      const drawing = drawInvoice({ printable, createdAt, layout, report });
      const pdfReport = emptyReport();
      const bytes = await renderIssuedInvoice({ printable, createdAt, layout, report: pdfReport });
      expect(drawing.pages.length).toBe(pdfReport.pageCount);
      expect(report.pageCount).toBe(pdfReport.pageCount);
      expect(report.frames).toEqual(pdfReport.frames);
      const starts = await pdfStarts(bytes);
      starts.forEach((items, page) => {
        const runs = runsOf(drawing, page);
        for (const [x, y] of items) expect(runs.some((run) => near(run.y, y) && run.d.some((offset) => near(run.x + offset, x))), `page ${page + 1}: text at ${x}, ${y}`).toBe(true);
      });
    }
  });

  it('knows where the table is: its heading text starts at the frame of the table', () => {
    const report = emptyReport();
    const drawing = drawInvoice({ printable: toPrintable(domesticStandard), createdAt, layout, report });
    const table = report.frames.find((frame) => frame.element === 'table' && frame.page === 1)!;
    const left = (table.xMm * 72) / 25.4;
    const top = (table.yMm * 72) / 25.4;
    expect(runsOf(drawing, 0).some((run) => near(run.x, left) && run.y > top && run.y < top + 14)).toBe(true);
  });

  it('records an outline once for each glyph and text as runs of their ids', () => {
    const drawing = drawInvoice({ printable: toPrintable(domesticStandard), createdAt, layout });
    const used = new Set(runsOf(drawing, 0).flatMap((run) => run.g));
    for (const id of used) expect(drawing.glyphs[String(id)], `glyph ${id}`).toMatch(/^M[-\d. LQCMZ]+Z$/);
    expect(Object.keys(drawing.glyphs).length).toBeLessThanOrEqual(used.size + Object.keys(drawing.glyphs).length);
    for (const run of runsOf(drawing, 0)) {
      expect(run.d.length).toBe(run.g.length);
      expect([...run.d]).toEqual([...run.d].sort((a, b) => a - b));
    }
  });

  it('draws the draft mark on one line, 72 pt at most, turned about the page middle', () => {
    for (const [locale, word] of [['de', 'ENTWURF'], ['en', 'DRAFT']] as const) {
      const drawing = drawInvoice({ printable: toPrintable(domesticStandard, { isDraft: true, locale }), createdAt, layout });
      const ops = drawing.pages[0]!.ops;
      const mark = ops.findIndex((op) => op.t === 'x' && op.c === '#e4e4e4');
      expect(mark, word).toBeGreaterThan(0);
      const run = ops[mark] as Extract<(typeof ops)[number], { t: 'x' }>;
      expect(run.g.length).toBe(word.length);
      expect(run.s).toBeLessThanOrEqual(72);
      const width = (run.d[run.d.length - 1] ?? 0) + run.s * 0.6;
      expect(width).toBeGreaterThan(200);
      expect(width).toBeLessThan(400);
      // q, then the turn about the middle of the page (-35 degrees), then the text, then Q
      expect(ops[mark - 2]).toEqual({ t: 'q' });
      const turn = ops[mark - 1] as { t: 'm'; m: number[] };
      expect(turn.t).toBe('m');
      expect(turn.m[0]).toBeCloseTo(Math.cos((-35 * Math.PI) / 180), 4);
      expect(turn.m[1]).toBeCloseTo(Math.sin((-35 * Math.PI) / 180), 4);
      // the run is centred on the middle of the page before the turn
      expect(Math.abs(run.x + width / 2 - 595.28 / 2)).toBeLessThan(20);
      expect(ops[mark + 1]).toEqual({ t: 'Q' });
    }
  });

  it('keeps the old draft mark for a page without a layout', async () => {
    const drawing = drawInvoice({ printable: toPrintable(domesticStandard, { isDraft: true }), createdAt });
    const mark = runsOf(drawing, 0).filter((run) => run.c === '#e4e4e4');
    expect(mark.every((run) => run.s === 96)).toBe(true);
  });

  it('holds an image once however often it is drawn, and leaves out the bytes of a known one', () => {
    const printable = toPrintable(longInvoice(64));
    const withLogo: DocumentLayoutV1 = { ...layout, followingPages: { logo: true } };
    const drawing = drawInvoice({ printable, createdAt, layout: withLogo, logo });
    const hash = sha(logo.bytes);
    expect(Object.keys(drawing.images)).toEqual([hash]);
    expect(drawing.images[hash]).toEqual({ mimeType: 'image/png', contentBase64: Buffer.from(logo.bytes).toString('base64') });
    const uses = drawing.pages.map((page) => page.ops.filter((op) => op.t === 'i').length);
    expect(uses.length).toBeGreaterThan(1);
    expect(uses.every((count) => count === 1)).toBe(true);
    const known = drawInvoice({ printable, createdAt, layout: withLogo, logo, knownImages: [hash] });
    expect(known.images[hash]).toEqual({ mimeType: 'image/png', contentBase64: null });
    // an image comes with its own save and transform, the matrix puts it in the box of the logo
    const ops = drawing.pages[0]!.ops;
    const at = ops.findIndex((op) => op.t === 'i');
    expect(ops[at - 1]!.t).toBe('m');
    expect(ops[at + 1]).toEqual({ t: 'Q' });
  });

  it('changes not a byte of the PDF, before or after a drawing, and builds on the same fonts', async () => {
    const printable = toPrintable(domesticStandard, { isDraft: true });
    const before = await renderIssuedInvoice({ printable, createdAt, layout, logo });
    drawInvoice({ printable, createdAt, layout, logo });
    drawInvoice({ printable: toPrintable(longInvoice(64)), createdAt, layout });
    const after = await renderIssuedInvoice({ printable, createdAt, layout, logo });
    expect(sha(after)).toBe(sha(before));
    // the same drawing twice is the same
    expect(JSON.stringify(drawInvoice({ printable, createdAt, layout, logo }))).toBe(JSON.stringify(drawInvoice({ printable, createdAt, layout, logo })));
  });

  it('draws a run in an own font from the bytes of the file, and a run the font lacks in Inter', () => {
    const OWN = 'own:0190a7e0-0000-7000-8000-000000000001';
    const bytesOf = (path: string): Uint8Array => new Uint8Array(readFileSync(path));
    const plex: OwnFontFiles = { [OWN]: { regular: bytesOf(LAYOUT_FONTS['ibm-plex-sans-condensed'].files.regular), bold: bytesOf(LAYOUT_FONTS['ibm-plex-sans-condensed'].files.bold) } };
    const ownLayout = { ...layout, type: { ...layout.type, baseFont: OWN as 'inter' } };
    const printable = toPrintable(domesticStandard);
    const inter = drawInvoice({ printable, createdAt, layout });
    const ownDrawing = drawInvoice({ printable, createdAt, layout: ownLayout, ownFonts: plex });
    // another font, other outlines
    expect(Object.values(ownDrawing.glyphs).join('')).not.toBe(Object.values(inter.glyphs).join(''));
    // Greek is not in the condensed font: the run is drawn whole in Inter, so its glyphs are Inter's
    const greek = { ...printable, seller: { ...printable.seller, name: 'Ωmega Αθήνα' } } as PrintableInvoice;
    const mixed = drawInvoice({ printable: greek, createdAt, layout: ownLayout, ownFonts: plex });
    const name = runsOf(mixed, 0).find((run) => run.g.length === 'Ωmega Αθήνα'.replace(/ /g, '').length);
    expect(name).toBeDefined();
    for (const id of name!.g) expect(mixed.glyphs[String(id)]).toBeTruthy();
  });
});

describe('withoutExif', () => {
  it('drops the EXIF segment of a JPEG and leaves everything else', () => {
    const head = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2];
    const exif = [0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0];
    const rest = [0xff, 0xee, 0, 3, 9, 0xff, 0xda, 0, 2, 0xff, 0xe1, 7, 0xff, 0xd9];
    expect([...withoutExif(new Uint8Array([...head, ...exif, ...rest]))]).toEqual([...head, ...rest]);
    const png = tinyPng(2, 2);
    expect(withoutExif(png)).toBe(png);
  });

  it('walks fill bytes and markers without a length, keeps an XMP segment, and stops at a length that cannot be right (L-4)', () => {
    const exif = [0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0];
    const xmp = [0xff, 0xe1, 0, 8, 0x68, 0x74, 0x74, 0x70, 0x3a, 0x2f];
    const scan = [0xff, 0xda, 0, 2, 0xff, 0xd9];
    // fill bytes before the marker, a restart marker without a length in front of it
    expect([...withoutExif(new Uint8Array([0xff, 0xd8, 0xff, 0xff, ...exif, ...scan]))]).toEqual([0xff, 0xd8, 0xff, 0xff, ...scan]);
    expect([...withoutExif(new Uint8Array([0xff, 0xd8, 0xff, 0x01, ...exif, ...scan]))]).toEqual([0xff, 0xd8, 0xff, 0x01, ...scan]);
    // another APP1 segment (XMP) stays
    expect([...withoutExif(new Uint8Array([0xff, 0xd8, ...xmp, ...scan]))]).toEqual([0xff, 0xd8, ...xmp, ...scan]);
    // a length below 2 or past the end: the rest is kept, nothing is dropped or reordered
    const broken = [0xff, 0xd8, 0xff, 0xe2, 0, 0, ...exif, ...scan];
    expect([...withoutExif(new Uint8Array(broken))]).toEqual(broken);
    const cut = [0xff, 0xd8, 0xff, 0xe2, 0xff, 0xff, 1, 2];
    expect([...withoutExif(new Uint8Array(cut))]).toEqual(cut);
  });
});

/** Free positions in the letterhead and the footer (ADR-0050 slice 4): drawn at their frame, reported with `overflow`, and a layout without them unchanged. */
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { FOOTER_AREA_HEIGHT_MM, LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, frameOverflows, layoutAreas, renderInvoicePdf, type DocumentLayoutV1, type LayoutFrameReport } from './index.js';

const options = { createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'MARIE layout test' };
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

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

const invoice = toPrintable(domesticStandard);
const logo = { bytes: tinyPng(120, 40), mimeType: 'image/png' };
const freshReport = (): LayoutFrameReport => ({ frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 });
const draw = async (layout: DocumentLayoutV1, extra: { logo?: typeof logo; printable?: typeof invoice } = {}): Promise<LayoutFrameReport> => {
  const report = freshReport();
  await renderInvoicePdf(extra.printable ?? invoice, { ...options, layout, report, ...(extra.logo !== undefined && { logo: extra.logo }) });
  return report;
};
const withLetterhead = (letterhead: DocumentLayoutV1['letterhead']): DocumentLayoutV1 => ({ ...MARIE_STANDARD_LAYOUT, letterhead });
const only = (report: LayoutFrameReport, element: string, index?: number): LayoutFrameReport['frames'][number] => {
  const found = report.frames.find((frame) => frame.element === element && (index === undefined || frame.index === index));
  if (found === undefined) throw new Error(`no frame ${element}`);
  return found;
};

describe('a layout without free positions', () => {
  it('draws the same bytes as before slice 4', async () => {
    // Hashes taken with the code of 2026-12-11 before the free positions (68fe821): the standard layout of that day (with its table columns), and a custom one on form A, on one page and on several.
    const custom: DocumentLayoutV1 = {
      ...LEGACY_PAGE_LAYOUT,
      page: { marginMm: 15 },
      type: { baseFont: 'lora', baseSizePt: 10, accentColor: '#224488' },
      addressField: { ...LEGACY_PAGE_LAYOUT.addressField, form: 'A' },
      letterhead: { logo: { place: 'right', widthMm: 50, heightMm: 12 }, contact: { visible: true, place: 'left' } },
    };
    const before = { ...options, producer: 'MARIE baseline' };
    expect([
      hash(await renderInvoicePdf(invoice, { ...before, layout: LEGACY_PAGE_LAYOUT })),
      hash(await renderInvoicePdf(invoice, { ...before, layout: custom })),
      hash(await renderInvoicePdf(toPrintable(longInvoice(64)), { ...before, layout: custom })),
    ]).toEqual(['2b27958cda6728837e776ec8fab9d510e76d4e48eb1709b65538fcd2ee678103', '132918dcbd728c1bf041b8329b627c5336292ba06e343c5e33da45530e2f3b61', '99a2810a000e3aac71b560f084cceb2507901f677c4e3eb87fc432d9b38a0847']);
  });

  it('reports the areas', async () => {
    const report = await draw(MARIE_STANDARD_LAYOUT);
    expect(report.areas).toEqual(layoutAreas('B'));
    expect(layoutAreas('A').letterhead.heightMm).toBe(27);
    expect(layoutAreas('B').letterhead.heightMm).toBe(45);
    expect(layoutAreas('B').footer).toEqual({ xMm: 0, yMm: 297 - FOOTER_AREA_HEIGHT_MM, widthMm: 210, heightMm: FOOTER_AREA_HEIGHT_MM });
  });
});

describe('a free logo', () => {
  it('keeps the right edge it is anchored at when it gets smaller', async () => {
    for (const widthMm of [60, 30]) {
      const report = await draw(withLetterhead({ logo: { place: 'left', widthMm, heightMm: 15, free: { anchor: 'right', xMm: 12, yMm: 8 } }, contact: { visible: false, place: 'right' } }), { logo });
      const frame = only(report, 'logo');
      expect(frame.kind).toBe('logo');
      expect(frame.xMm + frame.widthMm).toBeCloseTo(198, 1);
      expect(frame.widthMm).toBeCloseTo(widthMm, 1);
      expect(frame.yMm).toBeCloseTo(8, 1);
    }
  });

  it('puts the name of the business in the box when there is no logo', async () => {
    const report = await draw(withLetterhead({ logo: { place: 'left', widthMm: 70, heightMm: 15, free: { anchor: 'left', xMm: 30, yMm: 20 } }, contact: { visible: false, place: 'right' } }));
    const frame = only(report, 'logo');
    expect(frame).toMatchObject({ kind: 'name', xMm: 30, yMm: 20, widthMm: 70 });
  });
});

describe('a free contact block', () => {
  const contactLayout = (maxHeightMm: number): DocumentLayoutV1 =>
    withLetterhead({ logo: MARIE_STANDARD_LAYOUT.letterhead.logo, contact: { visible: true, place: 'right', free: { anchor: 'right', xMm: 20, yMm: 10, widthMm: 40, maxHeightMm } } });

  it('stands in its frame and says nothing about overflow while everything fits', async () => {
    const report = await draw(contactLayout(40));
    const frame = only(report, 'contact');
    expect(frame).toMatchObject({ xMm: 150, yMm: 10, widthMm: 40, heightMm: 40 });
    expect(frame.overflow).toBeUndefined();
    expect(frameOverflows(report)).toEqual([]);
  });

  it('cuts the lines that do not fit and reports it', async () => {
    const report = await draw(contactLayout(5));
    expect(only(report, 'contact')).toMatchObject({ widthMm: 40, heightMm: 5, overflow: true });
    expect(frameOverflows(report)).toEqual([{ path: 'letterhead.contact.free', subject: 'contact' }]);
  });
});

describe('a free footer column', () => {
  const footerLayout = (frame: NonNullable<DocumentLayoutV1['footer']['columnFrames']>[number]): DocumentLayoutV1 => ({ ...MARIE_STANDARD_LAYOUT, footer: { ...MARIE_STANDARD_LAYOUT.footer, columnFrames: [null, frame, null] } });

  it('is drawn at its frame while the others keep their place, and the footer does not grow for it', async () => {
    const plain = await draw(MARIE_STANDARD_LAYOUT);
    const report = await draw(footerLayout({ anchor: 'right', xMm: 15, yMm: 255, widthMm: 60, maxHeightMm: 30 }));
    expect(only(report, 'footerColumn', 1)).toMatchObject({ xMm: 135, yMm: 255, widthMm: 60, heightMm: 30 });
    expect(only(report, 'footerColumn', 0)).toEqual(only(plain, 'footerColumn', 0));
    expect(only(report, 'footerColumn', 2).xMm).toBe(only(plain, 'footerColumn', 2).xMm);
    expect(only(report, 'footer').yMm).toBe(only(plain, 'footer').yMm);
  });

  it('reports overflow on every page it is drawn on', async () => {
    const report = await draw(footerLayout({ anchor: 'left', xMm: 20, yMm: 255, widthMm: 30, maxHeightMm: 5 }), { printable: toPrintable(longInvoice(64)) });
    const frames = report.frames.filter((frame) => frame.element === 'footerColumn' && frame.index === 1);
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.every((frame) => frame.overflow === true)).toBe(true);
    expect(frameOverflows(report)).toEqual([{ path: 'footer.columnFrames.1', subject: 'footerColumn.1' }]);
  });
});

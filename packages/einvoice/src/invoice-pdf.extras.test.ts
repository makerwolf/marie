/** Free text fields and further images (ADR-0050 slice 6): drawn at their frame or at the end of the body, reported, and a layout without them unchanged. */
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { LEGACY_PAGE_LAYOUT, MARIE_STANDARD_LAYOUT, extraOverflows, frameOverflows, renderInvoicePdf, type DocumentLayoutV1, type Extra, type LayoutFrameReport } from './index.js';

const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function png(width: number, height: number): Uint8Array {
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

const options = { createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'MARIE layout test' };
const invoice = toPrintable(domesticStandard);
const seal = { bytes: png(80, 40), mimeType: 'image/png' };
const fresh = (): LayoutFrameReport => ({ frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 });
const withExtras = (extras: Extra[], base: DocumentLayoutV1 = MARIE_STANDARD_LAYOUT): DocumentLayoutV1 => ({ ...base, extras });
const draw = async (layout: DocumentLayoutV1, printable = invoice, extra: { extraImages?: Record<string, typeof seal>; letterPaper?: typeof seal } = {}): Promise<LayoutFrameReport> => {
  const report = fresh();
  await renderInvoicePdf(printable, { ...options, layout, report, ...extra });
  return report;
};
const extraFrames = (report: LayoutFrameReport, id?: string) => report.frames.filter((frame) => frame.element === 'extra' && (id === undefined || frame.id === id));

const slogan: Extra = { id: 'slogan', area: 'letterhead', anchor: 'left', xMm: 20, yMm: 8, widthMm: 80, maxHeightMm: 12, kind: 'text', text: 'Beratung mit Handschlag', size: 'normal', bold: false, color: 'text', align: 'left' };

describe('a layout without extras', () => {
  it('draws the same bytes as before the extras', async () => {
    // Hashes taken with the code of c7caf06 (before the extras): the standard layout of that day (with its table columns) with a logo, a long document, and a letter paper.
    const before = { ...options, producer: 'MARIE baseline' };
    const paper: DocumentLayoutV1 = { ...LEGACY_PAGE_LAYOUT, letterPaper: { followingPages: 'same', statesSeller: true } };
    expect([
      hash(await renderInvoicePdf(invoice, { ...before, layout: LEGACY_PAGE_LAYOUT, logo: { bytes: png(120, 40), mimeType: 'image/png' } })),
      hash(await renderInvoicePdf(toPrintable(longInvoice(64)), { ...before, layout: LEGACY_PAGE_LAYOUT })),
      hash(await renderInvoicePdf(invoice, { ...before, layout: paper, letterPaper: { bytes: png(210, 297), mimeType: 'image/png' } })),
    ]).toEqual(['9a1e68158db81eb58c1b470f2cd63cd91d9df81add85bb8c1878b599f3ff1bb4', '29220145408bdfe4fc00df93535991bb165b1f87a1010d99f1cae586c09d7029', '09baa438ba03323bf82cfcbc03acf3dff054d2a5b8756068888c787ea7578ebf']);
  });

  it('draws the same bytes with an empty list', async () => {
    expect(hash(await renderInvoicePdf(invoice, { ...options, layout: withExtras([]) }))).toBe(hash(await renderInvoicePdf(invoice, { ...options, layout: MARIE_STANDARD_LAYOUT })));
  });
});

describe('a text extra in the letterhead', () => {
  it('is drawn at its frame on the first page only, and says nothing about overflow while it fits', async () => {
    const report = await draw(withExtras([slogan]), toPrintable(longInvoice(64)));
    const frames = extraFrames(report, 'slogan');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ element: 'extra', id: 'slogan', kind: 'text', page: 1, xMm: 20, yMm: 8, widthMm: 80, heightMm: 12 });
    expect(frames[0]?.overflow).toBeUndefined();
    expect(extraOverflows(report, withExtras([slogan]))).toEqual([]);
  });

  it('changes the bytes of the page', async () => {
    const plain = hash(await renderInvoicePdf(invoice, { ...options, layout: MARIE_STANDARD_LAYOUT }));
    expect(hash(await renderInvoicePdf(invoice, { ...options, layout: withExtras([slogan]) }))).not.toBe(plain);
  });

  it('cuts whole lines at the largest height and reports it apart from the free frames', async () => {
    const long: Extra = { ...slogan, text: Array.from({ length: 8 }, (_, i) => `Zeile ${i + 1}`).join('\n'), maxHeightMm: 8, size: 'larger' };
    const layout = withExtras([long]);
    const report = await draw(layout);
    expect(extraFrames(report, 'slogan')[0]).toMatchObject({ heightMm: 8, overflow: true });
    expect(extraOverflows(report, layout)).toEqual([{ path: 'extras.0', subject: 'extra.slogan' }]);
    // The issue-time check (frameOverflows) never sees an extra.
    expect(frameOverflows(report)).toEqual([]);
  });

  it('is anchored at the right edge when the anchor is right', async () => {
    const report = await draw(withExtras([{ ...slogan, anchor: 'right', xMm: 15 }]));
    const frame = extraFrames(report, 'slogan')[0];
    expect((frame?.xMm ?? 0) + (frame?.widthMm ?? 0)).toBeCloseTo(195, 1);
  });
});

describe('a footer extra', () => {
  const footerExtra: Extra = { ...slogan, id: 'member', area: 'footer', yMm: 275, maxHeightMm: 8 };

  it('is drawn on every page that has the footer', async () => {
    const report = await draw(withExtras([footerExtra]), toPrintable(longInvoice(64)));
    const pages = extraFrames(report, 'member').map((frame) => frame.page);
    expect(report.pageCount).toBeGreaterThan(1);
    expect(pages).toEqual(Array.from({ length: report.pageCount }, (_, i) => i + 1));
  });

  it('is drawn on the first page only when the footer is', async () => {
    const layout = withExtras([footerExtra], { ...MARIE_STANDARD_LAYOUT, footer: { ...MARIE_STANDARD_LAYOUT.footer, onEveryPage: false } });
    const report = await draw(layout, toPrintable(longInvoice(64)));
    expect(extraFrames(report, 'member').map((frame) => frame.page)).toEqual([1]);
  });
});

describe('an image extra', () => {
  const imageExtra: Extra = { id: 'seal', area: 'letterhead', anchor: 'right', xMm: 20, yMm: 5, widthMm: 40, maxHeightMm: 30, kind: 'image' };

  it('is drawn when its file is given and left out when not', async () => {
    const layout = withExtras([imageExtra]);
    expect(extraFrames(await draw(layout, invoice, { extraImages: { seal } }), 'seal')[0]).toMatchObject({ kind: 'image', widthMm: 40, heightMm: 30 });
    expect(extraFrames(await draw(layout), 'seal')).toEqual([]);
    expect(hash(await renderInvoicePdf(invoice, { ...options, layout, extraImages: { seal } }))).not.toBe(hash(await renderInvoicePdf(invoice, { ...options, layout })));
  });

  it('is drawn once at the end of the body with the height of the fitted image', async () => {
    const end: Extra = { id: 'signature', area: 'bodyEnd', place: 'right', widthMm: 60, maxHeightMm: 40, spaceAboveMm: 10, kind: 'image' };
    const report = await draw(withExtras([end]), invoice, { extraImages: { signature: seal } });
    const frame = extraFrames(report, 'signature')[0];
    // 80 x 40 px in 60 x 40 mm: the width decides, the ratio 2:1 is kept.
    expect(frame).toMatchObject({ kind: 'image', page: 1, widthMm: 60, heightMm: 30 });
    expect((frame?.xMm ?? 0) + (frame?.widthMm ?? 0)).toBeCloseTo(190, 1);
    const table = report.frames.find((entry) => entry.element === 'table');
    expect(frame?.yMm).toBeGreaterThan((table?.yMm ?? 0) + (table?.heightMm ?? 0));
  });

  it('moves to the next page as a whole when the page is full', async () => {
    const end: Extra = { id: 'signature', area: 'bodyEnd', place: 'left', widthMm: 100, maxHeightMm: 80, spaceAboveMm: 5, kind: 'image' };
    let moved = false;
    for (let lines = 8; lines <= 40 && !moved; lines += 1) {
      const printable = toPrintable(longInvoice(lines));
      const plain = await draw(MARIE_STANDARD_LAYOUT, printable);
      const report = await draw(withExtras([end]), printable, { extraImages: { signature: seal } });
      const frame = extraFrames(report, 'signature')[0];
      if (report.pageCount === plain.pageCount + 1) {
        moved = true;
        expect(frame?.page).toBe(report.pageCount);
        expect(frame?.yMm).toBeLessThan(100);
      } else {
        expect(frame?.page).toBe(plain.pageCount);
      }
    }
    expect(moved).toBe(true);
  });
});

describe('a text extra at the end of the body', () => {
  it('flows after the last block and reports what it took', async () => {
    const end: Extra = { id: 'thanks', area: 'bodyEnd', place: 'center', widthMm: 100, maxHeightMm: 30, spaceAboveMm: 8, kind: 'text', text: 'Vielen Dank!\nMit freundlichen Grüßen', size: 'normal', bold: true, color: 'accent', align: 'center' };
    const report = await draw(withExtras([end]));
    const frame = extraFrames(report, 'thanks')[0];
    expect(frame).toMatchObject({ kind: 'text', page: 1, widthMm: 100 });
    expect(frame?.heightMm).toBeGreaterThan(5);
    expect(frame?.heightMm).toBeLessThanOrEqual(30);
    expect(frame?.xMm).toBeCloseTo(55, 1);
  });
});

describe('extras on a letter paper', () => {
  it('are still drawn', async () => {
    const paper: DocumentLayoutV1 = { ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages: 'same', statesSeller: true } };
    const report = await draw(withExtras([slogan], paper), invoice, { letterPaper: { bytes: png(210, 297), mimeType: 'image/png' } });
    expect(report.letterPaper).toBe(true);
    expect(extraFrames(report, 'slogan')).toHaveLength(1);
    expect(report.frames.some((frame) => frame.element === 'footer')).toBe(false);
  });
});

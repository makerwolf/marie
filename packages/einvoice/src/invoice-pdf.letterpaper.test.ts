/** A letter paper (ADR-0050 slice 6): drawn first, instead of logo, contact block and footer; the following pages per mode; a layout without it unchanged. */
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { domesticStandard } from '../samples/invoices.js';
import { longInvoice, toPrintable } from '../samples/printable.js';
import { A4_RATIO, MARIE_STANDARD_LAYOUT, imageSize, isA4Ratio, renderInvoicePdf, type DocumentLayoutV1, type LayoutFrameReport } from './index.js';

const options = { createdAt: new Date('2026-11-25T12:00:00Z'), producer: 'MARIE layout test' };
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function png(width: number, height: number, shade = 0x33): Uint8Array {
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
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, shade)]);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]));
}

const paper = { bytes: png(210, 297, 0xee), mimeType: 'image/png' };
const second = { bytes: png(210, 297, 0xcc), mimeType: 'image/png' };
const logo = { bytes: png(120, 40), mimeType: 'image/png' };
const invoice = toPrintable(domesticStandard);
const long = toPrintable(longInvoice(64));
const fresh = (): LayoutFrameReport => ({ frames: [], pageWidthMm: 0, pageHeightMm: 0, pageCount: 0 });
const withPaper = (followingPages: 'same' | 'own' | 'none', statesSeller = true): DocumentLayoutV1 => ({ ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages, statesSeller } });
const draw = async (printable: typeof invoice, layout: DocumentLayoutV1, extra: { letterPaper?: typeof paper; letterPaperFollowing?: typeof paper; logo?: typeof logo } = {}) => {
  const report = fresh();
  const bytes = await renderInvoicePdf(printable, { ...options, layout, report, ...extra });
  return { report, bytes };
};
/** How many times the page content draws an image object: one `Do` per drawn image, and the image objects themselves. */
const imageCount = (bytes: Uint8Array): number => (Buffer.from(bytes).toString('latin1').match(/\/Subtype \/Image/g) ?? []).length;

describe('a letter paper', () => {
  it('changes the bytes, reports no logo, contact or footer frames and says so', async () => {
    const plain = await draw(invoice, MARIE_STANDARD_LAYOUT, { logo });
    const papered = await draw(invoice, withPaper('same'), { logo, letterPaper: paper });
    expect(hash(papered.bytes)).not.toBe(hash(plain.bytes));
    const elements = new Set(papered.report.frames.map((frame) => frame.element));
    for (const gone of ['logo', 'contact', 'footer', 'footerColumn']) expect(elements.has(gone)).toBe(false);
    // everything else stays
    for (const kept of ['returnAddress', 'addressField', 'infoBlock', 'table']) expect(elements.has(kept)).toBe(true);
    expect(papered.report.letterPaper).toBe(true);
    expect(plain.report.letterPaper).toBeUndefined();
    expect(new Set(plain.report.frames.map((frame) => frame.element)).has('footerColumn')).toBe(true);
  });

  it('keeps the body where it was and prints the page numbers', async () => {
    // The information block of a page with a footer leaves out the ids the footer shows; a paper prints no footer, so the baseline keeps them too.
    const plain = await draw(long, { ...MARIE_STANDARD_LAYOUT, infoBlock: { sellerIdsOnce: false } });
    const papered = await draw(long, withPaper('same'), { letterPaper: paper });
    expect(papered.report.pageCount).toBe(plain.report.pageCount);
    expect(papered.report.frames.filter((frame) => frame.element === 'table')).toEqual(plain.report.frames.filter((frame) => frame.element === 'table'));
    expect(Buffer.from(papered.bytes).toString('latin1')).toContain('%PDF');
  });

  it('draws the same image on every page once, and none when the paper is off or no layout is given', async () => {
    const same = await draw(long, withPaper('same'), { letterPaper: paper });
    expect(same.report.pageCount).toBeGreaterThan(1);
    expect(imageCount(same.bytes)).toBe(1);
    const none = await draw(long, withPaper('none'), { letterPaper: paper });
    expect(imageCount(none.bytes)).toBe(1);
    const own = await draw(long, withPaper('own'), { letterPaper: paper, letterPaperFollowing: second });
    expect(imageCount(own.bytes)).toBe(2);
    // the three modes draw three different pages
    expect(new Set([hash(same.bytes), hash(none.bytes), hash(own.bytes)]).size).toBe(3);
    // `own` without an own image leaves the following pages white, as `none`
    const missing = await draw(long, withPaper('own'), { letterPaper: paper });
    expect(hash(missing.bytes)).toBe(hash(none.bytes));
    // an image without a layout is not drawn (the paper is a setting of a layout)
    const bare = await renderInvoicePdf(invoice, { ...options, letterPaper: paper });
    expect(imageCount(bare)).toBe(0);
  });

  it('draws a layout without a letter paper byte for byte as before, with or without the new settings object', async () => {
    const before = hash((await draw(invoice, MARIE_STANDARD_LAYOUT, { logo })).bytes);
    expect(hash((await draw(invoice, { ...MARIE_STANDARD_LAYOUT, letterPaper: { followingPages: 'own', statesSeller: true } }, { logo })).bytes)).toBe(before);
    expect(hash(await renderInvoicePdf(invoice, { ...options, layout: MARIE_STANDARD_LAYOUT, logo }))).toBe(before);
  });

  it('is deterministic', async () => {
    const a = await draw(long, withPaper('own'), { letterPaper: paper, letterPaperFollowing: second });
    const b = await draw(long, withPaper('own'), { letterPaper: paper, letterPaperFollowing: second });
    expect(hash(a.bytes)).toBe(hash(b.bytes));
  });
});

describe('image size', () => {
  it('reads PNG and JPEG headers and judges the A4 ratio with a tolerance of 2 %', () => {
    expect(imageSize(png(210, 297))).toEqual({ width: 210, height: 297 });
    expect(imageSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x0b, 0xb8, 0x07, 0xd0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]))).toEqual({ width: 2000, height: 3000 });
    expect(imageSize(Uint8Array.from([1, 2, 3]))).toBeUndefined();
    expect(isA4Ratio({ width: 2480, height: 3508 })).toBe(true);
    expect(isA4Ratio({ width: 1000, height: 1414 })).toBe(true);
    expect(isA4Ratio({ width: 1000, height: 1450 })).toBe(false);
    expect(isA4Ratio({ width: 1000, height: 1000 })).toBe(false);
    expect(A4_RATIO).toBeCloseTo(1.4143, 3);
  });
});

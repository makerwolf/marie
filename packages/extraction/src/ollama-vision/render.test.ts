import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractTextLines } from '../pdf-text.js';
import { extractLayout } from './layout.js';
import { MAX_IMAGE_DIMENSION, imageDimensions, imageKind, jpegOrientation, pdfPageCount, prepareImage, renderPages, renderPdf, renderPdfPage, renderPdfPageOf, type PdfDocument } from './render.js';

const DOCS = join(import.meta.dirname, '..', '..', '..', 'bench', 'fixtures', 'synthetic', 'documents');
const OPTIONS = { maxPages: 3, maxLongSide: 1600 };

/** Inserts an EXIF APP1 segment with the given orientation after the JPEG start marker. */
function withOrientation(jpeg: Buffer, orientation: number, little = true): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write(little ? 'II' : 'MM', 0, 'latin1');
  const w16 = (v: number, o: number): void => void (little ? tiff.writeUInt16LE(v, o) : tiff.writeUInt16BE(v, o));
  const w32 = (v: number, o: number): void => void (little ? tiff.writeUInt32LE(v, o) : tiff.writeUInt32BE(v, o));
  w16(42, 2);
  w32(8, 4);
  w16(1, 8);
  w16(0x0112, 10);
  w16(3, 12);
  w32(1, 14);
  w16(orientation, 18);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const header = Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]);
  return Buffer.concat([jpeg.subarray(0, 2), header, body, jpeg.subarray(2)]);
}

function sample(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#f00'; // red block in the top-left corner marks the origin
  ctx.fillRect(0, 0, Math.floor(width / 4), Math.floor(height / 4));
  return canvas.toBuffer('image/jpeg', 100);
}

describe('PDF rendering', () => {
  it('renders a page to a PNG with the long side at the cap', async () => {
    const out = await renderPdf(new Uint8Array(await readFile(join(DOCS, 'till-1.pdf'))), OPTIONS);
    expect(out.images).toHaveLength(1);
    expect(imageKind(out.images[0] as Buffer)).toBe('png');
    const image = await loadImage(out.images[0] as Buffer);
    expect(Math.max(image.width, image.height)).toBe(1600);
  });

  it('honours the page limit and a smaller cap', async () => {
    const bytes = new Uint8Array(await readFile(join(DOCS, 'long-1.pdf')));
    const all = await renderPdf(bytes, { maxPages: 10, maxLongSide: 600 });
    expect(all.totalPages).toBeGreaterThan(1);
    const one = await renderPdf(bytes, { maxPages: 1, maxLongSide: 600 });
    expect(one.images).toHaveLength(1);
    expect(one.totalPages).toBe(all.totalPages);
    const image = await loadImage(one.images[0] as Buffer);
    expect(Math.max(image.width, image.height)).toBe(600);
  });

  it('renders one page by number and counts pages (used by the review viewer)', async () => {
    const bytes = new Uint8Array(await readFile(join(DOCS, 'long-1.pdf')));
    const count = await pdfPageCount(bytes);
    expect(count).toBeGreaterThan(1);
    const last = await renderPdfPage(bytes, count, 700);
    expect(imageKind(last)).toBe('png');
    expect(Math.max((await loadImage(last)).width, (await loadImage(last)).height)).toBe(700);
    // the same page as the extractor's renderer produces
    const viaExtractor = await renderPdf(bytes, { maxPages: count, maxLongSide: 700 });
    expect(last.equals(viaExtractor.images[count - 1] as Buffer)).toBe(true);
    await expect(renderPdfPage(bytes, 0, 700)).rejects.toThrow(/out of range/);
    await expect(renderPdfPage(bytes, count + 1, 700)).rejects.toThrow(/out of range/);
    await expect(pdfPageCount(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  it('rejects things that are neither PDF nor JPEG/PNG', async () => {
    await expect(renderPages(new Uint8Array([1, 2, 3]), 'image/webp', OPTIONS)).rejects.toThrow(/unsupported/);
    await expect(renderPages(new Uint8Array([1, 2, 3]), 'image/jpeg', OPTIONS)).rejects.toThrow(/unsupported/);
  });

  it('rejects PDF pages with zero width or zero height without dividing by zero', async () => {
    for (const viewport of [
      { width: 0, height: 0 },
      { width: 0, height: 100 },
      { width: 100, height: 0 },
    ]) {
      let cleaned = false;
      const fakePdf = {
        getPage: async () => ({
          getViewport: () => viewport,
          cleanup: () => {
            cleaned = true;
          },
        }),
      } as unknown as PdfDocument;
      await expect(renderPdfPageOf(fakePdf, 1, 1600)).rejects.toThrow(/invalid PDF page dimensions/);
      expect(cleaned).toBe(true);
    }
  });
});

describe('image preparation', () => {
  it('passes a small upright JPEG through unchanged', async () => {
    const jpeg = sample(200, 100);
    const out = await prepareImage(jpeg, OPTIONS);
    expect(out.images[0]?.equals(jpeg)).toBe(true);
  });

  it('downscales a large image to the cap', async () => {
    const out = await prepareImage(sample(3000, 1500), OPTIONS);
    const image = await loadImage(out.images[0] as Buffer);
    expect([image.width, image.height]).toEqual([1600, 800]);
  });

  it('reads EXIF orientation in both byte orders, and defaults to 1', () => {
    expect(jpegOrientation(withOrientation(sample(40, 20), 6, true))).toBe(6);
    expect(jpegOrientation(withOrientation(sample(40, 20), 8, false))).toBe(8);
    expect(jpegOrientation(sample(40, 20))).toBe(1);
    expect(jpegOrientation(new Uint8Array([0xff, 0xd8]))).toBe(1);
  });

  it('returns 1 instead of throwing on truncated or malformed JPEG EXIF segments', () => {
    const soi = [0xff, 0xd8];
    const exifPrefix = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
    // Truncated immediately after "Exif\0\0" (no TIFF header)
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x08, ...exifPrefix]))).toBe(1);
    // Truncated mid-TIFF header (2 and 4 bytes)
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x0a, ...exifPrefix, 0x49, 0x49]))).toBe(1);
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x0c, ...exifPrefix, 0x49, 0x49, 0x2a, 0x00]))).toBe(1);
    // Invalid byte order marker (neither II nor MM)
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x10, ...exifPrefix, 0x00, 0x00, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]))).toBe(1);
    // IFD offset pointing past buffer end and past APP1 segment end
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x10, ...exifPrefix, 0x49, 0x49, 0x2a, 0x00, 0x7f, 0x00, 0x00, 0x00]))).toBe(1);
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x10, ...exifPrefix, 0x49, 0x49, 0x2a, 0x00, 0x0a, 0x00, 0x00, 0x00, 0xff, 0xd9]))).toBe(1);
    // Truncated IFD entry list (claims 5 entries, buffer ends early)
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x12, ...exifPrefix, 0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x05, 0x00]))).toBe(1);
    // APP1 length < 2 (would stall or walk backwards if unchecked)
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x00, 0xff, 0xd9]))).toBe(1);
    expect(jpegOrientation(Uint8Array.from([...soi, 0xff, 0xe1, 0x00, 0x01, 0xff, 0xd9]))).toBe(1);
  });

  it.each([
    [6, 20, 40, 'top-right'], // rotate 90 clockwise: the top-left corner moves to the top-right
    [8, 20, 40, 'bottom-left'],
    [3, 40, 20, 'bottom-right'],
    [1, 40, 20, 'top-left'],
  ])('applies orientation %i (size %ix%i, marker %s)', async (orientation, w, h, corner) => {
    const out = await prepareImage(withOrientation(sample(40, 20), orientation), OPTIONS);
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(await loadImage(out.images[0] as Buffer), 0, 0);
    const probe = (x: number, y: number): boolean => {
      const [r = 0, g = 0] = ctx.getImageData(x, y, 1, 1).data;
      return r > 200 && g < 80;
    };
    const spots: Record<string, [number, number]> = { 'top-right': [w - 2, 1], 'bottom-left': [1, h - 2], 'bottom-right': [w - 2, h - 2], 'top-left': [1, 1] };
    for (const [name, [x, y]] of Object.entries(spots)) expect(probe(x, y), name).toBe(name === corner);
  });

  it('reads PNG and JPEG dimensions and rejects oversized image headers before decoding', async () => {
    const png = createCanvas(40, 20).toBuffer('image/png');
    expect(imageDimensions(png)).toEqual({ width: 40, height: 20 });
    const jpegWithExif = withOrientation(sample(40, 20), 6, true);
    expect(imageDimensions(jpegWithExif)).toEqual({ width: 40, height: 20 });

    // Spoof a PNG IHDR with dimensions above MAX_IMAGE_DIMENSION without allocating pixel buffers.
    const pngBomb = Buffer.from(png);
    pngBomb.writeUInt32BE(MAX_IMAGE_DIMENSION + 1, 16);
    pngBomb.writeUInt32BE(10, 20);
    await expect(prepareImage(pngBomb, OPTIONS)).rejects.toThrow(/exceed limit/);

    // Minimal JPEG with a 9000x9000 SOF0 frame (exceeds MAX_IMAGE_PIXELS = 40M).
    const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x23, 0x28, 0x23, 0x28, 0x01, 0x01, 0x11, 0x00]);
    const jpegBomb = Buffer.concat([Buffer.from([0xff, 0xd8]), sof0, Buffer.from([0xff, 0xd9])]);
    expect(imageDimensions(jpegBomb)).toEqual({ width: 9000, height: 9000 });
    await expect(prepareImage(jpegBomb, OPTIONS)).rejects.toThrow(/exceed limit/);
  });

  it('caps parsed pages in extractTextLines and extractLayout', async () => {
    const pageTexts = ['PageOneToken', 'PageTwoToken', 'PageThreeToken'];
    const objects: string[] = [
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
      `2 0 obj << /Type /Pages /Kids [${pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pageTexts.length} >> endobj\n`,
    ];
    pageTexts.forEach((label, i) => {
      const pageObj = 3 + i * 2;
      const streamObj = pageObj + 1;
      const stream = `BT /F1 12 Tf 72 700 Td (${label}) Tj ET`;
      objects.push(
        `${pageObj} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 800] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${streamObj} 0 R >> endobj\n`,
        `${streamObj} 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`,
      );
    });
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    for (const obj of objects) {
      offsets.push(Buffer.byteLength(pdf, 'latin1'));
      pdf += obj;
    }
    const xrefStart = Buffer.byteLength(pdf, 'latin1');
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    const pdfBytes = new Uint8Array(Buffer.from(pdf, 'latin1'));

    expect(await extractTextLines(pdfBytes, { maxPages: 2 })).toEqual(['PageOneToken', 'PageTwoToken']);
    const layout = await extractLayout(pdfBytes, { maxPages: 2 });
    expect(layout.map((l) => l.text)).toEqual(['PageOneToken', 'PageTwoToken']);
  });
});

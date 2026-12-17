import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { InvoicingError } from './errors.js';
import { checkImagePixels, checkLogoPixels, imagePixelSize, jpegFrame } from './logo-image.js';

// CRCs are not checked by the code under test (nor by png-js), so the chunks carry zeros.
const chunk = (type: string, data: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
};
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ihdr = (width: number, height: number, depth = 8, colorType = 2, interlace = 0): Buffer => {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data.set([depth, colorType, 0, 0, interlace], 8);
  return chunk('IHDR', data);
};
/** An 8-bit RGB PNG whose IDAT really holds `width x height` pixels. */
const png = (width: number, height: number, extra: { before?: Buffer[]; idat?: Buffer; end?: boolean } = {}): Buffer =>
  Buffer.concat([
    SIGNATURE,
    ihdr(width, height),
    ...(extra.before ?? []),
    chunk('IDAT', extra.idat ?? deflateSync(Buffer.alloc(height * (1 + 3 * width)))),
    ...(extra.end === false ? [] : [chunk('IEND', Buffer.alloc(0))]),
  ]);
const jpeg = (width: number, height: number, before: number[] = []): Uint8Array =>
  Uint8Array.from([0xff, 0xd8, ...before, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const refuses = (bytes: Uint8Array, mime: string): void => {
  expect(() => checkLogoPixels(bytes, mime)).toThrow(InvoicingError);
};

describe('logo image check', () => {
  it('takes a normal PNG and JPEG', () => {
    expect(() => checkLogoPixels(png(40, 20), 'image/png')).not.toThrow();
    expect(imagePixelSize(png(40, 20), 'image/png')).toEqual({ width: 40, height: 20 });
    expect(() => checkLogoPixels(jpeg(800, 600), 'image/jpeg')).not.toThrow();
  });

  it('takes an interlaced and a palette PNG whose data fits the header', () => {
    const adam7 = (w: number, h: number): number => {
      // rows of the seven passes: (1 + ceil(w_pass * 3)) * h_pass, for 8-bit RGB
      let total = 0;
      for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const) {
        const pw = Math.ceil((w - x0) / dx);
        const ph = Math.ceil((h - y0) / dy);
        if (pw > 0 && ph > 0) total += ph * (1 + 3 * pw);
      }
      return total;
    };
    const interlaced = Buffer.concat([SIGNATURE, ihdr(13, 9, 8, 2, 1), chunk('IDAT', deflateSync(Buffer.alloc(adam7(13, 9)))), chunk('IEND', Buffer.alloc(0))]);
    expect(() => checkLogoPixels(interlaced, 'image/png')).not.toThrow();
    const palette = Buffer.concat([SIGNATURE, ihdr(10, 10, 4, 3), chunk('PLTE', Buffer.alloc(48)), chunk('IDAT', deflateSync(Buffer.alloc(10 * (1 + 5)))), chunk('IEND', Buffer.alloc(0))]);
    expect(() => checkLogoPixels(palette, 'image/png')).not.toThrow();
  });

  it('refuses a PNG with a second IHDR that claims a huge size', () => {
    refuses(png(10, 10, { before: [ihdr(30000, 30000)] }), 'image/png');
  });

  it('refuses a PNG whose data inflates beyond what its header promises', () => {
    // 100 MB of zeros is a few kilobytes of zlib
    const bomb = deflateSync(Buffer.alloc(100 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(200 * 1024);
    refuses(png(10, 10, { idat: bomb }), 'image/png');
  });

  it('refuses damaged data, a truncated chunk, a missing IEND and bad header fields', () => {
    refuses(png(10, 10, { idat: Buffer.from('not zlib at all') }), 'image/png');
    refuses(png(10, 10).subarray(0, 40), 'image/png');
    refuses(png(10, 10, { end: false }), 'image/png');
    refuses(Buffer.concat([SIGNATURE, ihdr(10, 10, 7, 2), chunk('IDAT', deflateSync(Buffer.alloc(310))), chunk('IEND', Buffer.alloc(0))]), 'image/png');
    refuses(Buffer.concat([SIGNATURE, ihdr(10, 10, 8, 5), chunk('IDAT', deflateSync(Buffer.alloc(310))), chunk('IEND', Buffer.alloc(0))]), 'image/png');
    refuses(Buffer.concat([SIGNATURE, ihdr(10, 10, 8, 2, 2), chunk('IDAT', deflateSync(Buffer.alloc(310))), chunk('IEND', Buffer.alloc(0))]), 'image/png');
    refuses(Buffer.concat([SIGNATURE, chunk('IDAT', deflateSync(Buffer.alloc(310))), ihdr(10, 10), chunk('IEND', Buffer.alloc(0))]), 'image/png');
  });

  it('refuses a JPEG with 0xFFCC or 0xFFC8 before a small frame, as PDFKit would read those as the frame', () => {
    // a segment of length 0x0011 (its own two bytes plus 15) in front of the real frame
    const segment = (marker: number): number[] => [0xff, marker, 0x00, 0x11, 8, 0xff, 0xff, 0x40, 0x00, 0x00, 0x00, 3, 1, 0, 0, 0, 0, 0, 0];
    expect(jpegFrame(jpeg(10, 10))).toMatchObject({ width: 10, height: 10, components: 3 });
    expect(jpegFrame(jpeg(10, 10, segment(0xcc)))).toBeUndefined();
    expect(jpegFrame(jpeg(10, 10, segment(0xc8)))).toBeUndefined();
    refuses(jpeg(10, 10, segment(0xcc)), 'image/jpeg');
    refuses(jpeg(10, 10, segment(0xc8)), 'image/jpeg');
    // a Huffman table (0xC4) in front is skipped and the real frame is read
    expect(jpegFrame(jpeg(10, 10, segment(0xc4)))).toMatchObject({ width: 10, height: 10 });
  });
});

describe('letter paper image check', () => {
  it('lets a page through that is too large for a logo, and has a limit of its own', () => {
    // A4 at 400 dpi
    expect(() => checkImagePixels(png(3307, 4677), 'image/png', 'letter_paper')).not.toThrow();
    expect(() => checkImagePixels(png(3307, 4677), 'image/png', 'logo')).toThrow(InvoicingError);
    expect(() => checkImagePixels(jpeg(6000, 5000), 'image/jpeg', 'letter_paper')).toThrow(expect.objectContaining({ code: 'letter_paper_too_large' }));
  });

  it('refuses compressed data that inflates to more than the header says', () => {
    expect(() => checkImagePixels(png(40, 20, { idat: deflateSync(Buffer.alloc(5_000_000)) }), 'image/png', 'letter_paper')).toThrow(InvoicingError);
  });
});

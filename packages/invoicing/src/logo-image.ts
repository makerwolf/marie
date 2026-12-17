/**
 * The facts about a logo image that are read from its bytes without decoding it: type limits and pixel size.
 * PDFKit inflates a PNG or JPEG in the server process, so a small file that says it is 30000 x 30000 pixels must never reach it.
 */
import { inflateSync } from 'node:zlib';
import { InvoicingError } from './errors.js';

/** The largest logo file: it is stored once but read for every page that is rendered. */
export const MAX_LOGO_BYTES = 1024 * 1024;
export const LOGO_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg']);
/** The largest side of a logo and its largest number of pixels (a 16-megapixel RGBA image inflates to 64 MB). */
export const MAX_LOGO_SIDE = 4096;
export const MAX_LOGO_PIXELS = 16_000_000;
/**
 * The largest letter paper file (ADR-0050 slice 6). A full page at 150 to 300 dpi is 1240 x 1754 to 2480 x 3508 pixels: as a JPEG 0.3 to 3 MB, as a PNG of
 * a mostly white letterhead 0.1 to 2 MB. 5 MB leaves room for a photographic paper; the file is read, and embedded once per document, for every page rendered.
 */
export const MAX_LETTER_PAPER_BYTES = 5 * 1024 * 1024;
/** The most pixels a letter paper may have (25 million: A4 at 600 dpi is 35, at 300 dpi 8.7), as decoding takes memory in proportion, and its largest side. */
export const MAX_LETTER_PAPER_PIXELS = 25_000_000;
export const MAX_LETTER_PAPER_SIDE = 8192;

/** What an image is used for: a logo (or a further image of a layout), or a letter paper that fills the page and may be larger. */
export type ImagePurpose = 'logo' | 'letter_paper';

/** PDFKit's list of start-of-frame markers (pdfkit/js/pdfkit.js, `MARKERS`); it takes size and channels from the first one it meets. */
const PDFKIT_FRAME_MARKERS: ReadonlySet<number> = new Set([0xffc0, 0xffc1, 0xffc2, 0xffc3, 0xffc5, 0xffc6, 0xffc7, 0xffc8, 0xffc9, 0xffca, 0xffcb, 0xffcc, 0xffcd, 0xffce, 0xffcf]);

/**
 * Colour components and size of a JPEG; undefined when there is none or the file is odd.
 * It walks the file exactly as PDFKit does (skip to the next 0xFF, read two marker bytes, skip the length), so the frame read here is
 * the frame PDFKit reads. PDFKit also takes 0xFFC8 and 0xFFCC (JPEG extension, arithmetic conditioning) as frames; no real logo has
 * them before its frame, so such a file is refused instead of guessing which frame a decoder would use.
 */
export function jpegFrame(bytes: Uint8Array): { readonly components: number; readonly width: number; readonly height: number } | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  let at = 2;
  while (at < bytes.length) {
    while (at < bytes.length && bytes[at] !== 0xff) at += 1;
    if (at + 1 >= bytes.length) return undefined;
    const marker = ((bytes[at] as number) << 8) | (bytes[at + 1] as number);
    at += 2;
    if (PDFKIT_FRAME_MARKERS.has(marker)) {
      if (marker === 0xffc8 || marker === 0xffcc) return undefined;
      if (at + 8 > bytes.length) return undefined;
      return {
        components: bytes[at + 7] as number,
        height: ((bytes[at + 3] as number) << 8) | (bytes[at + 4] as number),
        width: ((bytes[at + 5] as number) << 8) | (bytes[at + 6] as number),
      };
    }
    if (at + 1 >= bytes.length) return undefined;
    at += ((bytes[at] as number) << 8) | (bytes[at + 1] as number);
  }
  return undefined;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Allowed bit depths per PNG colour type, and the samples per pixel of each. */
const PNG_DEPTHS: Readonly<Record<number, readonly number[]>> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const PNG_SAMPLES: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** The most an image may inflate to: its largest pixel count in 8-bit RGBA plus its filter bytes (and a little room for interlacing). */
const maxInflatedBytes = (pixels: number, side: number): number => 4 * pixels + 64 * side;

interface PngFacts {
  readonly width: number;
  readonly height: number;
  readonly bitsPerPixel: number;
  readonly interlaced: boolean;
  readonly idat: readonly Uint8Array[];
}

/**
 * The whole chunk stream of a PNG, checked the way png-js reads it: it walks every chunk to IEND and lets each IHDR overwrite the size,
 * so reading the first chunk only is not enough. IHDR must come first, once, with its 13 bytes; every chunk must lie inside the file;
 * IEND must be there. CRCs are not checked (png-js does not either). Undefined when anything is wrong.
 */
function readPng(bytes: Uint8Array): PngFacts | undefined {
  if (bytes.length < 8 || PNG_SIGNATURE.some((value, index) => bytes[index] !== value)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let header: Omit<PngFacts, 'idat'> | undefined;
  const idat: Uint8Array[] = [];
  for (;;) {
    if (at + 8 > bytes.length) return undefined;
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4] as number, bytes[at + 5] as number, bytes[at + 6] as number, bytes[at + 7] as number);
    const data = at + 8;
    if (length > bytes.length - data - 4) return undefined;
    if (header === undefined) {
      if (type !== 'IHDR' || length !== 13) return undefined;
      const width = view.getUint32(data);
      const height = view.getUint32(data + 4);
      const depth = bytes[data + 8] as number;
      const colorType = bytes[data + 9] as number;
      const interlace = bytes[data + 12] as number;
      if (width < 1 || height < 1 || width > 0x7fffffff || height > 0x7fffffff) return undefined;
      if (!(PNG_DEPTHS[colorType] ?? []).includes(depth)) return undefined;
      if (bytes[data + 10] !== 0 || bytes[data + 11] !== 0 || (interlace !== 0 && interlace !== 1)) return undefined;
      header = { width, height, bitsPerPixel: depth * (PNG_SAMPLES[colorType] as number), interlaced: interlace === 1 };
    } else if (type === 'IHDR') {
      return undefined;
    } else if (type === 'IDAT') {
      idat.push(bytes.subarray(data, data + length));
    } else if (type === 'IEND') {
      return idat.length === 0 ? undefined : { ...header, idat };
    }
    at = data + length + 4;
  }
}

/** The bytes the filtered scanlines of a PNG take once inflated (one filter byte and the padded row, per row, per Adam7 pass if interlaced). */
function inflatedSize(png: PngFacts): number {
  const rows = (width: number, height: number): number => (width < 1 || height < 1 ? 0 : height * (1 + Math.ceil((width * png.bitsPerPixel) / 8)));
  if (!png.interlaced) return rows(png.width, png.height);
  const passes: readonly (readonly [number, number, number, number])[] = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  return passes.reduce((sum, [x0, y0, dx, dy]) => sum + rows(Math.ceil((png.width - x0) / dx), Math.ceil((png.height - y0) / dy)), 0);
}

/**
 * Width and height of a PNG (after its whole chunk stream is checked) or a JPEG; undefined when unreadable.
 * Needs no inflating: a PNG's compressed data is checked by `checkLogoPixels`.
 */
export function imagePixelSize(bytes: Uint8Array, mime: string): { readonly width: number; readonly height: number } | undefined {
  if (mime === 'image/png') {
    const png = readPng(bytes);
    return png === undefined ? undefined : { width: png.width, height: png.height };
  }
  if (mime === 'image/jpeg') {
    const frame = jpegFrame(bytes);
    return frame === undefined ? undefined : { width: frame.width, height: frame.height };
  }
  return undefined;
}

/**
 * Refuses an image whose side or pixel count is too large to inflate safely, or whose size cannot be read.
 * For a PNG it also inflates the data here with an output limit of what the header promises: png-js inflates with no limit, so a
 * few kilobytes of zlib could otherwise fill the server's memory. This runs when a logo is stored and at each render.
 */
export function checkImagePixels(bytes: Uint8Array, mime: string, purpose: ImagePurpose): void {
  checkImageDimensions(bytes, mime, purpose);
  if (mime !== 'image/png') return;
  const paper = purpose === 'letter_paper';
  const what = paper ? 'letter paper' : 'logo';
  const maxPixels = paper ? MAX_LETTER_PAPER_PIXELS : MAX_LOGO_PIXELS;
  const maxSide = paper ? MAX_LETTER_PAPER_SIDE : MAX_LOGO_SIDE;
  const png = readPng(bytes) as PngFacts;
  const expected = inflatedSize(png);
  if (expected > maxInflatedBytes(maxPixels, maxSide)) throw new InvoicingError('unsupported_logo', `This ${what} image would take too much memory to draw. Scale it down or save it with fewer bits per pixel.`);
  try {
    inflateSync(Buffer.concat(png.idat), { maxOutputLength: Math.max(expected, 1) });
  } catch {
    throw new InvoicingError('unsupported_logo', `The image data of this ${what} is damaged or larger than its header says. Save it again as a normal PNG.`);
  }
}

/**
 * The size part of `checkImagePixels`, without inflating anything (it reads the header only): refuses an image whose side or pixel count is too large for its
 * purpose, or whose size cannot be read. It is what a choice of the image checks (a letter paper stored as a file must not become a logo); the render checks the data too.
 */
export function checkImageDimensions(bytes: Uint8Array, mime: string, purpose: ImagePurpose): void {
  const paper = purpose === 'letter_paper';
  const what = paper ? 'letter paper' : 'logo';
  const maxSide = paper ? MAX_LETTER_PAPER_SIDE : MAX_LOGO_SIDE;
  const maxPixels = paper ? MAX_LETTER_PAPER_PIXELS : MAX_LOGO_PIXELS;
  const size = imagePixelSize(bytes, mime);
  if (size === undefined || size.width < 1 || size.height < 1) throw new InvoicingError('unsupported_logo', `The size of this ${what} image cannot be read. Save it as a normal PNG or JPEG.`);
  if (size.width > maxSide || size.height > maxSide || size.width * size.height > maxPixels) {
    throw new InvoicingError(
      paper ? 'letter_paper_too_large' : 'unsupported_logo',
      `The ${what} is ${size.width} x ${size.height} pixels; at most ${maxSide} pixels on a side and ${maxPixels / 1_000_000} million pixels in all are allowed. ${paper ? 'A4 at 300 dpi is 2480 x 3508.' : 'Scale it down.'}`,
    );
  }
}

export const checkLogoPixels = (bytes: Uint8Array, mime: string): void => checkImagePixels(bytes, mime, 'logo');

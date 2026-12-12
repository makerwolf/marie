/**
 * The facts about a logo image that are read from its bytes without decoding it: type limits and pixel size.
 * PDFKit inflates a PNG or JPEG in the server process, so a small file that says it is 30000 x 30000 pixels must never reach it.
 */
import { sniffMimeType } from '@marie/files';
import { InvoicingError } from './errors.js';

/** The largest logo file: it is stored once but read for every page that is rendered. */
export const MAX_LOGO_BYTES = 1024 * 1024;
export const LOGO_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg']);
/** The largest side of a logo and its largest number of pixels (a 16-megapixel RGBA image inflates to 64 MB). */
export const MAX_LOGO_SIDE = 4096;
export const MAX_LOGO_PIXELS = 16_000_000;

/** Colour components and size of a JPEG from its start-of-frame marker; undefined when there is none. */
export function jpegFrame(bytes: Uint8Array): { readonly components: number; readonly width: number; readonly height: number } | undefined {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] as number;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Start of frame (baseline, extended, progressive, ...), not the Huffman table, the JPEG extension or the arithmetic conditioning.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return {
        components: bytes[at + 9] as number,
        height: ((bytes[at + 5] as number) << 8) | (bytes[at + 6] as number),
        width: ((bytes[at + 7] as number) << 8) | (bytes[at + 8] as number),
      };
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    at += 2 + (((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number));
  }
  return undefined;
}

/** Width and height of a PNG (its IHDR chunk, which must be the first) or a JPEG; undefined when unreadable. */
export function imagePixelSize(bytes: Uint8Array, mime: string): { readonly width: number; readonly height: number } | undefined {
  if (mime === 'image/png') {
    // 8 signature bytes, then length (4), the type "IHDR" (4), width (4), height (4).
    if (bytes.length < 24) return undefined;
    const type = String.fromCharCode(bytes[12] as number, bytes[13] as number, bytes[14] as number, bytes[15] as number);
    if (type !== 'IHDR' || (((bytes[8] as number) << 24) | ((bytes[9] as number) << 16) | ((bytes[10] as number) << 8) | (bytes[11] as number)) !== 13) return undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (mime === 'image/jpeg') {
    const frame = jpegFrame(bytes);
    return frame === undefined ? undefined : { width: frame.width, height: frame.height };
  }
  return undefined;
}

/** Refuses an image whose side or pixel count is too large to inflate safely, or whose size cannot be read. */
export function checkLogoPixels(bytes: Uint8Array, mime: string): void {
  const size = imagePixelSize(bytes, mime);
  if (size === undefined || size.width < 1 || size.height < 1) throw new InvoicingError('unsupported_logo', 'The size of this logo image cannot be read. Save it as a normal PNG or JPEG.');
  if (size.width > MAX_LOGO_SIDE || size.height > MAX_LOGO_SIDE || size.width * size.height > MAX_LOGO_PIXELS) {
    throw new InvoicingError('unsupported_logo', `The logo is ${size.width} x ${size.height} pixels; at most ${MAX_LOGO_SIDE} pixels on a side and ${MAX_LOGO_PIXELS / 1_000_000} million pixels in all are allowed. Scale it down.`);
  }
}

/**
 * The pixel size of a PNG or JPEG, read from its header (ADR-0050 slice 6: a letter paper is judged by its aspect ratio and refused when huge).
 * Pure and cheap: no image is decoded. The EXIF orientation of a JPEG is not read.
 */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export function imageSize(bytes: Uint8Array): ImageSize | undefined {
  // PNG: signature (8 bytes), then the IHDR chunk: length, "IHDR", width and height as 32-bit big-endian numbers.
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  // JPEG: the start-of-frame marker holds height and width as 16-bit big-endian numbers.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return undefined;
      const marker = bytes[at + 1] as number;
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = ((bytes[at + 5] as number) << 8) | (bytes[at + 6] as number);
        const width = ((bytes[at + 7] as number) << 8) | (bytes[at + 8] as number);
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        at += 2;
        continue;
      }
      at += 2 + (((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number));
    }
  }
  return undefined;
}

/** The height over the width of A4. */
export const A4_RATIO = 297 / 210;

/** How far the height over the width of an image may differ from A4's before a letter paper is flagged (2 %). */
export const LETTER_PAPER_RATIO_TOLERANCE = 0.02;

/** True when the aspect ratio (height over width) is within the tolerance of A4. */
export const isA4Ratio = (size: ImageSize): boolean => Math.abs(size.height / size.width / A4_RATIO - 1) <= LETTER_PAPER_RATIO_TOLERANCE;

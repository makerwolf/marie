/**
 * Page images for the model, all in memory (no temp files).
 *
 * PDFs are rendered with pdfjs-dist onto an @napi-rs/canvas surface (MIT; pdfjs
 * already uses it in Node as its optional dependency). JPEG and PNG pass
 * through unchanged when they are within the size cap and upright; otherwise
 * they are decoded and re-encoded upright and scaled. Other formats are an
 * error. EXIF orientation: @napi-rs/canvas' `loadImage` already applies it
 * (verified in render.test.ts: a JPEG tagged "rotate 90" decodes with swapped
 * width and height); `jpegOrientation` below only decides that a tagged JPEG
 * must be re-encoded, because Ollama's JPEG decoder ignores the tag.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface RenderOptions {
  /** At most this many pages: of a longer document the first `maxPages - 1` and the last one (`selectPages`). */
  readonly maxPages: number;
  /** Render exactly these pages (1-based, ascending) of a PDF instead of the selection; an empty list renders none and only reports the page count. */
  readonly pages?: readonly number[];
  /** Cap for the longer side in pixels. */
  readonly maxLongSide: number;
}

export const DEFAULT_RENDER: RenderOptions = { maxPages: 3, maxLongSide: 1600 };
export const MAX_IMAGE_DIMENSION = 16_384;
export const MAX_IMAGE_PIXELS = 40_000_000;

export interface RenderedPages {
  readonly images: Buffer[];
  /** Pages in the document (PDF) or 1; the true number, also when images of some pages only were made. */
  readonly totalPages: number;
  /** Which pages of the document the images are (1-based, as many as images; ADR-0065). */
  readonly pageNumbers: number[];
}

/**
 * The pages a reader looks at when it can take `maxPages` of `total` (ADR-0065 section 4): all of a document that fits, else the first `maxPages - 1` and
 * the last one (the totals stand at the end); with one page only the first. Ascending, 1-based.
 */
export function selectPages(total: number, maxPages: number): number[] {
  const count = Math.max(0, Math.floor(total));
  const limit = Math.max(1, Math.floor(maxPages));
  if (count <= limit) return Array.from({ length: count }, (_, i) => i + 1);
  if (limit === 1) return [1];
  return [...Array.from({ length: limit - 1 }, (_, i) => i + 1), count];
}

function pdfjsAssetUrl(folder: string): string | undefined {
  try {
    return dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))) + `/${folder}/`;
  } catch {
    return undefined;
  }
}

export type PdfDocument = Awaited<ReturnType<typeof getDocument>['promise']>;

/** The document and what releases it: since pdfjs 6 the loading task is destroyed, not the document. */
export async function openPdf(bytes: Uint8Array): Promise<{ readonly pdf: PdfDocument; readonly destroy: () => Promise<void> }> {
  const standardFontDataUrl = pdfjsAssetUrl('standard_fonts');
  const cMapUrl = pdfjsAssetUrl('cmaps');
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    verbosity: 0,
    ...(standardFontDataUrl === undefined ? {} : { standardFontDataUrl }),
    ...(cMapUrl === undefined ? {} : { cMapUrl, cMapPacked: true }),
  });
  const destroy = (): Promise<void> => task.destroy().catch(() => undefined);
  try {
    return { pdf: await task.promise, destroy };
  } catch (error) {
    await destroy();
    throw error;
  }
}

/** One page (1-based) as a PNG whose longer side is `maxLongSide` pixels. */
export async function renderPdfPageOf(pdf: PdfDocument, pageNumber: number, maxLongSide: number): Promise<Buffer> {
  const page = await pdf.getPage(pageNumber);
  try {
    const base = page.getViewport({ scale: 1 });
    if (!Number.isFinite(base.width) || !Number.isFinite(base.height) || base.width <= 0 || base.height <= 0) {
      throw new Error('invalid PDF page dimensions');
    }
    const scale = maxLongSide / Math.max(base.width, base.height);
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context as never, canvas: canvas as never, viewport }).promise;
    return canvas.toBuffer('image/png');
  } finally {
    page.cleanup();
  }
}

export async function renderPdf(bytes: Uint8Array, options: RenderOptions): Promise<RenderedPages> {
  const { pdf, destroy } = await openPdf(bytes);
  try {
    const images: Buffer[] = [];
    const pageNumbers = options.pages === undefined ? selectPages(pdf.numPages, options.maxPages) : options.pages.filter((n) => Number.isInteger(n) && n >= 1 && n <= pdf.numPages);
    for (const n of pageNumbers) images.push(await renderPdfPageOf(pdf, n, options.maxLongSide));
    return { images, totalPages: pdf.numPages, pageNumbers };
  } finally {
    await destroy();
  }
}

/** Number of pages of a PDF; throws when it cannot be opened (broken, encrypted). */
export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const { pdf, destroy } = await openPdf(bytes);
  try {
    return pdf.numPages;
  } finally {
    await destroy();
  }
}

/** A single page (1-based) of a PDF as a PNG; throws when the PDF cannot be opened or the page does not exist. */
export async function renderPdfPage(bytes: Uint8Array, pageNumber: number, maxLongSide: number): Promise<Buffer> {
  const { pdf, destroy } = await openPdf(bytes);
  try {
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdf.numPages) throw new Error('page out of range');
    return await renderPdfPageOf(pdf, pageNumber, maxLongSide);
  } finally {
    await destroy();
  }
}

/** EXIF orientation (1 to 8) of a JPEG; 1 when absent or unreadable. */
export function jpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (view.getUint8(offset) !== 0xff) return 1;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xda || marker === 0xd9) return 1; // start of scan / end: no EXIF before it
    const length = view.getUint16(offset + 2);
    if (length < 2) return 1;
    const segmentEnd = Math.min(bytes.length, offset + 2 + length);
    if (marker === 0xe1 && offset + 10 <= segmentEnd && view.getUint32(offset + 4) === 0x45786966 /* Exif */) {
      const tiff = offset + 10;
      if (tiff + 8 > segmentEnd) return 1;
      const byteOrder = view.getUint16(tiff);
      if (byteOrder !== 0x4949 && byteOrder !== 0x4d4d) return 1;
      const little = byteOrder === 0x4949;
      const ifdOffset = view.getUint32(tiff + 4, little);
      const ifd = tiff + ifdOffset;
      if (ifd < tiff || ifd + 2 > segmentEnd) return 1;
      const entries = view.getUint16(ifd, little);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > segmentEnd) return 1;
        if (view.getUint16(entry, little) === 0x0112) {
          const value = view.getUint16(entry + 8, little);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    offset += 2 + length;
  }
  return 1;
}

export function imageKind(bytes: Uint8Array): 'jpeg' | 'png' | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  return null;
}

function isSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

/** Parse pixel dimensions from PNG IHDR or JPEG SOF header without decompressing pixel data. */
export function imageDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  const kind = imageKind(bytes);
  if (kind === null) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (kind === 'png') {
    if (
      bytes.length < 24 ||
      view.getUint32(0) !== 0x89504e47 ||
      view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(12) !== 0x49484452
    ) {
      return null;
    }
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset++]!;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (offset + 2 > bytes.length) return null;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (isSofMarker(marker)) {
      if (length < 7) return null;
      const height = view.getUint16(offset + 3);
      const width = view.getUint16(offset + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

export async function prepareImage(bytes: Uint8Array, options: RenderOptions): Promise<RenderedPages> {
  const kind = imageKind(bytes);
  if (kind === null) throw new Error('unsupported image format (only JPEG and PNG)');
  const dims = imageDimensions(bytes);
  if (dims === null) throw new Error('unreadable image dimensions');
  if (dims.width > MAX_IMAGE_DIMENSION || dims.height > MAX_IMAGE_DIMENSION || dims.width * dims.height > MAX_IMAGE_PIXELS) {
    throw new Error(`image dimensions ${dims.width}x${dims.height} exceed limit`);
  }
  const orientation = kind === 'jpeg' ? jpegOrientation(bytes) : 1;
  const image = await loadImage(Buffer.from(bytes));
  if (image.width > MAX_IMAGE_DIMENSION || image.height > MAX_IMAGE_DIMENSION || image.width * image.height > MAX_IMAGE_PIXELS) {
    throw new Error(`image dimensions ${image.width}x${image.height} exceed limit`);
  }
  const longSide = Math.max(image.width, image.height);
  if (orientation === 1 && longSide <= options.maxLongSide) return { images: [Buffer.from(bytes)], totalPages: 1, pageNumbers: [1] };
  const scale = Math.min(1, options.maxLongSide / longSide);
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { images: [kind === 'jpeg' ? canvas.toBuffer('image/jpeg', 90) : canvas.toBuffer('image/png')], totalPages: 1, pageNumbers: [1] };
}

export async function renderPages(bytes: Uint8Array, mimeType: string, options: RenderOptions): Promise<RenderedPages> {
  if (mimeType === 'application/pdf') return renderPdf(bytes, options);
  if (mimeType === 'image/jpeg' || mimeType === 'image/png') return prepareImage(bytes, options);
  throw new Error(`unsupported file type ${mimeType}`);
}

/** One file of a document of several files (ADR-0065): a PDF or a JPEG or PNG. */
export interface DocumentFile {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  /** A PDF only: the pages of the file that belong to the document (1-based, inclusive); absent: all (ADR-0066). The other pages are neither counted nor read. */
  readonly pages?: { readonly from: number; readonly to: number } | undefined;
}

/** What `renderDocument` needs of a PDF: the same as the PDF port of the extractors (in this process or in a child). */
export interface RenderPort {
  render(bytes: Uint8Array, options: RenderOptions): Promise<RenderedPages>;
}

/**
 * The page images of a document of several files, read as one document with its pages counted through (a PDF has its own pages, a photo is one page). It
 * takes the pages `selectPages` names over the whole and opens only the files that hold one of them (a PDF once to count its pages, once more for its
 * pages); the 20 photos of a long receipt are not all decoded. `totalPages` is the count of all pages.
 */
export async function renderDocument(files: readonly DocumentFile[], options: RenderOptions, port: RenderPort): Promise<RenderedPages> {
  const counts: number[] = [];
  for (const file of files) {
    if (file.mimeType === 'application/pdf' && file.pages !== undefined) {
      // the range names the pages of the document; one that reaches past the end of the file is cut to it
      const total = (await port.render(file.bytes, { ...options, pages: [] })).totalPages;
      counts.push(Math.max(0, Math.min(file.pages.to, total) - file.pages.from + 1));
    } else if (file.mimeType === 'application/pdf') counts.push((await port.render(file.bytes, { ...options, pages: [] })).totalPages);
    else if (file.mimeType === 'image/jpeg' || file.mimeType === 'image/png') counts.push(1);
    else throw new Error(`unsupported file type ${file.mimeType}`);
  }
  const total = counts.reduce((sum, count) => sum + count, 0);
  const wanted = selectPages(total, options.maxPages);
  const images: Buffer[] = [];
  const pageNumbers: number[] = [];
  let first = 1;
  for (const [index, file] of files.entries()) {
    const count = counts[index] as number;
    const local = wanted.filter((n) => n >= first && n < first + count).map((n) => n - first + 1);
    if (local.length > 0) {
      const offset = file.mimeType === 'application/pdf' && file.pages !== undefined ? file.pages.from - 1 : 0;
      const rendered = file.mimeType === 'application/pdf' ? await port.render(file.bytes, { ...options, pages: local.map((n) => n + offset) }) : await prepareImage(file.bytes, options);
      images.push(...rendered.images);
      for (const n of local) pageNumbers.push(first + n - 1);
    }
    first += count;
  }
  return { images, totalPages: total, pageNumbers };
}

/**
 * The fast preview of the layout editor (ADR-0050 "As built (fast preview, 2026-12-16)"): the page is drawn by the very code that draws the PDF
 * (`renderInvoicePdf`), but the drawing calls are recorded as a draw list that a browser paints on a canvas in one go. There is no second layout
 * engine: every position comes from the same run of the same code, with the same fonts, kerning and line breaks.
 *
 * The recorder is attached to the PDFKit document of the page and wraps its drawing methods on that instance only. It reads what pdfkit decides (the
 * start of a text run from its text matrix, the glyphs and their advances from the font's layout, the final matrix of an image) and changes nothing:
 * every wrapped call is passed on, and a document without a recorder is not touched at all (the golden tests hold the bytes).
 *
 * Coordinates are points from the top-left corner of the page, as pdfkit's own drawing space. Text is a run of glyph ids with x offsets; the outline of
 * each glyph is stored once in `glyphs` (SVG path data, 1000 units to the em, y pointing down), so no font file has to reach the browser (an own font
 * of the organization included).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PAGE_HEIGHT, PAGE_WIDTH } from './invoice-metrics.js';
import { renderIssuedInvoice, type DrawHooks, type PrintLogo } from './invoice-pdf.js';

const require = createRequire(import.meta.url);
const fontkit = require('fontkit') as { create(buffer: Buffer): unknown };

/** One drawing operation. The order of the operations of a page is the order of drawing. */
export type DrawOp =
  /** `save`: push the state (transform, colours, line width). */
  | { t: 'q' }
  /** `restore`. */
  | { t: 'Q' }
  /** Multiply the current transform by this matrix (a, b, c, d, e, f as in `CanvasRenderingContext2D.transform`). */
  | { t: 'm'; m: number[] }
  /** Fill a path (SVG path data) with a colour. */
  | { t: 'f'; d: string; c: string }
  /** Stroke a path with a colour and a line width. */
  | { t: 's'; d: string; c: string; w: number }
  /** A run of text: the baseline starts at (`x`, `y`), `s` is the size in points, `g` the glyph ids (keys of `glyphs`) and `d` the x offset of each glyph from `x` (`dy`: its y offset, only when a glyph has one). */
  | { t: 'x'; x: number; y: number; s: number; c: string; g: number[]; d: number[]; dy?: number[] }
  /** An image (a key of `images`) into the unit square of the current transform, as PDF draws an image (the bottom edge of the image on y = 0 of the square, y pointing up: flipped by the client). */
  | { t: 'i'; k: string };

export interface DrawingImage {
  mimeType: string;
  /** The bytes as base64; null where the caller said it has the image already (`knownImages`). */
  contentBase64: string | null;
}

/** What `drawInvoice` returns: everything a browser needs to paint the pages. */
export interface Drawing {
  widthPt: number;
  heightPt: number;
  pages: Array<{ ops: DrawOp[] }>;
  /** The outline of each glyph the text runs use, by the id the runs hold: SVG path data, 1000 units to the em, y pointing down; one entry per glyph of a font. */
  glyphs: Record<string, string>;
  /** The images the pages draw, by the sha256 of their bytes (an image used on several pages or places is here once). */
  images: Record<string, DrawingImage>;
}

export interface DrawInput {
  readonly printable: Parameters<typeof renderIssuedInvoice>[0]['printable'];
  readonly createdAt: Date;
  readonly logo?: PrintLogo | undefined;
  readonly letterPaper?: PrintLogo | undefined;
  readonly letterPaperFollowing?: PrintLogo | undefined;
  readonly layout?: Parameters<typeof renderIssuedInvoice>[0]['layout'];
  readonly ownFonts?: Parameters<typeof renderIssuedInvoice>[0]['ownFonts'];
  readonly extraImages?: Readonly<Record<string, PrintLogo>> | undefined;
  readonly report?: Parameters<typeof renderIssuedInvoice>[0]['report'];
  /** Images the caller has already (sha256): their bytes stay out of the result. */
  readonly knownImages?: readonly string[] | undefined;
}

/** Fonts of the product, parsed once (pdfkit takes a parsed font in place of a path); parsing is most of the time of a drawing. */
const parsedFonts = new Map<string, unknown>();
const MAX_PARSED_FONTS = 48;
function loadFont(path: string): unknown {
  const known = parsedFonts.get(path);
  if (known !== undefined) return known;
  const parsed = fontkit.create(readFileSync(path));
  // A collection or an unreadable file is left to pdfkit (it reports it as before).
  if (typeof (parsed as { layout?: unknown }).layout !== 'function') return path;
  if (parsedFonts.size >= MAX_PARSED_FONTS) parsedFonts.delete(parsedFonts.keys().next().value as string);
  parsedFonts.set(path, parsed);
  return parsed;
}

/**
 * The bytes of a JPEG without its EXIF segments, any other image as it is. PDFKit turns a JPEG by its EXIF orientation itself (the recorded matrices hold the turn);
 * a browser would turn it a second time when it decodes the file (`imageOrientation: 'none'` does not keep Chromium from it).
 */
export function withoutExif(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  let kept = 2;
  // Walks the segments up to the start of the scan (0xDA). 0xFF fill bytes before a marker and markers without a length (0x01, 0xD0 to 0xD8) are passed over;
  // a length that is below 2 or runs past the end ends the walk, and the rest is kept as it is. Only an APP1 segment that starts with "Exif\0\0" is dropped (XMP is APP1 too).
  while (at + 1 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] as number;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xda) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    if (at + 4 > bytes.length) break;
    const length = ((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) break;
    const isExif =
      marker === 0xe1 && length >= 8 && bytes[at + 4] === 0x45 && bytes[at + 5] === 0x78 && bytes[at + 6] === 0x69 && bytes[at + 7] === 0x66 && bytes[at + 8] === 0x00 && bytes[at + 9] === 0x00;
    if (isExif) {
      if (at > kept) parts.push(bytes.subarray(kept, at));
      kept = end;
    }
    at = end;
  }
  parts.push(bytes.subarray(kept));
  return Buffer.concat(parts);
}

/** The loosely typed parts of pdfkit that the recorder touches. */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface PathCommand {
  readonly command: string;
  readonly args: readonly number[];
}

const num = (value: number): string => String(Math.round(value * 100) / 100 + 0);
const unit = (value: number): number => Math.round(value * 100) / 100 + 0;

/** The outline of a glyph as path data in 1000 units to the em, y pointing down; empty for a glyph that draws nothing (a space). */
function outlineOf(glyph: { readonly path?: { readonly commands: readonly PathCommand[] } }, unitsPerEm: number): string {
  const commands = glyph.path?.commands ?? [];
  const f = 1000 / unitsPerEm;
  const at = (value: number): number => Math.round(value * f * 10) / 10 + 0;
  const out: string[] = [];
  for (const { command, args } of commands) {
    const [a = 0, b = 0, c = 0, d = 0, e = 0, g = 0] = args;
    if (command === 'moveTo') out.push(`M${at(a)} ${at(-b)}`);
    else if (command === 'lineTo') out.push(`L${at(a)} ${at(-b)}`);
    else if (command === 'quadraticCurveTo') out.push(`Q${at(a)} ${at(-b)} ${at(c)} ${at(-d)}`);
    else if (command === 'bezierCurveTo') out.push(`C${at(a)} ${at(-b)} ${at(c)} ${at(-d)} ${at(e)} ${at(-g)}`);
    else if (command === 'closePath') out.push('Z');
  }
  return out.join('');
}

interface GraphicsState {
  fill: string;
  stroke: string;
  width: number;
}

interface PageRecord {
  readonly ops: DrawOp[];
  state: GraphicsState;
  readonly stack: GraphicsState[];
}

const colorOf = (color: unknown): string | undefined => {
  if (typeof color === 'string') return color;
  if (Array.isArray(color) && color.length === 3 && color.every((part) => typeof part === 'number')) return `rgb(${color.join(',')})`;
  return undefined;
};

class Recorder implements DrawHooks {
  private readonly pages: PageRecord[] = [];
  private current: PageRecord;
  private readonly glyphIds = new Map<unknown, Map<number, number>>();
  private readonly glyphs: Record<string, string> = {};
  private nextGlyph = 1;
  private readonly sources = new WeakMap<object, string>();
  private readonly images = new Map<string, { mimeType: string; bytes: Uint8Array }>();
  private path = '';
  private inText = 0;
  private inPageAdd = 0;
  private bufferStart = 0;

  constructor() {
    this.current = this.newPage();
  }

  private newPage(): PageRecord {
    const page: PageRecord = { ops: [], state: { fill: '#000000', stroke: '#000000', width: 1 }, stack: [] };
    this.pages.push(page);
    return page;
  }

  loadFont(path: string): unknown {
    return loadFont(path);
  }

  imageOpened(image: object, source: PrintLogo): void {
    if (this.sources.has(image)) return;
    const hash = createHash('sha256').update(source.bytes).digest('hex');
    this.sources.set(image, hash);
    if (!this.images.has(hash)) this.images.set(hash, { mimeType: source.mimeType, bytes: source.bytes });
  }

  attach(doc: PDFKit.PDFDocument): void {
    const d = doc as Any;
    // The first page exists already (pdfkit adds it in its constructor, with its flip of the page); the buffer starts at page 0 of the document.
    this.bufferStart = d._pageBufferStart ?? 0;
    const wrap = (name: string, around: (original: (...args: Any[]) => Any, args: Any[]) => Any): void => {
      const original = d[name] as (...args: Any[]) => Any;
      d[name] = function (this: unknown, ...args: Any[]): Any {
        return around((...inner: Any[]) => original.apply(d, inner), args);
      };
    };
    const record = (op: DrawOp): void => {
      if (this.inText === 0 && this.inPageAdd === 0) this.current.ops.push(op);
    };

    // The flip pdfkit writes at the start of a page is not recorded: the record starts in the top-left space of the page.
    wrap('addPage', (original, args) => {
      this.inPageAdd += 1;
      let result: Any;
      try {
        result = original(...args);
      } finally {
        this.inPageAdd -= 1;
      }
      this.current = this.newPage();
      this.path = '';
      return result;
    });
    wrap('switchToPage', (original, args) => {
      const result = original(...args);
      const index = (args[0] as number) - this.bufferStart;
      const page = this.pages[index];
      if (page !== undefined) this.current = page;
      this.path = '';
      return result;
    });

    wrap('save', (original, args) => {
      this.current.stack.push({ ...this.current.state });
      record({ t: 'q' });
      return original(...args);
    });
    wrap('restore', (original, args) => {
      this.current.state = this.current.stack.pop() ?? this.current.state;
      record({ t: 'Q' });
      return original(...args);
    });
    wrap('transform', (original, args) => {
      const [a, b, c, e, f, g] = args as number[];
      // pdfkit skips the identity: so does the record.
      if (!(a === 1 && b === 0 && c === 0 && e === 1 && f === 0 && g === 0)) record({ t: 'm', m: (args as number[]).slice(0, 6).map((value) => Math.round(value * 1e6) / 1e6) });
      return original(...args);
    });
    wrap('fillColor', (original, args) => {
      const color = colorOf(args[0]);
      if (color !== undefined) this.current.state.fill = color;
      return original(...args);
    });
    wrap('strokeColor', (original, args) => {
      const color = colorOf(args[0]);
      if (color !== undefined) this.current.state.stroke = color;
      return original(...args);
    });
    wrap('lineWidth', (original, args) => {
      this.current.state.width = args[0] as number;
      return original(...args);
    });
    wrap('moveTo', (original, args) => {
      this.path += `M${num(args[0])} ${num(args[1])}`;
      return original(...args);
    });
    wrap('lineTo', (original, args) => {
      this.path += `L${num(args[0])} ${num(args[1])}`;
      return original(...args);
    });
    wrap('bezierCurveTo', (original, args) => {
      this.path += `C${(args as number[]).map(num).join(' ')}`;
      return original(...args);
    });
    wrap('quadraticCurveTo', (original, args) => {
      this.path += `Q${(args as number[]).map(num).join(' ')}`;
      return original(...args);
    });
    wrap('closePath', (original, args) => {
      this.path += 'Z';
      return original(...args);
    });
    wrap('rect', (original, args) => {
      const [x, y, w, h] = args as number[];
      this.path += `M${num(x!)} ${num(y!)}h${num(w!)}v${num(h!)}h${num(-w!)}Z`;
      return original(...args);
    });
    wrap('fill', (original, args) => {
      // `fill(color)` sets the colour through `fillColor`, which is wrapped above.
      const result = original(...args);
      if (this.path !== '') record({ t: 'f', d: this.path, c: this.current.state.fill });
      this.path = '';
      return result;
    });
    wrap('stroke', (original, args) => {
      const result = original(...args);
      if (this.path !== '') record({ t: 's', d: this.path, c: this.current.state.stroke, w: this.current.state.width });
      this.path = '';
      return result;
    });
    wrap('image', (original, args) => {
      const hash = typeof args[0] === 'object' && args[0] !== null ? this.sources.get(args[0] as object) : undefined;
      // Its own save, transforms and restore are recorded as any others; the image itself is the one operation in between.
      if (hash === undefined) return original(...args);
      const before = this.current.ops.length;
      const result = original(...args);
      // The `Do` of the image stands before the last restore pdfkit made.
      const ops = this.current.ops;
      const last = ops.length - 1;
      if (ops.length > before && ops[last]?.t === 'Q') ops.splice(last, 0, { t: 'i', k: hash });
      return result;
    });
    wrap('_fragment', (original, args) => this.fragment(d, original, args));
  }

  /** A run of text: the geometry is the one pdfkit wrote (start of the baseline, from its text matrix) and the glyphs and advances it used (from the font's layout). */
  private fragment(d: Any, original: (...args: Any[]) => Any, args: Any[]): Any {
    const font = d._font as Any;
    const size = d._fontSize as number;
    if (font === null || font === undefined || typeof font.layout !== 'function' || font.font === undefined) return original(...args);
    const captured: Array<{ glyph: Any; position: Any }> = [];
    const hadLayout = Object.prototype.hasOwnProperty.call(font, 'layout');
    const ownLayout = font.layout as (...inner: Any[]) => Any;
    font.layout = function (this: unknown, text: string, features: unknown, onlyWidth?: boolean): Any {
      const run = ownLayout.call(font, text, features, onlyWidth);
      if (!onlyWidth) run.glyphs.forEach((glyph: Any, index: number) => captured.push({ glyph, position: run.positions[index] }));
      return run;
    };
    const hadAdd = Object.prototype.hasOwnProperty.call(d, 'addContent');
    const ownAdd = d.addContent as (content: string) => Any;
    let matrix: [number, number] | undefined;
    d.addContent = function (this: unknown, content: string): Any {
      if (matrix === undefined) {
        const found = /^1 0 0 1 (\S+) (\S+) Tm$/.exec(content);
        if (found !== null) matrix = [Number(found[1]), Number(found[2])];
      }
      return ownAdd.call(d, content);
    };
    this.inText += 1;
    let result: Any;
    try {
      result = original(...args);
    } finally {
      this.inText -= 1;
      if (hadLayout) font.layout = ownLayout;
      else delete font.layout;
      if (hadAdd) d.addContent = ownAdd;
      else delete d.addContent;
    }
    if (matrix === undefined || captured.length === 0) return result;
    const fontKey = font.font as object;
    let ids = this.glyphIds.get(fontKey);
    if (ids === undefined) {
      ids = new Map();
      this.glyphIds.set(fontKey, ids);
    }
    const perUnit = size / 1000;
    const g: number[] = [];
    const dx: number[] = [];
    const dy: number[] = [];
    let moved = false;
    let pen = 0;
    for (const { glyph, position } of captured) {
      let id = ids.get(glyph.id as number);
      if (id === undefined) {
        const outline = outlineOf(glyph, (fontKey as { unitsPerEm?: number }).unitsPerEm ?? 1000);
        id = outline === '' ? 0 : this.nextGlyph++;
        ids.set(glyph.id as number, id);
        if (id !== 0) this.glyphs[String(id)] = outline;
      }
      if (id !== 0) {
        g.push(id);
        dx.push(unit(pen + (position.xOffset ?? 0) * perUnit));
        const up = (position.yOffset ?? 0) * perUnit;
        if (up !== 0) moved = true;
        dy.push(unit(-up));
      }
      pen += (position.xAdvance ?? 0) * perUnit;
    }
    if (g.length > 0) this.push({ t: 'x', x: unit(matrix[0]), y: unit(d.page.height - matrix[1]), s: unit(size), c: this.current.state.fill, g, d: dx, ...(moved && { dy }) });
    return result;
  }

  private push(op: DrawOp): void {
    if (this.inPageAdd === 0) this.current.ops.push(op);
  }

  result(knownImages: ReadonlySet<string>): Drawing {
    const images: Record<string, DrawingImage> = {};
    const used = new Set<string>();
    for (const page of this.pages) for (const op of page.ops) if (op.t === 'i') used.add(op.k);
    for (const hash of used) {
      const image = this.images.get(hash);
      if (image !== undefined) images[hash] = { mimeType: image.mimeType, contentBase64: knownImages.has(hash) ? null : Buffer.from(withoutExif(image.bytes)).toString('base64') };
    }
    return { widthPt: PAGE_WIDTH, heightPt: PAGE_HEIGHT, pages: this.pages.map((page) => ({ ops: page.ops })), glyphs: this.glyphs, images };
  }
}

/**
 * Draws a document as `renderIssuedInvoice` does and returns the drawing calls instead of the PDF. The same input, the same layout code, the same
 * `report` of frames. Limits: justified text and extra word spacing are not recorded as pdfkit sets them (the product uses none).
 */
export function drawInvoice(input: DrawInput): Drawing {
  const recorder = new Recorder();
  const { knownImages, ...rest } = input;
  // Nothing is awaited: with a recorder the drawing is finished when the call returns (see `InvoiceRenderOptions.draw`).
  void renderIssuedInvoice({ ...rest, draw: recorder });
  return recorder.result(new Set(knownImages ?? []));
}

/**
 * The invoice page: a simple, typographic layout for an A4 window envelope, drawn from a `PrintableInvoice`.
 *
 * Measurements (DIN 5008 form B, which Austrian window envelopes follow closely enough; ÖNORM A 1080 gives the same
 * left margin and similar window positions): left margin 20 mm, the sender's one-line return address at 45 mm from the
 * top, the recipient block from 50 mm, 85 mm wide; the information block starts at 125 mm from the left edge; the
 * title at about 98.5 mm; fold marks at 105 mm and 210 mm and the punch mark at 148.5 mm, 5 mm long at the left edge.
 * The footer sits at 770 pt. Everything is positioned by hand with zero page margins, so pdfkit never breaks a page
 * on its own: the table breaks pages itself and repeats its header, with "carried forward" lines.
 *
 * The output is a pure function of the input: the creation date is a parameter and nothing reads the clock, so the same
 * snapshot always gives the same bytes (and the same content hash).
 */
import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { writeCii } from './cii.js';
import { glyphChecker } from './font-check.js';
import { CONTINUATION_TOP, FOOTER_TOP_STD, MM, PAGE_HEIGHT, PAGE_WIDTH, freeFrameBox, pageMetrics, type FontSource, type LayoutAreas, type OwnFontFiles } from './invoice-metrics.js';
import type { RichText } from '@marie/richtext';
import { layoutRichText, richFaceOf, richTextSizes, type FaceKey, type TextLine, type TextMeasurer } from './line-text.js';
import { EXTRA_TEXT_SIZE_PT, infoBlockShowsSellerId, layoutForKind, type DocumentLayout, type Extra, type FooterItem } from './layout.js';
import type { Invoice } from './model.js';
import { XML_FILE_NAME, facturXMetadata } from './pdf.js';
import { documentKindOf, type PrintLabels, type PrintableAdvanceFinal, type PrintableInvoice, type PrintableLine } from './printable.js';
import { ScanToPayError, scanToPayMatrix, scanToPayPayload } from './scan-to-pay.js';

const GRAY = '#555555';
const LIGHT = '#999999';
const RULE = '#bbbbbb';
const INK = '#111111';
/** The draft mark of a page with a layout: at most this large (pt), and as wide as this when it is smaller. */
/** The least distance, in points at base size 9, between an information block set to the bottom and the title below it. */
const INFO_ABOVE_TITLE = 4;
const DRAFT_MAX_SIZE = 72;
const DRAFT_WIDTH = 380;
/** The type size of the closing text at base size 9: the one of the text above the table. */
const CLOSING_SIZE = 9.5;

export interface InvoiceRenderOptions {
  /** Creation and modification time of the PDF. Pass the issue date (a fixed value) to get reproducible bytes. */
  readonly createdAt: Date;
  readonly producer: string;
  /** The EN 16931 XML to embed (Factur-X). Absent: a plain PDF/A-3 invoice without an attachment. */
  readonly embeddedXml?: string | undefined;
  /** The company logo (PNG or JPEG bytes), printed at the place the layout gives (top left without a layout), fitted into its box. Absent: the business name stands there. */
  readonly logo?: PrintLogo | undefined;
  /**
   * A letter paper (ADR-0050 slice 6; PNG or JPEG bytes): drawn first on the page, scaled to the page width and aligned at the top. While it is set
   * (and a layout is) the logo or business name of the letterhead, the contact block and the footer are not drawn; page numbers stay.
   */
  readonly letterPaper?: PrintLogo | undefined;
  /** The own image of the pages after the first, when the layout's `letterPaper.followingPages` is `own`. Without one such pages stay white. */
  readonly letterPaperFollowing?: PrintLogo | undefined;
  /**
   * The layout to draw with (ADR-0050). Absent: the look and the two font files MARIE had before layouts, byte for byte; a document issued
   * before 2026-12-11 has no layout in its snapshot and is drawn this way for good.
   */
  readonly layout?: DocumentLayout | undefined;
  /** The files of the own fonts the layout names (`type.baseFont`, `type.headingFont` as `own:<id>`), as bytes (ADR-0050 slice 6). An own font that is missing here is drawn in Inter. */
  readonly ownFonts?: OwnFontFiles | undefined;
  /** The image files of the layout's image extras (ADR-0050 slice 6), by the extra's id (PNG or JPEG bytes). An image extra without one here is not drawn. */
  readonly extraImages?: Readonly<Record<string, PrintLogo>> | undefined;
  /** Receives where each element was drawn (see `LayoutFrameReport`); the bytes are the same with and without it. */
  readonly report?: LayoutFrameReport | undefined;
  /**
   * Records the drawing calls instead of finishing a PDF (`drawInvoice`, the fast preview of the layout editor): the same code draws, the document is not ended
   * and the promise resolves with no bytes. Absent: nothing is recorded and not a byte of the PDF changes.
   */
  readonly draw?: DrawHooks | undefined;
}

/** What the recorder of `draw-list.ts` hands to the renderer. */
export interface DrawHooks {
  /** Called once with the page document, before anything is drawn. */
  attach(doc: PDFKit.PDFDocument): void;
  /** Called for every image the renderer opens, with the bytes it came from. */
  imageOpened(image: object, source: PrintLogo): void;
  /** Parses a font file of the product (a path); the recorder may keep the parsed font. Absent: pdfkit reads the file itself. */
  loadFont?(path: string): unknown;
}

/** Where the renderer drew an element of the page (ADR-0050 slice 3): millimetres from the top-left corner of the page, page numbers from 1. */
export interface LayoutFrame {
  /** `logo`, `contact`, `returnAddress`, `addressField`, `infoBlock`, `table`, `paymentCode`, `footer`, `footerColumn`, `extra`, and since 2026-12-15 `title`, `text` (texts above the table, notes and closing text below the totals), `totals`, `payment`. */
  readonly element: string;
  /** The id of an `extra` (a free text field or a further image of the layout). */
  readonly id?: string;
  /** The column of a `footerColumn`, from 0. */
  readonly index?: number;
  /** `logo`: `logo` when the image is drawn (its box, not the fitted image), `name` when the business name stands in its place (the box of the text line). */
  readonly kind?: 'logo' | 'name' | 'text' | 'image';
  readonly page: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  /**
   * `contact` and `footerColumn` of a free frame: the frame itself (its width and largest height), and `true` when lines did not fit and were not drawn.
   * An element in its place reports what was drawn. An `extra` in the letterhead or the footer reports its frame, one at the end of the body what it took (its width and height used).
   */
  readonly overflow?: boolean;
}

/** The free frames whose content did not fit (`overflow`), once each: the path into the layout and the element (`contact`, `footerColumn.<index>`). */
export function frameOverflows(report: LayoutFrameReport): Array<{ readonly path: string; readonly subject: string }> {
  const found = new Map<string, { path: string; subject: string }>();
  for (const frame of report.frames) {
    if (frame.overflow !== true) continue;
    if (frame.element === 'contact') found.set('contact', { path: 'letterhead.contact.free', subject: 'contact' });
    else if (frame.element === 'footerColumn' && frame.index !== undefined) found.set(`footerColumn.${frame.index}`, { path: `footer.columnFrames.${frame.index}`, subject: `footerColumn.${frame.index}` });
  }
  return [...found.values()];
}

/**
 * The extras whose text was cut (`overflow`), once each, by the id and the index in the layout's `extras`. They are kept apart from `frameOverflows`: the content of an
 * extra is the layout's own and was seen in the editor, so the issue of a document never asks the person to acknowledge it; the preview shows it as a warning.
 */
export function extraOverflows(report: LayoutFrameReport, layout: DocumentLayout | undefined): Array<{ readonly path: string; readonly subject: string }> {
  const found = new Map<string, { path: string; subject: string }>();
  for (const frame of report.frames) {
    if (frame.element !== 'extra' || frame.overflow !== true || frame.id === undefined) continue;
    const index = (layout?.extras ?? []).findIndex((extra) => extra.id === frame.id);
    found.set(frame.id, { path: `extras.${Math.max(0, index)}`, subject: `extra.${frame.id}` });
  }
  return [...found.values()];
}

/** Whether the free information block needed more room than its largest height: nothing was left out, the block is higher and the page below moves down. The preview says so. */
export function infoBlockGrows(report: LayoutFrameReport): boolean {
  return report.frames.some((frame) => frame.element === 'infoBlock' && frame.overflow === true);
}

/** Filled by the renderer when given in the options: it reads the positions the drawing used and changes no byte of the page. */
export interface LayoutFrameReport {
  frames: LayoutFrame[];
  pageWidthMm: number;
  pageHeightMm: number;
  pageCount: number;
  /** True when a letter paper was drawn: the frames of logo, contact and footer are then absent. */
  letterPaper?: boolean;
  /** The areas free elements may use for this layout (letterhead, footer), in millimetres; set by the renderer. */
  areas?: LayoutAreas;
}

export interface PrintLogo {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function group(whole: string, separator: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

/** Minor units for display in the document's language: `1.234,56 €` (de), `€1,234.56` (en). */
export function formatMoney(minor: number, currency: string, locale: string): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = String(Math.trunc(abs / 100));
  const cents = String(abs % 100).padStart(2, '0');
  const symbol = currency === 'EUR' ? '€' : currency;
  if (locale === 'en') return `${sign}${symbol}${currency === 'EUR' ? '' : ' '}${group(whole, ',')}.${cents}`;
  return `${sign}${group(whole, '.')},${cents} ${symbol}`;
}

export function formatQuantityText(milli: number, locale: string): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const fraction = String(abs % 1000).padStart(3, '0').replace(/0+$/, '');
  const whole = group(String(Math.trunc(abs / 1000)), locale === 'en' ? ',' : '.');
  return `${sign}${whole}${fraction === '' ? '' : `${locale === 'en' ? '.' : ','}${fraction}`}`;
}

export function formatRateText(bp: number, locale: string): string {
  const fraction = String(bp % 100).padStart(2, '0').replace(/0+$/, '');
  const number = `${Math.trunc(bp / 100)}${fraction === '' ? '' : `${locale === 'en' ? '.' : ','}${fraction}`}`;
  return locale === 'en' ? `${number}%` : `${number} %`;
}

export function formatDateText(iso: string, locale: string): string {
  const [year = '', month = '', day = ''] = iso.split('-');
  if (locale === 'en') return `${Number(day)} ${MONTHS_EN[Number(month) - 1] ?? month} ${year}`;
  return `${day}.${month}.${year}`;
}

const label = (labels: PrintLabels, key: string): string => labels[key] ?? key;

type FontKey = 'regular' | 'bold' | 'italic' | 'boldItalic' | 'heading';

/** pdfkit takes a path or a Buffer. */
const registrable = (source: FontSource): string | Buffer => (typeof source === 'string' ? source : Buffer.from(source));
type Align = 'left' | 'right' | 'center';

export function renderInvoicePdf(invoice: PrintableInvoice, options: InvoiceRenderOptions): Promise<Uint8Array> {
  const { labels, locale, currency } = invoice;
  const money = (minor: number): string => formatMoney(minor, currency, locale);
  const heading = invoice.number === undefined ? invoice.title : `${invoice.title} ${invoice.number}`;

  // ADR-0050 slice 5: the deviation of this kind of document is laid over the base here, so a frozen layout keeps all its deviations.
  const layout = options.layout === undefined ? undefined : layoutForKind(options.layout, documentKindOf(invoice));
  const m = pageMetrics(layout, options.ownFonts);
  const { s, left: LEFT, right: RIGHT, width: WIDTH, accent } = m;
  /** A fixed x of the standard page that is anchored on the right margin. */
  const rx = m.anchored;

  const makeDocument = (): PDFKit.PDFDocument => {
    const created = new PDFDocument({
      size: 'A4',
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      bufferPages: true,
      pdfVersion: '1.7',
      subset: 'PDF/A-3b',
      tagged: false,
      lang: locale,
      info: {
        Title: heading,
        Author: invoice.seller.name,
        Subject: heading,
        Creator: options.producer,
        Producer: options.producer,
        CreationDate: options.createdAt,
        ModDate: options.createdAt,
      },
    });
    // The recorder may hand over a font file it has parsed before (pdfkit takes a parsed font as well as a path).
    const loaded = (source: FontSource): string | Buffer => {
      const registered = registrable(source);
      return typeof registered === 'string' && options.draw?.loadFont !== undefined ? (options.draw.loadFont(registered) as string) : registered;
    };
    created.registerFont('regular', loaded(m.fontFiles.regular));
    created.registerFont('bold', loaded(m.fontFiles.bold));
    created.registerFont('italic', loaded(m.fontFiles.italic));
    created.registerFont('boldItalic', loaded(m.fontFiles.boldItalic));
    if (m.fontFiles.heading !== undefined) created.registerFont('heading', loaded(m.fontFiles.heading));
    // Registering embeds nothing: the fallback is part of the file only when a run is drawn in it.
    if (m.fontFiles.fallback !== undefined) {
      created.registerFont('fallback', loaded(m.fontFiles.fallback.regular));
      created.registerFont('fallbackBold', loaded(m.fontFiles.fallback.bold));
      created.registerFont('fallbackItalic', loaded(m.fontFiles.fallback.italic));
      created.registerFont('fallbackBoldItalic', loaded(m.fontFiles.fallback.boldItalic));
    }
    return created;
  };
  const doc = makeDocument();
  options.draw?.attach(doc);
  /** The registered name of a font; the heading font is the bold one when the layout names none. */
  const fontName = (font: FontKey): string => (font === 'heading' && m.fontFiles.heading === undefined ? 'bold' : font);
  // A text run that holds a character the chosen font lacks is drawn as a whole in Inter and measured with it (ADR-0050 slice 6), so the page keeps its layout.
  // Only a page with a layout has a fallback; the page of a snapshot without one is drawn as it always was.
  const coverage = new Map<string, (text: string) => boolean>();
  const FALLBACK_NAME: Readonly<Record<FontKey, string>> = { regular: 'fallback', bold: 'fallbackBold', italic: 'fallbackItalic', boldItalic: 'fallbackBoldItalic', heading: 'fallbackBold' };
  /** Whether the font has every character of the text (always true where there is no better font to fall back to). */
  const coversText = (font: FontKey, value: string): boolean => {
    const fallback = m.fontFiles.fallback;
    if (fallback === undefined) return true;
    const name = fontName(font) as FontKey;
    const source = m.fontFiles[name] as FontSource;
    // Inter itself has no better one to fall back to.
    if (Object.values(fallback).some((file) => file === source)) return true;
    let covers = coverage.get(name);
    if (covers === undefined) {
      covers = glyphChecker(() => (typeof source === 'string' ? readFileSync(source) : source));
      coverage.set(name, covers);
    }
    return covers(value);
  };
  const faceFor = (font: FontKey, value: string): string => (coversText(font, value) ? fontName(font) : FALLBACK_NAME[font]);

  /** Records where an element was drawn (points in, millimetres out); reads positions only, never touches the document. */
  let pageNumber = 1;
  const frame = (element: string, x: number, top: number, width: number, height: number, extra: { index?: number; id?: string; kind?: 'logo' | 'name' | 'text' | 'image'; page?: number; overflow?: boolean } = {}): void => {
    if (options.report === undefined) return;
    const round = (value: number): number => Math.round((value / MM) * 100) / 100;
    options.report.frames.push({ element, ...(extra.id !== undefined && { id: extra.id }), ...(extra.index !== undefined && { index: extra.index }), ...(extra.kind !== undefined && { kind: extra.kind }), page: extra.page ?? pageNumber, xMm: round(x), yMm: round(top), widthMm: round(width), heightMm: round(height), ...(extra.overflow === true && { overflow: true }) });
  };

  const chunks: Buffer[] = [];
  const finished = new Promise<Uint8Array>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
  });

  if (options.embeddedXml !== undefined) {
    // `relationship` (the PDF/A-3 AFRelationship entry) is supported by pdfkit but missing from its type definitions.
    const attachment = {
      name: XML_FILE_NAME,
      type: 'text/xml',
      description: 'Factur-X invoice',
      relationship: 'Alternative',
      creationDate: options.createdAt,
      modifiedDate: options.createdAt,
    };
    doc.file(Buffer.from(options.embeddedXml, 'utf8'), attachment as PDFKit.Mixins.PDFAttachmentOptions);
    (doc as unknown as { appendXML(xml: string): void }).appendXML(facturXMetadata());
  }
  // Opened once, so that the small logo of every following page is one image object (`image` embeds a Buffer again on every call).
  // `openImage` is public in pdfkit but missing from its type definitions.
  const openImage = (source: PrintLogo | undefined): PDFKit.Mixins.ImageSrc | undefined => {
    if (source === undefined) return undefined;
    const opened = (doc as unknown as { openImage(source: Buffer): PDFKit.Mixins.ImageSrc }).openImage(Buffer.from(source.bytes));
    options.draw?.imageOpened(opened as object, source);
    return opened;
  };
  const logoImage = openImage(options.logo);
  // A letter paper needs a layout (the mode of the following pages is part of it); each image is opened once and drawn as the same object on every page.
  const paperFirst = layout === undefined ? undefined : openImage(options.letterPaper);
  const paperMode = layout?.letterPaper?.followingPages ?? 'same';
  const paperFollowing = paperFirst === undefined ? undefined : paperMode === 'same' ? paperFirst : paperMode === 'own' ? openImage(options.letterPaperFollowing) : undefined;
  const paper = paperFirst !== undefined;
  /** The letter paper of a page, drawn before anything else on it: the full width of the page, from the top. */
  const paperBackground = (first: boolean): void => {
    const image = first ? paperFirst : paperFollowing;
    if (image !== undefined) doc.image(image, 0, 0, { width: PAGE_WIDTH });
  };

  /** The scale of each block: its own type size, or the base size (ADR-0050, `type.sizes`). */
  const k = m.scale;
  type TextOptions = { /** The scale of the block the text belongs to; absent: the base size. */ k?: number; font?: FontKey; size?: number; color?: string; width?: number; align?: Align; lineGap?: number; unscaled?: boolean };
  const text = (value: string, x: number, y: number, o: TextOptions = {}): number => {
    const scale = o.unscaled === true ? 1 : (o.k ?? s);
    doc.font(faceFor(o.font ?? 'regular', value)).fontSize((o.size ?? 9) * scale).fillColor(o.color ?? INK);
    const opts = { width: o.width ?? WIDTH, align: o.align ?? 'left', lineGap: (o.lineGap ?? 1) * scale } as const;
    doc.text(value, x, y, opts);
    return doc.heightOfString(value, opts);
  };
  const height = (value: string, width: number, size = 9, font: 'regular' | 'bold' = 'regular', scale = s): number => {
    doc.font(faceFor(font, value)).fontSize(size * scale);
    return doc.heightOfString(value, { width, lineGap: 1 * scale });
  };
  /** The first lines (whole lines of text, each possibly wrapped) that fit in `maxHeight` when drawn as `text` draws them at `size` with `lineGap`. */
  const fitLines = (lines: readonly string[], width: number, maxHeight: number, size: number, lineGap: number, font: 'regular' | 'bold' = 'regular', scale = s): { lines: readonly string[]; overflow: boolean } => {
    let count = lines.length;
    const fits = (): boolean => {
      const run = lines.slice(0, count).join('\n');
      doc.font(faceFor(font, run)).fontSize(size * scale);
      return doc.heightOfString(run, { width, lineGap: lineGap * scale }) <= maxHeight;
    };
    while (count > 0 && !fits()) count -= 1;
    return { lines: lines.slice(0, count), overflow: count < lines.length };
  };
  const rule = (y: number, color = RULE, width = 0.5): void => {
    doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(width).strokeColor(color).stroke();
  };

  // The footer: how much room its columns need decides where it starts. Measured on a scratch document, so the fonts of the page are opened in the order the drawing needs them.
  const footerBlocks = footerBlocksOf(invoice, m.footer.columns);
  const footerTextInColumn = m.footer.columns.some((column) => column.some((item) => 'field' in item && item.field === 'footerText'));
  const columnCount = m.footer.columns.length;
  const footerColumnWidth = (WIDTH - 6 * (columnCount - 1)) / columnCount;
  const FOOTER_ROW = 34;
  let footerMissing = 0;
  /** Set when the footer was held back (see below): the height a column of the footer may use; undefined while nothing is held back. */
  let footerColumnLimit: number | undefined;
  // With a letter paper the footer is not printed and the body keeps clear of the place it has always had.
  if (layout !== undefined && !paper) {
    // Today's room is five lines of the footer type; a column that needs more moves the footer up by the difference.
    const probe = makeDocument();
    const measure = (value: string): number => {
      probe.font(faceFor('regular', value)).fontSize(7 * k.footer);
      return probe.heightOfString(value, { width: footerColumnWidth, lineGap: 1.5 * k.footer });
    };
    const room = measure('x\nx\nx\nx\nx');
    // A column in a free frame does not make the footer grow.
    const tallest = Math.max(0, ...footerBlocks.filter((_, index) => m.footerFrames[index] === null).map((column) => column.reduce((sum, block) => sum + measure(block.lines.join('\n')), 0)));
    footerMissing = Math.max(0, tallest - room);
    // The footer may not take the page from the body: at least 120 pt stay between the top of a continuation page and the bottom of the body,
    // however much text the columns hold. What does not fit the room that is left is cut off at its edge and reported as overflowing.
    const mostMissing = Math.max(0, m.bodyBottomStd - CONTINUATION_TOP - 120);
    if (footerMissing > mostMissing) {
      footerMissing = mostMissing;
      footerColumnLimit = room + footerMissing;
    }
  }
  const FOOTER_TOP = FOOTER_TOP_STD - footerMissing;
  const BODY_BOTTOM = m.bodyBottomStd - footerMissing;

  /** The code in its PSA frame, at the right (or left) margin: the frame with rounded corners, the code, and the mark written from bottom to top on the right. */
  const drawScanToPay = (matrix: readonly (readonly boolean[])[], box: ScanToPayBox): void => {
    const boxLeft = m.scanToPayPlace === 'right' ? RIGHT - box.width : LEFT;
    const top = FOOTER_TOP - 14 - box.height;
    doc.roundedRect(boxLeft, top, box.width, box.height, 6).lineWidth(0.8).strokeColor(INK).stroke();
    frame('paymentCode', boxLeft, top, box.width, box.height);
    const originX = boxLeft + box.padding;
    const originY = top + box.padding;
    doc.fillColor('#000000');
    matrix.forEach((cells, row) => {
      let column = 0;
      while (column < cells.length) {
        if (cells[column] !== true) {
          column += 1;
          continue;
        }
        let end = column;
        while (end < cells.length && cells[end] === true) end += 1;
        doc.rect(originX + column * SCAN_MODULE, originY + row * SCAN_MODULE, (end - column) * SCAN_MODULE, SCAN_MODULE);
        column = end;
      }
    });
    doc.fill();
    // The mark, 7 pt sans serif, rotated so that it reads from bottom to top. The frame has a fixed size, so the mark does not scale.
    const stripCenterX = boxLeft + box.width - box.strip / 2;
    const centerY = top + box.height / 2;
    doc.save();
    doc.translate(stripCenterX, centerY).rotate(-90);
    text(label(labels, 'scanToPay'), -box.height / 2, -4, { size: 7, color: INK, width: box.height, align: 'center', font: 'bold', unscaled: true });
    doc.restore();
  };

  const watermark = (): void => {
    if (!invoice.isDraft) return;
    const word = label(labels, 'draft');
    doc.save();
    doc.rotate(-35, { origin: [PAGE_WIDTH / 2, PAGE_HEIGHT / 2] });
    if (layout === undefined) {
      // The page of a snapshot without a layout is drawn as it always was (96 pt; the word may break into two lines).
      text(word, 60, PAGE_HEIGHT / 2 - 50, { font: 'bold', size: 96, color: '#e4e4e4', width: PAGE_WIDTH - 120, align: 'center', unscaled: true });
    } else {
      // One line, centred on the middle of the page: the largest size up to 72 pt at which the word is about 380 pt wide, whatever the label and the font.
      const unit = doc.font(faceFor('bold', word)).fontSize(1).widthOfString(word);
      const size = unit > 0 ? Math.min(DRAFT_MAX_SIZE, Math.floor((DRAFT_WIDTH / unit) * 10) / 10) : DRAFT_MAX_SIZE;
      const box = PAGE_WIDTH - 120;
      const lineHeight = height(word, box, size, 'bold', 1);
      text(word, 60, PAGE_HEIGHT / 2 - lineHeight / 2, { font: 'bold', size, color: '#e4e4e4', width: box, align: 'center', unscaled: true });
    }
    doc.restore();
  };

  const foldMarks = (): void => {
    for (const mark of m.foldMarks) {
      doc.moveTo(0, mark.y).lineTo(mark.length, mark.y).lineWidth(0.4).strokeColor(LIGHT).stroke();
    }
  };

  // Free text fields and further images (ADR-0050 slice 6). The image of an extra is opened once and drawn as the same object wherever it stands.
  const extras: readonly Extra[] = layout?.extras ?? [];
  const extraImages = new Map<string, PDFKit.Mixins.ImageSrc>();
  for (const extra of extras) {
    const file = extra.kind === 'image' ? options.extraImages?.[extra.id] : undefined;
    const opened = openImage(file);
    if (opened !== undefined) extraImages.set(extra.id, opened);
  }
  /** What an extra needs in a box of `width` and `maxHeight` (points): its height, whether text was cut, and how to draw it with its left edge at `x` (`side`: the side of the box the image is aligned to). */
  const extraBox = (extra: Extra, width: number, maxHeight: number): { height: number; overflow: boolean; draw: (x: number, y: number, side: 'left' | 'center' | 'right') => void } | undefined => {
    if (extra.kind === 'text') {
      const size = extra.sizePt ?? EXTRA_TEXT_SIZE_PT[extra.size];
      const scale = extra.sizePt === undefined ? s : 1;
      const font = extra.bold ? 'bold' : 'regular';
      const fitted = fitLines(extra.text.split('\n'), width, maxHeight, size, 1, font, scale);
      const shown = fitted.lines.join('\n');
      return {
        height: fitted.lines.length === 0 ? 0 : height(shown, width, size, font, scale),
        overflow: fitted.overflow,
        draw: (x, y) => {
          if (fitted.lines.length > 0) text(shown, x, y, { k: scale, font, size, color: extra.color === 'accent' ? accent : INK, width, align: extra.align });
        },
      };
    }
    const image = extraImages.get(extra.id) as (PDFKit.Mixins.ImageSrc & { width: number; height: number }) | undefined;
    if (image === undefined) return undefined;
    const scale = Math.min(width / image.width, maxHeight / image.height);
    const drawnWidth = image.width * scale;
    return {
      height: image.height * scale,
      overflow: false,
      draw: (x, y, side) => {
        doc.image(image, x + (side === 'left' ? 0 : side === 'center' ? (width - drawnWidth) / 2 : width - drawnWidth), y, { width: drawnWidth });
      },
    };
  };

  paperBackground(true);
  watermark();
  foldMarks();

  // Letterhead: the sender's name and contact data.
  const seller = invoice.seller;
  if (paper) {
    // The letter paper carries logo and contact data.
  } else if (options.logo !== undefined && logoImage !== undefined) {
    // The logo takes the place of the large name: the box reaches down to 93 pt and the window starts at 127 pt, too little room for a
    // name of any length below it. The name is still printed on the page: in the sender's line above the recipient and in the footer.
    const box = m.letterhead.logo;
    if (box.free !== undefined) {
      // A free logo: the box is anchored at its side, so a smaller box keeps the edge it was anchored at.
      doc.image(logoImage, box.free.x, box.free.y, { fit: [box.width, box.height], ...(box.free.align === 'right' && { align: 'right' as const }) });
      frame('logo', box.free.x, box.free.y, box.width, box.height, { kind: 'logo' });
    } else {
    const boxX = box.place === 'left' ? LEFT : box.place === 'center' ? (PAGE_WIDTH - box.width) / 2 : RIGHT - box.width;
    doc.image(logoImage, boxX, 36, { fit: [box.width, box.height], ...(box.place !== 'left' && { align: box.place }) });
    frame('logo', boxX, 36, box.width, box.height, { kind: 'logo' });
    }
  } else if (m.letterhead.logo.free !== undefined) {
    const free = m.letterhead.logo.free;
    const nameHeight = text(seller.name, free.x, free.y, { k: k.businessName, font: 'bold', size: 13, width: m.letterhead.logo.width, align: free.align });
    frame('logo', free.x, free.y, m.letterhead.logo.width, nameHeight, { kind: 'name' });
  } else {
    const at = m.letterhead.nameBox(m.letterhead.logo.place);
    const nameHeight = text(seller.name, at.x, 36, { k: k.businessName, font: 'bold', size: 13, width: 250, ...(at.align !== 'left' && { align: at.align }) });
    frame('logo', at.x, 36, 250, nameHeight, { kind: 'name' });
  }
  const contact = [
    ...seller.addressLines.slice(0, 3),
    ...(seller.phone === undefined ? [] : [`${label(labels, 'phone')} ${seller.phone}`]),
    ...(seller.email === undefined ? [] : [seller.email]),
    ...(seller.web === undefined ? [] : [seller.web]),
  ];
  // Where the contact block ends, when it stands above the information block: the information block then starts below it (form A leaves
  // the letterhead 27 mm, less than six contact lines need). On the standard page the block ends far above, so nothing moves.
  let contactBottom = 0;
  if (paper) {
    // not drawn
  } else if (m.letterhead.contact.visible && m.letterhead.contact.free !== undefined) {
    // A free frame: whole lines are drawn while they fit its largest height; the others are not drawn.
    const box = m.letterhead.contact.free;
    const fitted = fitLines(contact, box.width, box.maxHeight, 8, 1.5, 'regular', k.contact);
    const contactHeight = fitted.lines.length === 0 ? 0 : text(fitted.lines.join('\n'), box.x, box.y, { k: k.contact, size: 8, color: GRAY, width: box.width, align: box.align, lineGap: 1.5 });
    frame('contact', box.x, box.y, box.width, box.maxHeight, { overflow: fitted.overflow });
    if (box.x < m.info.x + m.info.width && m.info.x < box.x + box.width) contactBottom = box.y + contactHeight + 6 * s;
  } else if (m.letterhead.contact.visible) {
    const contactHeight = text(contact.join('\n'), m.letterhead.contact.x, 36, { k: k.contact, size: 8, color: GRAY, width: m.letterhead.contact.width, align: m.letterhead.contact.align, lineGap: 1.5 });
    const overInfo = m.letterhead.contact.x < m.info.x + m.info.width && m.info.x < m.letterhead.contact.x + m.letterhead.contact.width;
    frame('contact', m.letterhead.contact.x, 36, m.letterhead.contact.width, contactHeight);
    if (overInfo) contactBottom = 36 + contactHeight + 6 * s;
  }

  // The window: one-line return address (7 pt), then the recipient.
  if (m.returnAddressLine) {
    const returnAddress = [seller.name, ...seller.addressLines.slice(0, 2)].join(' · ');
    text(returnAddress, m.window.x, m.returnY, { k: k.returnAddress, size: 6.5, color: GRAY, width: m.window.width });
    doc.moveTo(m.window.x, m.returnY + 9 * k.returnAddress).lineTo(m.window.x + m.window.width, m.returnY + 9 * k.returnAddress).lineWidth(0.3).strokeColor(RULE).stroke();
    frame('returnAddress', m.window.x, m.returnY, m.window.width, 9 * k.returnAddress);
  }
  // ADR-0071: "z. Hd." below the name of the recipient; a layout without the switch prints it.
  const attention = invoice.buyer.attention === undefined || layout?.addressField.contactPerson === false ? [] : [`${label(labels, 'attention')} ${invoice.buyer.attention}`];
  const recipientHeight = text([invoice.buyer.name, ...attention, ...invoice.buyer.addressLines].join('\n'), m.window.x, m.recipientY, { k: k.recipient, size: 10, width: m.window.width, lineGap: 1.5 });
  frame('addressField', m.window.x, m.recipientY, m.window.width, recipientHeight);

  // Information block (125 mm from the left edge; at the left margin when the window is on the right).
  const infoX = m.info.x;
  const facts: Array<[string, string]> = [];
  const estimate = invoice.kind === 'estimate';
  const advance = invoice.advanceFinal;
  if (invoice.number !== undefined) facts.push([label(labels, estimate ? 'estimateNumber' : 'number'), invoice.number]);
  facts.push([label(labels, estimate ? 'estimateDate' : 'issueDate'), formatDateText(invoice.issueDate, locale)]);
  if (estimate) {
    if (invoice.validUntil !== undefined) facts.push([label(labels, 'validUntil'), formatDateText(invoice.validUntil, locale)]);
  } else {
    const period = invoice.serviceFrom === invoice.serviceTo ? formatDateText(invoice.serviceTo, locale) : `${formatDateText(invoice.serviceFrom, locale)} – ${formatDateText(invoice.serviceTo, locale)}`;
    if (advance?.kind === 'advance' && advance.expectedSupply === 'none_agreed') {
      // An advance invoice with no agreed time of supply: the statement stands where the date of supply would.
      facts.push([label(labels, 'expectedSupply'), label(labels, 'noSupplyTimeAgreed')]);
    } else if (advance?.kind === 'advance' && advance.expectedSupply === 'dated') {
      facts.push([label(labels, 'expectedSupply'), period]);
    } else if (invoice.hideServiceDate !== true) {
      facts.push([label(labels, invoice.serviceFrom === invoice.serviceTo ? 'serviceDate' : 'servicePeriod'), period]);
    }
    if (invoice.dueDate !== undefined) facts.push([label(labels, 'dueDate'), formatDateText(invoice.dueDate, locale)]);
  }
  if (invoice.buyerReference !== undefined && layout?.infoBlock?.buyerReference !== false) facts.push([label(labels, 'yourReference'), invoice.buyerReference]);
  if (invoice.buyer.vatId !== undefined) facts.push([label(labels, 'customerVatId'), invoice.buyer.vatId]);
  // The footer shows the business's own ids too (with `sellerIdsOnce` the block then leaves them out); a letter paper prints no footer.
  if (seller.vatId !== undefined && infoBlockShowsSellerId(layout, 'vatId', !paper)) facts.push([label(labels, 'sellerVatId'), seller.vatId]);
  if (seller.taxNumber !== undefined && infoBlockShowsSellerId(layout, 'taxNumber', !paper)) facts.push([label(labels, 'sellerTaxNumber'), seller.taxNumber]);
  const ki = k.infoBlock;
  const beside = m.info.arrangement === 'beside';
  const spread = m.info.arrangement === 'spread';
  /** The size of the small caption on paper when it has one of its own; else 7.5 points times the scale of the block, as it always was. */
  const ownCaptionPt = m.info.captionSizePt;
  const kc = ownCaptionPt === undefined ? ki : ownCaptionPt / 7.5;
  /** The distance after a fact: the small arrangements leave less than the one with the caption above. */
  const factGap = beside || spread ? 2 * ki : 3 * ki;
  /** The distance of the value from the top of its caption in `above`: 9 points of the block's scale, or (own caption size) the height of the caption itself. */
  const captionRoom = (key: string, width: number): number => (ownCaptionPt === undefined ? 9 * ki : height(key, width, 7.5, 'regular', kc));
  /** The width of the captions when they stand on the left of the values: the widest one, at most 55 % of the column. */
  const captionWidth = (columnWidth: number): number => {
    const widest = Math.max(...facts.map(([key]) => doc.font(faceFor('regular', key)).fontSize(7.5 * kc).widthOfString(key)));
    return Math.min(widest + 8 * ki, columnWidth * 0.55);
  };
  /** Draws one fact (`draw`), or only measures it: the height it takes, with the distance to the next one. */
  const fact = ([key, value]: [string, string], x: number, top: number, width: number, draw: boolean): number => {
    if (spread) {
      // Caption on the left edge, value right-aligned at the right edge, both in the size of the values. When the two do not fit on one line the value
      // goes to the line below, so that a number is not broken in its middle.
      const wide = (entry: string): number => doc.font(faceFor('regular', entry)).fontSize(9 * ki).widthOfString(entry) + 1;
      const own = wide(key);
      const valueWidth = width - own - 6 * ki;
      if (wide(value) <= valueWidth) {
        if (draw) text(key, x, top, { k: ki, size: 9, color: GRAY, width: own });
        if (draw) text(value, x + own + 6 * ki, top, { k: ki, size: 9, width: valueWidth, align: 'right' });
        return Math.max(height(key, own, 9, 'regular', ki), height(value, valueWidth, 9, 'regular', ki)) + factGap;
      }
      const keyHeight = height(key, width, 9, 'regular', ki);
      if (draw) text(key, x, top, { k: ki, size: 9, color: GRAY, width });
      if (draw) text(value, x, top + keyHeight, { k: ki, size: 9, width, align: 'right' });
      return keyHeight + height(value, width, 9, 'regular', ki) + factGap;
    }
    if (!beside) {
      const room = captionRoom(key, width);
      if (draw) text(key, x, top, { k: kc, size: 7.5, color: GRAY, width });
      return room + (draw ? text(value, x, top + room, { k: ki, size: 9, width }) : height(value, width, 9, 'regular', ki)) + 3 * ki;
    }
    const left = captionWidth(width);
    // The caption is set lower by the difference of the two sizes, so both stand on one line; a caption larger than the value sets the value lower.
    const offset = ownCaptionPt === undefined ? 1.4 * ki : ((9 * ki - ownCaptionPt) * 1.4) / 1.5;
    const captionDown = Math.max(0, offset);
    const valueDown = Math.max(0, -offset);
    if (draw) text(key, x, top + captionDown, { k: kc, size: 7.5, color: GRAY, width: left - 4 * ki });
    if (draw) text(value, x + left, top + valueDown, { k: ki, size: 9, width: width - left });
    return Math.max(height(key, left - 4 * ki, 7.5, 'regular', kc) + captionDown, height(value, width - left, 9, 'regular', ki) + valueDown) + 2 * ki;
  };
  let infoY = Math.max(m.recipientY, contactBottom);
  const freeInfo = m.info.free;
  if (freeInfo !== undefined) {
    // A free frame: the facts fill its height and go on in the next column; as few columns as needed. When even the most columns do not hold them the block grows:
    // the number, the dates and the tax numbers are never left out.
    const columnGap = 10;
    const most = Math.max(1, Math.floor((freeInfo.width + columnGap) / ((beside || spread ? 45 : 25) * MM + columnGap)));
    const flow = (columns: number, room: number): { width: number; tops: Array<{ column: number; top: number }>; heights: number[]; used: number } | undefined => {
      const width = (freeInfo.width - columnGap * (columns - 1)) / columns;
      const tops: Array<{ column: number; top: number }> = [];
      const heights: number[] = [];
      let column = 0;
      let top = 0;
      let used = 0;
      for (const entry of facts) {
        const need = fact(entry, 0, 0, width, false);
        // The distance after the last fact of a column needs no room.
        const bare = need - factGap;
        if (top > 0 && top + bare > room) {
          column += 1;
          top = 0;
        }
        if (column >= columns || top + bare > room) return undefined;
        tops.push({ column, top });
        heights[column] = top + bare;
        used = Math.max(used, top + bare);
        top += need;
      }
      return { width, tops, heights, used };
    };
    let placed: ReturnType<typeof flow>;
    for (let columns = 1; columns <= most && placed === undefined; columns += 1) placed = flow(columns, freeInfo.maxHeight);
    const overflow = placed === undefined;
    for (let room = freeInfo.maxHeight + 2; placed === undefined; room += 2) placed = flow(most, room);
    const { width, tops, heights, used } = placed;
    // At the bottom the block ends at the lower edge of the frame and a block that does not fit grows upwards, not above the page, and not into the
    // address field when the frame stands below it; where it would, it grows down as with `top`. The choice never moves what follows: the title stands
    // where it stands with `top`, and a frame that reaches lower than that has its facts end just above the title.
    let bottom: number | undefined;
    if (m.info.verticalAlign === 'bottom') {
      const belowAddress = freeInfo.y >= m.addressFieldBottom && freeInfo.x < m.window.x + m.window.width && m.window.x < freeInfo.x + freeInfo.width;
      const ceiling = Math.min(freeInfo.y, belowAddress ? m.addressFieldBottom : m.areas.infoBlock.yMm * MM);
      const titleTop = Math.max(m.titleMinY, freeInfo.y + used + 14 * s);
      bottom = Math.max(Math.min(freeInfo.y + freeInfo.maxHeight, titleTop - INFO_ABOVE_TITLE * s), ceiling + used);
    }
    facts.forEach((entry, index) => {
      const at = tops[index] as { column: number; top: number };
      const columnTop = bottom === undefined ? freeInfo.y : bottom - (heights[at.column] as number);
      fact(entry, freeInfo.x + at.column * (width + columnGap), columnTop + at.top, width, true);
    });
    infoY = freeInfo.y + used;
    frame('infoBlock', freeInfo.x, freeInfo.y, freeInfo.width, freeInfo.maxHeight, { overflow });
  } else {
    /** Where the block ends with `top`, with the distance after its last fact: the title follows from there, whatever the alignment. */
    let endAtTop: number | undefined;
    if (m.info.verticalAlign === 'bottom') {
      // The last fact ends at the lower edge of the address field, or just above the title where that is higher; a block higher than the room starts
      // where it does with `top`.
      const blockHeight = facts.reduce((sum, entry) => sum + fact(entry, infoX, 0, m.info.width, false), 0) - factGap;
      endAtTop = infoY + blockHeight + factGap;
      const titleTop = Math.max(m.titleMinY, endAtTop + 14 * s);
      infoY = Math.max(infoY, Math.min(m.addressFieldBottom, titleTop - INFO_ABOVE_TITLE * s) - blockHeight);
    }
    const infoTop = infoY;
    if (beside || spread) for (const entry of facts) infoY += fact(entry, infoX, infoY, m.info.width, true);
    else {
      for (const [key, value] of facts) {
        text(key, infoX, infoY, { k: kc, size: 7.5, color: GRAY, width: m.info.width });
        infoY += captionRoom(key, m.info.width);
        infoY += text(value, infoX, infoY, { k: ki, size: 9, width: m.info.width }) + 3 * ki;
      }
    }
    frame('infoBlock', infoX, infoTop, m.info.width, Math.max(0, infoY - infoTop - factGap));
    if (endAtTop !== undefined) infoY = endAtTop;
  }

  // Title, then the texts above the table.
  let y = Math.max(m.titleMinY, infoY + 14 * s);
  const titleHeight = text(heading, LEFT, y, { k: k.title, font: 'heading', size: 16, color: accent });
  frame('title', LEFT, y, WIDTH, titleHeight);
  // A title with a size of its own may need two lines; without one the distance is the one it always was.
  y += layout?.type.sizes?.title === undefined ? 26 * k.title : Math.max(26 * k.title, titleHeight + 4 * k.title);
  // ADR-0068: the title of the document, close below the heading.
  if (invoice.subject !== undefined && invoice.subject !== '') y += text(invoice.subject, LEFT, y - 4 * k.title, { k: k.title, font: 'heading', size: 11 }) + 2 * k.title;
  const introTop = y;
  if (invoice.reference !== undefined) y += text(invoice.reference, LEFT, y, { k: k.text, size: 9, color: GRAY }) + 4 * k.text;
  if (invoice.headerText !== undefined && invoice.headerText !== '') y += text(invoice.headerText, LEFT, y, { k: k.text, size: 9.5 }) + 8 * k.text;
  if (invoice.priceModeText !== undefined) y += text(invoice.priceModeText, LEFT, y, { k: k.text, size: 8, color: GRAY }) + 4 * k.text;
  if (y > introTop) frame('text', LEFT, introTop, WIDTH, y - introTop);
  y += 4 * s;

  // Table.
  const table = m.table;
  const descWidth = table.description.width;
  /** The table of layouts since 2026-12-16: the unit stands behind the quantity and no column holds the tax rate (the totals name it). */
  const joined = table.columns.some((box) => box.column === 'quantityUnit');
  /** With several tax rates on the document a line says its own below its text, because no column does and the totals cannot tell which line is which. */
  const saysRate = joined && new Set(invoice.lines.map((line) => line.rateBp)).size > 1;
  /** The small grey text below a line: its discount, and its tax rate where the document has several. */
  const smallTextOf = (line: PrintableLine): string | undefined => {
    const parts = [...(line.discountText === undefined ? [] : [line.discountText]), ...(saysRate ? [`${label(labels, 'vatRate')} ${formatRateText(line.rateBp, locale)}`] : [])];
    return parts.length === 0 ? undefined : parts.join('\n');
  };
  const quantityWithUnit = (line: PrintableLine): string => (line.unitLabel === '' ? formatQuantityText(line.quantityMilli, locale) : `${formatQuantityText(line.quantityMilli, locale)} ${line.unitLabel}`);
  const quantityBox = table.columns.find((box) => box.column === 'quantityUnit');
  /** The height of the numbers of a row: one line, more only when a long quantity with its unit wraps. */
  const numbersHeight = (line: PrintableLine): number => (quantityBox === undefined ? 11 * k.table : Math.max(11 * k.table, height(quantityWithUnit(line), quantityBox.width, 9, 'regular', k.table)));
  const tableHeader = (at: number): number => {
    const keys: Record<string, string> = { quantityUnit: 'quantity', ...(joined && { amount: 'lineTotal' }) };
    for (const box of table.columns) {
      text(label(labels, keys[box.column] ?? box.column), box.x, at, { k: k.table, font: 'bold', size: 8, color: GRAY, width: box.width, align: box.align });
    }
    rule(at + 12 * k.table, accent, 0.6);
    return at + 18 * k.table;
  };
  let tableTop = y;
  /** The table on this page ends at `bottom`: one frame per page it appears on. */
  const closeTable = (bottom: number): void => frame('table', LEFT, tableTop, WIDTH, Math.max(0, bottom - tableTop));
  y = tableHeader(y);

  let running = 0;
  const carried = (at: number, key: 'carriedForward' | 'carriedOver'): number => {
    const caption = key === 'carriedForward' ? label(labels, 'carriedForward') : `${label(labels, 'carriedOver')} ${pageNumber - 1}`;
    text(caption, table.description.x, at, { k: k.table, size: 8.5, color: GRAY, width: Math.max(40, table.amount.x - table.description.x - 6), align: 'right' });
    text(money(running), table.amount.x, at, { k: k.table, size: 8.5, color: GRAY, width: RIGHT - table.amount.x, align: 'right' });
    return at + 15 * k.table;
  };
  const plainPage = (): void => {
    doc.addPage();
    pageNumber += 1;
    paperBackground(false);
    watermark();
    foldMarks();
    if (m.followingLogo && logoImage !== undefined && !paper) {
      doc.image(logoImage, RIGHT - 30 * MM, 30, { fit: [30 * MM, 10 * MM], align: 'right' });
      text(heading, LEFT, 36, { font: 'heading', size: 10, width: WIDTH - 30 * MM - 6 });
    } else {
      text(heading, LEFT, 36, { font: 'heading', size: 10 });
    }
  };
  const newPage = (): void => {
    plainPage();
    y = tableHeader(CONTINUATION_TOP + 14 * s);
    y = carried(y, 'carriedOver');
  };

  // The formatted description of a line (ADR-0054): broken into lines by `layoutRichText` with the measures of this document, so a row is as tall as it is drawn.
  // A description with a character one of its faces lacks is set in Inter as a whole, as every other text run (`faceFor`): mixed fonts inside one description would show.
  type Faces = (face: FaceKey) => string;
  const facesOf = (description: RichText): Faces => {
    const runs = description.blocks.flatMap((block) => (block.type === 'paragraph' ? block.runs : [...block.items.flatMap((item) => item.runs), { text: block.type === 'bulletList' ? '•' : '0123456789.' }]));
    const covered = runs.every((run) => coversText(richFaceOf(run), run.text.replaceAll('\n', '')));
    return covered ? (face) => face : (face) => FALLBACK_NAME[face];
  };
  const fontMetrics = (name: string, size: number): { ascent: number; descent: number; gap: number } => {
    doc.font(name).fontSize(size);
    const font = (doc as unknown as { _font: { ascender: number; descender: number; lineGap: number } })._font;
    return { ascent: (font.ascender / 1000) * size, descent: (-font.descender / 1000) * size, gap: (font.lineGap / 1000) * size };
  };
  const measurerOf = (faces: Faces): TextMeasurer => ({
    width: (value, face, size) => doc.font(faces(face)).fontSize(size).widthOfString(value),
    metrics: (face, size) => fontMetrics(faces(face), size),
  });
  const descriptionSizes = richTextSizes(k.table, INK);
  const drawTextLine = (line: TextLine, faces: Faces, x: number, top: number): void => {
    const baseline = top + line.ascent;
    if (line.marker !== undefined) {
      doc.font(faces('regular')).fontSize(line.marker.size).fillColor(INK);
      doc.text(line.marker.text, x + line.marker.x, baseline - fontMetrics(faces('regular'), line.marker.size).ascent, { lineBreak: false });
    }
    for (const fragment of line.fragments) {
      doc.font(faces(fragment.face)).fontSize(fragment.size).fillColor(fragment.color);
      doc.text(fragment.text, x + fragment.x, baseline - fragment.ascent, { lineBreak: false });
      if (fragment.underline) {
        const at = baseline + fragment.size * 0.12;
        doc.moveTo(x + fragment.x, at).lineTo(x + fragment.x + fragment.width, at).lineWidth(Math.max(0.4, fragment.size * 0.055)).strokeColor(fragment.color).stroke();
      }
    }
  };
  /** A line of the new model is drawn piece by piece when it has a description or its name is bold; any other line is drawn as before (ADR-0054 section 6). */
  const hasDescription = (line: PrintableLine): boolean => line.richDescription !== undefined && line.richDescription !== null && line.richDescription.blocks.length > 0;
  const isRich = (line: PrintableLine): boolean => line.name !== undefined && (m.nameBold || hasDescription(line));
  interface Piece {
    readonly pre: number;
    readonly height: number;
    readonly draw: (x: number, top: number, width: number) => void;
  }
  /** The pieces of a rich line below each other: the name, the description's lines, then the small text (discount, tax rate) below the description. */
  const piecesOf = (line: PrintableLine): Piece[] => {
    const name = line.name ?? line.description;
    const nameFont = m.nameBold ? 'bold' : 'regular';
    const pieces: Piece[] = [{ pre: 0, height: height(name, descWidth, 9, nameFont, k.table), draw: (x, top, width) => void text(name, x, top, { k: k.table, font: nameFont, width }) }];
    if (line.richDescription !== undefined && line.richDescription !== null) {
      const faces = facesOf(line.richDescription);
      for (const textLine of layoutRichText(line.richDescription, descWidth, descriptionSizes, measurerOf(faces))) {
        pieces.push({ pre: textLine.pre, height: textLine.height, draw: (x, top) => drawTextLine(textLine, faces, x, top) });
      }
    }
    const small = smallTextOf(line);
    if (small !== undefined) {
      pieces.push({ pre: 0, height: height(small, descWidth, 8, 'regular', k.table), draw: (x, top, width) => void text(small, x, top, { k: k.table, size: 8, color: GRAY, width }) });
    }
    return pieces;
  };
  const rowHeight = (line: PrintableLine): number => {
    const small = smallTextOf(line);
    const desc = small === undefined ? line.description : `${line.description}\n${small}`;
    return Math.max(height(desc, descWidth, 9, 'regular', k.table), numbersHeight(line)) + 7 * k.table;
  };
  const rowLimit = BODY_BOTTOM - 15 * k.table;
  for (const line of invoice.lines) {
    const rich = isRich(line) ? piecesOf(line) : undefined;
    // A rich line starts where its name and the first line below it fit; the rest may go to the next page.
    const h = rich === undefined ? rowHeight(line) : (rich[0]?.height ?? 0) + (rich[1] === undefined ? 0 : rich[1].pre + rich[1].height) + 7 * k.table;
    if (y + Math.max(h, rich === undefined ? 0 : numbersHeight(line) + 7 * k.table) > rowLimit) {
      y = carried(y, 'carriedForward');
      closeTable(y);
      newPage();
      tableTop = CONTINUATION_TOP + 14 * s;
    }
    for (const box of table.columns) {
      switch (box.column) {
        case 'position':
          text(String(line.position), box.x, y, { k: k.table, width: box.width });
          break;
        case 'description': {
          if (rich !== undefined) break;
          text(line.description, box.x, y, { k: k.table, width: box.width });
          const small = smallTextOf(line);
          if (small !== undefined) {
            const first = height(line.description, descWidth, 9, 'regular', k.table);
            text(small, box.x, y + first, { k: k.table, size: 8, color: GRAY, width: box.width });
          }
          break;
        }
        case 'quantityUnit':
          text(quantityWithUnit(line), box.x, y, { k: k.table, width: box.width, align: 'right' });
          break;
        case 'quantity':
          text(formatQuantityText(line.quantityMilli, locale), box.x, y, { k: k.table, width: box.width, align: 'right' });
          break;
        case 'unit':
          text(line.unitLabel, box.x, y, { k: k.table, width: box.width });
          break;
        case 'unitPrice':
          text(money(line.unitPrice), box.x, y, { k: k.table, width: box.width, align: 'right' });
          break;
        case 'vatRate':
          text(formatRateText(line.rateBp, locale), box.x, y, { k: k.table, width: box.width, align: 'right', size: 8.5 });
          break;
        case 'amount':
          text(money(line.amount), box.x, y, { k: k.table, width: box.width, align: 'right' });
          break;
      }
    }
    if (rich === undefined) {
      running += line.amount;
      y += h;
    } else {
      running += line.amount;
      const descriptionX = table.description.x;
      let rowTop = y;
      let fresh = true;
      // The numbers stand on the page the row starts on.
      let least = numbersHeight(line);
      rich.forEach((piece, index) => {
        // After the first piece the next one must fit with the padding of the row; a page break repeats the table head. The first piece on a page is always drawn, so a
        // description taller than a page goes on and never loops.
        if (index > 0 && !fresh && y + piece.pre + piece.height + 7 * k.table > rowLimit) {
          // `running` already holds this line's amount, which is on the page before: the carried amount of that page is the one before it.
          y = carried(y, 'carriedForward');
          closeTable(y);
          newPage();
          tableTop = CONTINUATION_TOP + 14 * s;
          rowTop = y;
          least = 11 * k.table;
          fresh = true;
        }
        y += fresh && index > 0 ? 0 : piece.pre;
        piece.draw(descriptionX, y, descWidth);
        y += piece.height;
        fresh = false;
      });
      y = Math.max(y, rowTop + least) + 7 * k.table;
    }
    rule(y - 3 * k.table, '#e2e2e2', 0.3);
  }
  closeTable(y);

  // The totals block and the deduction block are anchored on the right margin, whatever columns the table shows.
  const amountX = rx(454);
  const amountWidth = RIGHT - amountX;
  // Final invoice: the deduction of the advance invoices after the totals of the supply (ADR-0023). Columns: caption, rate, net, VAT, gross.
  const dx = { rate: rx(282), net: rx(316), tax: rx(384), gross: amountX };
  const dw = { caption: dx.rate - LEFT - 6, rate: 30, net: 64, tax: 66, gross: amountWidth };
  type DeductionRow = { caption: string; rateBp?: number; net: number; tax: number; height: number };
  function deductionLayout(final: PrintableAdvanceFinal): { groups: DeductionRow[][]; minHeight: number; closing: number } {
    const groups = final.deductions.map((deductionOfAdvance) => {
      const caption = `${label(labels, 'advanceInvoice')} ${deductionOfAdvance.number} (${formatDateText(deductionOfAdvance.issueDate, locale)})`;
      const entries = deductionOfAdvance.byRate.length > 0 ? deductionOfAdvance.byRate : [{ rateBp: undefined, net: 0, tax: 0 }];
      return entries.map((entry, index): DeductionRow => ({
        caption: index === 0 ? caption : '',
        ...(entry.rateBp !== undefined && { rateBp: entry.rateBp }),
        net: entry.net,
        tax: entry.tax,
        height: Math.max(height(index === 0 ? caption : ' ', dw.caption, 9, 'regular', k.totals), 11 * k.totals) + 4 * k.totals,
      }));
    });
    const closing = 16 * k.totals + 34 * k.totals;
    const first = (groups[0] ?? []).reduce((sum, row) => sum + row.height, 0);
    return { groups, closing, minHeight: 16 * k.totals + 18 * k.totals + first + closing + 10 * k.totals };
  }
  const deductionHeader = (at: number): number => {
    text(label(labels, 'deductionsHeading'), LEFT, at, { k: k.totals, font: 'heading', size: 9 });
    const head = (value: string, x: number, width: number) => text(value, x, at + 16 * k.totals, { k: k.totals, font: 'bold', size: 8, color: GRAY, width, align: 'right' });
    head(label(labels, 'vatRate'), dx.rate, dw.rate);
    head(label(labels, 'net'), dx.net, dw.net);
    head(label(labels, 'vat'), dx.tax, dw.tax);
    head(label(labels, 'total'), dx.gross, dw.gross);
    rule(at + 28 * k.totals, accent, 0.6);
    return at + 34 * k.totals;
  };
  function drawDeductions(final: PrintableAdvanceFinal, layout: ReturnType<typeof deductionLayout>, from: number): number {
    let at = deductionHeader(from);
    layout.groups.forEach((rows, index) => {
      const last = index === layout.groups.length - 1;
      const groupHeight = rows.reduce((sum, row) => sum + row.height, 0);
      // The last group stays with the closing rows, so the amount due is never alone on a page.
      if (at + groupHeight + (last ? layout.closing : 0) > BODY_BOTTOM) {
        plainPage();
        at = deductionHeader(CONTINUATION_TOP + 14 * s);
      }
      for (const row of rows) {
        if (row.caption !== '') text(row.caption, LEFT, at, { k: k.totals, width: dw.caption });
        if (row.rateBp !== undefined) text(formatRateText(row.rateBp, locale), dx.rate, at, { k: k.totals, width: dw.rate, align: 'right', size: 8.5 });
        text(money(row.net), dx.net, at, { k: k.totals, width: dw.net, align: 'right' });
        text(money(row.tax), dx.tax, at, { k: k.totals, width: dw.tax, align: 'right' });
        text(money(row.net + row.tax), dx.gross, at, { k: k.totals, width: dw.gross, align: 'right' });
        at += row.height;
      }
      rule(at - 2 * k.totals, '#e2e2e2', 0.3);
    });
    at += 6 * k.totals;
    text(label(labels, 'deductedTotal'), rx(262), at, { k: k.totals, width: amountX - rx(262) - 6, align: 'right' });
    text(money(-final.deductedGross), amountX, at, { k: k.totals, width: amountWidth, align: 'right' });
    at += 16 * k.totals;
    // The amount due: the last and strongest figure of the page.
    doc.rect(rx(262), at - 3 * k.totals, RIGHT - rx(262), 24 * k.totals).fillColor('#ececec').fill();
    doc.moveTo(rx(262), at - 3 * k.totals).lineTo(RIGHT, at - 3 * k.totals).lineWidth(1.2).strokeColor(accent).stroke();
    text(label(labels, 'amountDue'), rx(266), at + 3 * k.totals, { k: k.totals, font: 'bold', size: 11, width: amountX - rx(266) - 6, align: 'right' });
    text(money(final.amountDue), amountX, at + 2 * k.totals, { k: k.totals, font: 'bold', size: 13, width: amountWidth, align: 'right' });
    return at + 34 * k.totals;
  }

  /** The first part of a text that fits in `room` when drawn as the closing text is: whole lines, cut between words; empty when not even two lines (or the whole text) fit. */
  const fittingPart = (value: string, room: number): string => {
    const needs = (part: string): number => height(part, WIDTH, CLOSING_SIZE, 'regular', k.text);
    if (needs(value) <= room) return value;
    if (needs('x\nx') > room) return '';
    let fits = 0;
    let tooLong = value.length;
    while (tooLong - fits > 1) {
      const middle = Math.floor((fits + tooLong) / 2);
      if (needs(value.slice(0, middle)) <= room) fits = middle;
      else tooLong = middle;
    }
    if (/\s/u.test(value.charAt(fits))) return value.slice(0, fits).trimEnd();
    const words = value.slice(0, fits).replace(/\S+$/u, '').trimEnd();
    // One word longer than the page: it is cut where the page ends (never inside a character of two code units).
    return words !== '' ? words : value.slice(0, /[\uDC00-\uDFFF]/u.test(value.charAt(fits)) ? fits - 1 : fits);
  };
  /** Draws the closing text from `from` on and returns where it ends. A short one is kept together, a long one goes on over the following pages. */
  const drawClosingText = (value: string, from: number): number => {
    const pageTop = CONTINUATION_TOP + 14 * s;
    let at = from;
    const whole = height(value, WIDTH, CLOSING_SIZE, 'regular', k.text);
    if (at + whole > BODY_BOTTOM && whole <= (BODY_BOTTOM - pageTop) / 4) {
      plainPage();
      at = pageTop;
    }
    let rest = value;
    while (rest !== '') {
      const part = fittingPart(rest, BODY_BOTTOM - at);
      if (part !== '') {
        const used = text(part, LEFT, at, { k: k.text, size: CLOSING_SIZE });
        frame('text', LEFT, at, WIDTH, used);
        at += used;
        rest = rest.slice(part.length).trimStart();
      }
      if (rest !== '') {
        plainPage();
        at = pageTop;
      }
    }
    return at;
  };

  // Totals: kept together on one page.
  const totalRows: Array<{ caption: string; amount: number; bold?: boolean }> = [];
  const taxed = invoice.byRate.filter((rate) => rate.rateBp !== 0 || rate.tax !== 0);
  // A discount on the whole document (ADR-0037): the sum of the lines, the discount, and with more than one rate the net after it; the rows per rate that follow are after it too.
  if (invoice.documentDiscount !== undefined) {
    const discount = invoice.documentDiscount;
    const percent = discount.percentBp === undefined ? '' : ` ${formatRateText(discount.percentBp, locale)}`;
    totalRows.push({ caption: label(labels, 'linesTotal'), amount: discount.linesNet });
    totalRows.push({ caption: `${label(labels, 'discount')}${percent}`, amount: -discount.discountNet });
    if (invoice.byRate.length > 1) totalRows.push({ caption: label(labels, 'netAfterDiscount'), amount: invoice.netTotal });
  }
  if (invoice.byRate.length > 1 || taxed.length > 0) {
    for (const rate of invoice.byRate) {
      totalRows.push({ caption: `${label(labels, 'netByRate')} ${formatRateText(rate.rateBp, locale)}`, amount: rate.net });
      if (taxed.length > 0) totalRows.push({ caption: `${label(labels, 'vat')} ${formatRateText(rate.rateBp, locale)}`, amount: rate.tax });
    }
  } else {
    totalRows.push({ caption: label(labels, 'net'), amount: invoice.netTotal });
  }
  totalRows.push({ caption: label(labels, 'total'), amount: invoice.grossTotal, bold: true });
  const notesHeight = invoice.notes.reduce((sum, note) => sum + height(note, WIDTH, 9, 'regular', k.text) + 4 * k.text, 0);
  const paymentBlock = paymentLines(invoice);
  const paymentHeight = paymentBlock.reduce((sum, row) => sum + height(row, WIDTH, 8.5, 'regular', k.payment) + 2 * k.payment, 0);
  const final = advance !== undefined && advance.kind !== 'advance' ? advance : undefined;
  const deduction = final === undefined ? undefined : deductionLayout(final);
  const needed = totalRows.length * (14 * k.totals) + 18 * k.totals + (deduction === undefined ? notesHeight + paymentHeight + 24 * s : deduction.minHeight);
  if (y + needed > BODY_BOTTOM) {
    newPage();
  }
  y += 6 * k.totals;
  const totalsTop = y;
  for (const row of totalRows) {
    if (row.bold) {
      doc.moveTo(rx(300), y - 2 * k.totals).lineTo(RIGHT, y - 2 * k.totals).lineWidth(0.8).strokeColor(accent).stroke();
      y += 2 * k.totals;
    }
    text(row.caption, rx(300), y, { k: k.totals, width: amountX - rx(300) - 6, align: 'right', font: row.bold ? 'bold' : 'regular', size: row.bold ? 10 : 9 });
    text(money(row.amount), amountX, y, { k: k.totals, width: amountWidth, align: 'right', font: row.bold ? 'bold' : 'regular', size: row.bold ? 10 : 9 });
    y += row.bold ? 16 * k.totals : 14 * k.totals;
  }
  frame('totals', rx(300), totalsTop, RIGHT - rx(300), y - totalsTop);
  y += 10 * k.totals;
  if (final !== undefined && deduction !== undefined) {
    y = drawDeductions(final, deduction, y);
    if (y + notesHeight + paymentHeight + 14 * s > BODY_BOTTOM) {
      plainPage();
      y = CONTINUATION_TOP + 14 * s;
    }
  }
  const notesTop = y;
  for (const note of invoice.notes) y += text(note, LEFT, y, { k: k.text, size: 9 }) + 4 * k.text;
  if (y > notesTop) frame('text', LEFT, notesTop, WIDTH, y - notesTop);
  const closingText = invoice.closingText?.trim() ?? '';
  if (closingText !== '') {
    y = drawClosingText(closingText, y + 4 * s) + 4 * k.text;
    // The payment details stay together; without a closing text the totals have kept room for them.
    if (y + 4 * s + paymentHeight > BODY_BOTTOM) {
      plainPage();
      y = CONTINUATION_TOP + 14 * s;
    }
  }
  y += 4 * s;
  const paymentTop = y;
  for (const row of paymentBlock) y += text(row, LEFT, y, { k: k.payment, size: 8.5, color: GRAY }) + 2 * k.payment;
  if (y > paymentTop) frame('payment', LEFT, paymentTop, WIDTH, y - paymentTop);
  // Extras at the end of the body: after the last block, kept together, on the next page when they do not fit.
  for (const extra of extras) {
    if (extra.area !== 'bodyEnd') continue;
    const width = extra.widthMm * MM;
    const box = extraBox(extra, width, extra.maxHeightMm * MM);
    if (box === undefined || (extra.kind === 'text' && box.height === 0)) continue;
    let above = extra.spaceAboveMm * MM;
    if (y + above + box.height > BODY_BOTTOM) {
      plainPage();
      y = CONTINUATION_TOP + 14 * s;
      above = 0;
    }
    y += above;
    const x = extra.place === 'left' ? LEFT : extra.place === 'center' ? LEFT + (WIDTH - width) / 2 : RIGHT - width;
    box.draw(x, y, extra.place);
    frame('extra', x, y, width, box.height, { id: extra.id, kind: extra.kind, overflow: box.overflow });
    y += box.height;
  }

  // ScanToPay (ADR-0039): lower corner of the last page, above the footer; a page of its own when the content reaches into it.
  const scan = scanToPayMatrixOf(invoice);
  if (scan !== undefined) {
    const box = scanToPayBox(scan.length);
    if (y > FOOTER_TOP - 14 - box.height - 8) plainPage();
    drawScanToPay(scan, box);
  }

  // Footer and page numbers.
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    // The page number stands at the right edge, below the three lines the right column usually has. A column set to the right reaches that edge,
    // so when such a column is longer the number moves below it. Without a chosen alignment nothing moves.
    let pageNumberTop = FOOTER_TOP_STD + FOOTER_ROW * k.footer;
    if (!paper && (m.footer.onEveryPage || index === 0)) {
      rule(FOOTER_TOP - 6, RULE, 0.4);
      let footerBottom = FOOTER_TOP;
      footerBlocks.forEach((blocks, i) => {
        const free = m.footerFrames[i] ?? null;
        if (free !== null) {
          // A free frame: the lines that fit its largest height are drawn, aligned to its anchor side; the footer neither grows nor moves for it.
          let at = free.y;
          let overflow = false;
          for (const block of blocks) {
            if (overflow) break;
            const fitted = fitLines(block.lines, free.width, free.y + free.maxHeight - at, 7, 1.5, 'regular', k.footer);
            if (fitted.lines.length > 0) at += text(fitted.lines.join('\n'), free.x, at, { k: k.footer, size: 7, color: block.light ? LIGHT : GRAY, width: free.width, align: m.footerAligns[i] ?? free.align, lineGap: 1.5 });
            overflow = fitted.overflow;
          }
          frame('footerColumn', free.x, free.y, free.width, free.maxHeight, { index: i, page: index + 1, overflow });
          return;
        }
        const x = LEFT + i * (footerColumnWidth + 6);
        const align = m.footerAligns[i] ?? null;
        let at = FOOTER_TOP;
        let clipped = false;
        for (const block of blocks) {
          if (clipped) break;
          let lines: readonly string[] = block.lines;
          if (footerColumnLimit !== undefined) {
            const fitted = fitLines(lines, footerColumnWidth, FOOTER_TOP + footerColumnLimit - at, 7, 1.5, 'regular', k.footer);
            lines = fitted.lines;
            clipped = fitted.overflow;
          }
          if (lines.length > 0) at += text(lines.join('\n'), x, at, { k: k.footer, size: 7, color: block.light ? LIGHT : GRAY, width: footerColumnWidth, lineGap: 1.5, ...(align !== null && { align }) });
        }
        frame('footerColumn', x, FOOTER_TOP, footerColumnWidth, at - FOOTER_TOP, { index: i, page: index + 1, overflow: clipped });
        footerBottom = Math.max(footerBottom, at);
        if (align === 'right' && i === columnCount - 1 && at > pageNumberTop) pageNumberTop = Math.min(at + 1, PAGE_HEIGHT - 12 * k.footer);
      });
      if (!footerTextInColumn && invoice.footerText !== undefined && invoice.footerText !== '') {
        const used = text(invoice.footerText, LEFT, FOOTER_TOP_STD + FOOTER_ROW * k.footer, { k: k.footer, size: 7, color: LIGHT, width: WIDTH - 60 });
        footerBottom = Math.max(footerBottom, FOOTER_TOP_STD + FOOTER_ROW * k.footer + used);
      }
      frame('footer', LEFT, FOOTER_TOP - 6, WIDTH, footerBottom - (FOOTER_TOP - 6), { page: index + 1 });
    }
    // Free extras of the letterhead (first page) and of the footer (the pages that have the footer), drawn after the rest of the page; also on a letter paper.
    for (const extra of extras) {
      if (extra.area === 'bodyEnd' || (extra.area === 'letterhead' ? index !== 0 : !(m.footer.onEveryPage || index === 0))) continue;
      const free = freeFrameBox(extra);
      const box = extraBox(extra, free.width, free.maxHeight);
      if (box === undefined) continue;
      box.draw(free.x, free.y, free.align);
      frame('extra', free.x, free.y, free.width, free.maxHeight, { id: extra.id, kind: extra.kind, page: index + 1, overflow: box.overflow });
    }
    if (m.footer.pageNumbers) text(`${label(labels, 'page')} ${index + 1}/${range.count}`, RIGHT - 60, pageNumberTop, { k: k.footer, size: 7, color: GRAY, width: 60, align: 'right' });
  }

  if (options.report !== undefined) {
    options.report.pageWidthMm = Math.round((PAGE_WIDTH / MM) * 100) / 100;
    options.report.pageHeightMm = Math.round((PAGE_HEIGHT / MM) * 100) / 100;
    options.report.pageCount = range.count;
    options.report.areas = m.areas;
    if (paper) options.report.letterPaper = true;
  }
  // A recording of the drawing calls needs no finished PDF (and no embedded fonts): the document is dropped.
  if (options.draw !== undefined) return Promise.resolve(new Uint8Array(0));
  doc.end();
  return finished;
}

/**
 * The product's renderer: the page from the printable snapshot, with the EN 16931 XML of `en16931` embedded when
 * there is one. The creation date is the issue date, so the same snapshot gives the same bytes.
 */
export function renderIssuedInvoice(
  input: {
    readonly printable: PrintableInvoice;
    readonly en16931?: Invoice | undefined;
    readonly createdAt: Date;
    readonly logo?: PrintLogo | undefined;
    readonly letterPaper?: PrintLogo | undefined;
    readonly letterPaperFollowing?: PrintLogo | undefined;
    readonly layout?: DocumentLayout | undefined;
    readonly ownFonts?: OwnFontFiles | undefined;
    readonly extraImages?: Readonly<Record<string, PrintLogo>> | undefined;
    readonly report?: LayoutFrameReport | undefined;
    /** See `InvoiceRenderOptions.draw`. */
    readonly draw?: DrawHooks | undefined;
  },
  producer = 'MARIE',
): Promise<Uint8Array> {
  return renderInvoicePdf(input.printable, {
    createdAt: input.createdAt,
    producer,
    ...(input.logo !== undefined && { logo: input.logo }),
    ...(input.letterPaper !== undefined && { letterPaper: input.letterPaper }),
    ...(input.letterPaperFollowing !== undefined && { letterPaperFollowing: input.letterPaperFollowing }),
    ...(input.layout !== undefined && { layout: input.layout }),
    ...(input.ownFonts !== undefined && { ownFonts: input.ownFonts }),
    ...(input.extraImages !== undefined && { extraImages: input.extraImages }),
    ...(input.report !== undefined && { report: input.report }),
    ...(input.draw !== undefined && { draw: input.draw }),
    ...(input.en16931 !== undefined && input.draw === undefined && { embeddedXml: writeCii(input.en16931) }),
  });
}

/** Module width of the code: 0.4 mm (the PSA asks for 0.38 to 0.51 mm). */
const SCAN_MODULE = 0.4 * MM;

interface ScanToPayBox {
  readonly width: number;
  readonly height: number;
  /** Space between the frame and the code on the left, top and bottom, and between the code and the mark: four modules. */
  readonly padding: number;
  /** The strip on the right that carries the mark. */
  readonly strip: number;
}

function scanToPayBox(modules: number): ScanToPayBox {
  const padding = 4 * SCAN_MODULE;
  const strip = 11;
  return { width: padding + modules * SCAN_MODULE + padding + strip, height: padding * 2 + modules * SCAN_MODULE, padding, strip };
}

/** True when the page prints the payment code: what the issue freezes into the snapshot (ADR-0039). */
export function printsScanToPay(invoice: PrintableInvoice): boolean {
  return scanToPayMatrixOf(invoice) !== undefined;
}

/** The matrix of the code to print, or undefined: the invoice does not ask for one, is not one to pay, or no valid code can be made (the page is then printed without). */
function scanToPayMatrixOf(invoice: PrintableInvoice): boolean[][] | undefined {
  if (invoice.scanToPay !== true || invoice.isDraft || invoice.kind === 'estimate' || invoice.number === undefined) return undefined;
  const bank = invoice.seller.bank;
  if (bank === undefined) return undefined;
  const amountMinor = invoice.advanceFinal !== undefined && invoice.advanceFinal.kind !== 'advance' ? invoice.advanceFinal.amountDue : invoice.grossTotal;
  try {
    return scanToPayMatrix(
      scanToPayPayload({ name: bank.accountHolder ?? invoice.seller.name, iban: bank.iban, bic: bank.bic, amountMinor, currency: invoice.currency, remittance: invoice.number }),
    );
  } catch (error) {
    if (error instanceof ScanToPayError) return undefined;
    throw error;
  }
}

function paymentLines(invoice: PrintableInvoice): string[] {
  const { labels } = invoice;
  const rows: string[] = [];
  if (invoice.paymentTerms !== undefined && invoice.paymentTerms !== '') rows.push(invoice.paymentTerms);
  const bank = invoice.seller.bank;
  if (bank !== undefined && !invoice.isDraft) {
    const parts = [
      ...(bank.accountHolder === undefined ? [] : [`${label(labels, 'accountHolder')}: ${bank.accountHolder}`]),
      `${label(labels, 'iban')}: ${bank.iban}`,
      ...(bank.bic === undefined ? [] : [`${label(labels, 'bic')}: ${bank.bic}`]),
      ...(invoice.number === undefined || invoice.kind === 'estimate' ? [] : [`${label(labels, 'paymentReference')}: ${invoice.number}`]),
    ];
    rows.push(parts.join('  ·  '));
  } else if (bank !== undefined) {
    rows.push(`${label(labels, 'iban')}: ${bank.iban}${bank.bic === undefined ? '' : `  ·  ${label(labels, 'bic')}: ${bank.bic}`}`);
  }
  return rows;
}

interface FooterBlock {
  readonly lines: string[];
  /** The organization's footer text is set lighter than the statements. */
  readonly light: boolean;
}

/**
 * The footer columns of a layout as blocks of lines: a field the business does not have is skipped, a free text prints as given,
 * and the footer text is a block of its own (lighter). Consecutive lines of one column are one block, so they are drawn by one call.
 * A column with nothing to print is one empty block, as the old page drew three columns whatever they held.
 */
function footerBlocksOf(invoice: PrintableInvoice, columns: readonly (readonly FooterItem[])[]): FooterBlock[][] {
  const { labels, seller } = invoice;
  const linesOf = (item: FooterItem): string[] => {
    if ('text' in item) return [item.text];
    switch (item.field) {
      case 'name':
        return [seller.name];
      case 'address':
        return seller.addressLines.slice(0, 3);
      case 'phone':
        return seller.phone === undefined ? [] : [`${label(labels, 'phone')} ${seller.phone}`];
      case 'email':
        return seller.email === undefined ? [] : [`${label(labels, 'email')} ${seller.email}`];
      case 'web':
        return seller.web === undefined ? [] : [`${label(labels, 'web')} ${seller.web}`];
      case 'vatId':
        return seller.vatId === undefined ? [] : [`${label(labels, 'sellerVatId')} ${seller.vatId}`];
      case 'taxNumber':
        return seller.taxNumber === undefined ? [] : [`${label(labels, 'sellerTaxNumber')} ${seller.taxNumber}`];
      case 'companyRegister':
        return seller.companyRegister === undefined ? [] : [`${label(labels, 'companyRegister')} ${seller.companyRegister}`];
      case 'accountHolder':
        return seller.bank?.accountHolder === undefined ? [] : [`${label(labels, 'accountHolder')} ${seller.bank.accountHolder}`];
      case 'iban':
        return seller.bank === undefined ? [] : [`${label(labels, 'iban')} ${seller.bank.iban}`];
      case 'bic':
        return seller.bank?.bic === undefined ? [] : [`${label(labels, 'bic')} ${seller.bank.bic}`];
      case 'footerText':
        return invoice.footerText === undefined || invoice.footerText === '' ? [] : [invoice.footerText];
    }
  };
  return columns.map((column) => {
    const blocks: FooterBlock[] = [];
    let open: FooterBlock | undefined;
    for (const item of column) {
      const lines = linesOf(item);
      if ('field' in item && item.field === 'footerText') {
        open = undefined;
        if (lines.length > 0) blocks.push({ lines, light: true });
      } else if (lines.length > 0) {
        if (open === undefined) {
          open = { lines: [], light: false };
          blocks.push(open);
        }
        open.lines.push(...lines);
      }
    }
    return blocks.length === 0 ? [{ lines: [], light: false }] : blocks;
  });
}

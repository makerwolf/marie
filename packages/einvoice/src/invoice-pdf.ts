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
import PDFDocument from 'pdfkit';
import { writeCii } from './cii.js';
import { CONTINUATION_TOP, FOOTER_TOP_STD, MM, PAGE_HEIGHT, PAGE_WIDTH, pageMetrics, type RectMm } from './invoice-metrics.js';
import { layoutRichText, richTextSizes, type FaceKey, type TextLine, type TextMeasurer } from './line-text.js';
import { layoutForKind, type DocumentLayout, type FooterItem } from './layout.js';
import type { Invoice } from './model.js';
import { XML_FILE_NAME, facturXMetadata } from './pdf.js';
import { documentKindOf, type PrintLabels, type PrintableAdvanceFinal, type PrintableInvoice, type PrintableLine } from './printable.js';
import { ScanToPayError, scanToPayMatrix, scanToPayPayload } from './scan-to-pay.js';

const GRAY = '#555555';
const LIGHT = '#999999';
const RULE = '#bbbbbb';
const INK = '#111111';

export interface InvoiceRenderOptions {
  /** Creation and modification time of the PDF. Pass the issue date (a fixed value) to get reproducible bytes. */
  readonly createdAt: Date;
  readonly producer: string;
  /** The EN 16931 XML to embed (Factur-X). Absent: a plain PDF/A-3 invoice without an attachment. */
  readonly embeddedXml?: string | undefined;
  /** The company logo (PNG or JPEG bytes), printed at the place the layout gives (top left without a layout), fitted into its box. Absent: the business name stands there. */
  readonly logo?: PrintLogo | undefined;
  /**
   * The layout to draw with (ADR-0050). Absent: the look and the two font files MARIE had before layouts, byte for byte; a document issued
   * before 2026-12-11 has no layout in its snapshot and is drawn this way for good.
   */
  readonly layout?: DocumentLayout | undefined;
  /** Receives where each element was drawn (see `LayoutFrameReport`); the bytes are the same with and without it. */
  readonly report?: LayoutFrameReport | undefined;
}

/** Where the renderer drew an element of the page (ADR-0050 slice 3): millimetres from the top-left corner of the page, page numbers from 1. */
export interface LayoutFrame {
  /** `logo`, `contact`, `returnAddress`, `addressField`, `infoBlock`, `table`, `paymentCode`, `footer`, `footerColumn`. */
  readonly element: string;
  /** The column of a `footerColumn`, from 0. */
  readonly index?: number;
  /** `logo`: `logo` when the image is drawn (its box, not the fitted image), `name` when the business name stands in its place (the box of the text line). */
  readonly kind?: 'logo' | 'name';
  readonly page: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  /**
   * `contact` and `footerColumn` of a free frame: the frame itself (its width and largest height), and `true` when lines did not fit and were not drawn.
   * An element in its place reports what was drawn.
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

/** Filled by the renderer when given in the options: it reads the positions the drawing used and changes no byte of the page. */
export interface LayoutFrameReport {
  frames: LayoutFrame[];
  pageWidthMm: number;
  pageHeightMm: number;
  pageCount: number;
  /** The areas free elements may use for this layout (letterhead, footer), in millimetres; set by the renderer. */
  areas?: { readonly letterhead: RectMm; readonly footer: RectMm };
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

type FontKey = 'regular' | 'bold' | 'heading';
type Align = 'left' | 'right' | 'center';

export function renderInvoicePdf(invoice: PrintableInvoice, options: InvoiceRenderOptions): Promise<Uint8Array> {
  const { labels, locale, currency } = invoice;
  const money = (minor: number): string => formatMoney(minor, currency, locale);
  const heading = invoice.number === undefined ? invoice.title : `${invoice.title} ${invoice.number}`;

  // ADR-0050 slice 5: the deviation of this kind of document is laid over the base here, so a frozen layout keeps all its deviations.
  const layout = options.layout === undefined ? undefined : layoutForKind(options.layout, documentKindOf(invoice));
  const m = pageMetrics(layout);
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
    created.registerFont('regular', m.fontFiles.regular);
    created.registerFont('bold', m.fontFiles.bold);
    created.registerFont('italic', m.fontFiles.italic);
    created.registerFont('boldItalic', m.fontFiles.boldItalic);
    if (m.fontFiles.heading !== undefined) created.registerFont('heading', m.fontFiles.heading);
    return created;
  };
  const doc = makeDocument();
  /** The registered name of a font; the heading font is the bold one when the layout names none. */
  const fontName = (font: FontKey): string => (font === 'heading' && m.fontFiles.heading === undefined ? 'bold' : font);

  /** Records where an element was drawn (points in, millimetres out); reads positions only, never touches the document. */
  let pageNumber = 1;
  const frame = (element: string, x: number, top: number, width: number, height: number, extra: { index?: number; kind?: 'logo' | 'name'; page?: number; overflow?: boolean } = {}): void => {
    if (options.report === undefined) return;
    const round = (value: number): number => Math.round((value / MM) * 100) / 100;
    options.report.frames.push({ element, ...(extra.index !== undefined && { index: extra.index }), ...(extra.kind !== undefined && { kind: extra.kind }), page: extra.page ?? pageNumber, xMm: round(x), yMm: round(top), widthMm: round(width), heightMm: round(height), ...(extra.overflow === true && { overflow: true }) });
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
  const logoImage = options.logo === undefined ? undefined : (doc as unknown as { openImage(source: Buffer): PDFKit.Mixins.ImageSrc }).openImage(Buffer.from(options.logo.bytes));

  type TextOptions = { font?: FontKey; size?: number; color?: string; width?: number; align?: Align; lineGap?: number; unscaled?: boolean };
  const text = (value: string, x: number, y: number, o: TextOptions = {}): number => {
    const k = o.unscaled === true ? 1 : s;
    doc.font(fontName(o.font ?? 'regular')).fontSize((o.size ?? 9) * k).fillColor(o.color ?? INK);
    const opts = { width: o.width ?? WIDTH, align: o.align ?? 'left', lineGap: (o.lineGap ?? 1) * k } as const;
    doc.text(value, x, y, opts);
    return doc.heightOfString(value, opts);
  };
  const height = (value: string, width: number, size = 9, font: 'regular' | 'bold' = 'regular'): number => {
    doc.font(font).fontSize(size * s);
    return doc.heightOfString(value, { width, lineGap: 1 * s });
  };
  /** The first lines (whole lines of text, each possibly wrapped) that fit in `maxHeight` when drawn as `text` draws them at `size` with `lineGap`. */
  const fitLines = (lines: readonly string[], width: number, maxHeight: number, size: number, lineGap: number): { lines: readonly string[]; overflow: boolean } => {
    doc.font('regular').fontSize(size * s);
    let count = lines.length;
    while (count > 0 && doc.heightOfString(lines.slice(0, count).join('\n'), { width, lineGap: lineGap * s }) > maxHeight) count -= 1;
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
  if (layout !== undefined) {
    // Today's room is five lines of the footer type; a column that needs more moves the footer up by the difference.
    const probe = makeDocument();
    const measure = (value: string): number => {
      probe.font('regular').fontSize(7 * s);
      return probe.heightOfString(value, { width: footerColumnWidth, lineGap: 1.5 * s });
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
    doc.save();
    doc.rotate(-35, { origin: [PAGE_WIDTH / 2, PAGE_HEIGHT / 2] });
    text(label(labels, 'draft'), 60, PAGE_HEIGHT / 2 - 50, { font: 'bold', size: 96, color: '#e4e4e4', width: PAGE_WIDTH - 120, align: 'center', unscaled: true });
    doc.restore();
  };

  const foldMarks = (): void => {
    for (const mark of m.foldMarks) {
      doc.moveTo(0, mark.y).lineTo(mark.length, mark.y).lineWidth(0.4).strokeColor(LIGHT).stroke();
    }
  };

  watermark();
  foldMarks();

  // Letterhead: the sender's name and contact data.
  const seller = invoice.seller;
  if (options.logo !== undefined && logoImage !== undefined) {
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
    const nameHeight = text(seller.name, free.x, free.y, { font: 'bold', size: 13, width: m.letterhead.logo.width, align: free.align });
    frame('logo', free.x, free.y, m.letterhead.logo.width, nameHeight, { kind: 'name' });
  } else {
    const at = m.letterhead.nameBox(m.letterhead.logo.place);
    const nameHeight = text(seller.name, at.x, 36, { font: 'bold', size: 13, width: 250, ...(at.align !== 'left' && { align: at.align }) });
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
  if (m.letterhead.contact.visible && m.letterhead.contact.free !== undefined) {
    // A free frame: whole lines are drawn while they fit its largest height; the others are not drawn.
    const box = m.letterhead.contact.free;
    const fitted = fitLines(contact, box.width, box.maxHeight, 8, 1.5);
    const contactHeight = fitted.lines.length === 0 ? 0 : text(fitted.lines.join('\n'), box.x, box.y, { size: 8, color: GRAY, width: box.width, align: box.align, lineGap: 1.5 });
    frame('contact', box.x, box.y, box.width, box.maxHeight, { overflow: fitted.overflow });
    if (box.x < m.info.x + m.info.width && m.info.x < box.x + box.width) contactBottom = box.y + contactHeight + 6 * s;
  } else if (m.letterhead.contact.visible) {
    const contactHeight = text(contact.join('\n'), m.letterhead.contact.x, 36, { size: 8, color: GRAY, width: m.letterhead.contact.width, align: m.letterhead.contact.align, lineGap: 1.5 });
    const overInfo = m.letterhead.contact.x < m.info.x + m.info.width && m.info.x < m.letterhead.contact.x + m.letterhead.contact.width;
    frame('contact', m.letterhead.contact.x, 36, m.letterhead.contact.width, contactHeight);
    if (overInfo) contactBottom = 36 + contactHeight + 6 * s;
  }

  // The window: one-line return address (7 pt), then the recipient.
  if (m.returnAddressLine) {
    const returnAddress = [seller.name, ...seller.addressLines.slice(0, 2)].join(' · ');
    text(returnAddress, m.window.x, m.returnY, { size: 6.5, color: GRAY, width: m.window.width });
    doc.moveTo(m.window.x, m.returnY + 9 * s).lineTo(m.window.x + m.window.width, m.returnY + 9 * s).lineWidth(0.3).strokeColor(RULE).stroke();
    frame('returnAddress', m.window.x, m.returnY, m.window.width, 9 * s);
  }
  const recipientHeight = text([invoice.buyer.name, ...invoice.buyer.addressLines].join('\n'), m.window.x, m.recipientY, { size: 10, width: m.window.width, lineGap: 1.5 });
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
  if (invoice.buyer.vatId !== undefined) facts.push([label(labels, 'customerVatId'), invoice.buyer.vatId]);
  if (seller.vatId !== undefined) facts.push([label(labels, 'sellerVatId'), seller.vatId]);
  if (seller.taxNumber !== undefined) facts.push([label(labels, 'sellerTaxNumber'), seller.taxNumber]);
  let infoY = Math.max(m.recipientY, contactBottom);
  const infoTop = infoY;
  for (const [key, value] of facts) {
    text(key, infoX, infoY, { size: 7.5, color: GRAY, width: m.info.width });
    infoY += 9 * s;
    infoY += text(value, infoX, infoY, { size: 9, width: m.info.width }) + 3 * s;
  }
  frame('infoBlock', infoX, infoTop, m.info.width, Math.max(0, infoY - infoTop - 3 * s));

  // Title.
  let y = Math.max(m.titleMinY, infoY + 14 * s);
  text(heading, LEFT, y, { font: 'heading', size: 16, color: accent });
  y += 26 * s;
  if (invoice.reference !== undefined) y += text(invoice.reference, LEFT, y, { size: 9, color: GRAY }) + 4 * s;
  if (invoice.headerText !== undefined && invoice.headerText !== '') y += text(invoice.headerText, LEFT, y, { size: 9.5 }) + 8 * s;
  if (invoice.priceModeText !== undefined) y += text(invoice.priceModeText, LEFT, y, { size: 8, color: GRAY }) + 4 * s;
  y += 4 * s;

  // Table.
  const table = m.table;
  const descWidth = table.description.width;
  const tableHeader = (at: number): number => {
    const keys: Record<string, string> = { position: 'position', description: 'description', quantity: 'quantity', unit: 'unit', unitPrice: 'unitPrice', vatRate: 'vatRate', amount: 'amount' };
    for (const box of table.columns) {
      text(label(labels, keys[box.column] ?? box.column), box.x, at, { font: 'bold', size: 8, color: GRAY, width: box.width, align: box.align });
    }
    rule(at + 12 * s, accent, 0.6);
    return at + 18 * s;
  };
  let tableTop = y;
  /** The table on this page ends at `bottom`: one frame per page it appears on. */
  const closeTable = (bottom: number): void => frame('table', LEFT, tableTop, WIDTH, Math.max(0, bottom - tableTop));
  y = tableHeader(y);

  let running = 0;
  const carried = (at: number, key: 'carriedForward' | 'carriedOver'): number => {
    const caption = key === 'carriedForward' ? label(labels, 'carriedForward') : `${label(labels, 'carriedOver')} ${pageNumber - 1}`;
    text(caption, table.description.x, at, { size: 8.5, color: GRAY, width: Math.max(40, table.amount.x - table.description.x - 6), align: 'right' });
    text(money(running), table.amount.x, at, { size: 8.5, color: GRAY, width: RIGHT - table.amount.x, align: 'right' });
    return at + 15 * s;
  };
  const plainPage = (): void => {
    doc.addPage();
    pageNumber += 1;
    watermark();
    foldMarks();
    if (m.followingLogo && logoImage !== undefined) {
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
  const faceFont = (face: FaceKey): string => face;
  const fontMetrics = (face: FaceKey, size: number): { ascent: number; descent: number; gap: number } => {
    doc.font(faceFont(face)).fontSize(size);
    const font = (doc as unknown as { _font: { ascender: number; descender: number; lineGap: number } })._font;
    return { ascent: (font.ascender / 1000) * size, descent: (-font.descender / 1000) * size, gap: (font.lineGap / 1000) * size };
  };
  const measurer: TextMeasurer = {
    width: (value, face, size) => doc.font(faceFont(face)).fontSize(size).widthOfString(value),
    metrics: fontMetrics,
  };
  const descriptionSizes = richTextSizes(s, INK);
  const drawTextLine = (line: TextLine, x: number, top: number): void => {
    const baseline = top + line.ascent;
    if (line.marker !== undefined) {
      doc.font('regular').fontSize(line.marker.size).fillColor(INK);
      doc.text(line.marker.text, x + line.marker.x, baseline - fontMetrics('regular', line.marker.size).ascent, { lineBreak: false });
    }
    for (const fragment of line.fragments) {
      doc.font(faceFont(fragment.face)).fontSize(fragment.size).fillColor(fragment.color);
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
  /** The pieces of a rich line below each other: the name, the description's lines, then the discount text (below the description). */
  const piecesOf = (line: PrintableLine): Piece[] => {
    const name = line.name ?? line.description;
    const nameFont = m.nameBold ? 'bold' : 'regular';
    const pieces: Piece[] = [{ pre: 0, height: height(name, descWidth, 9, nameFont), draw: (x, top, width) => void text(name, x, top, { font: nameFont, width }) }];
    if (line.richDescription !== undefined && line.richDescription !== null) {
      for (const textLine of layoutRichText(line.richDescription, descWidth, descriptionSizes, measurer)) {
        pieces.push({ pre: textLine.pre, height: textLine.height, draw: (x, top) => drawTextLine(textLine, x, top) });
      }
    }
    if (line.discountText !== undefined) {
      const discount = line.discountText;
      pieces.push({ pre: 0, height: height(discount, descWidth, 8), draw: (x, top, width) => void text(discount, x, top, { size: 8, color: GRAY, width }) });
    }
    return pieces;
  };
  const rowHeight = (line: PrintableLine): number => {
    const desc = line.discountText === undefined ? line.description : `${line.description}\n${line.discountText}`;
    return Math.max(height(desc, descWidth), 11 * s) + 7 * s;
  };
  const rowLimit = BODY_BOTTOM - 15 * s;
  for (const line of invoice.lines) {
    const rich = isRich(line) ? piecesOf(line) : undefined;
    // A rich line starts where its name and the first line below it fit; the rest may go to the next page.
    const h = rich === undefined ? rowHeight(line) : (rich[0]?.height ?? 0) + (rich[1] === undefined ? 0 : rich[1].pre + rich[1].height) + 7 * s;
    if (y + Math.max(h, rich === undefined ? 0 : 11 * s + 7 * s) > rowLimit) {
      y = carried(y, 'carriedForward');
      closeTable(y);
      newPage();
      tableTop = CONTINUATION_TOP + 14 * s;
    }
    for (const box of table.columns) {
      switch (box.column) {
        case 'position':
          text(String(line.position), box.x, y, { width: box.width });
          break;
        case 'description':
          if (rich !== undefined) break;
          text(line.description, box.x, y, { width: box.width });
          if (line.discountText !== undefined) {
            const first = height(line.description, descWidth);
            text(line.discountText, box.x, y + first, { size: 8, color: GRAY, width: box.width });
          }
          break;
        case 'quantity':
          text(formatQuantityText(line.quantityMilli, locale), box.x, y, { width: box.width, align: 'right' });
          break;
        case 'unit':
          text(line.unitLabel, box.x, y, { width: box.width });
          break;
        case 'unitPrice':
          text(money(line.unitPrice), box.x, y, { width: box.width, align: 'right' });
          break;
        case 'vatRate':
          text(formatRateText(line.rateBp, locale), box.x, y, { width: box.width, align: 'right', size: 8.5 });
          break;
        case 'amount':
          text(money(line.amount), box.x, y, { width: box.width, align: 'right' });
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
      rich.forEach((piece, index) => {
        // After the first piece the next one must fit with the padding of the row; a page break repeats the table head. The first piece on a page is always drawn, so a
        // description taller than a page goes on and never loops.
        if (index > 0 && !fresh && y + piece.pre + piece.height + 7 * s > rowLimit) {
          // `running` already holds this line's amount, which is on the page before: the carried amount of that page is the one before it.
          y = carried(y, 'carriedForward');
          closeTable(y);
          newPage();
          tableTop = CONTINUATION_TOP + 14 * s;
          rowTop = y;
          fresh = true;
        }
        y += fresh && index > 0 ? 0 : piece.pre;
        piece.draw(descriptionX, y, descWidth);
        y += piece.height;
        fresh = false;
      });
      y = Math.max(y, rowTop + 11 * s) + 7 * s;
    }
    rule(y - 3 * s, '#e2e2e2', 0.3);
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
        height: Math.max(height(index === 0 ? caption : ' ', dw.caption), 11 * s) + 4 * s,
      }));
    });
    const closing = 16 * s + 34 * s;
    const first = (groups[0] ?? []).reduce((sum, row) => sum + row.height, 0);
    return { groups, closing, minHeight: 16 * s + 18 * s + first + closing + 10 * s };
  }
  const deductionHeader = (at: number): number => {
    text(label(labels, 'deductionsHeading'), LEFT, at, { font: 'heading', size: 9 });
    const head = (value: string, x: number, width: number) => text(value, x, at + 16 * s, { font: 'bold', size: 8, color: GRAY, width, align: 'right' });
    head(label(labels, 'vatRate'), dx.rate, dw.rate);
    head(label(labels, 'net'), dx.net, dw.net);
    head(label(labels, 'vat'), dx.tax, dw.tax);
    head(label(labels, 'total'), dx.gross, dw.gross);
    rule(at + 28 * s, accent, 0.6);
    return at + 34 * s;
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
        if (row.caption !== '') text(row.caption, LEFT, at, { width: dw.caption });
        if (row.rateBp !== undefined) text(formatRateText(row.rateBp, locale), dx.rate, at, { width: dw.rate, align: 'right', size: 8.5 });
        text(money(row.net), dx.net, at, { width: dw.net, align: 'right' });
        text(money(row.tax), dx.tax, at, { width: dw.tax, align: 'right' });
        text(money(row.net + row.tax), dx.gross, at, { width: dw.gross, align: 'right' });
        at += row.height;
      }
      rule(at - 2 * s, '#e2e2e2', 0.3);
    });
    at += 6 * s;
    text(label(labels, 'deductedTotal'), rx(262), at, { width: amountX - rx(262) - 6, align: 'right' });
    text(money(-final.deductedGross), amountX, at, { width: amountWidth, align: 'right' });
    at += 16 * s;
    // The amount due: the last and strongest figure of the page.
    doc.rect(rx(262), at - 3 * s, RIGHT - rx(262), 24 * s).fillColor('#ececec').fill();
    doc.moveTo(rx(262), at - 3 * s).lineTo(RIGHT, at - 3 * s).lineWidth(1.2).strokeColor(accent).stroke();
    text(label(labels, 'amountDue'), rx(266), at + 3 * s, { font: 'bold', size: 11, width: amountX - rx(266) - 6, align: 'right' });
    text(money(final.amountDue), amountX, at + 2 * s, { font: 'bold', size: 13, width: amountWidth, align: 'right' });
    return at + 34 * s;
  }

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
  const notesHeight = invoice.notes.reduce((sum, note) => sum + height(note, WIDTH) + 4 * s, 0);
  const paymentBlock = paymentLines(invoice);
  const paymentHeight = paymentBlock.reduce((sum, row) => sum + height(row, WIDTH, 8.5) + 2 * s, 0);
  const final = advance !== undefined && advance.kind !== 'advance' ? advance : undefined;
  const deduction = final === undefined ? undefined : deductionLayout(final);
  const needed = totalRows.length * (14 * s) + 18 * s + (deduction === undefined ? notesHeight + paymentHeight + 24 * s : deduction.minHeight);
  if (y + needed > BODY_BOTTOM) {
    newPage();
  }
  y += 6 * s;
  for (const row of totalRows) {
    if (row.bold) {
      doc.moveTo(rx(300), y - 2 * s).lineTo(RIGHT, y - 2 * s).lineWidth(0.8).strokeColor(accent).stroke();
      y += 2 * s;
    }
    text(row.caption, rx(300), y, { width: amountX - rx(300) - 6, align: 'right', font: row.bold ? 'bold' : 'regular', size: row.bold ? 10 : 9 });
    text(money(row.amount), amountX, y, { width: amountWidth, align: 'right', font: row.bold ? 'bold' : 'regular', size: row.bold ? 10 : 9 });
    y += row.bold ? 16 * s : 14 * s;
  }
  y += 10 * s;
  if (final !== undefined && deduction !== undefined) {
    y = drawDeductions(final, deduction, y);
    if (y + notesHeight + paymentHeight + 14 * s > BODY_BOTTOM) {
      plainPage();
      y = CONTINUATION_TOP + 14 * s;
    }
  }
  for (const note of invoice.notes) y += text(note, LEFT, y, { size: 9 }) + 4 * s;
  y += 4 * s;
  for (const row of paymentBlock) y += text(row, LEFT, y, { size: 8.5, color: GRAY }) + 2 * s;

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
    if (m.footer.onEveryPage || index === 0) {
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
            const fitted = fitLines(block.lines, free.width, free.y + free.maxHeight - at, 7, 1.5);
            if (fitted.lines.length > 0) at += text(fitted.lines.join('\n'), free.x, at, { size: 7, color: block.light ? LIGHT : GRAY, width: free.width, align: free.align, lineGap: 1.5 });
            overflow = fitted.overflow;
          }
          frame('footerColumn', free.x, free.y, free.width, free.maxHeight, { index: i, page: index + 1, overflow });
          return;
        }
        const x = LEFT + i * (footerColumnWidth + 6);
        let at = FOOTER_TOP;
        let clipped = false;
        for (const block of blocks) {
          if (clipped) break;
          let lines: readonly string[] = block.lines;
          if (footerColumnLimit !== undefined) {
            const fitted = fitLines(lines, footerColumnWidth, FOOTER_TOP + footerColumnLimit - at, 7, 1.5);
            lines = fitted.lines;
            clipped = fitted.overflow;
          }
          if (lines.length > 0) at += text(lines.join('\n'), x, at, { size: 7, color: block.light ? LIGHT : GRAY, width: footerColumnWidth, lineGap: 1.5 });
        }
        frame('footerColumn', x, FOOTER_TOP, footerColumnWidth, at - FOOTER_TOP, { index: i, page: index + 1, overflow: clipped });
        footerBottom = Math.max(footerBottom, at);
      });
      if (!footerTextInColumn && invoice.footerText !== undefined && invoice.footerText !== '') {
        const used = text(invoice.footerText, LEFT, FOOTER_TOP_STD + FOOTER_ROW * s, { size: 7, color: LIGHT, width: WIDTH - 60 });
        footerBottom = Math.max(footerBottom, FOOTER_TOP_STD + FOOTER_ROW * s + used);
      }
      frame('footer', LEFT, FOOTER_TOP - 6, WIDTH, footerBottom - (FOOTER_TOP - 6), { page: index + 1 });
    }
    if (m.footer.pageNumbers) text(`${label(labels, 'page')} ${index + 1}/${range.count}`, RIGHT - 60, FOOTER_TOP_STD + FOOTER_ROW * s, { size: 7, color: GRAY, width: 60, align: 'right' });
  }

  if (options.report !== undefined) {
    options.report.pageWidthMm = Math.round((PAGE_WIDTH / MM) * 100) / 100;
    options.report.pageHeightMm = Math.round((PAGE_HEIGHT / MM) * 100) / 100;
    options.report.pageCount = range.count;
    options.report.areas = m.areas;
  }
  doc.end();
  return finished;
}

/**
 * The product's renderer: the page from the printable snapshot, with the EN 16931 XML of `en16931` embedded when
 * there is one. The creation date is the issue date, so the same snapshot gives the same bytes.
 */
export function renderIssuedInvoice(
  input: { readonly printable: PrintableInvoice; readonly en16931?: Invoice | undefined; readonly createdAt: Date; readonly logo?: PrintLogo | undefined; readonly layout?: DocumentLayout | undefined; readonly report?: LayoutFrameReport | undefined },
  producer = 'MARIE',
): Promise<Uint8Array> {
  return renderInvoicePdf(input.printable, {
    createdAt: input.createdAt,
    producer,
    ...(input.logo !== undefined && { logo: input.logo }),
    ...(input.layout !== undefined && { layout: input.layout }),
    ...(input.report !== undefined && { report: input.report }),
    ...(input.en16931 !== undefined && { embeddedXml: writeCii(input.en16931) }),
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

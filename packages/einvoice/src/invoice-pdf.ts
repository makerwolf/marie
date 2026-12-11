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
import type { DocumentLayout } from './layout.js';
import type { Invoice } from './model.js';
import { FONT_BOLD, FONT_REGULAR, XML_FILE_NAME, facturXMetadata } from './pdf.js';
import type { PrintLabels, PrintableAdvanceFinal, PrintableInvoice, PrintableLine } from './printable.js';
import { ScanToPayError, scanToPayMatrix, scanToPayPayload } from './scan-to-pay.js';

const MM = 72 / 25.4;
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const LEFT = 20 * MM;
const RIGHT = PAGE_WIDTH - 20 * MM;
const WIDTH = RIGHT - LEFT;
const FOOTER_TOP = 770;
const BODY_BOTTOM = 742;
const CONTINUATION_TOP = 60;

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
  /** The company logo (PNG or JPEG bytes), printed top left of the first page. Absent: the page is the one without a logo. */
  readonly logo?: PrintLogo | undefined;
  /**
   * The layout to draw with (ADR-0050). Absent: the look and the two font files MARIE had before layouts, byte for byte; a document issued
   * before 2026-12-11 has no layout in its snapshot and is drawn this way for good.
   */
  readonly layout?: DocumentLayout | undefined;
}

export interface PrintLogo {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

/** The box the logo is fitted into (aspect ratio kept): 60 mm by 20 mm. */
const LOGO_BOX = { width: 60 * MM, height: 20 * MM };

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

export function renderInvoicePdf(invoice: PrintableInvoice, options: InvoiceRenderOptions): Promise<Uint8Array> {
  const { labels, locale, currency } = invoice;
  const money = (minor: number): string => formatMoney(minor, currency, locale);
  const heading = invoice.number === undefined ? invoice.title : `${invoice.title} ${invoice.number}`;

  const doc = new PDFDocument({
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

  const chunks: Buffer[] = [];
  const finished = new Promise<Uint8Array>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
  });

  doc.registerFont('regular', FONT_REGULAR);
  doc.registerFont('bold', FONT_BOLD);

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

  const text = (value: string, x: number, y: number, o: { font?: 'regular' | 'bold'; size?: number; color?: string; width?: number; align?: 'left' | 'right' | 'center'; lineGap?: number } = {}): number => {
    doc.font(o.font ?? 'regular').fontSize(o.size ?? 9).fillColor(o.color ?? INK);
    const opts = { width: o.width ?? WIDTH, align: o.align ?? 'left', lineGap: o.lineGap ?? 1 } as const;
    doc.text(value, x, y, opts);
    return doc.heightOfString(value, opts);
  };
  const height = (value: string, width: number, size = 9, font: 'regular' | 'bold' = 'regular'): number => {
    doc.font(font).fontSize(size);
    return doc.heightOfString(value, { width, lineGap: 1 });
  };
  const rule = (y: number, color = RULE, width = 0.5): void => {
    doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(width).strokeColor(color).stroke();
  };

  /** The code in its PSA frame, bottom right: the frame with rounded corners, the code, and the mark written from bottom to top on the right. */
  const drawScanToPay = (matrix: readonly (readonly boolean[])[], box: ScanToPayBox): void => {
    const left = RIGHT - box.width;
    const top = FOOTER_TOP - 14 - box.height;
    doc.roundedRect(left, top, box.width, box.height, 6).lineWidth(0.8).strokeColor(INK).stroke();
    const originX = left + box.padding;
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
    // The mark, 7 pt sans serif, rotated so that it reads from bottom to top.
    const stripCenterX = left + box.width - box.strip / 2;
    const centerY = top + box.height / 2;
    doc.save();
    doc.translate(stripCenterX, centerY).rotate(-90);
    text(label(labels, 'scanToPay'), -box.height / 2, -4, { size: 7, color: INK, width: box.height, align: 'center', font: 'bold' });
    doc.restore();
  };

  const watermark = (): void => {
    if (!invoice.isDraft) return;
    doc.save();
    doc.rotate(-35, { origin: [PAGE_WIDTH / 2, PAGE_HEIGHT / 2] });
    text(label(labels, 'draft'), 60, PAGE_HEIGHT / 2 - 50, { font: 'bold', size: 96, color: '#e4e4e4', width: PAGE_WIDTH - 120, align: 'center' });
    doc.restore();
  };

  const foldMarks = (): void => {
    for (const y of [105 * MM, 148.5 * MM, 210 * MM]) {
      doc.moveTo(0, y).lineTo(y === 148.5 * MM ? 8 * MM : 5 * MM, y).lineWidth(0.4).strokeColor(LIGHT).stroke();
    }
  };

  watermark();
  foldMarks();

  // Letterhead: the sender's name and contact data.
  const seller = invoice.seller;
  if (options.logo !== undefined) {
    // The logo takes the place of the large name: the box reaches down to 93 pt and the window starts at 127 pt, too little room for a
    // name of any length below it. The name is still printed on the page: in the sender's line above the recipient and in the footer.
    doc.image(Buffer.from(options.logo.bytes), LEFT, 36, { fit: [LOGO_BOX.width, LOGO_BOX.height] });
  } else {
    text(seller.name, LEFT, 36, { font: 'bold', size: 13, width: 250 });
  }
  const contact = [
    ...seller.addressLines.slice(0, 3),
    ...(seller.phone === undefined ? [] : [`${label(labels, 'phone')} ${seller.phone}`]),
    ...(seller.email === undefined ? [] : [seller.email]),
    ...(seller.web === undefined ? [] : [seller.web]),
  ];
  text(contact.join('\n'), 354, 36, { size: 8, color: GRAY, width: RIGHT - 354, align: 'right', lineGap: 1.5 });

  // The window: one-line return address (7 pt), then the recipient.
  const returnAddress = [seller.name, ...seller.addressLines.slice(0, 2)].join(' · ');
  text(returnAddress, LEFT, 45 * MM, { size: 6.5, color: GRAY, width: 85 * MM });
  doc.moveTo(LEFT, 45 * MM + 9).lineTo(LEFT + 85 * MM, 45 * MM + 9).lineWidth(0.3).strokeColor(RULE).stroke();
  text([invoice.buyer.name, ...invoice.buyer.addressLines].join('\n'), LEFT, 50 * MM + 2, { size: 10, width: 85 * MM, lineGap: 1.5 });

  // Information block (125 mm from the left edge).
  const infoX = 125 * MM;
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
  let infoY = 50 * MM + 2;
  for (const [key, value] of facts) {
    text(key, infoX, infoY, { size: 7.5, color: GRAY, width: RIGHT - infoX });
    infoY += 9;
    infoY += text(value, infoX, infoY, { size: 9, width: RIGHT - infoX }) + 3;
  }

  // Title.
  let y = Math.max(98.5 * MM, infoY + 14);
  text(heading, LEFT, y, { font: 'bold', size: 16 });
  y += 26;
  if (invoice.reference !== undefined) y += text(invoice.reference, LEFT, y, { size: 9, color: GRAY }) + 4;
  if (invoice.headerText !== undefined && invoice.headerText !== '') y += text(invoice.headerText, LEFT, y, { size: 9.5 }) + 8;
  if (invoice.priceModeText !== undefined) y += text(invoice.priceModeText, LEFT, y, { size: 8, color: GRAY }) + 4;
  y += 4;

  // Table.
  const col = { pos: LEFT, desc: LEFT + 24, qty: 281, unit: 326, price: 356, rate: 420, amount: 454 };
  const descWidth = col.qty - col.desc - 6;
  const tableHeader = (at: number): number => {
    const head = (value: string, x: number, width: number, align: 'left' | 'right') => text(value, x, at, { font: 'bold', size: 8, color: GRAY, width, align });
    head(label(labels, 'position'), col.pos, 22, 'left');
    head(label(labels, 'description'), col.desc, descWidth, 'left');
    head(label(labels, 'quantity'), col.qty, 40, 'right');
    head(label(labels, 'unit'), col.unit, 28, 'left');
    head(label(labels, 'unitPrice'), col.price, 60, 'right');
    head(label(labels, 'vatRate'), col.rate, 30, 'right');
    head(label(labels, 'amount'), col.amount, RIGHT - col.amount, 'right');
    rule(at + 12, INK, 0.6);
    return at + 18;
  };
  y = tableHeader(y);

  let running = 0;
  let pageNumber = 1;
  const carried = (at: number, key: 'carriedForward' | 'carriedOver'): number => {
    const caption = key === 'carriedForward' ? label(labels, 'carriedForward') : `${label(labels, 'carriedOver')} ${pageNumber - 1}`;
    text(caption, col.desc, at, { size: 8.5, color: GRAY, width: col.amount - col.desc - 6, align: 'right' });
    text(money(running), col.amount, at, { size: 8.5, color: GRAY, width: RIGHT - col.amount, align: 'right' });
    return at + 15;
  };
  const plainPage = (): void => {
    doc.addPage();
    pageNumber += 1;
    watermark();
    foldMarks();
    text(heading, LEFT, 36, { font: 'bold', size: 10 });
  };
  const newPage = (): void => {
    plainPage();
    y = tableHeader(CONTINUATION_TOP + 14);
    y = carried(y, 'carriedOver');
  };

  const rowHeight = (line: PrintableLine): number => {
    const desc = line.discountText === undefined ? line.description : `${line.description}\n${line.discountText}`;
    return Math.max(height(desc, descWidth), 11) + 7;
  };
  for (const line of invoice.lines) {
    const h = rowHeight(line);
    if (y + h > BODY_BOTTOM - 15) {
      y = carried(y, 'carriedForward');
      newPage();
    }
    text(String(line.position), col.pos, y, { width: 22 });
    text(line.description, col.desc, y, { width: descWidth });
    if (line.discountText !== undefined) {
      const first = height(line.description, descWidth);
      text(line.discountText, col.desc, y + first, { size: 8, color: GRAY, width: descWidth });
    }
    text(formatQuantityText(line.quantityMilli, locale), col.qty, y, { width: 40, align: 'right' });
    text(line.unitLabel, col.unit, y, { width: 28 });
    text(money(line.unitPrice), col.price, y, { width: 60, align: 'right' });
    text(formatRateText(line.rateBp, locale), col.rate, y, { width: 30, align: 'right', size: 8.5 });
    text(money(line.amount), col.amount, y, { width: RIGHT - col.amount, align: 'right' });
    running += line.amount;
    y += h;
    rule(y - 3, '#e2e2e2', 0.3);
  }

  // Final invoice: the deduction of the advance invoices after the totals of the supply (ADR-0023). Columns: caption, rate, net, VAT, gross.
  const dx = { rate: 282, net: 316, tax: 384, gross: col.amount };
  const dw = { caption: dx.rate - LEFT - 6, rate: 30, net: 64, tax: 66, gross: RIGHT - col.amount };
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
        height: Math.max(height(index === 0 ? caption : ' ', dw.caption), 11) + 4,
      }));
    });
    const closing = 16 + 34;
    const first = (groups[0] ?? []).reduce((sum, row) => sum + row.height, 0);
    return { groups, closing, minHeight: 16 + 18 + first + closing + 10 };
  }
  const deductionHeader = (at: number): number => {
    text(label(labels, 'deductionsHeading'), LEFT, at, { font: 'bold', size: 9 });
    const head = (value: string, x: number, width: number) => text(value, x, at + 16, { font: 'bold', size: 8, color: GRAY, width, align: 'right' });
    head(label(labels, 'vatRate'), dx.rate, dw.rate);
    head(label(labels, 'net'), dx.net, dw.net);
    head(label(labels, 'vat'), dx.tax, dw.tax);
    head(label(labels, 'total'), dx.gross, dw.gross);
    rule(at + 28, INK, 0.6);
    return at + 34;
  };
  function drawDeductions(final: PrintableAdvanceFinal, layout: ReturnType<typeof deductionLayout>, from: number): number {
    let at = deductionHeader(from);
    layout.groups.forEach((rows, index) => {
      const last = index === layout.groups.length - 1;
      const groupHeight = rows.reduce((sum, row) => sum + row.height, 0);
      // The last group stays with the closing rows, so the amount due is never alone on a page.
      if (at + groupHeight + (last ? layout.closing : 0) > BODY_BOTTOM) {
        plainPage();
        at = deductionHeader(CONTINUATION_TOP + 14);
      }
      for (const row of rows) {
        if (row.caption !== '') text(row.caption, LEFT, at, { width: dw.caption });
        if (row.rateBp !== undefined) text(formatRateText(row.rateBp, locale), dx.rate, at, { width: dw.rate, align: 'right', size: 8.5 });
        text(money(row.net), dx.net, at, { width: dw.net, align: 'right' });
        text(money(row.tax), dx.tax, at, { width: dw.tax, align: 'right' });
        text(money(row.net + row.tax), dx.gross, at, { width: dw.gross, align: 'right' });
        at += row.height;
      }
      rule(at - 2, '#e2e2e2', 0.3);
    });
    at += 6;
    text(label(labels, 'deductedTotal'), 262, at, { width: col.amount - 262 - 6, align: 'right' });
    text(money(-final.deductedGross), col.amount, at, { width: RIGHT - col.amount, align: 'right' });
    at += 16;
    // The amount due: the last and strongest figure of the page.
    doc.rect(262, at - 3, RIGHT - 262, 24).fillColor('#ececec').fill();
    doc.moveTo(262, at - 3).lineTo(RIGHT, at - 3).lineWidth(1.2).strokeColor(INK).stroke();
    text(label(labels, 'amountDue'), 266, at + 3, { font: 'bold', size: 11, width: col.amount - 266 - 6, align: 'right' });
    text(money(final.amountDue), col.amount, at + 2, { font: 'bold', size: 13, width: RIGHT - col.amount, align: 'right' });
    return at + 34;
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
  const notesHeight = invoice.notes.reduce((sum, note) => sum + height(note, WIDTH) + 4, 0);
  const paymentBlock = paymentLines(invoice);
  const paymentHeight = paymentBlock.reduce((sum, row) => sum + height(row, WIDTH, 8.5) + 2, 0);
  const final = advance !== undefined && advance.kind !== 'advance' ? advance : undefined;
  const deduction = final === undefined ? undefined : deductionLayout(final);
  const needed = totalRows.length * 14 + 18 + (deduction === undefined ? notesHeight + paymentHeight + 24 : deduction.minHeight);
  if (y + needed > BODY_BOTTOM) {
    newPage();
  }
  y += 6;
  for (const row of totalRows) {
    if (row.bold) {
      doc.moveTo(300, y - 2).lineTo(RIGHT, y - 2).lineWidth(0.8).strokeColor(INK).stroke();
      y += 2;
    }
    text(row.caption, 300, y, { width: col.amount - 300 - 6, align: 'right', font: row.bold ? 'bold' : 'regular', size: row.bold ? 10 : 9 });
    text(money(row.amount), col.amount, y, { width: RIGHT - col.amount, align: 'right', font: row.bold ? 'bold' : 'regular', size: row.bold ? 10 : 9 });
    y += row.bold ? 16 : 14;
  }
  y += 10;
  if (final !== undefined && deduction !== undefined) {
    y = drawDeductions(final, deduction, y);
    if (y + notesHeight + paymentHeight + 14 > BODY_BOTTOM) {
      plainPage();
      y = CONTINUATION_TOP + 14;
    }
  }
  for (const note of invoice.notes) y += text(note, LEFT, y, { size: 9 }) + 4;
  y += 4;
  for (const row of paymentBlock) y += text(row, LEFT, y, { size: 8.5, color: GRAY }) + 2;

  // ScanToPay (ADR-0039): lower right corner of the last page, above the footer; a page of its own when the content reaches into it.
  const scan = scanToPayMatrixOf(invoice);
  if (scan !== undefined) {
    const box = scanToPayBox(scan.length);
    if (y > FOOTER_TOP - 14 - box.height - 8) plainPage();
    drawScanToPay(scan, box);
  }

  // Footer and page numbers on every page.
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    rule(FOOTER_TOP - 6, RULE, 0.4);
    const columns = footerColumns(invoice);
    const columnWidth = (WIDTH - 12) / 3;
    columns.forEach((lines, i) => text(lines.join('\n'), LEFT + i * (columnWidth + 6), FOOTER_TOP, { size: 7, color: GRAY, width: columnWidth, lineGap: 1.5 }));
    if (invoice.footerText !== undefined && invoice.footerText !== '') {
      text(invoice.footerText, LEFT, FOOTER_TOP + 34, { size: 7, color: LIGHT, width: WIDTH - 60 });
    }
    text(`${label(labels, 'page')} ${index + 1}/${range.count}`, RIGHT - 60, FOOTER_TOP + 34, { size: 7, color: GRAY, width: 60, align: 'right' });
  }

  doc.end();
  return finished;
}

/**
 * The product's renderer: the page from the printable snapshot, with the EN 16931 XML of `en16931` embedded when
 * there is one. The creation date is the issue date, so the same snapshot gives the same bytes.
 */
export function renderIssuedInvoice(
  input: { readonly printable: PrintableInvoice; readonly en16931?: Invoice | undefined; readonly createdAt: Date; readonly logo?: PrintLogo | undefined; readonly layout?: DocumentLayout | undefined },
  producer = 'MARIE',
): Promise<Uint8Array> {
  return renderInvoicePdf(input.printable, {
    createdAt: input.createdAt,
    producer,
    ...(input.logo !== undefined && { logo: input.logo }),
    ...(input.layout !== undefined && { layout: input.layout }),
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

function footerColumns(invoice: PrintableInvoice): string[][] {
  const { labels, seller } = invoice;
  const identity = [seller.name, ...seller.addressLines.slice(0, 3)];
  const contact = [
    ...(seller.phone === undefined ? [] : [`${label(labels, 'phone')} ${seller.phone}`]),
    ...(seller.email === undefined ? [] : [`${label(labels, 'email')} ${seller.email}`]),
    ...(seller.web === undefined ? [] : [`${label(labels, 'web')} ${seller.web}`]),
  ];
  const register = [
    ...(seller.vatId === undefined ? [] : [`${label(labels, 'sellerVatId')} ${seller.vatId}`]),
    ...(seller.taxNumber === undefined ? [] : [`${label(labels, 'sellerTaxNumber')} ${seller.taxNumber}`]),
    ...(seller.companyRegister === undefined ? [] : [`${label(labels, 'companyRegister')} ${seller.companyRegister}`]),
    ...(seller.bank === undefined ? [] : [`${label(labels, 'iban')} ${seller.bank.iban}`, ...(seller.bank.bic === undefined ? [] : [`${label(labels, 'bic')} ${seller.bank.bic}`])]),
  ];
  return [identity, contact, register];
}

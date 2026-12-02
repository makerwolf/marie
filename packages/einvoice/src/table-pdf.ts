/**
 * A plain table as a PDF: A4 landscape, a title and a subtitle, a header row that repeats on every page, rows that wrap long
 * text and never split across pages (a row taller than a page is cut with an ellipsis), a totals row, notes under the table and "page i of n" at the foot. Used by the asset register
 * (ADR-0028 section 5). Cells are text already formatted by the caller; nothing here knows what they mean.
 *
 * Pure function of its input (the creation date is a parameter), same fonts as the invoice.
 */
import PDFDocument from 'pdfkit';
import { FONT_BOLD, FONT_REGULAR } from './pdf.js';

export interface TablePdfColumn {
  readonly header: string;
  readonly align: 'left' | 'right';
  /** Relative width. */
  readonly weight: number;
}

export interface TablePdfInput {
  /** BCP 47 language of the document. */
  readonly language: string;
  readonly title: string;
  readonly subtitle: string;
  /** "Page" / "Seite". */
  readonly pageLabel: string;
  readonly columns: readonly TablePdfColumn[];
  readonly rows: readonly (readonly string[])[];
  /** Printed bold, with a rule above, after the last row. */
  readonly totals: readonly string[];
  /** Printed under the table; the first one also at the foot of every page. */
  readonly footnotes: readonly string[];
  readonly createdAt: Date;
  readonly author: string;
  readonly producer: string;
}

const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const LEFT = 36;
const RIGHT = PAGE_WIDTH - 36;
const WIDTH = RIGHT - LEFT;
const TOP = 36;
const BODY_BOTTOM = PAGE_HEIGHT - 52;
const FOOTER_Y = PAGE_HEIGHT - 32;
const CELL_PAD = 3;
const SIZE = 7;
const GRAY = '#555555';
const RULE = '#bbbbbb';
const INK = '#111111';

export function renderTablePdf(input: TablePdfInput): Promise<Uint8Array> {
  const doc = new PDFDocument({
    size: [PAGE_WIDTH, PAGE_HEIGHT],
    margin: 0,
    bufferPages: true,
    pdfVersion: '1.7',
    lang: input.language,
    info: { Title: input.title, Author: input.author, Subject: input.title, Creator: input.producer, Producer: input.producer, CreationDate: input.createdAt, ModDate: input.createdAt },
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Uint8Array>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
  });
  doc.registerFont('regular', FONT_REGULAR);
  doc.registerFont('bold', FONT_BOLD);

  const totalWeight = input.columns.reduce((sum, column) => sum + column.weight, 0);
  let x = LEFT;
  const layout = input.columns.map((column) => {
    const width = (WIDTH * column.weight) / totalWeight;
    const cell = { x, width, inner: width - 2 * CELL_PAD, align: column.align };
    x += width;
    return cell;
  });

  const heightOf = (cells: readonly string[], font: 'regular' | 'bold'): number => {
    doc.font(font).fontSize(SIZE);
    return Math.max(SIZE + 2, ...cells.map((text, index) => (text === '' ? 0 : doc.heightOfString(text, { width: layout[index]?.inner ?? 10, lineGap: 1 })))) + 2 * CELL_PAD;
  };
  /** `clip`: the height of a row that was cut to fit a page; its cells end with an ellipsis there. */
  const drawRow = (cells: readonly string[], y: number, font: 'regular' | 'bold', color = INK, clip?: number): void => {
    doc.font(font).fontSize(SIZE).fillColor(color);
    cells.forEach((text, index) => {
      const column = layout[index];
      if (column === undefined || text === '') return;
      doc.text(text, column.x + CELL_PAD, y + CELL_PAD, { width: column.inner, align: column.align, lineGap: 1, ...(clip !== undefined && { height: clip - 2 * CELL_PAD, ellipsis: true }) });
    });
  };
  const rule = (y: number, color = RULE, width = 0.5): void => {
    doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(width).strokeColor(color).stroke();
  };

  const headers = input.columns.map((column) => column.header);
  const headerHeight = heightOf(headers, 'bold');
  let y = TOP;
  const startPage = (first: boolean): void => {
    if (!first) doc.addPage();
    y = TOP;
    if (first) {
      doc.font('bold').fontSize(16).fillColor(INK).text(input.title, LEFT, y, { width: WIDTH });
      y += 24;
      doc.font('regular').fontSize(9).fillColor(GRAY).text(input.subtitle, LEFT, y, { width: WIDTH });
      y += 20;
    }
    drawRow(headers, y, 'bold');
    rule(y + headerHeight, INK, 0.8);
    y += headerHeight + 1;
  };
  startPage(true);
  // what a row may take at most: the body of the first page (the shortest one, under the title)
  const maxRowHeight = BODY_BOTTOM - y;

  for (const row of input.rows) {
    const full = heightOf(row, 'regular');
    const height = Math.min(full, maxRowHeight);
    if (y + height > BODY_BOTTOM) startPage(false);
    drawRow(row, y, 'regular', INK, full > maxRowHeight ? height : undefined);
    y += height;
    rule(y);
  }

  const totalsHeight = heightOf(input.totals, 'bold');
  if (y + totalsHeight + 6 > BODY_BOTTOM) startPage(false);
  y += 2;
  rule(y, INK, 0.8);
  drawRow(input.totals, y, 'bold');
  y += totalsHeight;
  rule(y, INK, 0.8);
  y += 8;
  for (const note of input.footnotes) {
    doc.font('regular').fontSize(8).fillColor(GRAY);
    const height = doc.heightOfString(note, { width: WIDTH });
    if (y + height > BODY_BOTTOM + 20) startPage(false);
    doc.text(note, LEFT, y, { width: WIDTH });
    y += height + 3;
  }

  // The foot of every page: the first note on the left, the page number on the right.
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index++) {
    doc.switchToPage(range.start + index);
    doc.font('regular').fontSize(8).fillColor(GRAY);
    const note = input.footnotes[0];
    if (note !== undefined) doc.text(note, LEFT, FOOTER_Y, { width: WIDTH - 120, lineBreak: false });
    doc.text(`${input.pageLabel} ${index + 1} / ${range.count}`, RIGHT - 110, FOOTER_Y, { width: 110, align: 'right', lineBreak: false });
  }
  doc.end();
  return finished;
}

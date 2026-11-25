/**
 * Renders a spec as a digital PDF with pdfkit and the Inter font (subset
 * automatically), so the text layer is real text. Every page carries a
 * visible "synthetic" stamp.
 */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { formatDate, formatMoney, formatNumber, formatRate } from './format.js';
import { totalsFromGross, totalsFromNet } from './money.js';
import type { InvoiceSpec, Language, RenderSpec, TillSpec } from './spec.js';

const require = createRequire(import.meta.url);
const REGULAR = require.resolve('@fontsource/inter/files/inter-latin-400-normal.woff');
const BOLD = require.resolve('@fontsource/inter/files/inter-latin-700-normal.woff');
const FIXED_DATE = new Date(Date.UTC(2026, 0, 1));
const STAMP = 'Synthetic test document, not a real invoice (marie-bench)';

interface Labels {
  readonly title: Record<'invoice' | 'credit_note', string>;
  readonly number: readonly [string, string];
  readonly numberCredit: readonly [string, string];
  readonly issueDate: readonly [string, string];
  readonly service: string;
  readonly servicePeriod: string;
  readonly due: readonly [string, string];
  readonly vatId: string;
  readonly customer: string;
  readonly pos: string;
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly amount: string;
  readonly rate: string;
  readonly net: string;
  readonly tax: string;
  readonly totalNet: string;
  readonly totalTax: string;
  readonly totalGross: string;
  readonly iban: string;
  readonly reference: string;
  readonly page: string;
}

const LABELS: Record<Language, Labels> = {
  de: {
    title: { invoice: 'Rechnung', credit_note: 'Gutschrift' },
    number: ['Rechnungsnummer', 'Rechnung Nr.'],
    numberCredit: ['Gutschriftnummer', 'Gutschrift Nr.'],
    issueDate: ['Rechnungsdatum', 'Datum'],
    service: 'Leistungsdatum',
    servicePeriod: 'Leistungszeitraum',
    due: ['Fällig am', 'Zahlbar bis'],
    vatId: 'UID',
    customer: 'Rechnungsempfänger',
    pos: 'Pos.',
    description: 'Beschreibung',
    quantity: 'Menge',
    unitPrice: 'Einzelpreis',
    amount: 'Betrag netto',
    rate: 'Steuersatz',
    net: 'Netto',
    tax: 'Steuer',
    totalNet: 'Nettobetrag',
    totalTax: 'Umsatzsteuer',
    totalGross: 'Gesamtbetrag',
    iban: 'IBAN',
    reference: 'Zahlungsreferenz',
    page: 'Seite',
  },
  en: {
    title: { invoice: 'Invoice', credit_note: 'Credit note' },
    number: ['Invoice number', 'Invoice no.'],
    numberCredit: ['Credit note number', 'Credit note no.'],
    issueDate: ['Invoice date', 'Date'],
    service: 'Service date',
    servicePeriod: 'Service period',
    due: ['Due date', 'Payable by'],
    vatId: 'VAT ID',
    customer: 'Bill to',
    pos: 'No.',
    description: 'Description',
    quantity: 'Qty',
    unitPrice: 'Unit price',
    amount: 'Amount (net)',
    rate: 'Tax rate',
    net: 'Net',
    tax: 'Tax',
    totalNet: 'Subtotal',
    totalTax: 'Tax',
    totalGross: 'Total',
    iban: 'IBAN',
    reference: 'Payment reference',
    page: 'Page',
  },
};

function newDocument(size: PDFKit.PDFDocumentOptions['size'], margin: number, title: string): { doc: PDFKit.PDFDocument; done: Promise<Buffer> } {
  const doc = new PDFDocument({
    size,
    margin,
    bufferPages: true,
    info: { Title: title, Producer: 'marie-bench synthetic generator', Creator: 'marie-bench', CreationDate: FIXED_DATE },
  });
  doc.registerFont('Regular', REGULAR);
  doc.registerFont('Bold', BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, done };
}

/** Stamps every page. Needs margins.bottom = 0 temporarily, otherwise pdfkit adds a page. */
function stampPages(doc: PDFKit.PDFDocument, pageLabel: string | null, fontSize: number): void {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    doc.font('Regular').fontSize(fontSize).fillColor('#888888');
    doc.text(STAMP, left, doc.page.height - 26, { width, align: 'center', lineBreak: false });
    if (pageLabel !== null && range.count > 1) {
      doc.text(`${pageLabel} ${i + 1}/${range.count}`, left, doc.page.height - 38, { width, align: 'right', lineBreak: false });
    }
    doc.page.margins.bottom = bottom;
  }
}

function text(doc: PDFKit.PDFDocument, value: string, x: number, y: number, width: number, align: 'left' | 'right' | 'center' = 'left'): void {
  doc.text(value, x, y, { width, align, lineBreak: false });
}

export async function renderInvoice(spec: InvoiceSpec): Promise<Buffer> {
  const L = LABELS[spec.language];
  const money = (value: number): string => formatMoney(value, spec.language, spec.currency);
  const date = (iso: string): string => formatDate(iso, spec.dateStyle);
  const { doc, done } = newDocument('A4', 50, `${spec.number} (synthetic)`);
  const right = spec.headerAlign === 'right';
  const lines = spec.lines.map((l) => ({ ...l, amount: l.quantity * l.unitPrice }));
  const totals = totalsFromNet(lines);

  // Header: supplier
  doc.font('Bold').fontSize(15).fillColor(spec.accent);
  text(doc, spec.supplier.name, 50, 50, 495, right ? 'right' : 'left');
  doc.font('Regular').fontSize(9).fillColor('#333333');
  const headerLines = [
    spec.supplier.street,
    spec.supplier.town,
    ...(spec.supplier.vatId === null ? [] : [`${L.vatId}: ${spec.supplier.vatId}`]),
    spec.supplier.email,
  ];
  headerLines.forEach((line, i) => text(doc, line, 50, 74 + i * 12, 495, right ? 'right' : 'left'));

  // Title, customer and meta block
  doc.font('Bold').fontSize(16).fillColor('#000000');
  text(doc, L.title[spec.kind], 50, 150, 300);
  doc.font('Regular').fontSize(8).fillColor('#666666');
  text(doc, L.customer, 50, 182, 250);
  doc.font('Regular').fontSize(9).fillColor('#000000');
  const customerLines = [spec.customer.name, spec.customer.street, spec.customer.town, ...(spec.showCustomerVatId && spec.customer.vatId !== null ? [`${L.vatId}: ${spec.customer.vatId}`] : [])];
  customerLines.forEach((line, i) => text(doc, line, 50, 196 + i * 12, 250));

  const numberLabel = (spec.kind === 'credit_note' ? L.numberCredit : L.number)[spec.labelVariant];
  const meta: [string, string][] = [
    [numberLabel, spec.number],
    [L.issueDate[spec.labelVariant], date(spec.issueDate)],
  ];
  if (spec.servicePeriod !== null) {
    meta.push(
      spec.servicePeriod.from === spec.servicePeriod.to
        ? [L.service, date(spec.servicePeriod.from)]
        : [L.servicePeriod, `${date(spec.servicePeriod.from)} - ${date(spec.servicePeriod.to)}`],
    );
  }
  if (spec.dueDate !== null) meta.push([L.due[spec.labelVariant], date(spec.dueDate)]);
  meta.forEach(([label, value], i) => {
    doc.font('Regular').fillColor('#666666');
    text(doc, label, 300, 196 + i * 14, 100);
    doc.font('Bold').fillColor('#000000');
    text(doc, value, 395, 196 + i * 14, 150, 'right');
  });

  // Lines
  const column = { pos: [50, 25], desc: [78, 225], qty: [305, 45], unit: [355, 75], amount: [435, 110] } as const;
  const drawHeader = (y: number): number => {
    doc.font('Bold').fontSize(8.5).fillColor(spec.accent);
    text(doc, L.pos, column.pos[0], y, column.pos[1]);
    text(doc, L.description, column.desc[0], y, column.desc[1]);
    text(doc, L.quantity, column.qty[0], y, column.qty[1], 'right');
    text(doc, L.unitPrice, column.unit[0], y, column.unit[1], 'right');
    text(doc, L.amount, column.amount[0], y, column.amount[1], 'right');
    doc.moveTo(50, y + 13).lineTo(545, y + 13).strokeColor(spec.accent).lineWidth(0.6).stroke();
    return y + 20;
  };
  let y = drawHeader(Math.max(196 + customerLines.length * 12, 196 + meta.length * 14) + 30);
  doc.font('Regular').fontSize(9).fillColor('#000000');
  lines.forEach((line, i) => {
    if (y > 735) {
      doc.addPage();
      doc.font('Regular').fontSize(8).fillColor('#666666');
      text(doc, `${spec.supplier.name} - ${spec.number}`, 50, 40, 495);
      y = drawHeader(62);
      doc.font('Regular').fontSize(9).fillColor('#000000');
    }
    text(doc, String(i + 1), column.pos[0], y, column.pos[1]);
    text(doc, line.description, column.desc[0], y, column.desc[1]);
    text(doc, String(line.quantity), column.qty[0], y, column.qty[1], 'right');
    text(doc, formatNumber(line.unitPrice, spec.language), column.unit[0], y, column.unit[1], 'right');
    text(doc, formatNumber(line.amount, spec.language), column.amount[0], y, column.amount[1], 'right');
    y += 17;
  });

  // Totals: tax table, then totals, then payment details
  const needed = 40 + totals.taxBreakdown.length * 14 + 60 + 70 + spec.notes.length * 24;
  if (y + needed > 790) {
    doc.addPage();
    y = 70;
  }
  y += 10;
  doc.font('Bold').fontSize(8.5).fillColor(spec.accent);
  text(doc, L.rate, 305, y, 70);
  text(doc, L.net, 375, y, 80, 'right');
  text(doc, L.tax, 465, y, 80, 'right');
  y += 16;
  doc.font('Regular').fontSize(9).fillColor('#000000');
  for (const row of totals.taxBreakdown) {
    text(doc, formatRate(row.rateBp, spec.language), 305, y, 70);
    text(doc, formatMoney(row.base, spec.language, spec.currency), 375, y, 80, 'right');
    text(doc, formatMoney(row.tax, spec.language, spec.currency), 465, y, 80, 'right');
    y += 14;
  }
  y += 8;
  const total = (label: string, value: number, bold: boolean): void => {
    doc.font(bold ? 'Bold' : 'Regular').fontSize(bold ? 11 : 9).fillColor('#000000');
    text(doc, label, 305, y, 130);
    text(doc, money(value), 435, y, 110, 'right');
    y += bold ? 20 : 15;
  };
  total(L.totalNet, totals.net, false);
  total(L.totalTax, totals.tax, false);
  doc.moveTo(305, y - 2).lineTo(545, y - 2).strokeColor('#000000').lineWidth(0.5).stroke();
  y += 4;
  total(L.totalGross, totals.gross, true);

  y += 14;
  doc.font('Regular').fontSize(9).fillColor('#000000');
  if (spec.iban !== null) {
    text(doc, `${L.iban}: ${spec.iban}`, 50, y, 400);
    y += 13;
  }
  if (spec.paymentReference !== null) {
    text(doc, `${L.reference}: ${spec.paymentReference}`, 50, y, 400);
    y += 13;
  }
  for (const note of spec.notes) {
    y += 6;
    doc.font('Regular').fontSize(8.5).fillColor('#333333');
    doc.text(note, 50, y, { width: 495 });
    y = doc.y;
  }

  stampPages(doc, L.page, 7);
  doc.end();
  return done;
}

const TILL_WIDTH = 227; // 80 mm in points

export async function renderTill(spec: TillSpec): Promise<Buffer> {
  const language: Language = 'de';
  const rates = [...new Set(spec.lines.map((l) => l.rateBp))].sort((a, b) => b - a);
  const letterOf = new Map(rates.map((rate, i) => [rate, String.fromCharCode(65 + i)] as const));
  const gross = spec.lines.map((l) => ({ amount: l.quantity * l.unitPrice, rateBp: l.rateBp }));
  const totals = totalsFromGross(gross);
  const height = 300 + spec.lines.length * 22 + rates.length * 12;
  const { doc, done } = newDocument([TILL_WIDTH, height], 10, 'till receipt (synthetic)');
  const W = TILL_WIDTH - 20;
  const number = (minor: number): string => formatNumber(minor, language);
  let y = 14;
  const center = (value: string, font: 'Regular' | 'Bold', size: number): void => {
    doc.font(font).fontSize(size).fillColor('#000000');
    text(doc, value, 10, y, W, 'center');
    y += size + 4;
  };
  center(spec.supplier.name, 'Bold', 10);
  center(spec.supplier.street, 'Regular', 8);
  center(spec.supplier.town, 'Regular', 8);
  if (spec.supplier.vatId !== null) center(`UID: ${spec.supplier.vatId}`, 'Regular', 8);
  y += 6;
  center('Kassabon', 'Bold', 9);
  const datum = formatDate(spec.issueDate, spec.dateStyle);
  doc.font('Regular').fontSize(8).fillColor('#000000');
  text(doc, `Datum: ${datum}  ${spec.time}`, 10, y, W);
  y += 12;
  if (spec.receiptNumber !== null) {
    text(doc, `Beleg-Nr: ${spec.receiptNumber}`, 10, y, W);
    y += 12;
  }
  doc.moveTo(10, y + 2).lineTo(TILL_WIDTH - 10, y + 2).dash(1, { space: 2 }).strokeColor('#000000').lineWidth(0.5).stroke().undash();
  y += 8;
  for (const line of spec.lines) {
    text(doc, line.description, 10, y, W - 50);
    text(doc, `${number(line.quantity * line.unitPrice)} ${letterOf.get(line.rateBp)}`, 10, y, W, 'right');
    y += 11;
    if (line.quantity > 1) {
      doc.fillColor('#555555');
      text(doc, `   ${line.quantity} x ${number(line.unitPrice)}`, 10, y, W);
      doc.fillColor('#000000');
      y += 10;
    }
  }
  doc.moveTo(10, y + 2).lineTo(TILL_WIDTH - 10, y + 2).dash(1, { space: 2 }).stroke().undash();
  y += 8;
  doc.font('Bold').fontSize(10);
  text(doc, 'SUMME EUR', 10, y, W);
  text(doc, number(totals.gross), 10, y, W, 'right');
  y += 18;
  doc.font('Regular').fontSize(8);
  text(doc, spec.payment === 'cash' ? 'Bar' : 'Kartenzahlung', 10, y, W);
  text(doc, number(totals.gross), 10, y, W, 'right');
  y += 16;
  doc.font('Bold').fontSize(7.5);
  text(doc, 'Satz', 10, y, 50);
  text(doc, 'Netto', 60, y, 50, 'right');
  text(doc, 'MwSt', 115, y, 45, 'right');
  text(doc, 'Brutto', 165, y, W - 155, 'right');
  y += 11;
  doc.font('Regular');
  for (const row of totals.taxBreakdown) {
    text(doc, `${letterOf.get(row.rateBp)} ${formatRate(row.rateBp, language)}`, 10, y, 50);
    text(doc, number(row.base), 60, y, 50, 'right');
    text(doc, number(row.tax), 115, y, 45, 'right');
    text(doc, number(row.base + row.tax), 165, y, W - 155, 'right');
    y += 11;
  }
  y += 10;
  center('Danke für Ihren Einkauf!', 'Regular', 8);
  stampPages(doc, null, 5);
  doc.end();
  return done;
}

export function renderSpec(spec: RenderSpec): Promise<Buffer> {
  return spec.family === 'invoice' ? renderInvoice(spec) : renderTill(spec);
}

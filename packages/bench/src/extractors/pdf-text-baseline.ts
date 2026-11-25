/**
 * A floor, not a product: reads the embedded text of a digital PDF and applies
 * a few regular expressions. No OCR, no layout model, nothing tuned to the
 * fixtures. Confidences are crude constants: higher when a keyword on the same
 * line anchors the value, lower for a bare fallback.
 */
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Extractor } from '../extractor.js';
import { parseAmountText, parseDateText } from '../normalise.js';
import type { Prediction, TaxLine } from '../schema.js';

interface PositionedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

/** Text lines of all pages, top to bottom, left to right. */
export async function extractTextLines(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 }).promise;
  const lines: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const items: PositionedText[] = [];
      for (const item of content.items) {
        if (!('str' in item) || item.str.trim() === '') continue;
        const transform = item.transform as number[];
        items.push({ text: item.str, x: transform[4] ?? 0, y: transform[5] ?? 0 });
      }
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      let current: PositionedText[] = [];
      const flush = (): void => {
        if (current.length > 0) lines.push(current.sort((a, b) => a.x - b.x).map((i) => i.text.trim()).join('  '));
        current = [];
      };
      for (const item of items) {
        const first = current[0];
        if (first !== undefined && Math.abs(first.y - item.y) > 2) flush();
        current.push(item);
      }
      flush();
    }
  } finally {
    await pdf.destroy();
  }
  return lines;
}

const AMOUNT = /[-−(]?\s*\d[\d.,']*\d(?:\s*[-−)])?|\d/g;

function amountsIn(line: string): number[] {
  const withoutRates = line.replace(/\d{1,2}(?:[.,]\d+)?\s*%/g, ' ');
  const found: number[] = [];
  for (const match of withoutRates.matchAll(AMOUNT)) {
    // only numbers with decimals are amounts; this skips house numbers, years and page counts
    if (!/[.,]\d{1,2}(?!\d)/.test(match[0])) continue;
    const value = parseAmountText(match[0]);
    if (value !== null) found.push(value);
  }
  return found;
}

function ibanValid(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

const GROSS_KEYWORDS = /(gesamtbetrag|gesamt|summe|total|brutto|zu zahlen|amount due|bar|zahlbetrag|gross)/i;
const NET_KEYWORDS = /(netto|nettobetrag|zwischensumme|subtotal|net\b)/i;
const TAX_KEYWORDS = /(\bust\b|mwst|\bvat\b|\btax\b|steuer)/i;

export function extractFromLines(lines: readonly string[]): Prediction {
  const fields: Prediction['fields'] = {};
  const text = lines.join('\n');
  const first = lines[0];
  if (first !== undefined) fields.supplierName = { value: first, confidence: 0.4 };

  // a postal code and town line, joined with the street line above it
  const townIndex = lines.findIndex((line, i) => i > 0 && i < 8 && /^\d{4,5}\s+\p{L}/u.test(line));
  const street = townIndex > 1 ? (lines[townIndex - 1] as string) : undefined;
  if (townIndex > 0 && street !== undefined && /\d/.test(street)) {
    fields.supplierAddress = { value: `${street}, ${lines[townIndex] as string}`, confidence: 0.4 };
  }

  const vat = /\b(ATU\d{8}|DE\d{9}|[A-Z]{2}\d{7}[A-Z]{1,2}|[A-Z]{2}\d{9,11})\b/.exec(text);
  if (vat !== null) fields.supplierVatId = { value: vat[1] as string, confidence: 0.5 };

  for (const match of text.matchAll(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g)) {
    const compact = match[0].replace(/\s/g, '');
    if (ibanValid(compact)) {
      fields.iban = { value: compact, confidence: 0.9 };
      break;
    }
  }

  const dated = lines
    .map((line) => ({ line, date: parseDateText(line) }))
    .filter((entry): entry is { line: string; date: string } => entry.date !== null);
  const due = dated.find((entry) => /(fällig|faellig|zahlbar|due)/i.test(entry.line));
  const issue = dated.find((entry) => entry !== due && /(datum|date)/i.test(entry.line) && !/(leistung|service|liefer)/i.test(entry.line)) ?? dated.find((entry) => entry !== due);
  if (issue !== undefined) fields.issueDate = { value: issue.date, confidence: /(datum|date)/i.test(issue.line) ? 0.8 : 0.4 };
  if (due !== undefined) fields.dueDate = { value: due.date, confidence: 0.7 };

  const numberLine = lines.find((line) => /(rechnungs?-?\s?(nummer|nr)|invoice\s*(number|no)|gutschrift\s*(nummer|nr)|credit note\s*(number|no)|beleg\s*(nummer|nr)|receipt\s*(number|no))/i.test(line));
  const number = numberLine === undefined ? null : /(?:nummer|nr\.?|number|no\.?)\s*:?\s*([A-Za-z0-9][A-Za-z0-9/_.-]*)/i.exec(numberLine);
  if (number !== null) fields.documentNumber = { value: number[1] as string, confidence: 0.7 };

  const referenceLine = lines.find((line) => /(zahlungsreferenz|verwendungszweck|payment reference)/i.test(line));
  const reference = referenceLine === undefined ? null : /(?:referenz|verwendungszweck|reference)\s*:?\s*([A-Za-z0-9][A-Za-z0-9/_.-]*)/i.exec(referenceLine);
  if (reference !== null) fields.paymentReference = { value: reference[1] as string, confidence: 0.7 };

  if (/(gutschrift|credit note)/i.test(text)) fields.documentKind = { value: 'credit_note', confidence: 0.8 };
  else if (/(kassa|bon\b|till|receipt)/i.test(text) && !/rechnung|invoice/i.test(text)) fields.documentKind = { value: 'till_receipt', confidence: 0.6 };
  else fields.documentKind = { value: 'invoice', confidence: 0.6 };

  if (/€|\bEUR\b/.test(text)) fields.currency = { value: 'EUR', confidence: 0.8 };
  else if (/\$|\bUSD\b/.test(text)) fields.currency = { value: 'USD', confidence: 0.8 };

  // totals: the largest amount (by magnitude) on a line with a gross keyword; last line with a net / tax keyword
  const grossCandidates = lines.filter((line) => GROSS_KEYWORDS.test(line) && !NET_KEYWORDS.test(line)).flatMap(amountsIn);
  if (grossCandidates.length > 0) {
    const gross = grossCandidates.reduce((best, value) => (Math.abs(value) > Math.abs(best) ? value : best));
    fields.gross = { value: gross, confidence: 0.7 };
  }
  const lastAmount = (pattern: RegExp, exclude?: RegExp): number | undefined => {
    const matching = lines.filter((line) => pattern.test(line) && (exclude === undefined || !exclude.test(line)) && !/%/.test(line));
    return matching.flatMap(amountsIn).at(-1);
  };
  const net = lastAmount(NET_KEYWORDS);
  if (net !== undefined) fields.net = { value: net, confidence: 0.6 };
  const tax = lastAmount(TAX_KEYWORDS, NET_KEYWORDS);
  if (tax !== undefined) fields.tax = { value: tax, confidence: 0.6 };

  const breakdown: TaxLine[] = [];
  for (const line of lines) {
    const rate = /(\d{1,2}(?:[.,]\d+)?)\s*%/.exec(line);
    if (rate === null) continue;
    const amounts = amountsIn(line);
    if (amounts.length < 2) continue;
    const [a, b] = amounts as [number, number];
    const rateBp = Math.round(Number((rate[1] as string).replace(',', '.')) * 100);
    // the larger of the first two amounts is taken as the base
    breakdown.push(Math.abs(a) >= Math.abs(b) ? { rateBp, base: a, tax: b } : { rateBp, base: b, tax: a });
  }
  fields.taxBreakdown = { value: breakdown, confidence: breakdown.length > 0 ? 0.6 : 0.2 };

  return { fields };
}

export function createPdfTextBaseline(): Extractor {
  return {
    id: 'pdf-text-baseline',
    version: '1',
    location: 'local',
    async extract(file) {
      if (file.mimeType !== 'application/pdf') return { fields: {} };
      return extractFromLines(await extractTextLines(file.bytes));
    },
  };
}

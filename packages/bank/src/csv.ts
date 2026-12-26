import { BankParseError } from './errors.js';
import type { CsvMapping, ParsedEntry, ParsedStatement } from './types.js';
import { assertSize, assertSupportedCurrency, collapse, decodeText, normalizeIban, parseDate, parseMinorUnits, type DateFormat } from './values.js';

type Separator = CsvMapping['separator'];
type Encoding = CsvMapping['encoding'];

/** RFC 4180 style records: quoted fields, doubled quotes, line breaks inside quotes, CRLF or LF. Blank lines are dropped. */
export function splitRecords(text: string, separator: Separator): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;
  const endField = (): void => {
    row.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRow = (): void => {
    endField();
    if (row.some((cell) => cell.trim() !== '')) records.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"' && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (char === separator) endField();
    else if (char === '\r') {
      if (text[i + 1] === '\n') i += 1;
      endRow();
    } else if (char === '\n') endRow();
    else {
      field += char;
      fieldStarted = true;
    }
  }
  if (quoted) throw new BankParseError('csv_column_count', 'The file ends inside a quoted field: a quotation mark is not closed.');
  if (field !== '' || row.length > 0) endRow();
  return records;
}

function decodeAuto(bytes: Uint8Array, encoding?: Encoding): { text: string; encoding: Encoding } {
  if (encoding !== undefined) return { text: decodeText(bytes, encoding), encoding };
  try {
    return { text: decodeText(bytes, 'utf-8'), encoding: 'utf-8' };
  } catch {
    return { text: decodeText(bytes, 'windows-1252'), encoding: 'windows-1252' };
  }
}

function guessSeparator(text: string): Separator {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '').slice(0, 10);
  let best: Separator = ';';
  let bestScore = -1;
  for (const candidate of [';', '\t', ','] as const) {
    const counts = lines.map((line) => {
      let count = 0;
      let quoted = false;
      for (const char of line) {
        if (char === '"') quoted = !quoted;
        else if (!quoted && char === candidate) count += 1;
      }
      return count;
    });
    const first = counts[0] ?? 0;
    const consistent = counts.filter((count) => count === first).length;
    const score = first === 0 ? 0 : consistent * 100 + first;
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

const DATE_PATTERNS: Array<[DateFormat, RegExp]> = [
  ['DD.MM.YYYY', /^\d{2}\.\d{2}\.\d{4}$/],
  ['YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/],
  ['DD/MM/YYYY', /^\d{2}\/\d{2}\/\d{4}$/],
];

function dateFormatOf(cell: string): DateFormat | null {
  const value = cell.trim();
  for (const [format, pattern] of DATE_PATTERNS) if (pattern.test(value)) return format;
  return null;
}

const HEADER_GUESSES: Array<[keyof CsvMapping['columns'], RegExp]> = [
  ['valueDate', /valuta|wertstellung|value\s*date/i],
  ['bookingDate', /buchungs?(tag|datum)|booking\s*date|^datum$|^date$|transaction\s*date/i],
  // Word boundaries: "Creditor ID" and "Debitor" are not a credit or debit column.
  ['debit', /^soll$|\bdebits?\b|belastung/i],
  ['credit', /^haben$|\bcredits?\b|gutschrift/i],
  ['amount', /betrag|amount|umsatz/i],
  ['currency', /w[äa]hrung|currency/i],
  ['counterpartyIban', /iban|konto.*(partner|empf|auftrag)/i],
  ['counterpartyName', /empf[äa]nger|auftraggeber|partner|beg[üu]nstigter|beneficiary|counterparty|^name$|payee/i],
  ['bankReference', /referenz|reference\s*(no|nr|number)|bank\s*ref|buchungsreferenz/i],
  ['remittance', /verwendungszweck|buchungstext|zahlungsreferenz|description|purpose|memo|details|text/i],
];

/** A column about the own account (George: "Eigene IBAN"; German banks: "IBAN Auftragskonto"): never a column of an entry. */
function isOwnAccountHeader(name: string): boolean {
  return /^(eigene[rs]?|own)\b|auftragskonto/i.test(name.trim());
}

/**
 * The distinct IBANs in the column of the own account. The header is the last row before the data. Masked or plain account numbers
 * are not IBANs and are left out; a file without such a column or header row gives an empty list.
 */
export function csvAccountIbans(bytes: Uint8Array, options: Pick<CsvMapping, 'separator' | 'encoding' | 'headerRows'>): string[] {
  assertSize(bytes);
  const records = splitRecords(decodeText(bytes, options.encoding), options.separator);
  const header = options.headerRows > 0 ? (records[options.headerRows - 1] ?? []) : [];
  const columns = header.flatMap((name, index) => (isOwnAccountHeader(name) && /iban|^\s*auftragskonto\s*$/i.test(name) ? [index] : []));
  const ibans = new Set<string>();
  for (const row of records.slice(options.headerRows)) {
    for (const index of columns) {
      const iban = normalizeIban(row[index]);
      if (iban !== null && /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) ibans.add(iban);
    }
  }
  return [...ibans];
}

export interface CsvPreview {
  separator: Separator;
  encoding: Encoding;
  /** The first 20 rows. */
  rows: string[][];
  suggestion: Partial<CsvMapping>;
}

export function previewCsv(bytes: Uint8Array, options: Partial<Pick<CsvMapping, 'separator' | 'encoding'>> = {}): CsvPreview {
  assertSize(bytes);
  const { text, encoding } = decodeAuto(bytes, options.encoding);
  if (text.includes('\u0000')) throw new BankParseError('bad_encoding', 'The file looks binary, not like a CSV text file.');
  const separator = options.separator ?? guessSeparator(text);
  const all = splitRecords(text, separator);
  const rows = all.slice(0, 20);
  const suggestion: Partial<CsvMapping> = { separator, encoding };
  // The first row holding a date in some cell is the first data row.
  const dataIndex = rows.findIndex((row) => row.some((cell) => dateFormatOf(cell) !== null));
  suggestion.headerRows = dataIndex < 0 ? Math.min(1, rows.length) : dataIndex;
  const first = dataIndex < 0 ? undefined : rows[dataIndex];
  const header = dataIndex > 0 ? rows[dataIndex - 1] : undefined;
  if (first !== undefined) {
    const dateCell = first.find((cell) => dateFormatOf(cell) !== null);
    if (dateCell !== undefined) suggestion.dateFormat = dateFormatOf(dateCell) as DateFormat;
  }
  if (header !== undefined) {
    const columns: Partial<CsvMapping['columns']> = {};
    const remittance: number[] = [];
    header.forEach((name, index) => {
      if (isOwnAccountHeader(name)) return;
      const hit = HEADER_GUESSES.find(([key, pattern]) => pattern.test(name.trim()) && (key === 'remittance' || columns[key] === undefined));
      if (hit === undefined) return;
      if (hit[0] === 'remittance') remittance.push(index);
      else (columns as Record<string, number>)[hit[0]] = index;
    });
    if (remittance.length > 0) columns.remittance = remittance;
    // The parser refuses an amount column together with a debit or credit column.
    if (columns.amount !== undefined) {
      delete columns.debit;
      delete columns.credit;
    }
    if (columns.bookingDate !== undefined) suggestion.columns = columns as CsvMapping['columns'];
    const sampleIndex = columns.amount ?? columns.credit ?? columns.debit;
    if (sampleIndex !== undefined && first !== undefined) suggestion.decimal = guessDecimal(first[sampleIndex] ?? '');
  } else if (first !== undefined) {
    suggestion.decimal = ',';
  }
  return { separator, encoding, rows, suggestion };
}

function guessDecimal(sample: string): ',' | '.' {
  const lastComma = sample.lastIndexOf(',');
  const lastDot = sample.lastIndexOf('.');
  if (lastComma < 0 && lastDot < 0) return ',';
  return lastComma > lastDot ? ',' : '.';
}

function columnList(mapping: CsvMapping): number[] {
  const c = mapping.columns;
  return [c.bookingDate, c.valueDate, c.amount, c.debit, c.credit, c.currency, c.counterpartyName, c.counterpartyIban, c.bankReference, ...(c.remittance ?? [])].filter(
    (index): index is number => index !== undefined,
  );
}

export function parseCsv(bytes: Uint8Array, mapping: CsvMapping, defaultCurrency: string): ParsedStatement {
  assertSize(bytes);
  const c = mapping.columns;
  if (c.amount === undefined && c.debit === undefined && c.credit === undefined) {
    throw new BankParseError('csv_bad_mapping', 'The mapping names no amount column: give either one amount column or a debit and a credit column.');
  }
  if (c.amount !== undefined && (c.debit !== undefined || c.credit !== undefined)) {
    throw new BankParseError('csv_bad_mapping', 'The mapping names an amount column and a debit or credit column: choose one way.');
  }
  const indexes = columnList(mapping);
  if (indexes.some((index) => !Number.isInteger(index) || index < 0)) {
    throw new BankParseError('csv_bad_mapping', 'A column in the mapping is not a position from 0 upwards.');
  }
  const fallbackCurrency = assertSupportedCurrency(defaultCurrency);
  const text = decodeText(bytes, mapping.encoding);
  const records = splitRecords(text, mapping.separator);
  const dataRows = records.slice(mapping.headerRows);
  if (dataRows.length === 0) throw new BankParseError('csv_no_rows', 'The file has no data rows after the header rows.');
  const needed = Math.max(...indexes) + 1;
  const expected = dataRows[0]?.length ?? 0;
  const entries: ParsedEntry[] = [];
  dataRows.forEach((row, offset) => {
    const rowNumber = mapping.headerRows + offset + 1;
    if (row.length !== expected || row.length < needed) {
      throw new BankParseError(
        'csv_column_count',
        `Row ${rowNumber} has ${row.length} columns, but ${row.length < needed ? `the mapping needs at least ${needed}` : `the first data row has ${expected}`}. Check the separator and quotation marks.`,
      );
    }
    entries.push(entryOf(row, rowNumber, mapping, fallbackCurrency));
  });
  const dates = entries.map((entry) => entry.bookingDate).sort();
  return {
    format: 'csv',
    accountIban: null,
    currency: fallbackCurrency,
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
    openingBalance: null,
    closingBalance: null,
    entries,
    skippedPending: 0,
  };
}

function cell(row: string[], index: number | undefined): string | null {
  return index === undefined ? null : collapse(row[index]);
}

function entryOf(row: string[], rowNumber: number, mapping: CsvMapping, fallbackCurrency: string): ParsedEntry {
  const c = mapping.columns;
  const where = `Row ${rowNumber}`;
  const booking = cell(row, c.bookingDate);
  if (booking === null) throw new BankParseError('bad_date', `${where}: the booking date is empty.`);
  const bookingDate = parseDate(booking, mapping.dateFormat, `${where}, booking date`);
  const value = cell(row, c.valueDate);
  const valueDate = value === null ? null : parseDate(value, mapping.dateFormat, `${where}, value date`);
  let amount: number;
  if (c.amount !== undefined) {
    const raw = cell(row, c.amount);
    if (raw === null) throw new BankParseError('bad_amount', `${where}: the amount is empty.`);
    amount = parseMinorUnits(raw, mapping.decimal, `${where}, amount`);
  } else {
    const debitRaw = cell(row, c.debit);
    const creditRaw = cell(row, c.credit);
    const debit = debitRaw === null ? 0 : Math.abs(parseMinorUnits(debitRaw, mapping.decimal, `${where}, debit`));
    const credit = creditRaw === null ? 0 : Math.abs(parseMinorUnits(creditRaw, mapping.decimal, `${where}, credit`));
    if (debit !== 0 && credit !== 0) throw new BankParseError('bad_amount', `${where}: both debit and credit are filled.`);
    if (debitRaw === null && creditRaw === null) throw new BankParseError('bad_amount', `${where}: neither debit nor credit is filled.`);
    amount = credit - debit;
  }
  const currencyCell = cell(row, c.currency);
  const remittance = collapse((c.remittance ?? []).map((index) => row[index] ?? '').join(' '));
  return {
    bookingDate,
    valueDate,
    amount,
    currency: currencyCell === null ? fallbackCurrency : assertSupportedCurrency(currencyCell),
    counterpartyName: cell(row, c.counterpartyName),
    counterpartyIban: normalizeIban(cell(row, c.counterpartyIban)),
    remittance,
    endToEndId: null,
    bankReference: cell(row, c.bankReference),
    details: [],
  };
}


/**
 * Reads the chart of accounts a tax advisor's office uploads (ADR-0080): Excel (.xlsx), CSV or pasted text. No program's layout is assumed: the column with
 * the account numbers and the one with the names are found by their content (and their heading), and a person may name other ones. The file is
 * third-party data: sizes are bounded before anything is unpacked, and nothing in it is run or followed.
 */
import { DomainError, type AdvisorChartAccount } from '@marie/core';
import { XMLParser } from 'fast-xml-parser';
import { strFromU8, unzipSync } from 'fflate';

export const MAX_CHART_BYTES = 5 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;
export const MAX_CHART_ACCOUNTS = 20_000;
const MAX_ROWS = 60_000;
const MAX_COLUMNS = 60;

export type Table = readonly (readonly string[])[];

export interface ChartColumns {
  /** 0-based. */
  readonly number: number;
  readonly name: number;
}

export interface ReadChart {
  readonly table: Table;
  /** How many columns the widest row has. */
  readonly columnCount: number;
  /** Null when the file is a plain list ("4000 Erlöse"), which has no columns to choose. */
  readonly columns: ChartColumns | null;
  readonly accounts: readonly AdvisorChartAccount[];
  /** Rows with an account number that was in the file before; the first one counts. */
  readonly duplicates: number;
}

const refuse = (code: string, message: string): DomainError => new DomainError(code, message);

type Node = Record<string, unknown>;
const listOf = (value: unknown): Node[] => (Array.isArray(value) ? (value as Node[]) : []);

/** The text of a cell or a shared string: plain, or in runs of formatted text. */
function textOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).join('');
  const node = value as Node;
  if (node['#text'] !== undefined) return textOf(node['#text']);
  return `${textOf(node['t'])}${listOf(node['r']).map((run) => textOf(run['t'])).join('')}`;
}

const columnIndex = (reference: string): number => {
  const letters = /^[A-Z]{1,3}/u.exec(reference)?.[0];
  return letters === undefined ? -1 : [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
};

function sheetsOf(bytes: Uint8Array): Table[] {
  const unreadable = (): DomainError => refuse('chart_file_unreadable', 'The Excel file cannot be read. Save it again as .xlsx or as CSV.');
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        if (!/^xl\/(sharedStrings\.xml|worksheets\/sheet\d{1,3}\.xml)$/u.test(file.name)) return false;
        total += file.originalSize;
        if (total > MAX_UNPACKED_BYTES) throw refuse('chart_file_too_large', 'The Excel file is too large for a chart of accounts.');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw unreadable();
  }
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
    maxNestedTags: 40,
    isArray: (name) => ['si', 'r', 'row', 'c'].includes(name),
  });
  try {
    const parse = (name: string): Node => parser.parse(strFromU8(files[name] as Uint8Array)) as Node;
    const strings = files['xl/sharedStrings.xml'] === undefined ? [] : listOf((parse('xl/sharedStrings.xml')['sst'] as Node | undefined)?.['si']).map(textOf);
    const names = Object.keys(files).filter((name) => name.startsWith('xl/worksheets/')).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    if (names.length === 0) throw unreadable();
    return names.map((name) => {
      const data = (parse(name)['worksheet'] as Node | undefined)?.['sheetData'] as Node | string | undefined;
      const rows = typeof data === 'object' ? listOf(data['row']) : [];
      return rows.slice(0, MAX_ROWS).map((row) => {
        const cells: string[] = [];
        listOf(row['c']).forEach((cell, position) => {
          const at = typeof cell['@_r'] === 'string' ? columnIndex(cell['@_r']) : position;
          if (at < 0 || at >= MAX_COLUMNS) return;
          while (cells.length < at) cells.push('');
          const raw = textOf(cell['v']);
          cells[at] = cell['@_t'] === 's' ? (strings[Number(raw)] ?? '') : cell['@_t'] === 'inlineStr' ? textOf(cell['is']) : raw;
        });
        return cells.map((value) => value.trim());
      });
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw unreadable();
  }
}

function decode(bytes: Uint8Array): string {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Fields between separators; a field may stand in quotation marks and then hold separators and line breaks. */
function splitText(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = (): void => {
    row.push(field.trim());
    field = '';
    if (row.some((cell) => cell !== '') && rows.length < MAX_ROWS) rows.push(row.slice(0, MAX_COLUMNS));
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else quoted = false;
    } else if (char === '"' && field.trim() === '') {
      quoted = true;
      field = '';
    } else if (char === separator) {
      row.push(field.trim());
      field = '';
    } else if (char === '\n') endRow();
    else if (char !== '\r') field += char;
  }
  endRow();
  return rows;
}

function textTable(text: string): Table {
  const lines = text.split('\n').filter((line) => line.trim() !== '').slice(0, 200);
  const separator = [';', '\t', ','].find((candidate) => lines.filter((line) => line.includes(candidate)).length >= lines.length * 0.6);
  return separator === undefined ? lines.length === 0 ? [] : splitText(text, '\u0000') : splitText(text, separator);
}

/** `4000`, `4.000`? No: only digits. Excel may keep a number as `4000.0`. */
function accountNumber(cell: string | undefined): number | undefined {
  const digits = /^(\d{1,9})(?:\.0+)?$/u.exec((cell ?? '').trim())?.[1];
  const value = digits === undefined ? 0 : Number(digits);
  return value > 0 ? value : undefined;
}

const NUMBER_HEADING = /^(konto|konto-?\s?(nr|nummer)\.?|sachkonto|account( (no|number))?\.?|nr\.?|nummer)$/iu;
const NAME_HEADING = /bezeichnung|kontoname|kontotext|^name$|textzeile|^text$|beschriftung|description/iu;

function guessColumns(table: Table): ChartColumns | null {
  const width = Math.max(0, ...table.map((row) => row.length));
  const heading = (column: number, pattern: RegExp): boolean => table.slice(0, 15).some((row) => pattern.test(row[column] ?? ''));
  const best = (score: (column: number) => number): number | null => {
    let found: number | null = null;
    let top = 0;
    for (let column = 0; column < width; column += 1) {
      const value = score(column);
      if (value > top) [found, top] = [column, value];
    }
    return found;
  };
  const numbers = (column: number): number => new Set(table.map((row) => accountNumber(row[column])).filter((value) => value !== undefined)).size;
  const number = best((column) => numbers(column) * (heading(column, NUMBER_HEADING) ? 2 : 1));
  if (number === null) return null;
  const rows = table.filter((row) => accountNumber(row[number]) !== undefined);
  const name = best((column) => (column === number ? 0 : new Set(rows.map((row) => row[column] ?? '').filter((cell) => /\p{L}{2}/u.test(cell))).size * (heading(column, NAME_HEADING) ? 2 : 1)));
  return name === null ? null : { number, name };
}

function accountsOf(rows: Iterable<readonly [number | undefined, string]>): Pick<ReadChart, 'accounts' | 'duplicates'> {
  const found = new Map<number, string>();
  let duplicates = 0;
  for (const [number, raw] of rows) {
    const name = raw.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 200).trim();
    if (number === undefined || name === '') continue;
    if (found.has(number)) duplicates += 1;
    else found.set(number, name);
  }
  if (found.size > MAX_CHART_ACCOUNTS) throw refuse('chart_file_too_large', `A chart of accounts has at most ${MAX_CHART_ACCOUNTS} accounts here.`);
  return { accounts: [...found].map(([number, name]) => ({ number, name })).sort((a, b) => a.number - b.number), duplicates };
}

function readTable(table: Table, chosen: ChartColumns | undefined): ReadChart {
  const columnCount = Math.max(0, ...table.map((row) => row.length));
  const columns = chosen ?? guessColumns(table);
  if (columns !== null) return { table, columnCount, columns, ...accountsOf(table.map((row) => [accountNumber(row[columns.number]), row[columns.name] ?? ''] as const)) };
  // A list copied from a PDF: "4000 Erlöse 20 %" in one piece.
  const pieces = table.map((row) => /^(\d{1,9})[\s.:–-]+(\S.*)$/u.exec(row.join(' ').trim()));
  return { table, columnCount, columns: null, ...accountsOf(pieces.map((piece) => [accountNumber(piece?.[1]), piece?.[2] ?? ''] as const)) };
}

export function readChart(bytes: Uint8Array, chosen?: ChartColumns): ReadChart {
  if (bytes.length > MAX_CHART_BYTES) throw refuse('chart_file_too_large', 'The file is too large for a chart of accounts.');
  const head = strFromU8(bytes.subarray(0, 4), true);
  if (head === '%PDF') throw refuse('chart_file_pdf', 'A PDF cannot be read here. Copy the list out of it and paste the text, or upload Excel or CSV.');
  if (head === '\u00d0\u00cf\u0011\u00e0') throw refuse('chart_file_old_excel', 'This is the old Excel format (.xls). Save the file as .xlsx or as CSV.');
  const tables = head.startsWith('PK') ? sheetsOf(bytes) : [textTable(decode(bytes))];
  // The sheet with the most accounts is the chart.
  const read = tables.map((table) => readTable(table, chosen)).reduce((best, next) => (next.accounts.length > best.accounts.length ? next : best));
  if (read.accounts.length === 0) throw refuse('chart_file_no_accounts', 'No accounts were found in the file: it needs a column with account numbers and one with names.');
  return read;
}

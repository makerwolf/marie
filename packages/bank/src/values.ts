import { BankParseError } from './errors.js';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export function assertSize(bytes: Uint8Array): void {
  if (bytes.byteLength === 0) throw new BankParseError('file_empty', 'The file is empty.');
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new BankParseError('file_too_large', 'The file is larger than 20 MB, which is more than a bank statement should be. Export a shorter period.');
  }
}

/** Currencies whose minor unit is not 1/100. Refused until the rest of the system handles them. */
const NOT_TWO_DECIMALS = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
  'BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND',
]);

export function assertSupportedCurrency(currency: string): string {
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new BankParseError('unsupported_currency', `"${shorten(currency)}" is not a three-letter currency code.`);
  if (NOT_TWO_DECIMALS.has(code)) {
    throw new BankParseError('unsupported_currency', `The currency ${code} does not have two decimal places; only currencies with two decimals are supported.`);
  }
  return code;
}

export function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 40 ? `${flat.slice(0, 40)}...` : flat;
}

function badAmount(text: string, what: string): BankParseError {
  return new BankParseError('bad_amount', `${what}: "${shorten(text)}" is not an amount.`);
}

/**
 * Decimal string to signed minor units (two decimals) by string arithmetic.
 * `decimal` names the decimal mark; the other of '.' and ',' as well as spaces and apostrophes are thousands marks.
 * A sign may lead or trail ("1.234,50-").
 */
export function parseMinorUnits(text: string, decimal: '.' | ',', what: string): number {
  let value = text.replace(/[\s  ']/g, '');
  let negative = false;
  if (value.startsWith('-') || value.startsWith('+')) {
    negative = value[0] === '-';
    value = value.slice(1);
  } else if (value.endsWith('-') || value.endsWith('+')) {
    negative = value.endsWith('-');
    value = value.slice(0, -1);
  }
  const thousands = decimal === '.' ? ',' : '.';
  const parts = value.split(decimal);
  if (parts.length > 2) throw badAmount(text, what);
  if ((parts[1] ?? '').includes(thousands)) throw badAmount(text, what);
  const wholeGroups = (parts[0] ?? '').split(thousands);
  if (wholeGroups.length > 1) {
    if (!/^\d{1,3}$/.test(wholeGroups[0] ?? '') || wholeGroups.slice(1).some((group) => !/^\d{3}$/.test(group))) {
      throw badAmount(text, what);
    }
  }
  const whole = wholeGroups.join('');
  let fraction = parts[1] ?? '';
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(fraction) || (whole === '' && fraction === '')) throw badAmount(text, what);
  if (fraction.length > 2) {
    if (!/^0+$/.test(fraction.slice(2))) throw badAmount(text, what);
    fraction = fraction.slice(0, 2);
  }
  const minor = BigInt(whole === '' ? '0' : whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw badAmount(text, what);
  const result = Number(minor);
  return negative && result !== 0 ? -result : result;
}

export type DateFormat = 'DD.MM.YYYY' | 'YYYY-MM-DD' | 'DD/MM/YYYY';

function isRealDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function parseDate(text: string, format: DateFormat, what: string): string {
  const value = text.trim();
  const pattern = format === 'YYYY-MM-DD' ? /^(\d{4})-(\d{2})-(\d{2})$/ : format === 'DD.MM.YYYY' ? /^(\d{2})\.(\d{2})\.(\d{4})$/ : /^(\d{2})\/(\d{2})\/(\d{4})$/;
  const match = pattern.exec(value);
  if (match) {
    const [a, b, c] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const [year, month, day] = format === 'YYYY-MM-DD' ? [a, b, c] : [c, b, a];
    if (year !== undefined && month !== undefined && day !== undefined && isRealDate(year, month, day)) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  throw new BankParseError('bad_date', `${what}: "${shorten(text)}" is not a date in the form ${format}.`);
}

export function normalizeIban(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = value.replace(/\s+/g, '').toUpperCase();
  return cleaned === '' ? null : cleaned;
}

export function collapse(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned === '' ? null : cleaned;
}

/** Decodes bytes as text: a byte order mark decides, else the given encoding. UTF-8 is strict (bad bytes throw). */
export function decodeText(bytes: Uint8Array, encoding: 'utf-8' | 'windows-1252'): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new BankParseError('bad_encoding', `The file is not valid ${encoding}. Choose the other character encoding.`);
  }
}

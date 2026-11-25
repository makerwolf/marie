/**
 * Normalisation before comparison (docs/AI.md 6.5): amounts as minor units,
 * dates as ISO, identifiers without spaces and upper-cased, names and
 * addresses case- and whitespace-insensitive.
 *
 * `canonical()` turns a field value into a string; two values are equal for
 * the benchmark exactly when their canonical strings are equal. `null` stays
 * `null`.
 */
import type { FieldName, Line, Receipt, ServicePeriod, TaxLine } from './schema.js';

/** Unicode-normalised, lower-cased, whitespace collapsed. For names. */
export function normaliseText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** As `normaliseText`, and commas and line breaks count as spaces. For addresses. */
export function normaliseAddress(text: string): string {
  return normaliseText(text.replace(/[\r\n,;]+/g, ' '));
}

/** No whitespace, upper case. For document numbers and payment references. */
export function normaliseIdentifier(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, '').toUpperCase();
}

/** As `normaliseIdentifier`, and dots and hyphens are dropped too. For VAT IDs and IBANs. */
export function normaliseCompactId(text: string): string {
  return normaliseIdentifier(text).replace(/[.\-]/g, '');
}

function periodKey(period: ServicePeriod): string {
  return `${period.from}/${period.to}`;
}

function taxKey(line: TaxLine): string {
  return `${line.rateBp}:${line.base}:${line.tax}`;
}

/** Description is deliberately ignored: the split is judged by amount, rate and basis. */
function lineKey(line: Line): string {
  return `${line.rateBp}:${line.amount}:${line.basis}`;
}

function sortedJoin(keys: string[]): string {
  return keys.sort().join('|');
}

/** Canonical string of a field value, or null when the value is null. Values must already have the schema's types. */
export function canonical<K extends FieldName>(field: K, value: Receipt[K] | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  switch (field) {
    case 'supplierName':
      return normaliseText(value as string);
    case 'supplierAddress':
      return normaliseAddress(value as string);
    case 'supplierVatId':
    case 'iban':
      return normaliseCompactId(value as string);
    case 'documentNumber':
    case 'paymentReference':
      return normaliseIdentifier(value as string);
    case 'currency':
      return (value as string).trim().toUpperCase();
    case 'serviceDate':
      return periodKey(value as ServicePeriod);
    case 'taxBreakdown':
      return sortedJoin((value as TaxLine[]).map(taxKey));
    case 'lines':
      return sortedJoin((value as Line[]).map(lineKey));
    default:
      return String(value);
  }
}

/**
 * Parses a printed amount into minor units. Accepts "1.234,56", "1,234.56",
 * "1234.56", "12,5", "-12,00", "12,00-", "(12.00)" and currency symbols or
 * codes around the number. The last "," or "." followed by one or two digits
 * and no further separator is the decimal mark; otherwise separators are
 * thousands marks. Returns null if there is no number.
 */
export function parseAmountText(text: string): number | null {
  const match = /(\(?)\s*([-+−])?\s*(\d[\d.,']*\d|\d)\s*([-−])?\s*(\)?)/.exec(text);
  if (match === null) return null;
  const negative = match[1] === '(' || match[2] === '-' || match[2] === '−' || match[4] === '-' || match[4] === '−';
  const digits = (match[3] ?? '').replace(/'/g, '');
  const lastSeparator = Math.max(digits.lastIndexOf(','), digits.lastIndexOf('.'));
  let integerPart = digits;
  let fraction = '';
  if (lastSeparator >= 0) {
    const after = digits.slice(lastSeparator + 1);
    const sameKindBefore = digits.slice(0, lastSeparator).includes(digits[lastSeparator] as string);
    if (after.length <= 2 && !sameKindBefore) {
      integerPart = digits.slice(0, lastSeparator);
      fraction = after;
    }
  }
  const whole = integerPart.replace(/[.,]/g, '');
  if (whole === '' || !/^\d+$/.test(whole) || !/^\d*$/.test(fraction)) return null;
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return negative ? -minor : minor;
}

/** Parses "31.12.2026", "31/12/2026", "2026-12-31" and "31.12.26" into ISO; null if it is not a calendar date. */
export function parseDateText(text: string): string | null {
  let y: number;
  let m: number;
  let d: number;
  let match = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (match !== null) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    match = /\b(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})\b/.exec(text);
    if (match === null) return null;
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
    if (y < 100) y += 2000;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

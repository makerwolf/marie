/**
 * Parsing of printed values into MARIE's types. Pure functions; every one
 * returns null instead of guessing when the input is ambiguous or invalid.
 */

const CURRENCY_WORDS = /(?:EURO|EUR|USD|GBP|CHF|US\$|SFr\.?|Fr\.|Dollar|€|\$|£|¥)/gi;

/**
 * "1.234,56", "1,234.56", "1 234,56", "1'234.56", "12,5", "-12,00", "12,00-",
 * "(12.00)", "12,00 CR", "€ 12,00", "EUR 12.00", "−5,00" (Unicode minus) into
 * integer minor units.
 *
 * Decimal mark: the last "," or "." if it is followed by 1 or 2 digits and no
 * separator of the same kind occurs before it. A last separator followed by
 * exactly 3 digits is a thousands mark ("1.234" is 1234, not 1.234); a
 * separator group that is not 3 digits wide inside the integer part, more than
 * 2 decimals ("1,2345"), mixed or misplaced marks ("1,23.456", "0,125") or
 * any other letters make the result null.
 */
export function parseAmount(input: string): number | null {
  let s = input.normalize('NFKC').trim();
  if (s === '') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(CURRENCY_WORDS, ' ').trim();
  if (/\b(?:CR|H|Haben)\.?$/i.test(s)) {
    negative = !negative;
    s = s.replace(/\s*\b(?:CR|H|Haben)\.?$/i, '');
  }
  if (/\b(?:DR|S|Soll)\.?$/i.test(s)) s = s.replace(/\s*\b(?:DR|S|Soll)\.?$/i, '');
  s = s.replace(/[−–‒]/g, '-').trim();
  if (/^[-+]/.test(s)) {
    if (s[0] === '-') negative = !negative;
    s = s.slice(1).trim();
  }
  if (/-$/.test(s)) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  if (!/^\d[\d.,'   ]*$/.test(s)) return null;
  s = s.replace(/[   ']/g, (m) => (m === "'" ? '' : ' '));
  // spaces only as thousands marks between digit groups of three
  const parts = s.split(' ');
  if (parts.length > 1) {
    const rest = parts.slice(1);
    const firstOk = /^\d{1,3}$/.test(parts[0] as string);
    const restOk = rest.every((p, i) => (i === rest.length - 1 ? /^\d{3}(?:[.,]\d{1,2})?$/.test(p) : /^\d{3}$/.test(p)));
    if (!firstOk || !restOk) return null;
    s = parts.join('');
  }
  const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  let integerPart = s;
  let fraction = '';
  if (last >= 0) {
    const mark = s[last] as string;
    const after = s.slice(last + 1);
    const before = s.slice(0, last);
    if (after.length >= 1 && after.length <= 2) {
      if (before.includes(mark)) return null;
      integerPart = before;
      fraction = after;
    } else if (after.length !== 3) {
      return null;
    }
    // what is left of the integer part may only hold thousands marks: one kind, groups of three
    if (/[.,]/.test(integerPart)) {
      const marks = new Set(integerPart.match(/[.,]/g));
      const groups = integerPart.split(/[.,]/);
      if (marks.size > 1) return null;
      if (!/^[1-9]\d{0,2}$/.test(groups[0] as string) || !groups.slice(1).every((g) => /^\d{3}$/.test(g))) return null;
    }
  }
  const whole = integerPart.replace(/[.,]/g, '');
  if (!/^\d+$/.test(whole)) return null;
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(minor)) return null;
  return negative && minor !== 0 ? -minor : minor;
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, januar: 1, january: 1, jaen: 1, jän: 1, jänner: 1, janner: 1,
  feb: 2, februar: 2, february: 2, feber: 2,
  mar: 3, mär: 3, maer: 3, märz: 3, marz: 3, maerz: 3, march: 3,
  apr: 4, april: 4,
  may: 5, mai: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, okt: 10, oktober: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, dez: 12, dezember: 12, december: 12,
};

function isoDate(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2099) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function month(name: string): number | null {
  return MONTHS[name.toLowerCase().replace(/\.$/, '')] ?? null;
}

/**
 * ISO "2026-07-21", "2026/07/21", German "21.07.2026" "21.7.26", "21/07/2026"
 * (day first: MARIE targets AT/DE, so "03/04/2026" is 3 April), "21. Juli 2026",
 * "21 Jul 2026", "July 21, 2026", "21-Jul-2026", optionally followed by a time.
 * Two-digit years are 20yy. The first date found wins. Null if the text
 * contains no valid calendar date in the years 2000 to 2099.
 */
export function parseDate(input: string): string | null {
  const s = input.normalize('NFKC');
  let m = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(s);
  if (m !== null) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /(?<!\d)(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{4}|\d{2})(?!\d)/.exec(s);
  if (m !== null) {
    const y = Number(m[3]);
    return isoDate(y < 100 ? 2000 + y : y, Number(m[2]), Number(m[1]));
  }
  m = /(?<!\d)(\d{1,2})\.?[\s-]*([A-Za-zÄÖÜäöü]{3,9})\.?,?[\s-]*(\d{4}|\d{2})(?!\d)/.exec(s);
  if (m !== null) {
    const mo = month(m[2] as string);
    if (mo !== null) {
      const y = Number(m[3]);
      return isoDate(y < 100 ? 2000 + y : y, mo, Number(m[1]));
    }
  }
  m = /([A-Za-zÄÖÜäöü]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/.exec(s);
  if (m !== null) {
    const mo = month(m[1] as string);
    if (mo !== null) return isoDate(Number(m[3]), mo, Number(m[2]));
  }
  return null;
}

/** "20 %", "20,0%", "20", "7.5 %", "19 Prozent" into basis points; null if not a rate between 0 and 100. */
export function parseRateBp(input: string): number | null {
  const m = /(?<![\d.,])(\d{1,3})(?:[.,](\d{1,2}))?(?!\d)\s*(?:%|prozent|percent|pct)?/i.exec(input.normalize('NFKC'));
  if (m === null) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  return bp > 10_000 ? null : bp;
}

export function ibanChecksumValid(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

/** Upper case, without spaces and a leading label such as "IBAN:". Null if nothing IBAN-shaped is left. */
export function normaliseIban(input: string): string | null {
  const s = input.normalize('NFKC').toUpperCase().replace(/^\s*IBAN\b[\s:.-]*/, '');
  const compact = s.replace(/[\s.-]/g, '');
  return /^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(compact) ? compact : null;
}

/** Shape check for EU-style VAT IDs: AT U + 8 digits, DE + 9 digits, otherwise 2 letters + 2 to 12 alphanumerics. */
export function vatIdShapeValid(id: string): boolean {
  if (id.startsWith('AT')) return /^ATU\d{8}$/.test(id);
  if (id.startsWith('DE')) return /^DE\d{9}$/.test(id);
  return /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(id);
}

/** Removes labels ("UID", "USt-IdNr.", "VAT ID") and separators, upper-cases. Null if empty. The shape may still be invalid. */
export function normaliseVatId(input: string): string | null {
  const s = input
    .normalize('NFKC')
    .toUpperCase()
    .replace(/\b(?:UID(?:-?NR\.?)?|UST-?ID-?NR\.?|USTID|VAT(?:\s+(?:ID|NO\.?|NUMBER|REG\.?\s*NO\.?))?|TAX\s*ID|NR\.?|NO\.?)\b/g, ' ');
  const compact = s.replace(/[^A-Z0-9]/g, '');
  return compact === '' ? null : compact;
}

export const KNOWN_CURRENCIES = new Set(['EUR', 'USD', 'GBP', 'CHF', 'PLN', 'CZK', 'HUF', 'RON', 'BGN', 'SEK', 'DKK', 'NOK', 'ISK', 'TRY', 'JPY', 'CNY', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'INR', 'BRL', 'MXN', 'ZAR', 'AED']);

const SYMBOLS: Readonly<Record<string, string>> = { '€': 'EUR', '$': 'USD', '£': 'GBP', 'US$': 'USD', 'FR.': 'CHF', 'SFR': 'CHF', 'SFR.': 'CHF', EURO: 'EUR', DOLLAR: 'USD' };

/** "EUR", "eur", "€", "Euro", "$" into an ISO 4217 code; null otherwise. */
export function normaliseCurrency(input: string): string | null {
  const s = input.normalize('NFKC').trim().toUpperCase();
  if (KNOWN_CURRENCIES.has(s)) return s;
  return SYMBOLS[s] ?? null;
}

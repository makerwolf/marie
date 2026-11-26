/**
 * Reading what sevdesk exports: numbers arrive as strings, dates as ISO datetimes with an offset. Everything
 * here returns `null` for what it cannot read; nothing throws and nothing guesses. Amounts become integer minor
 * units without floating point.
 */

/**
 * A decimal text (`"12.5"`, `"-3"`, `12`) as integer minor units (cents). `null` when it is not a plain decimal
 * number, has a significant digit beyond the second decimal, or does not fit a safe integer.
 */
export function parseMinorUnits(value: unknown): number | null {
  if (typeof value === 'number') {
    // A JSON number: through a decimal text rounded to two places, refusing it when more than rounding noise is lost.
    if (!Number.isFinite(value)) return null;
    const fixed = value.toFixed(2);
    if (Math.abs(value - Number(fixed)) > 1e-9 * Math.max(1, Math.abs(value) / 1e3)) return null;
    return parseMinorUnits(fixed);
  }
  const text = scalarText(value);
  if (text === null) return null;
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) return null;
  const [, sign, whole, fraction = ''] = match as unknown as [string, string, string, string | undefined];
  if (/[^0]/.test(fraction.slice(2))) return null;
  const cents = BigInt(whole) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, '0'));
  const signed = sign === '-' ? -cents : cents;
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < -BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(signed);
}

/** A rate in percent (`"20"`, `"7.7"`) as basis points. `null` if unreadable or outside 0 to 1000 percent. */
export function parseBasisPoints(value: unknown): number | null {
  const text = scalarText(value);
  if (text === null || text.startsWith('-')) return null;
  const bp = parseMinorUnits(text);
  return bp !== null && bp <= 100_000 ? bp : null;
}

/** A string or a finite number as trimmed text; `null` for anything else and for empty text. */
export function scalarText(value: unknown): string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Text of a field for display in MARIE (names, descriptions): trimmed, whitespace collapsed; `null` if empty. */
export function cleanText(value: unknown): string | null {
  const text = scalarText(value);
  if (text === null) return null;
  const collapsed = text.replace(/\s+/gu, ' ').trim();
  return collapsed === '' ? null : collapsed;
}

/** The identifier of a record or of a reference to one (`{id, objectName}`); `null` if there is none. */
export function idOf(value: unknown): string | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return idOf((value as { id?: unknown }).id);
  return scalarText(value);
}

/**
 * The calendar date of an ISO datetime as the account printed it: the first ten characters, in the offset of the
 * value itself. Converting to UTC would move most dates (local midnight) back by one day. `null` if the text does not
 * start with a real calendar date.
 */
export function calendarDate(value: unknown): string | null {
  const text = scalarText(value);
  if (text === null) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** sevdesk's booleans (`"0"`, `"1"`, `true`). */
export function flag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/** Compares ids as numbers when both are, else as text: a stable, human-expected order. */
export function compareIds(a: string, b: string): number {
  const numeric = /^\d+$/.test(a) && /^\d+$/.test(b);
  if (numeric) {
    const [x, y] = [BigInt(a), BigInt(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

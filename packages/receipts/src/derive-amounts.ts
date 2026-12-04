/**
 * The amount block of the review screen, calculated on the server: the lines as a person typed them in, one line per
 * tax rate (amount as printed, gross or net, and one side of the linked pair rate / tax), become net, tax and gross per
 * line, and the totals are the sums of the lines. The browser formats and shows; it does no arithmetic and no parsing of
 * amounts (the same texts that go to `receipt.update` afterwards go through here).
 *
 * Money is integer minor units, rates are integer basis points (2000 = 20 %). Division rounds half away from zero
 * (the rule of `applyBasisPoints` in @marie/core); BigInt carries the products. No floats.
 * The design was shaped on real receipts in the benchmark review tool (spike 0008); this is its calculation, here, once.
 */
import { applyBasisPoints } from '@marie/core';

export type AmountMode = 'gross' | 'net';

export interface LineInput {
  readonly amount: string;
  readonly mode: AmountMode;
  readonly rate: string;
  /** Which of the linked pair was typed: the other side is calculated and its text is ignored. */
  readonly rateTyped: boolean;
  readonly tax: string;
  readonly taxTyped: boolean;
}

export interface LineResult {
  readonly blank: boolean;
  readonly complete: boolean;
  /** Error codes per field; `rateOrTax` is reported on both fields of the pair. */
  readonly errors: { readonly amount?: string; readonly rate?: string; readonly tax?: string };
  readonly rateBp: number | null;
  readonly net: number | null;
  readonly tax: number | null;
  readonly gross: number | null;
  /** A calculated rate that was snapped to a whole percent: the unsnapped rate in bp. */
  readonly snappedFromBp: number | null;
  /** Which values were calculated, not typed (only when complete). */
  readonly derived: readonly ('net' | 'rate' | 'tax')[];
}

export interface Totals {
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

export interface BlockResult {
  readonly lines: readonly LineResult[];
  readonly sums: Totals | null;
  /** What would be stored: the printed total where one was given, else the sum. */
  readonly totals: Totals | null;
  /** Printed total minus sum, per total (0 when not given). */
  readonly overrideDiff: Totals;
  readonly overrideErrors: { readonly net?: string; readonly tax?: string; readonly gross?: string };
  readonly ok: boolean;
}

type Parsed = { readonly ok: true; readonly value: number } | { readonly ok: false; readonly code: string };
const ok = (value: number): Parsed => ({ ok: true, value });
const fail = (code: string): Parsed => ({ ok: false, code });

function finishAmount(negative: boolean, integerText: string, fraction: string, thousands: string | null): Parsed {
  let digits = integerText;
  if (thousands !== null) {
    const groups = integerText.split(thousands);
    const first = groups[0] as string;
    const rest = groups.slice(1);
    if (first.length < 1 || first.length > 3 || rest.some((group) => group.length !== 3)) return fail('invalidAmount');
    digits = groups.join('');
  }
  if (!/^\d+$/u.test(digits)) return fail('invalidAmount');
  const cents = Number(digits) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) return fail('invalidAmount');
  return ok(negative && cents !== 0 ? -cents : cents);
}

const CURRENCY_SYMBOLS: Readonly<Record<string, readonly string[]>> = {
  EUR: ['€'],
  USD: ['$'],
  CAD: ['$'],
  AUD: ['$'],
  NZD: ['$'],
  HKD: ['$'],
  SGD: ['$'],
  MXN: ['$'],
  GBP: ['£'],
  JPY: ['¥'],
  CNY: ['¥'],
  INR: ['₹'],
  KRW: ['₩'],
  TRY: ['₺'],
  ILS: ['₪'],
  RUB: ['₽'],
  UAH: ['₴'],
  THB: ['฿'],
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function stripExpectedCurrency(trimmed: string, currency?: string): string {
  if (currency === undefined) return trimmed;
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/u.test(code)) return trimmed;
  const tokens = [code, ...(CURRENCY_SYMBOLS[code] ?? [])];
  for (const token of tokens) {
    const flags = /^[A-Z]+$/u.test(token) ? 'iu' : 'u';
    const esc = escapeRegExp(token);
    const leading = new RegExp(`^${esc}(?=[\\s\\u00a0]*[+-]?[\\s\\u00a0]*\\d)`, flags);
    if (leading.test(trimmed)) return trimmed.replace(leading, '');
    const afterSign = new RegExp(`^([+-][\\s\\u00a0]*)${esc}(?=[\\s\\u00a0]*\\d)`, flags);
    if (afterSign.test(trimmed)) return trimmed.replace(afterSign, '$1');
    const trailing = new RegExp(`(?<=\\d)[\\s\\u00a0]*${esc}$`, flags);
    if (trailing.test(trimmed)) return trimmed.replace(trailing, '');
  }
  return trimmed;
}

/**
 * "12,50", "12.50", "1.234,56", "1,234.56", "-3,5", "12" (= 12,00). A bare "1.234" or "1,234" is ambiguous (twelve
 * hundred thirty-four, or one euro and a quarter?) and is refused with `ambiguousAmount`: the person writes "1234" or "1,23".
 * When `currency` is given, at most one leading or trailing matching ISO code or symbol is stripped; other currencies are refused.
 */
export function parseAmount(text: string, currency?: string): Parsed {
  const cleaned = stripExpectedCurrency(text.trim(), currency).replace(/[\s\u00a0]/gu, '');
  const match = /^([+-])?(\d[\d.,]*)$/u.exec(cleaned);
  if (match === null) return fail('invalidAmount');
  const negative = match[1] === '-';
  const body = match[2] as string;
  const decimalAt = Math.max(body.lastIndexOf('.'), body.lastIndexOf(','));
  if (decimalAt < 0) return finishAmount(negative, body, '', null);
  const separator = body[decimalAt] as string;
  const other = separator === '.' ? ',' : '.';
  const before = body.slice(0, decimalAt);
  const after = body.slice(decimalAt + 1);
  const hasOther = body.includes(other);
  if (before.includes(separator)) return hasOther ? fail('invalidAmount') : finishAmount(negative, body, '', separator);
  if (!hasOther && after.length === 3) return fail('ambiguousAmount');
  if (after.length < 1 || after.length > 2) return fail('invalidAmount');
  return finishAmount(negative, before, after, hasOther ? other : null);
}

/** "20", "7,5", "20 %" to basis points. */
export function parseRate(text: string): Parsed {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/u.exec(text.replace(/[\s %]/gu, ''));
  if (match === null) return fail('invalidRate');
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp > 10_000 ? fail('invalidRate') : ok(bp);
}

/** n / d rounded half away from zero. d is not 0. */
function divRound(n: bigint, d: bigint): bigint {
  const negative = n < 0n !== d < 0n;
  const an = n < 0n ? -n : n;
  const ad = d < 0n ? -d : d;
  const q = (2n * an + ad) / (2n * ad);
  return negative ? -q : q;
}
const big = (n: number): bigint => BigInt(n);
function safe(n: bigint): number | null {
  const x = Number(n);
  return Number.isSafeInteger(x) ? x : null;
}

/**
 * The rate in basis points from net and tax as printed, rounded to a tenth of a percent and snapped to a whole percent when
 * that is within 0.15 points AND reproduces the printed tax from the net (receipts print rounded amounts: 19.98 % is 20 %;
 * 4.9 % stays 4.9 % when 5 % would give another tax).
 */
function rateFrom(net: number, tax: number): { rate: number; snappedFromBp: number | null } | null {
  if (net === 0) return null;
  const rawTimes = big(tax) * 10_000n;
  const raw2 = divRound(rawTimes, big(net));
  if (raw2 < 0n || raw2 > 10_000n) return null;
  let rate = divRound(rawTimes, big(net) * 10n) * 10n;
  const whole = divRound(rawTimes, big(net) * 100n) * 100n;
  const deviation = rawTimes - whole * big(net);
  const absDeviation = deviation < 0n ? -deviation : deviation;
  const absNet = big(net) < 0n ? -big(net) : big(net);
  if (absDeviation <= 15n * absNet && divRound(big(net) * whole, 10_000n) === big(tax)) rate = whole;
  const result = safe(rate);
  const snappedFrom = safe(raw2);
  if (result === null || snappedFrom === null) return null;
  return { rate: result, snappedFromBp: snappedFrom === result ? null : snappedFrom };
}

export function evalLine(line: LineInput, currency?: string): LineResult {
  const amountText = line.amount.trim();
  const rateIn = line.rateTyped && line.rate.trim() !== '';
  const taxIn = line.taxTyped && line.tax.trim() !== '';
  const blank = amountText === '' && !rateIn && !taxIn;
  const errors: { amount?: string; rate?: string; tax?: string } = {};
  let amount: number | null = null;
  let typedRate: number | null = null;
  let typedTax: number | null = null;
  if (amountText !== '') {
    const parsed = parseAmount(amountText, currency);
    if (parsed.ok) amount = parsed.value;
    else errors.amount = parsed.code;
  }
  if (rateIn) {
    const parsed = parseRate(line.rate.trim());
    if (parsed.ok) typedRate = parsed.value;
    else errors.rate = parsed.code;
  }
  if (taxIn) {
    const parsed = parseAmount(line.tax.trim(), currency);
    if (parsed.ok) typedTax = parsed.value;
    else errors.tax = parsed.code;
  }
  if (!blank) {
    if (amountText === '') errors.amount = 'required';
    if (!rateIn && !taxIn) {
      errors.rate = 'rateOrTax';
      errors.tax = 'rateOrTax';
    }
  }
  let net: number | null = null;
  let tax: number | null = null;
  let rate: number | null = null;
  let snappedFromBp: number | null = null;
  if (amount !== null) {
    if (taxIn && typedTax !== null) {
      // The typed tax is authoritative; the amount is read as net or gross.
      tax = typedTax;
      net = line.mode === 'gross' ? safe(big(amount) - big(typedTax)) : amount;
      if (rateIn) rate = typedRate;
      else if (net !== null) {
        const found = rateFrom(net, typedTax);
        if (found !== null) {
          rate = found.rate;
          snappedFromBp = found.snappedFromBp;
        }
      }
    } else if (!taxIn && typedRate !== null) {
      rate = typedRate;
      if (line.mode === 'net') {
        net = amount;
        tax = applyBasisPoints(amount, typedRate);
      } else {
        net = safe(divRound(big(amount) * 10_000n, 10_000n + big(typedRate)));
        tax = net === null ? null : safe(big(amount) - big(net));
      }
    }
    if (net === null && tax !== null && errors.amount === undefined) errors.amount = 'invalidAmount';
  }
  const gross = net !== null && tax !== null ? safe(big(net) + big(tax)) : null;
  const clean = errors.amount === undefined && errors.rate === undefined && errors.tax === undefined;
  if (!blank && clean && rate === null) errors.rate = 'rateUnknown';
  const complete = !blank && clean && rate !== null && net !== null && tax !== null && gross !== null;
  const derived: ('net' | 'rate' | 'tax')[] = [];
  if (complete) {
    if (line.mode === 'gross') derived.push('net');
    if (!rateIn) derived.push('rate');
    if (!taxIn) derived.push('tax');
  }
  return { blank, complete, errors, rateBp: rate, net, tax, gross, snappedFromBp, derived };
}

function sumOf(values: readonly number[]): number | null {
  let total = 0n;
  for (const value of values) total += big(value);
  return safe(total);
}

export function evalBlock(input: {
  readonly lines: readonly LineInput[];
  readonly override?: { readonly net: string; readonly tax: string; readonly gross: string } | undefined;
  readonly currency?: string | undefined;
}): BlockResult {
  const lines = input.lines.map((line) => evalLine(line, input.currency));
  const complete = lines.filter((line) => line.complete);
  const overrideErrors: { net?: string; tax?: string; gross?: string } = {};
  const printed: { net?: number; tax?: number; gross?: number } = {};
  for (const key of ['net', 'tax', 'gross'] as const) {
    const text = (input.override?.[key] ?? '').trim();
    if (text === '') continue;
    const parsed = parseAmount(text, input.currency);
    if (parsed.ok) printed[key] = parsed.value;
    else overrideErrors[key] = parsed.code;
  }
  const net = sumOf(complete.map((line) => line.net as number));
  const tax = sumOf(complete.map((line) => line.tax as number));
  const gross = sumOf(complete.map((line) => line.gross as number));
  const sums = complete.length > 0 && net !== null && tax !== null && gross !== null ? { net, tax, gross } : null;
  const totals = sums === null ? null : { net: printed.net ?? sums.net, tax: printed.tax ?? sums.tax, gross: printed.gross ?? sums.gross };
  const diff = (key: 'net' | 'tax' | 'gross'): number => (sums === null || totals === null ? 0 : totals[key] - sums[key]);
  const lineErrors = lines.some((line) => !line.blank && !line.complete);
  return {
    lines,
    sums,
    totals,
    overrideDiff: { net: diff('net'), tax: diff('tax'), gross: diff('gross') },
    overrideErrors,
    ok: !lineErrors && Object.keys(overrideErrors).length === 0 && sums !== null,
  };
}

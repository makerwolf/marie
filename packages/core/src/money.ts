import type { BasisPoints, MinorUnits } from '@marie/country-api';

/**
 * Money is an integer number of minor units plus a currency. There is no
 * floating-point arithmetic on amounts anywhere in MARIE.
 */
export interface Money {
  readonly amount: MinorUnits;
  /** ISO 4217 code. */
  readonly currency: string;
}

export function money(amount: MinorUnits, currency: string): Money {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`Amount must be a safe integer in minor units, got ${amount}.`);
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new RangeError(`Currency must be an ISO 4217 code, got "${currency}".`);
  }
  return { amount, currency };
}

export function add(a: Money, b: Money): Money {
  if (a.currency !== b.currency) {
    throw new RangeError(`Cannot add ${a.currency} and ${b.currency}.`);
  }
  return money(a.amount + b.amount, a.currency);
}

/**
 * True when the signed amounts sum to zero. Every journal entry must satisfy
 * this (docs/adr/0009-ledger-ready-entry-model.md).
 */
export function isBalanced(lines: readonly Money[]): boolean {
  const first = lines[0];
  if (first === undefined) return false;
  let total = 0;
  for (const line of lines) {
    if (line.currency !== first.currency) return false;
    total += line.amount;
  }
  return total === 0;
}

/**
 * `amount` times `basisPoints` / 10 000, rounded half away from zero, in
 * integer arithmetic (BigInt inside, so a large amount cannot lose precision).
 * 20 % of 1 005 is 201, of -1 005 is -201; 4.9 % of 10 is 0.
 */
export function applyBasisPoints(amount: MinorUnits, basisPoints: BasisPoints): MinorUnits {
  if (!Number.isSafeInteger(amount)) throw new RangeError(`Amount must be a safe integer in minor units, got ${amount}.`);
  if (!Number.isSafeInteger(basisPoints)) throw new RangeError(`Basis points must be an integer, got ${basisPoints}.`);
  const negative = amount < 0 !== basisPoints < 0;
  const magnitude = BigInt(Math.abs(amount)) * BigInt(Math.abs(basisPoints));
  const rounded = (magnitude * 2n + 10_000n) / 20_000n;
  const result = Number(negative ? -rounded : rounded);
  if (!Number.isSafeInteger(result)) throw new RangeError('Result is not a safe integer.');
  return result;
}

/**
 * Number of minor-unit digits of a currency (ISO 4217): 2 unless listed. Only currencies that differ from 2 need a
 * row; an unknown code is taken as 2.
 */
const MINOR_UNIT_EXPONENTS: Readonly<Record<string, number>> = {
  // 0 digits
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  // 3 digits
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  // 4 digits
  CLF: 4, UYW: 4,
};

/** Minor-unit digits of a currency (ISO 4217). HUF counts 2 here, as ISO 4217 does. */
export function minorUnitExponent(currency: string): number {
  return MINOR_UNIT_EXPONENTS[currency] ?? 2;
}

const RATE_PATTERN = /^\d{1,12}(\.\d{1,12})?$/;

/** A rate string as digits and a power of ten. Throws on a malformed or non-positive rate. */
function parseRate(rate: string): { readonly digits: bigint; readonly scale: bigint } {
  if (!RATE_PATTERN.test(rate)) throw new RangeError(`A rate is a positive decimal string such as "1.0850", got "${rate}".`);
  const [whole = '', fraction = ''] = rate.split('.');
  const digits = BigInt(whole + fraction);
  if (digits === 0n) throw new RangeError('A rate must be greater than zero.');
  return { digits, scale: 10n ** BigInt(fraction.length) };
}

/** `numerator / denominator` (both positive) rounded half up; the caller handles the sign. */
const divideRounded = (numerator: bigint, denominator: bigint): bigint => (numerator * 2n + denominator) / (denominator * 2n);

/**
 * Converts an amount of a foreign currency into the base currency. `rate` is a decimal string meaning units of the
 * foreign currency for 1 unit of the base currency (the ECB way of quoting: "1.0850" is 1.0850 US dollars for 1 Euro).
 * The result is in minor units of the base currency, rounded half away from zero, in exact integer arithmetic; the
 * minor-unit digits of both currencies are honoured (JPY has none, KWD three).
 */
export function convertToBase(amountMinor: MinorUnits, fromCurrency: string, baseCurrency: string, rate: string): MinorUnits {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError(`Amount must be a safe integer in minor units, got ${amountMinor}.`);
  const { digits, scale } = parseRate(rate);
  // base units = foreign units / rate; the minor units differ by 10^(baseExponent - fromExponent)
  let numerator = BigInt(Math.abs(amountMinor)) * scale;
  let denominator = digits;
  const shift = minorUnitExponent(baseCurrency) - minorUnitExponent(fromCurrency);
  if (shift >= 0) numerator *= 10n ** BigInt(shift);
  else denominator *= 10n ** BigInt(-shift);
  const rounded = divideRounded(numerator, denominator);
  const result = Number(amountMinor < 0 ? -rounded : rounded);
  if (!Number.isSafeInteger(result)) throw new RangeError('Result is not a safe integer.');
  return result;
}

/**
 * The rate (units of the foreign currency for 1 unit of the base currency) that turns `foreignMinor` into `baseMinor`,
 * as a decimal string with 8 decimals, rounded half up. Both amounts must be positive.
 */
export function deriveRate(foreignMinor: MinorUnits, foreignCurrency: string, baseMinor: MinorUnits, baseCurrency: string): string {
  if (!Number.isSafeInteger(foreignMinor) || !Number.isSafeInteger(baseMinor) || foreignMinor <= 0 || baseMinor <= 0) {
    throw new RangeError('Both amounts must be positive safe integers in minor units.');
  }
  // rate = (foreignMinor / 10^fromExp) / (baseMinor / 10^baseExp), scaled by 10^8
  let numerator = BigInt(foreignMinor) * 10n ** 8n;
  let denominator = BigInt(baseMinor);
  const shift = minorUnitExponent(baseCurrency) - minorUnitExponent(foreignCurrency);
  if (shift >= 0) numerator *= 10n ** BigInt(shift);
  else denominator *= 10n ** BigInt(-shift);
  const text = divideRounded(numerator, denominator).toString().padStart(9, '0');
  return `${text.slice(0, -8)}.${text.slice(-8)}`;
}

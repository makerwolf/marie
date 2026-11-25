import type { MinorUnits } from '@marie/country-api';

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

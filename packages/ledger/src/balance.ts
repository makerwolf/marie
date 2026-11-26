import { add, money, type Money } from '@marie/core';

/**
 * True when, for every currency, the signed amounts sum to exactly zero.
 * Uses the core's checked integer addition: an overflow throws instead of
 * rounding.
 */
export function balancedPerCurrency(lines: readonly { amount: number; currency: string }[]): boolean {
  if (lines.length === 0) return false;
  const totals = new Map<string, Money>();
  for (const line of lines) {
    const next = money(line.amount, line.currency);
    const current = totals.get(line.currency);
    totals.set(line.currency, current === undefined ? next : add(current, next));
  }
  return [...totals.values()].every((total) => total.amount === 0);
}

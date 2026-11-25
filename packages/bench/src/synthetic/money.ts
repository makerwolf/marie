/**
 * Arithmetic of the synthetic receipts. All amounts are integer minor units.
 *
 * Rounding rule (the only place where rounding happens): a tax amount is
 * rounded to the nearest minor unit, halves away from zero, once per tax
 * rate on the sum of that rate's lines, never per line.
 *  - net-priced documents: tax(rate) = round(base * rate / 10000),
 *    gross = net + tax.
 *  - gross-priced documents (till receipts): tax(rate) = round(G * rate / (10000 + rate)),
 *    base = G - tax, where G is the sum of the gross line amounts of that rate.
 * Negative amounts (credit notes) are the mirror image of positive ones.
 */
import type { TaxLine } from '../schema.js';

/** round(value * numerator / denominator), halves away from zero. Integers only. */
export function mulDivRound(value: number, numerator: number, denominator: number): number {
  const sign = value < 0 ? -1 : 1;
  const scaled = Math.abs(value) * numerator;
  return sign * Math.floor((scaled * 2 + denominator) / (denominator * 2));
}

export interface Totals {
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  /** Highest rate first. */
  readonly taxBreakdown: TaxLine[];
}

function byRateDescending(a: TaxLine, b: TaxLine): number {
  return b.rateBp - a.rateBp;
}

/** Totals for lines priced net: `amounts` are line nets. */
export function totalsFromNet(lines: readonly { amount: number; rateBp: number }[]): Totals {
  const bases = new Map<number, number>();
  for (const line of lines) bases.set(line.rateBp, (bases.get(line.rateBp) ?? 0) + line.amount);
  const taxBreakdown = [...bases].map(([rateBp, base]): TaxLine => ({ rateBp, base, tax: mulDivRound(base, rateBp, 10_000) })).sort(byRateDescending);
  const net = taxBreakdown.reduce((sum, t) => sum + t.base, 0);
  const tax = taxBreakdown.reduce((sum, t) => sum + t.tax, 0);
  return { net, tax, gross: net + tax, taxBreakdown };
}

/** Totals for lines priced gross: `amounts` are line gross amounts. */
export function totalsFromGross(lines: readonly { amount: number; rateBp: number }[]): Totals {
  const sums = new Map<number, number>();
  for (const line of lines) sums.set(line.rateBp, (sums.get(line.rateBp) ?? 0) + line.amount);
  const taxBreakdown = [...sums]
    .map(([rateBp, gross]): TaxLine => {
      const tax = mulDivRound(gross, rateBp, 10_000 + rateBp);
      return { rateBp, base: gross - tax, tax };
    })
    .sort(byRateDescending);
  const net = taxBreakdown.reduce((sum, t) => sum + t.base, 0);
  const tax = taxBreakdown.reduce((sum, t) => sum + t.tax, 0);
  return { net, tax, gross: net + tax, taxBreakdown };
}

/** Problems in a truth's arithmetic; empty when it is consistent. */
export function arithmeticProblems(receipt: {
  net: number | null;
  tax: number | null;
  gross: number;
  taxBreakdown: readonly TaxLine[];
  lines: readonly { amount: number; rateBp: number; basis: 'net' | 'gross' }[] | null;
}): string[] {
  const problems: string[] = [];
  const baseSum = receipt.taxBreakdown.reduce((s, t) => s + t.base, 0);
  const taxSum = receipt.taxBreakdown.reduce((s, t) => s + t.tax, 0);
  if (receipt.net !== null && receipt.net !== baseSum) problems.push(`net ${receipt.net} != sum of bases ${baseSum}`);
  if (receipt.tax !== null && receipt.tax !== taxSum) problems.push(`tax ${receipt.tax} != sum of taxes ${taxSum}`);
  if (receipt.gross !== baseSum + taxSum) problems.push(`gross ${receipt.gross} != bases + taxes ${baseSum + taxSum}`);
  for (const line of receipt.taxBreakdown) {
    const grossBased = receipt.lines?.some((l) => l.basis === 'gross') ?? false;
    const expected = grossBased ? mulDivRound(line.base + line.tax, line.rateBp, 10_000 + line.rateBp) : mulDivRound(line.base, line.rateBp, 10_000);
    if (line.tax !== expected) problems.push(`tax at ${line.rateBp} bp is ${line.tax}, expected ${expected}`);
  }
  if (receipt.lines !== null) {
    for (const line of receipt.taxBreakdown) {
      const sum = receipt.lines.filter((l) => l.rateBp === line.rateBp).reduce((s, l) => s + l.amount, 0);
      const target = receipt.lines.some((l) => l.basis === 'gross') ? line.base + line.tax : line.base;
      if (sum !== target) problems.push(`lines at ${line.rateBp} bp sum to ${sum}, expected ${target}`);
    }
  }
  return problems;
}

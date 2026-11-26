/**
 * The one place where the amounts of a document are computed, in integer minor units, rounding half away from zero.
 * The document's totals, the EN 16931 XML and the postings of its payments all start from these numbers.
 *
 *  1. Quantities are thousandths; prices are minor units per unit.
 *  2. A gross price is converted to a net unit price first: `round(gross * 10000 / (10000 + rate))`.
 *     (So with gross prices the document total can differ by a few cents from `quantity x entered price`; the net
 *     unit price is what the e-invoice carries.)
 *  3. `base = round(quantity x unit price net / 1000)`; a discount is `round(base x basis points / 10000)` or an
 *     absolute amount (converted to net in the same way as a gross price); `net = base - discount`.
 *  4. Tax is computed per tax code and rate on the SUM of the line nets (as EN 16931 requires, BR-CO-17), not per line:
 *     `tax = round(sum of nets x rate / 10000)`.
 *  5. To book and to pay line by line, that tax is spread over the lines of the group in proportion to their net
 *     (largest remainder, ties to the earlier line), so every line has `net + tax = gross`, the lines of a group add up to
 *     the group's tax, and the lines add up to the document.
 */
import { apportion, divideRounded } from '@marie/core';

export type PriceMode = 'net' | 'gross';

export interface LineInput {
  /** Thousandths: 1.5 hours is 1500. */
  readonly quantityMilli: number;
  /** Minor units per unit, net or gross according to the price mode. */
  readonly unitPrice: number;
  readonly discountBp?: number | null | undefined;
  /** Absolute discount in minor units, in the price mode of the document. */
  readonly discountAmount?: number | null | undefined;
  /** The tax code of the line; lines with the same code and rate form one group. */
  readonly taxCodeKey: string;
  readonly rateBp: number;
}

export interface LineAmounts {
  /** Net price per unit, minor units (the price the e-invoice states). */
  readonly unitPriceNet: number;
  /** The discount as a net amount, positive. */
  readonly discountNet: number;
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

export interface RateTotal {
  readonly taxCodeKey: string;
  readonly rateBp: number;
  readonly net: number;
  readonly tax: number;
}

export interface DocumentAmounts {
  readonly lines: readonly LineAmounts[];
  readonly byRate: readonly RateTotal[];
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

const big = BigInt;
const round = (numerator: bigint, denominator: bigint): number => Number(divideRounded(numerator, denominator));

function assertInt(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${what} must be a safe integer, got ${value}.`);
}

export function netUnitPrice(unitPrice: number, mode: PriceMode, rateBp: number): number {
  return mode === 'net' ? unitPrice : round(big(unitPrice) * 10_000n, big(10_000 + rateBp));
}

/** Net, discount and amounts of one line before tax. Throws `RangeError` when the discount exceeds the line. */
export function lineBase(line: LineInput, mode: PriceMode): { unitPriceNet: number; discountNet: number; net: number } {
  assertInt(line.quantityMilli, 'quantityMilli');
  assertInt(line.unitPrice, 'unitPrice');
  if ((line.discountBp ?? null) !== null && (line.discountAmount ?? null) !== null) {
    throw new RangeError('A line has a discount in percent or an amount, not both.');
  }
  const unitPriceNet = netUnitPrice(line.unitPrice, mode, line.rateBp);
  const base = round(big(line.quantityMilli) * big(unitPriceNet), 1000n);
  let discountNet = 0;
  if (line.discountBp !== null && line.discountBp !== undefined) {
    assertInt(line.discountBp, 'discountBp');
    discountNet = round(big(base) * big(line.discountBp), 10_000n);
  } else if (line.discountAmount !== null && line.discountAmount !== undefined) {
    assertInt(line.discountAmount, 'discountAmount');
    discountNet = netUnitPrice(line.discountAmount, mode, line.rateBp);
  }
  if (discountNet < 0 || discountNet > base) throw new RangeError('The discount must be between zero and the line amount.');
  return { unitPriceNet, discountNet, net: base - discountNet };
}

export function computeDocumentAmounts(lines: readonly LineInput[], mode: PriceMode): DocumentAmounts {
  const bases = lines.map((line) => lineBase(line, mode));
  const groups = new Map<string, { taxCodeKey: string; rateBp: number; net: number; members: number[] }>();
  lines.forEach((line, index) => {
    assertInt(line.rateBp, 'rateBp');
    const key = `${line.taxCodeKey}|${line.rateBp}`;
    const group = groups.get(key) ?? { taxCodeKey: line.taxCodeKey, rateBp: line.rateBp, net: 0, members: [] };
    group.net += (bases[index] as { net: number }).net;
    group.members.push(index);
    groups.set(key, group);
  });

  const tax = new Array<number>(lines.length).fill(0);
  const byRate: RateTotal[] = [];
  for (const group of groups.values()) {
    const groupTax = round(big(group.net) * big(group.rateBp), 10_000n);
    byRate.push({ taxCodeKey: group.taxCodeKey, rateBp: group.rateBp, net: group.net, tax: groupTax });
    const parts = apportion(
      Math.abs(groupTax),
      group.members.map((index) => (bases[index] as { net: number }).net),
    );
    group.members.forEach((index, position) => {
      tax[index] = Math.sign(groupTax) * (parts[position] as number);
    });
  }

  const amounts = lines.map((_line, index): LineAmounts => {
    const base = bases[index] as { unitPriceNet: number; discountNet: number; net: number };
    return { ...base, tax: tax[index] as number, gross: base.net + (tax[index] as number) };
  });
  const net = amounts.reduce((sum, line) => sum + line.net, 0);
  const taxTotal = amounts.reduce((sum, line) => sum + line.tax, 0);
  return { lines: amounts, byRate, net, tax: taxTotal, gross: net + taxTotal };
}

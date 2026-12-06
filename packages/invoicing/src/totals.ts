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
 *  4. A discount on the whole document (ADR-0037) comes next. The line nets are grouped by tax code and rate; a percentage gives
 *     each group `round(group net x basis points / 10000)`; an amount is spread over the groups in proportion to their net
 *     (net prices) or to their gross before the discount (gross prices; each part is then turned into net with the group's
 *     rate, as a gross price is in step 2), largest remainder, ties to the earlier group. The discount may not exceed the net of
 *     the lines. Within a group, the group's discount is spread over its lines in proportion to their net (largest remainder):
 *     the share of a line is `documentDiscountNet`, and the line's `net` is from here on the net AFTER it.
 *  5. Tax is computed per tax code and rate on the SUM of the line nets after the discount (as EN 16931 requires, BR-CO-17),
 *     not per line: `tax = round(sum of nets x rate / 10000)`.
 *  6. To book and to pay line by line, that tax is spread over the lines of the group in proportion to their net after the
 *     discount (largest remainder, ties to the earlier line), so every line has `net + tax = gross`, the lines of a group add
 *     up to the group's tax, and the lines add up to the document.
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

/** A discount on the whole document: a percentage in basis points (1 to 10 000) or an amount in minor units in the price mode of the document. */
export type DocumentDiscountInput = { readonly percentBp: number } | { readonly amount: number };

export interface LineAmounts {
  /** Net price per unit, minor units (the price the e-invoice states). */
  readonly unitPriceNet: number;
  /** The discount of the line itself as a net amount, positive. */
  readonly discountNet: number;
  /** The share of the line in the discount on the whole document, net, positive; 0 without one. */
  readonly documentDiscountNet: number;
  /** After the line's own discount and its share of the discount on the whole document. */
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
}

export interface RateTotal {
  readonly taxCodeKey: string;
  readonly rateBp: number;
  /** After the discount on the whole document. */
  readonly net: number;
  readonly tax: number;
  /** The part of the discount on the whole document that falls on this group (net); absent or 0 without one. */
  readonly discountNet?: number | undefined;
}

export interface DocumentAmounts {
  readonly lines: readonly LineAmounts[];
  readonly byRate: readonly RateTotal[];
  /** After the discount on the whole document. */
  readonly net: number;
  readonly tax: number;
  readonly gross: number;
  /** The discount on the whole document, net, positive; 0 without one. */
  readonly discountNet: number;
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

/** The discount a stored document carries, as the input that recreates it; `null`: none. */
export function discountOf(document: { readonly discountBp: number | null; readonly discountAmount: number | null }): DocumentDiscountInput | null {
  if (document.discountBp !== null) return { percentBp: document.discountBp };
  if (document.discountAmount !== null) return { amount: document.discountAmount };
  return null;
}

/** The discount of each group, net, in the order of the groups. */
function groupDiscounts(groups: readonly { net: number; rateBp: number }[], mode: PriceMode, discount: DocumentDiscountInput): number[] {
  if ('percentBp' in discount) {
    assertInt(discount.percentBp, 'percentBp');
    if (discount.percentBp < 1 || discount.percentBp > 10_000) throw new RangeError('The discount percentage must be between 0.01 and 100.');
    return groups.map((group) => round(big(group.net) * big(discount.percentBp), 10_000n));
  }
  assertInt(discount.amount, 'discount amount');
  if (discount.amount < 1) throw new RangeError('The discount amount must be above zero.');
  const weights =
    mode === 'net' ? groups.map((group) => group.net) : groups.map((group) => group.net + round(big(group.net) * big(group.rateBp), 10_000n));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (discount.amount > total) throw new RangeError('The discount may not be more than the amount of the lines.');
  const parts = apportion(discount.amount, weights);
  return mode === 'net' ? parts : parts.map((part, index) => netUnitPrice(part, 'gross', (groups[index] as { rateBp: number }).rateBp));
}


export interface DiscountedItem {
  /** After the line's own discount, before the discount on the whole document. */
  readonly net: number;
  readonly taxCodeKey: string;
  readonly rateBp: number;
}

export interface DiscountedAmounts {
  /** The share of each item in the discount, in the order of the items. */
  readonly shares: readonly number[];
  /** The tax of each item, on its net after its share. */
  readonly tax: readonly number[];
  readonly byRate: readonly RateTotal[];
  readonly discountNet: number;
}

/**
 * Steps 4 to 6: the discount on the whole document spread over the groups and the lines, and the tax per group spread over the lines. Used by the document
 * computation and by the import of a document whose lines are given (`net` of each item as the other system has it).
 */
export function spreadDiscountAndTax(items: readonly DiscountedItem[], mode: PriceMode, discount?: DocumentDiscountInput | null): DiscountedAmounts {
  const groups = new Map<string, { taxCodeKey: string; rateBp: number; net: number; members: number[] }>();
  items.forEach((item, index) => {
    assertInt(item.rateBp, 'rateBp');
    const key = `${item.taxCodeKey}|${item.rateBp}`;
    const group = groups.get(key) ?? { taxCodeKey: item.taxCodeKey, rateBp: item.rateBp, net: 0, members: [] };
    group.net += item.net;
    group.members.push(index);
    groups.set(key, group);
  });
  const ordered = [...groups.values()];
  const discounts = discount === undefined || discount === null ? ordered.map(() => 0) : groupDiscounts(ordered, mode, discount);

  const tax = new Array<number>(items.length).fill(0);
  const share = new Array<number>(items.length).fill(0);
  const byRate: RateTotal[] = [];
  ordered.forEach((group, groupIndex) => {
    const groupDiscount = discounts[groupIndex] as number;
    if (groupDiscount < 0 || groupDiscount > group.net) throw new RangeError('The discount may not be more than the amount of the lines.');
    const shares = apportion(groupDiscount, group.members.map((index) => (items[index] as DiscountedItem).net));
    group.members.forEach((index, position) => {
      share[index] = shares[position] as number;
    });
    const netAfter = group.net - groupDiscount;
    const groupTax = round(big(netAfter) * big(group.rateBp), 10_000n);
    byRate.push({ taxCodeKey: group.taxCodeKey, rateBp: group.rateBp, net: netAfter, tax: groupTax, ...(groupDiscount !== 0 && { discountNet: groupDiscount }) });
    const parts = apportion(
      Math.abs(groupTax),
      group.members.map((index) => (items[index] as DiscountedItem).net - (share[index] as number)),
    );
    group.members.forEach((index, position) => {
      tax[index] = Math.sign(groupTax) * (parts[position] as number);
    });
  });
  return { shares: share, tax, byRate, discountNet: discounts.reduce((sum, part) => sum + part, 0) };
}

/** `discount` is the discount on the whole document (ADR-0037); `RangeError` when it is more than the lines are worth. */
export function computeDocumentAmounts(lines: readonly LineInput[], mode: PriceMode, discount?: DocumentDiscountInput | null): DocumentAmounts {
  const bases = lines.map((line) => lineBase(line, mode));
  const spread = spreadDiscountAndTax(
    lines.map((line, index) => ({ net: (bases[index] as { net: number }).net, taxCodeKey: line.taxCodeKey, rateBp: line.rateBp })),
    mode,
    discount,
  );
  const amounts = lines.map((_line, index): LineAmounts => {
    const base = bases[index] as { unitPriceNet: number; discountNet: number; net: number };
    const net = base.net - (spread.shares[index] as number);
    return { ...base, documentDiscountNet: spread.shares[index] as number, net, tax: spread.tax[index] as number, gross: net + (spread.tax[index] as number) };
  });
  const net = amounts.reduce((sum, line) => sum + line.net, 0);
  const taxTotal = amounts.reduce((sum, line) => sum + line.tax, 0);
  return { lines: amounts, byRate: spread.byRate, net, tax: taxTotal, gross: net + taxTotal, discountNet: spread.discountNet };
}

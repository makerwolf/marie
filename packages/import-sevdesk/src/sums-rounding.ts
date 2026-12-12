/**
 * The rounding cent of the old system. sevdesk rounds a half cent differently in the header of a document and in its positions
 * (header net 832, tax 167, gross 999; position net 833, tax 166, gross 999). `reconcileSums` takes the header as the truth and moves
 * such cents onto the positions, so that the positions add up to the header again. Anything bigger than a rounding cent is a mismatch.
 * Pure; integer minor units; BigInt for the rate check.
 */
import { sumAmounts, type Amounts } from './allocate.js';

export interface RatedAmounts {
  readonly amounts: Amounts;
  readonly rateBp: number;
}

/** The most distinct tax rates on one document that are tried together (the choice is a product over the rates). */
const MAX_RATES = 12;

/** Whether the tax `tax` on the gross `gross` at `rateBp` is within half a cent of the exact tax (a tie counts). */
function withinHalfCent(tax: number, gross: number, rateBp: number): boolean {
  const base = 10_000n + BigInt(rateBp);
  const deviation = 2n * (BigInt(tax) * base - BigInt(gross) * BigInt(rateBp));
  return (deviation < 0n ? -deviation : deviation) <= base;
}

/**
 * The amounts of the positions that add up to `header` (net, tax, gross), or `null`. Equal sums: the positions as they are. Otherwise the
 * gross must match and each rate's tax may move by whole cents (at most one per position) to a value within half a cent of the exact tax of
 * that rate's gross; the cents go to the positions with the largest gross (ties: the earlier one), net moves against tax, gross stays.
 * Several ways: the fewest rates changed, then the earliest rates.
 */
export function reconcileSums(positions: readonly RatedAmounts[], header: Amounts): { readonly amounts: Amounts[]; readonly adjusted: boolean } | null {
  const unchanged = positions.map((position) => position.amounts);
  const totals = sumAmounts(unchanged);
  if (totals.net === header.net && totals.tax === header.tax && totals.gross === header.gross) return { amounts: [...unchanged], adjusted: false };
  if (header.gross !== totals.gross || header.net + header.tax !== header.gross) return null;

  const rates: number[] = [];
  const members = new Map<number, number[]>();
  positions.forEach((position, index) => {
    const list = members.get(position.rateBp) ?? [];
    if (list.length === 0) rates.push(position.rateBp);
    list.push(index);
    members.set(position.rateBp, list);
  });
  if (rates.length > MAX_RATES) return null;

  const groups = rates.map((rateBp) => {
    const indexes = members.get(rateBp) as number[];
    const gross = indexes.reduce((sum, index) => sum + (unchanged[index] as Amounts).gross, 0);
    const tax = indexes.reduce((sum, index) => sum + (unchanged[index] as Amounts).tax, 0);
    const allowed: number[] = [];
    for (let t = tax - indexes.length; t <= tax + indexes.length; t += 1) if (withinHalfCent(t, gross, rateBp)) allowed.push(t);
    return { rateBp, indexes, tax, allowed };
  });

  let best: { changed: number[]; taxes: number[] } | null = null;
  const better = (changed: number[]): boolean => {
    if (best === null) return true;
    if (changed.length !== best.changed.length) return changed.length < best.changed.length;
    for (let i = 0; i < changed.length; i += 1) if (changed[i] !== best.changed[i]) return (changed[i] as number) < (best.changed[i] as number);
    return false;
  };
  const chosen: number[] = [];
  const search = (at: number, sum: number): void => {
    if (at === groups.length) {
      if (sum !== header.tax) return;
      const changed = groups.flatMap((group, index) => (chosen[index] !== group.tax ? [index] : []));
      if (better(changed)) best = { changed, taxes: [...chosen] };
      return;
    }
    const group = groups[at] as (typeof groups)[number];
    for (const t of group.allowed) {
      chosen[at] = t;
      search(at + 1, sum + t);
    }
  };
  search(0, 0);
  if (best === null) return null;

  const amounts = [...unchanged];
  const found = best as { changed: number[]; taxes: number[] };
  for (const index of found.changed) {
    const group = groups[index] as (typeof groups)[number];
    const delta = (found.taxes[index] as number) - group.tax;
    const order = [...group.indexes].sort((a, b) => Math.abs((unchanged[b] as Amounts).gross) - Math.abs((unchanged[a] as Amounts).gross) || a - b);
    for (const at of order.slice(0, Math.abs(delta))) {
      const own = unchanged[at] as Amounts;
      amounts[at] = { net: own.net - Math.sign(delta), tax: own.tax + Math.sign(delta), gross: own.gross };
    }
  }
  return { amounts, adjusted: true };
}

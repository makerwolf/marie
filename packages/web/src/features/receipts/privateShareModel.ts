/**
 * The effect of a private share on one receipt line, for display only (ADR-0051 section 3): the server splits the line when the
 * receipt is booked. The rounding is the server's: the business net and the business tax are each the line's amount times the
 * business share, rounded half away from zero to the minor unit; the private part is what is left of the gross.
 */
export interface ShareSplit {
  readonly businessNet: number;
  readonly businessTax: number;
  /** Gross, without input tax: what the person took from the business. */
  readonly privateGross: number;
}

/** `amount` times `basisPoints` / 10000, rounded half away from zero (the rule of `applyBasisPoints` of the core). */
export function applyBasisPoints(amount: number, basisPoints: number): number {
  const negative = amount < 0 !== basisPoints < 0;
  const magnitude = BigInt(Math.abs(amount)) * BigInt(Math.abs(basisPoints));
  const rounded = (magnitude * 2n + 10_000n) / 20_000n;
  return Number(negative ? -rounded : rounded);
}

export function splitShare(net: number, tax: number, privateShareBp: number): ShareSplit {
  const keep = 10_000 - privateShareBp;
  const businessNet = applyBasisPoints(net, keep);
  const businessTax = applyBasisPoints(tax, keep);
  return { businessNet, businessTax, privateGross: net + tax - businessNet - businessTax };
}

/** The default private share a category brings (ADR-0051, slice 3): what the account list says about it. */
export interface CategoryDefault {
  readonly bp: number;
  readonly note: string;
}

export function categoryDefaultOf(account: { readonly defaultPrivateShareBp?: number | null | undefined; readonly defaultPrivateShareNote?: string | null | undefined } | undefined): CategoryDefault | null {
  const bp = account?.defaultPrivateShareBp ?? null;
  return bp === null ? null : { bp, note: account?.defaultPrivateShareNote ?? '' };
}

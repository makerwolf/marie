/**
 * Splitting a payment over the positions of a document, in integer minor units (shared by the sevdesk import and the invoicing commands).
 *
 * sevdesk (cash basis) reported a document by its payments: a payment of a share of the total booked that share
 * of every position. The share is taken from what is still open of each position, in proportion to it:
 *
 *  - the gross of the payment is spread over the positions in proportion to their open gross, with the remainder
 *    handed out by the largest fractional part, ties to the earlier position (deterministic);
 *  - inside a position the tax is the open tax in the same proportion, rounded half away from zero, and the net is
 *    what remains of the gross, so a part always satisfies net + tax = gross;
 *  - a payment that covers the whole open amount takes exactly what is open, so the parts of all payments of a
 *    document add up to the document, position by position, to the cent.
 *
 * A part is never larger than what is open of its position. With positions of mixed signs a share is not defined:
 * only a payment of the whole open amount can be split, any other is refused (`null`).
 */

export interface Amounts {
  readonly net: number;
  readonly tax: number;
  /** `net + tax`. */
  readonly gross: number;
}

const big = BigInt;

/** `numerator / denominator` rounded half away from zero. `denominator` must not be zero. */
export function divideRounded(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const quotient = (2n * n + d) / (2n * d);
  return negative ? -quotient : quotient;
}

export function sumAmounts(parts: readonly Amounts[]): Amounts {
  return parts.reduce((total, part) => ({ net: total.net + part.net, tax: total.tax + part.tax, gross: total.gross + part.gross }), { net: 0, tax: 0, gross: 0 });
}

export function subtractAmounts(open: readonly Amounts[], parts: readonly Amounts[]): Amounts[] {
  return open.map((position, index) => {
    const part = parts[index] as Amounts;
    return { net: position.net - part.net, tax: position.tax - part.tax, gross: position.gross - part.gross };
  });
}

/**
 * The part of each open position that a payment of `payment` (gross, signed like the open total) covers, or `null`
 * if the payment cannot be split: nothing is open, it is larger than what is open, it has the wrong sign, or the open
 * positions have mixed signs and the payment is not the whole open amount.
 */
export function takePayment(open: readonly Amounts[], payment: number): Amounts[] | null {
  const total = sumAmounts(open).gross;
  if (total === 0 || payment === 0 || Math.sign(payment) !== Math.sign(total) || Math.abs(payment) > Math.abs(total)) return null;
  if (payment === total) return open.map((position) => ({ ...position }));

  const sign = Math.sign(total);
  if (open.some((position) => Math.sign(position.gross) === -sign)) return null;

  const openGross = open.map((position) => big(Math.abs(position.gross)));
  const totalMagnitude = big(Math.abs(total));
  const paid = big(Math.abs(payment));
  const shares = openGross.map((gross) => (gross * paid) / totalMagnitude);
  const fractions = openGross.map((gross) => (gross * paid) % totalMagnitude);
  let remainder = Number(paid - shares.reduce((a, b) => a + b, 0n));
  const order = fractions
    .map((fraction, index) => ({ fraction, index }))
    .sort((a, b) => (a.fraction === b.fraction ? a.index - b.index : a.fraction > b.fraction ? -1 : 1));
  for (const { index } of order) {
    if (remainder === 0) break;
    shares[index] = (shares[index] as bigint) + 1n;
    remainder -= 1;
  }

  return open.map((position, index) => {
    const share = shares[index] as bigint;
    const gross = Number(share) * sign;
    if (gross === position.gross) return { ...position };
    if (gross === 0) return { net: 0, tax: 0, gross: 0 };
    const tax = Number(divideRounded(big(position.tax) * big(gross), big(position.gross)));
    return { net: gross - tax, tax, gross };
  });
}

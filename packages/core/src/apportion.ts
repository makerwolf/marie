/**
 * Splits a whole number of minor units over weights, exactly: the parts add up to the total. Largest remainder method;
 * ties go to the earlier position, so the result is deterministic. Weights must not be negative.
 *
 * `apportion(100, [1, 1, 1])` is `[34, 33, 33]`; with all weights zero every part is zero (and the total must be zero).
 */
export function apportion(total: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError(`The total must be a non-negative safe integer, got ${total}.`);
  if (weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) throw new RangeError('Weights must be non-negative safe integers.');
  const sum = weights.reduce((a, b) => a + BigInt(b), 0n);
  if (sum === 0n) {
    if (total !== 0) throw new RangeError('Cannot split a non-zero total over zero weights.');
    return weights.map(() => 0);
  }
  const whole = BigInt(total);
  const shares = weights.map((weight) => (BigInt(weight) * whole) / sum);
  const fractions = weights.map((weight) => (BigInt(weight) * whole) % sum);
  let remainder = Number(whole - shares.reduce((a, b) => a + b, 0n));
  const order = fractions
    .map((fraction, index) => ({ fraction, index }))
    .sort((a, b) => (a.fraction === b.fraction ? a.index - b.index : a.fraction > b.fraction ? -1 : 1));
  for (const { index } of order) {
    if (remainder === 0) break;
    shares[index] = (shares[index] as bigint) + 1n;
    remainder -= 1;
  }
  return shares.map(Number);
}

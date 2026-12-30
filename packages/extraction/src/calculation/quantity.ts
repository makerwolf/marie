/** The arithmetic of a calculation: exact fractions, rounded once at the end (a quantity to three decimals, a price to the cent). */
import type { LineUnit, ToldUnit } from './answer.js';

export interface Fraction {
  readonly n: bigint;
  readonly d: bigint;
}

export function fraction(value: number): Fraction {
  // Six decimals are more than anybody says; a longer number of the model is noise.
  const [whole = '0', part = ''] = value.toFixed(6).split('.');
  return { n: BigInt(whole + part), d: 10n ** BigInt(part.length) };
}

export const times = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.n, d: a.d * b.d });
export const over = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d, d: a.d * b.n });
export const plus = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
export const minus = (a: Fraction, b: Fraction): Fraction => plus(a, { n: -b.n, d: b.d });

/** Half away from zero, `scale` steps per one. */
export function rounded(value: Fraction, scale = 1n): number {
  const n = value.n * scale;
  const negative = n < 0n;
  const size = negative ? -n : n;
  const result = (size * 2n + value.d) / (value.d * 2n);
  return Number(negative ? -result : result);
}

/** Units that convert into each other without a doubt, by their size. A day has no fixed hours and a month no fixed days, so those need a factor of their own. */
const SIZES: readonly Readonly<Partial<Record<ToldUnit, readonly [number, number]>>>[] = [
  { minute: [1, 60], hour: [1, 1], clock: [1, 1] },
  { day: [1, 1], week: [7, 1] },
  { month: [1, 1], year: [12, 1] },
  { mm: [1, 1000], cm: [1, 100], m: [1, 1], km: [1000, 1] },
  { g: [1, 1000], kg: [1, 1], t: [1000, 1] },
  { ml: [1, 1000], l: [1, 1] },
];

const sizesOf = (unit: ToldUnit) => SIZES.find((sizes) => sizes[unit] !== undefined);

/** The unit a number is brought to when the model does not say: that of the line, and metres for running metres, areas and volumes. */
function targetOf(unit: ToldUnit, line: LineUnit | null): ToldUnit {
  const sizes = sizesOf(unit);
  if (sizes === undefined || line === null) return unit;
  const wanted: ToldUnit | undefined = line === 'lfm' || line === 'm2' || line === 'm3' ? 'm' : (line as ToldUnit);
  return sizes[wanted] === undefined ? unit : wanted;
}

/** The number as a factor in the unit of the line, or undefined when it cannot be converted as asked. */
export function converted(value: number, unit: ToldUnit, convertTo: ToldUnit | null, line: LineUnit | null): Fraction | undefined {
  const base = fraction(value);
  const hundred = { n: 100n, d: 1n };
  if (unit === 'percent') return over(base, hundred);
  if (unit === 'percent_more') return over(plus(hundred, base), hundred);
  if (unit === 'percent_less') return value >= 100 ? undefined : over(minus(hundred, base), hundred);
  const target = convertTo ?? targetOf(unit, line);
  if (target === unit) return base;
  const sizes = sizesOf(unit);
  const from = sizes?.[unit];
  const to = sizes?.[target];
  if (from === undefined || to === undefined) return undefined;
  return over(times(base, { n: BigInt(from[0]), d: BigInt(from[1]) }), { n: BigInt(to[0]), d: BigInt(to[1]) });
}

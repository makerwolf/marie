/**
 * The arithmetic of a calculation: exact fractions, rounded once at the end (a quantity to three decimals, a price to the cent).
 * Units cancel as on paper: 2 per month × half a year × 90 minutes is 18 hours. The model says what a number was told in and converts nothing; what does not come out
 * in the unit of the line stays open instead of being multiplied anyway.
 */
import type { LineUnit, RateUnit, ToldUnit } from './answer.js';

export interface Fraction {
  readonly n: bigint;
  readonly d: bigint;
}

export function fraction(value: number): Fraction {
  // Six decimals are more than anybody says; a longer number of the model is noise.
  const [whole = '0', part = ''] = value.toFixed(6).split('.');
  return { n: BigInt(whole + part), d: 10n ** BigInt(part.length) };
}

const ONE: Fraction = { n: 1n, d: 1n };
const HUNDRED: Fraction = { n: 100n, d: 1n };
/** Cut down by the common divisor, the sign on top: without this the numbers grow with every step of a long sum of percentages. */
function reduced(n: bigint, d: bigint): Fraction {
  let [a, b] = [n < 0n ? -n : n, d < 0n ? -d : d];
  while (b !== 0n) [a, b] = [b, a % b];
  const by = (d < 0n ? -1n : 1n) * (a === 0n ? 1n : a);
  return { n: n / by, d: d / by };
}
export const times = (a: Fraction, b: Fraction): Fraction => reduced(a.n * b.n, a.d * b.d);
/** `b` must not be zero. */
export const over = (a: Fraction, b: Fraction): Fraction => reduced(a.n * b.d, a.d * b.n);
export const plus = (a: Fraction, b: Fraction): Fraction => reduced(a.n * b.d + b.n * a.d, a.d * b.d);
export const minus = (a: Fraction, b: Fraction): Fraction => plus(a, { n: -b.n, d: b.d });
/** The value and so many percent of it. */
export const withPercent = (value: Fraction, percent: number): Fraction => times(value, over(plus(HUNDRED, fraction(percent)), HUNDRED));

/** Half away from zero, `scale` steps per one. */
export function rounded(value: Fraction, scale = 1n): number {
  const n = value.n * scale;
  const negative = n < 0n;
  const size = negative ? -n : n;
  const result = (size * 2n + value.d) / (value.d * 2n);
  return Number(negative ? -result : result);
}

/** A day has no fixed hours and a month no fixed days, so days and months are dimensions of their own. */
type Dimension = 'hours' | 'days' | 'months' | 'length' | 'mass';
interface Size {
  readonly of: Dimension;
  readonly power: number;
  readonly n: bigint;
  readonly d: bigint;
}
const size = (of: Dimension, n = 1, d = 1, power = 1): Size => ({ of, power, n: BigInt(n), d: BigInt(d) });
const SIZES: Readonly<Partial<Record<ToldUnit | LineUnit, Size>>> = {
  minute: size('hours', 1, 60), hour: size('hours'), clock: size('hours'),
  day: size('days'), week: size('days', 7),
  month: size('months'), year: size('months', 12),
  mm: size('length', 1, 1000), cm: size('length', 1, 100), m: size('length'), lfm: size('length'), km: size('length', 1000),
  m2: size('length', 1, 1, 2), m3: size('length', 1, 1, 3), l: size('length', 1, 1000, 3), litre: size('length', 1, 1000, 3), ml: size('length', 1, 1_000_000, 3),
  g: size('mass', 1, 1000), kg: size('mass'), t: size('mass', 1000),
};
/** 52 weeks a year. */
const DAYS_PER_MONTH: Fraction = { n: 7n * 52n, d: 12n };
/** What can be counted one by one where the text says "je": "zwei Tage je sechs Stunden", "30 Quadratmeter, je zehn Minuten". Not a month or a year: a rate was forgotten then. */
const COUNTABLE: ReadonlySet<ToldUnit> = new Set(['day', 'week', 'm', 'm2', 'm3', 'kg', 't', 'litre']);
/** Lines whose thing has its sides in the price. */
const PRICED_AS_A_WHOLE: ReadonlySet<LineUnit> = new Set(['piece', 'set', 'm', 'lfm', 'km']);

export interface Term {
  readonly op: 'times' | 'divide';
  readonly value: number;
  readonly unit: ToldUnit;
  readonly per: RateUnit | null;
}

export interface Product {
  readonly value: Fraction;
  /** Places of the terms that were left out: a size where things are counted, the sides of a thing priced as a whole. */
  readonly leftOut: readonly number[];
  /** Weeks were counted as 52 a year. */
  readonly weeksOfYear: boolean;
}

/** The unit the terms come out in, null where that is a plain number or no unit of a line: 0.2 litres per metre × 14 metres are litres. */
export function unitOf(terms: readonly Term[]): LineUnit | null {
  const powers = new Map<Dimension, number>();
  const count = (unit: ToldUnit | RateUnit | null, sign: number): void => {
    const known = unit === null ? undefined : SIZES[unit];
    if (known !== undefined) powers.set(known.of, (powers.get(known.of) ?? 0) + sign * known.power);
  };
  for (const { op, unit, per } of terms) {
    count(unit, op === 'times' ? 1 : -1);
    count(per, op === 'times' ? -1 : 1);
  }
  const [only, ...more] = [...powers].filter(([, power]) => power !== 0);
  if (only === undefined || more.length > 0) return null;
  const [dimension, power] = only;
  if (dimension === 'length') return power === 1 ? 'm' : power === 2 ? 'm2' : power !== 3 ? null : terms.some((term) => term.unit === 'litre' || term.unit === 'ml') ? 'l' : 'm3';
  return power !== 1 ? null : ({ hours: 'hour', days: 'day', months: 'month', mass: 'kg' } as const)[dimension];
}

/** The product of the terms in the unit of the line, or undefined when the units do not come out. */
export function productOf(terms: readonly Term[], line: LineUnit | null): Product | undefined {
  const target = line === null ? undefined : SIZES[line];
  const kept = terms.map((term, place) => ({ ...term, place }));
  type Kept = (typeof kept)[number];

  function measure(current: readonly Kept[], weeksOfYear: boolean): Product | undefined {
    const powers: Record<Dimension, number> = { hours: 0, days: 0, months: 0, length: 0, mass: 0 };
    let value = ONE;
    for (const term of current) {
      const sign = term.op === 'times' ? 1 : -1;
      let amount = fraction(term.value);
      const unit = SIZES[term.unit];
      const per = term.per === null ? undefined : SIZES[term.per];
      if (term.unit === 'percent') amount = over(amount, HUNDRED);
      if (unit !== undefined) {
        amount = times(amount, unit);
        powers[unit.of] += sign * unit.power;
      }
      if (per !== undefined) {
        amount = over(amount, per);
        powers[per.of] -= sign * per.power;
      }
      // Less than the six decimals of `fraction` is nothing, and nothing divides nothing.
      if (sign === -1 && amount.n === 0n) return undefined;
      value = sign === 1 ? times(value, amount) : over(value, amount);
    }
    if (weeksOfYear) {
      value = times(value, DAYS_PER_MONTH);
      powers.months -= 1;
      powers.days += 1;
    }
    const left = target === undefined ? 0 : powers[target.of] - target.power;
    const foreign = (Object.keys(powers) as Dimension[]).filter((dimension) => dimension !== target?.of && powers[dimension] !== 0);
    const done = (result: Fraction): Product => ({ value: result, leftOut: terms.map((_, place) => place).filter((place) => !current.some((term) => term.place === place)), weeksOfYear });
    const without = (gone: readonly Kept[]): Product | undefined => (gone.length === 0 || gone.length === current.length ? undefined : measure(current.filter((term) => !gone.includes(term)), weeksOfYear));
    const counted = (one: Kept): Product | undefined => measure(current.map((term) => (term === one ? { ...term, unit: 'none' as const } : term)), weeksOfYear);

    if (foreign.length === 0 && left === 0) return done(target === undefined ? value : over(value, target));

    // "Dreimal die Woche, ein halbes Jahr"
    const days = current.flatMap((term) => [term.unit, term.per]).filter((unit) => unit !== null && SIZES[unit]?.of === 'days');
    const wantedDays = target?.of === 'days' ? target.power : 0;
    const wantedMonths = target?.of === 'months' ? target.power : 0;
    if (!weeksOfYear && powers.months - wantedMonths === 1 && powers.days - wantedDays === -1 && days.every((unit) => unit === 'week') && (days.length > 0 || line === 'week')) return measure(current, true);

    // "Einmal im Monat" in a line that counts months says nothing new.
    const same = current.filter((term) => term.unit === 'none' && term.value === 1 && term.per !== null && SIZES[term.per]?.of === target?.of);
    if (same.length > 0 && left < 0) return without(same);

    if (target === undefined) {
      // Things are counted: how long one of them takes is no factor ("zehn Einheiten zu 50 Minuten"), nights are.
      if (powers.hours !== 0) {
        const long = current.filter((term) => SIZES[term.unit]?.of === 'hours' && term.per === null);
        const only = long[0];
        return current.length === 1 && only !== undefined ? counted(only) : without(long);
      }
    } else if (left < 0 && foreign.length === 0 && (powers[target.of] === 0 || (powers[target.of] > 0 && target.n === target.d)) && current.some((term) => term.unit === 'none' && term.per === null)) {
      // A number said without its unit: "Raumhöhe 2,60", "für das Formular zwei".
      return done(value);
    }

    // "Zwei Tage je sechs Stunden": the days are counted.
    if (left === 0 || target === undefined) {
      const units = current.filter((term) => term.op === 'times' && term.per === null && COUNTABLE.has(term.unit) && foreign.includes(SIZES[term.unit]?.of as Dimension));
      const one = units[0];
      const allowed = target !== undefined || (one !== undefined && (current.length === 1 || SIZES[one.unit]?.of === 'days'));
      if (one !== undefined && units.length === 1 && allowed) return counted(one);
    }
    // "120 Quadratmeter, 0,3 Liter je Quadratmeter": the litres are the quantity, the area is counted.
    if (line === 'l' && left === 2 && foreign.length === 0) {
      const [area, ...more] = current.filter((term) => term.op === 'times' && term.per === null && term.unit === 'm2');
      if (area !== undefined && more.length === 0) return counted(area);
    }
    return undefined;
  }

  const faces = kept.filter((term) => term.unit === 'face');
  const plain = line !== null && PRICED_AS_A_WHOLE.has(line) && faces.length < kept.length ? kept.filter((term) => term.unit !== 'face') : kept;
  return measure(plain, false);
}

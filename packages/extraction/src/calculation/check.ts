/**
 * What MARIE does with the answer of the model (ADR-0079 section 3): it looks for every told number in the text, converts, multiplies and adds up, and takes
 * the prices from the items or from the words of the person. The model's own claims never reach the result unchecked.
 */
import type { Answer, AnswerLine, Factor, LineUnit, Way } from './answer.js';
import type { CatalogueItem } from './items.js';
import { holdsNumber, standsIn } from './numbers.js';
import { fraction, minus, over, plus, productOf, rounded, times, unitOf, withPercent, type Fraction } from './quantity.js';

export interface CalculationContext {
  readonly text: string;
  readonly rules: readonly string[];
  readonly items: readonly CatalogueItem[];
  /** On what is bought, in hundredths of a percent; 2000 is 20 %. */
  readonly surchargeBp: number;
}

/** Why a number that was called told or a rule is shown as assumed. */
export type Doubt = 'words_not_found' | 'number_not_in_words';

export interface CheckedFactor extends Factor {
  readonly doubt: Doubt | null;
  /** False where the unit of the line leaves the number out ("beide Seiten" in a line that counts metres). It is shown and not multiplied. */
  readonly counted: boolean;
}

/** What the code itself took for granted. The page shows it beside the quantity. */
export type LineAssumption = 'there_and_back' | 'way_not_said' | 'weeks_of_year' | 'past_midnight' | 'once' | 'as_flat';

/** The largest quantity an estimate takes: nine digits before the point and three after. */
const MAX_QUANTITY_MILLI = 999_999_999_999;

export type LineProblem = 'unknown_item' | 'quantity_not_convertible' | 'quantity_not_positive' | 'price_not_in_text' | 'line_price_without_quantity';

/** How a quantity comes about: all of it can be shown, and measured again for another unit. */
export interface Derivation {
  /** Null where no quantity was said. */
  readonly parts: readonly { readonly sign: 'plus' | 'minus'; readonly factors: readonly CheckedFactor[] }[] | null;
  /** Percent on the whole quantity, such as waste. */
  readonly waste: { readonly percent: number; readonly words: string; readonly origin: Factor['origin']; readonly doubt: Doubt | null } | null;
  /** How the distance is meant; null where the line is not measured by the way. */
  readonly way: Way | null;
  readonly assumptions: readonly LineAssumption[];
}

export interface Measured {
  readonly derivation: Derivation;
  readonly quantityMilli: number | null;
  readonly problem: 'quantity_not_convertible' | 'quantity_not_positive' | null;
}

export interface CheckedLine extends Derivation {
  readonly name: string;
  readonly item: CatalogueItem | null;
  readonly unit: LineUnit | null;
  readonly unitName: string | null;
  /** Null while the quantity is open. */
  readonly quantityMilli: number | null;
  /** Net, in cents; null while the price is missing. */
  readonly unitPrice: number | null;
  readonly priceFrom: 'item' | 'told' | 'bought' | null;
  /** What the person pays per unit, in cents, where the text says so. */
  readonly purchasePrice: number | null;
  /** The text gives one price for the whole line: more hours do not make it dearer. */
  readonly pricedAsAWhole: boolean;
  readonly amount: number | null;
  readonly problems: readonly LineProblem[];
}

export interface CheckedCalculation {
  readonly lines: readonly CheckedLine[];
  readonly questions: Answer['questions'];
  /** The sum of the lines that have a quantity and a price, in cents. */
  readonly sum: number;
  /** Lines that keep the calculation from becoming a draft. */
  readonly open: number;
  /** A total that stands in the text, in cents. It is shown beside the sum and changes nothing. */
  readonly toldTotal: number | null;
}

/** The percentage where "60 Prozent" was answered as 0.6. */
function asPercent(value: number, words: string): number | null {
  const hundredfold = Math.round(value * 1e6) / 1e4;
  return value < 1 && /%|pro\s?zent|percent/iu.test(words) && holdsNumber(words, hundredfold) ? hundredfold : null;
}

/** "60 Prozent" answered as 0.6 without a unit is the same share; it is shown as it was said. */
function shareAsSaid(factor: Factor): Factor {
  const percent = factor.unit === 'none' ? asPercent(factor.value, factor.words) : null;
  return percent === null ? factor : { ...factor, value: percent, unit: 'percent' };
}

/** Whether the words stand where they are said to, and the number in them. */
function doubtOf(claim: { readonly origin: 'told' | 'rule'; readonly words: string; readonly value: number }, context: CalculationContext): Doubt | null {
  const found = claim.origin === 'told' ? standsIn(context.text, claim.words) : context.rules.some((rule) => standsIn(rule, claim.words));
  if (!found) return 'words_not_found';
  // A rule can bring a line without naming a number ("den Erschwerniszuschlag verrechnen"): once is then the only number it stands for.
  return holdsNumber(claim.words, claim.value) || (claim.origin === 'rule' && claim.value === 1) ? null : 'number_not_in_words';
}

function checkFactor(claimed: Factor, context: CalculationContext, said: readonly Factor[]): Omit<CheckedFactor, 'counted'> {
  const factor = shareAsSaid(claimed);
  if (factor.origin === 'assumed') return { ...factor, doubt: null };
  const doubt = doubtOf({ origin: factor.origin, words: factor.words, value: factor.value }, context);
  // "In allen Räumen" stands for areas another line has quoted. The words of that line are shown. A plain count could mean anything and is not taken over.
  const before = doubt === null || factor.origin !== 'told' || factor.unit === 'none' ? undefined : said.find((entry) => entry.value === factor.value && entry.unit === factor.unit && entry.per === factor.per);
  if (before !== undefined) return { ...factor, words: before.words, doubt: null };
  return doubt === null ? { ...factor, doubt } : { ...factor, origin: 'assumed', doubt };
}

interface Quantity {
  readonly parts: NonNullable<Derivation['parts']>;
  readonly exact: Fraction | undefined;
  readonly assumptions: readonly LineAssumption[];
}

const ZERO: Fraction = { n: 0n, d: 1n };

/** The parts added up in the unit of the line; `exact` is undefined when the units of one do not come out. */
function addUp(parts: readonly { readonly sign: 'plus' | 'minus'; readonly factors: readonly Omit<CheckedFactor, 'counted'>[] }[], unit: LineUnit | null): Quantity {
  const assumptions = new Set<LineAssumption>();
  let sum: Fraction | undefined = ZERO;
  /** A day more for the parts that end at a time of day. */
  let nextDay: Fraction = ZERO;
  let starts = false;
  const checked = parts.map((part): NonNullable<Derivation['parts']>[number] => {
    const add = part.sign === 'plus' ? plus : minus;
    // "and 8 percent more" as a part of its own is a share of what stands before it.
    if (part.factors.every((factor) => factor.unit === 'percent') && sum !== undefined && sum.n !== 0n) {
      // A share that is to be divided by says nothing: the quantity stays open.
      if (part.factors.some((factor) => factor.op === 'divide')) {
        sum = undefined;
        return { sign: part.sign, factors: part.factors.map((factor) => ({ ...factor, counted: true })) };
      }
      const share = part.factors.reduce((product, factor) => times(product, over(fraction(factor.value), fraction(100))), sum);
      sum = add(sum, share);
      return { sign: part.sign, factors: part.factors.map((factor) => ({ ...factor, counted: true })) };
    }
    const product = productOf(part.factors, unit);
    if (product === undefined) sum = undefined;
    else {
      if (sum !== undefined) sum = add(sum, product.value);
      if (product.weeksOfYear) assumptions.add('weeks_of_year');
      if (part.factors.some((factor) => factor.unit === 'clock')) {
        if (part.sign === 'minus') starts = true;
        else nextDay = plus(nextDay, productOf(part.factors.map((factor) => (factor.unit === 'clock' ? { ...factor, value: 24 } : factor)), unit)?.value ?? ZERO);
      }
    }
    return { sign: part.sign, factors: part.factors.map((factor, place) => ({ ...factor, counted: !(product?.leftOut.includes(place) ?? false) })) };
  });
  // From 18 to 2 o'clock
  if (sum !== undefined && sum.n <= 0n && starts && nextDay.n > 0n) {
    sum = plus(sum, nextDay);
    assumptions.add('past_midnight');
  }
  return { parts: checked, exact: sum, assumptions: [...assumptions] };
}

/** What is bought is often called "flat" although its quantity is told in litres or kilos: the numbers know better than the name of the unit. */
function unitWithoutItem(line: AnswerLine): LineUnit | null {
  if (line.unit !== 'flat' || line.quantity === null) return line.unit;
  const units = new Set(line.quantity.filter((part) => !part.factors.every((factor) => factor.unit === 'percent')).map((part) => unitOf(part.factors)));
  const [only] = units;
  return units.size === 1 ? (only ?? line.unit) : line.unit;
}

const withSurcharge = (cents: Fraction, surchargeBp: number): Fraction => times(cents, { n: BigInt(10_000 + surchargeBp), d: 10_000n });
/** So many hundredths of a percent more, half away from zero: a price in cents or a quantity in thousandths. */
export const raised = (value: number, basisPoints: number): number => rounded(withSurcharge({ n: BigInt(value), d: 1n }, basisPoints));

const TRAVELLED: ReadonlySet<LineUnit> = new Set(['km', 'hour', 'minute']);

/** The quantity of a derivation in a unit. A derivation without parts is one that is there once, for as long as the line is flat. */
export function measure(from: Derivation, unit: LineUnit | null): Measured {
  const { parts, waste, way } = from;
  if (parts === null) return { derivation: from, quantityMilli: unit === 'flat' && from.assumptions.includes('once') ? 1000 : null, problem: null };
  const added = addUp(parts, unit);
  let { exact } = added;
  const assumptions: LineAssumption[] = [...added.assumptions];
  // Said once, counted once: a model may name the waste here and as a part as well.
  if (waste !== null && exact !== undefined && !parts.some((part) => part.sign === 'plus' && part.factors.every((factor) => factor.unit === 'percent' && factor.value === waste.percent))) exact = withPercent(exact, waste.percent);
  if (way !== null && unit !== null && TRAVELLED.has(unit)) {
    // "Times 2" of the model itself: a bare number, not two days or two of anything said with a unit.
    const doubled = parts.some((part) => part.factors.some((factor) => factor.origin === 'assumed' && factor.doubt === null && factor.value === 2 && factor.op === 'times' && factor.unit === 'none' && factor.per === null));
    if (way === 'not_said') assumptions.push('way_not_said');
    if (way === 'one_way') {
      assumptions.push('there_and_back');
      if (exact !== undefined && !doubled) exact = times(exact, fraction(2));
    }
  }
  const milli = exact === undefined ? 0 : rounded(exact, 1000n);
  // Numbers that no estimate could hold come from a misreading, like units that do not come out.
  const tooLarge = milli > MAX_QUANTITY_MILLI;
  return {
    derivation: { parts: added.parts, waste, way, assumptions },
    quantityMilli: milli > 0 && !tooLarge ? milli : null,
    problem: exact === undefined || tooLarge ? 'quantity_not_convertible' : milli > 0 ? null : 'quantity_not_positive',
  };
}

function checkLine(line: AnswerLine, context: CalculationContext, said: readonly Factor[]): CheckedLine {
  const problems: LineProblem[] = [];
  const item = line.item === null ? null : (context.items.find((entry) => entry.number === line.item) ?? null);
  if (line.item !== null && item === null) problems.push('unknown_item');
  // Something without a quantity that has a price for all of it is there once.
  const once = line.quantity === null && item === null && line.price?.per === 'line';
  let unit = once ? 'flat' : (item?.unit ?? unitWithoutItem(line));
  let lineItem = item;

  let claimed: Derivation = { parts: null, waste: null, way: null, assumptions: once ? ['once'] : [] };
  if (line.quantity !== null) {
    const parts = line.quantity.map((part) => ({ sign: part.sign, factors: part.factors.map((factor) => ({ ...checkFactor(factor, context, said), counted: true })) }));
    let waste: Derivation['waste'] = null;
    if (line.waste !== null) {
      const { words, origin } = line.waste;
      const percent = asPercent(line.waste.percent, words) ?? line.waste.percent;
      const doubt = doubtOf({ origin, words, value: percent }, context);
      waste = { percent, words, origin: doubt === null ? origin : 'assumed', doubt };
    }
    // How the distance is meant is only believed with words of the text.
    const way = line.way === null || unit === null || !TRAVELLED.has(unit) ? null : standsIn(context.text, line.way.words) ? line.way.meaning : 'not_said';
    claimed = { parts, waste, way, assumptions: [] };
  }
  const measured = measure(claimed, unit);
  let { derivation, quantityMilli } = measured;
  const { problem } = measured;
  if (problem !== null) problems.push(problem);

  // A price that stands in the text counts as entered by the person (the owner, 2026-12-30), so it goes before that of the item, as one typed into the line would.
  let unitPrice = item?.unitPriceNet ?? null;
  let priceFrom: CheckedLine['priceFrom'] = item === null ? null : 'item';
  let purchasePrice: number | null = null;
  let pricedAsAWhole = false;
  if (line.price !== null) {
    const { price } = line;
    if (!standsIn(context.text, price.words) || !holdsNumber(price.words, price.amount)) problems.push('price_not_in_text');
    else if (price.per === 'line' && quantityMilli === null) problems.push('line_price_without_quantity');
    else {
      // What was said, for one unit or for the line, and the same with the surcharge on what is bought.
      const stated = times(fraction(price.amount), { n: 100n, d: 1n });
      const charged = price.kind === 'purchase' ? withSurcharge(stated, context.surchargeBp) : stated;
      let [bought, sold] = [stated, charged];
      if (price.per === 'line') {
        const quantity: Fraction = { n: BigInt(quantityMilli as number), d: 1000n };
        [bought, sold] = [over(stated, quantity), over(charged, quantity)];
        // A price per unit is whole cents. Where the line does not come out of it to the cent ("5000 screws for 15 euro"), the line is a flat one.
        const holds = (each: Fraction, whole: Fraction): boolean => rounded({ n: BigInt(quantityMilli as number) * BigInt(rounded(each)), d: 1000n }) === rounded(whole);
        if (!holds(sold, charged) || (price.kind === 'purchase' && !holds(bought, stated))) {
          [bought, sold] = [stated, charged];
          quantityMilli = 1000;
          // The item counts in its own unit and cannot stand on a flat line.
          if (item !== null && item.unit !== 'flat') lineItem = null;
          unit = 'flat';
          const parts = derivation.parts?.map((part) => ({ sign: part.sign, factors: part.factors.map((factor) => ({ ...factor, counted: false })) })) ?? null;
          derivation = { ...derivation, parts, assumptions: ['as_flat'] };
        }
      }
      if (price.kind === 'purchase') purchasePrice = rounded(bought);
      pricedAsAWhole = price.per === 'line';
      unitPrice = rounded(sold);
      priceFrom = price.kind === 'purchase' ? 'bought' : 'told';
    }
  }
  const amount = quantityMilli === null || unitPrice === null ? null : rounded({ n: BigInt(quantityMilli) * BigInt(unitPrice), d: 1000n });
  const total = amount !== null && Number.isSafeInteger(amount) ? amount : null;
  const unitName = lineItem === null ? (unit === 'own' ? line.unitName : null) : (lineItem.unitName ?? null);
  return { name: line.name, item: lineItem, unit, unitName, ...derivation, quantityMilli, unitPrice, priceFrom, purchasePrice, pricedAsAWhole, amount: total, problems };
}

export function checkAnswer(answer: Answer, context: CalculationContext): CheckedCalculation {
  const said = answer.lines.flatMap((line) => (line.quantity ?? []).flatMap((part) => part.factors)).filter((factor) => factor.origin === 'told' && doubtOf({ origin: 'told', words: factor.words, value: factor.value }, context) === null);
  const lines = answer.lines.map((line) => checkLine(line, context, said));
  const { total } = answer;
  return {
    lines,
    questions: answer.questions,
    sum: lines.reduce((sum, line) => sum + (line.amount ?? 0), 0),
    open: lines.filter((line) => line.amount === null).length,
    toldTotal: total !== null && standsIn(context.text, total.words) && holdsNumber(total.words, total.amount) ? rounded(fraction(total.amount), 100n) : null,
  };
}

/**
 * What MARIE does with the answer of the model (ADR-0079 section 3): it looks for every told number in the text, converts, multiplies and adds up, and takes
 * the prices from the items or from the words of the person. The model's own claims never reach the result unchecked.
 */
import type { Answer, AnswerLine, Factor, LineUnit } from './answer.js';
import type { CatalogueItem } from './items.js';
import { holdsNumber, standsIn } from './numbers.js';
import { converted, fraction, minus, over, plus, rounded, times, type Fraction } from './quantity.js';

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
}

export type LineProblem = 'unknown_item' | 'quantity_not_convertible' | 'quantity_not_positive' | 'price_not_in_text' | 'line_price_without_quantity';

export interface CheckedLine {
  readonly name: string;
  readonly item: CatalogueItem | null;
  readonly unit: LineUnit | null;
  readonly unitName: string | null;
  readonly parts: readonly { readonly sign: 'plus' | 'minus'; readonly factors: readonly CheckedFactor[] }[] | null;
  /** Null while the quantity is open. */
  readonly quantityMilli: number | null;
  /** Net, in cents; null while the price is missing. */
  readonly unitPrice: number | null;
  readonly priceFrom: 'item' | 'told' | 'bought' | null;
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

/** "60 Prozent" answered as 0.6 without a unit is the same share; it is shown as it was said. */
function shareAsSaid(factor: Factor): Factor {
  const hundredfold = Math.round(factor.value * 1e6) / 1e4;
  return factor.unit === 'none' && factor.value < 1 && /%|pro\s?zent|percent/iu.test(factor.words) && holdsNumber(factor.words, hundredfold) ? { ...factor, value: hundredfold, unit: 'percent' } : factor;
}

function checkFactor(claimed: Factor, context: CalculationContext): CheckedFactor {
  const factor = shareAsSaid(claimed);
  if (factor.origin === 'assumed') return { ...factor, doubt: null };
  const found = factor.origin === 'told' ? standsIn(context.text, factor.words) : context.rules.some((rule) => standsIn(rule, factor.words));
  // A rule can bring a line without naming a number ("den Erschwerniszuschlag verrechnen"): once is then the only number it stands for.
  const holds = holdsNumber(factor.words, factor.value) || (factor.origin === 'rule' && factor.value === 1);
  if (found && holds) return { ...factor, doubt: null };
  return { ...factor, origin: 'assumed', doubt: found ? 'number_not_in_words' : 'words_not_found' };
}

function quantityOf(parts: NonNullable<CheckedLine['parts']>, unit: LineUnit | null): Fraction | undefined {
  let sum: Fraction = { n: 0n, d: 1n };
  for (const part of parts) {
    let product: Fraction = { n: 1n, d: 1n };
    for (const factor of part.factors) {
      const value = converted(factor.value, factor.unit, factor.convertTo, unit);
      if (value === undefined) return undefined;
      product = factor.op === 'times' ? times(product, value) : over(product, value);
    }
    sum = part.sign === 'plus' ? plus(sum, product) : minus(sum, product);
  }
  return sum;
}

function checkLine(line: AnswerLine, context: CalculationContext): CheckedLine {
  const problems: LineProblem[] = [];
  const item = line.item === null ? null : (context.items.find((entry) => entry.number === line.item) ?? null);
  if (line.item !== null && item === null) problems.push('unknown_item');
  const unit = item?.unit ?? line.unit;
  const unitName = item === null ? (unit === 'own' ? line.unitName : null) : (item.unitName ?? null);

  const parts = line.quantity === null ? null : line.quantity.map((part) => ({ sign: part.sign, factors: part.factors.map((factor) => checkFactor(factor, context)) }));
  let quantityMilli: number | null = null;
  if (parts !== null) {
    const exact = quantityOf(parts, unit);
    if (exact === undefined) problems.push('quantity_not_convertible');
    else {
      const milli = rounded(exact, 1000n);
      if (milli > 0) quantityMilli = milli;
      else problems.push('quantity_not_positive');
    }
  }

  // A price that stands in the text counts as entered by the person (the owner, 2026-12-30), so it goes before that of the item, as one typed into the line would.
  let unitPrice = item?.unitPriceNet ?? null;
  let priceFrom: CheckedLine['priceFrom'] = item === null ? null : 'item';
  if (line.price !== null) {
    const { price } = line;
    if (!standsIn(context.text, price.words) || !holdsNumber(price.words, price.amount)) problems.push('price_not_in_text');
    else if (price.per === 'line' && quantityMilli === null) problems.push('line_price_without_quantity');
    else {
      let cents = times(fraction(price.amount), { n: 100n, d: 1n });
      if (price.per === 'line') cents = over(cents, { n: BigInt(quantityMilli as number), d: 1000n });
      if (price.kind === 'purchase') cents = times(cents, { n: BigInt(10_000 + context.surchargeBp), d: 10_000n });
      unitPrice = rounded(cents);
      priceFrom = price.kind === 'purchase' ? 'bought' : 'told';
    }
  }
  const total = quantityMilli === null || unitPrice === null ? null : rounded({ n: BigInt(quantityMilli) * BigInt(unitPrice), d: 1000n });
  return { name: line.name, item, unit, unitName, parts, quantityMilli, unitPrice, priceFrom, amount: total, problems };
}

export function checkAnswer(answer: Answer, context: CalculationContext): CheckedCalculation {
  const lines = answer.lines.map((line) => checkLine(line, context));
  const { total } = answer;
  return {
    lines,
    questions: answer.questions,
    sum: lines.reduce((sum, line) => sum + (line.amount ?? 0), 0),
    open: lines.filter((line) => line.amount === null).length,
    toldTotal: total !== null && standsIn(context.text, total.words) && holdsNumber(total.words, total.amount) ? rounded(fraction(total.amount), 100n) : null,
  };
}

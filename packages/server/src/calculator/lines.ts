/**
 * The lines of a calculation (ADR-0079): what an answer of the model becomes, what a person changes, and how the two live together over several rounds.
 * Pure arithmetic and bookkeeping of lines; nothing here asks a model or reads the database.
 */
import { DomainError } from '@marie/core';
import { likeness, measure, proposeItem, raised, type CatalogueItem, type CheckedCalculation, type CheckedLine, type Derivation, type LineUnit } from '@marie/extraction/calculation';
import type { CalculationLine, CalculationRecord, ItemRecord, RemovedLine, Unit } from '@marie/invoicing';
import { richTextToPlain } from '@marie/richtext';

/** Units of working time, to which the reserve is added unless the person says otherwise for a line. A month or a year is a contract, not work. */
const WORKING_TIME: ReadonlySet<Unit> = new Set(['minute', 'hour', 'day', 'week']);
export const MAX_LINES = 100;
/** From here on two names mean the same service. */
const SAME_NAME = 0.8;
/** With the same item less is enough: the model words a name anew each time. */
const SAME_ITEM = 0.4;

/** The quantity that is printed: with the reserve, rounded before it is multiplied, so that the line of the estimate adds up. */
export const printedQuantity = (line: CalculationLine, reserveBp: number): number | null => (line.quantityMilli === null ? null : line.reserve ? raised(line.quantityMilli, reserveBp) : line.quantityMilli);

export function amountOf(line: CalculationLine, reserveBp: number): number | null {
  const quantity = printedQuantity(line, reserveBp);
  return quantity === null || line.unitPrice === null || line.unit === null ? null : Number((BigInt(quantity) * BigInt(line.unitPrice) * 2n + 1000n) / 2000n);
}

export function sumsOf(calculation: Pick<CalculationRecord, 'lines' | 'reserveBp'>): { readonly sum: number; readonly open: number } {
  const amounts = calculation.lines.map((line) => amountOf(line, calculation.reserveBp));
  return { sum: amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0), open: amounts.filter((amount) => amount === null).length };
}

/** An item as the check knows it. The numbers are places in the list that was sent: an item needs no number of its own. */
export const catalogueOf = (items: readonly ItemRecord[]): (CatalogueItem & { readonly id: string })[] =>
  items.map((item, place) => ({ id: item.id, number: String(place + 1), name: item.name, unit: item.unit, unitName: item.unitName ?? null, unitPriceNet: item.unitPriceNet, description: richTextToPlain(item.description) }));

function lineOf(checked: CheckedLine, id: string, itemIds: ReadonlyMap<string, string>, unseen: readonly (CatalogueItem & { readonly id: string })[]): CalculationLine {
  const itemId = checked.item === null ? null : (itemIds.get(checked.item.number) ?? null);
  // The code proposes an item by the words only where the model saw none; the person decides.
  const proposed = itemId !== null || unseen.length === 0 ? null : (proposeItem(checked.name, checked.unit, unseen) as (CatalogueItem & { readonly id: string }) | null);
  const { parts, waste, way, assumptions } = checked;
  return {
    id,
    name: checked.name.replace(/\s+/gu, ' ').trim() || '–',
    itemId,
    proposedItemId: proposed?.id ?? null,
    unit: checked.unit === 'own' && checked.unitName === null ? null : checked.unit,
    unitName: checked.unit === 'own' ? checked.unitName : null,
    derivation: { parts, waste, way, assumptions },
    quantityMilli: checked.quantityMilli,
    unitPrice: checked.unitPrice,
    priceFrom: checked.priceFrom,
    purchasePrice: checked.purchasePrice,
    // Not on what somebody else is paid for, and not on a price told for the whole line.
    reserve: checked.unit !== null && WORKING_TIME.has(checked.unit) && checked.priceFrom !== 'bought' && !checked.pricedAsAWhole,
    problems: [...checked.problems],
    changed: false,
  };
}

/** Takes the best counterpart of `wanted` out of `lines`, if there is one. */
function takeCounterpart(wanted: RemovedLine, lines: CalculationLine[], sameItem: number): CalculationLine | undefined {
  let best = -1;
  let score = 0;
  lines.forEach((line, place) => {
    const alike = line.name === wanted.name ? 1 : likeness(line.name, wanted.name);
    const counts = alike >= SAME_NAME || (wanted.itemId !== null && line.itemId === wanted.itemId && alike >= sameItem);
    if (counts && alike > score) [best, score] = [place, alike];
  });
  return best === -1 ? undefined : lines.splice(best, 1)[0];
}

/**
 * The lines after an answer: those a person made or changed stay as they are, the others are replaced. A line of the answer that says the same as one that stays, or as one
 * the person took out, is left out; `leftOut` names it, because a line must not disappear without a word.
 */
export function afterAnswer(
  calculation: CalculationRecord,
  checked: CheckedCalculation,
  items: { readonly seen: readonly (CatalogueItem & { readonly id: string })[]; readonly unseen: readonly (CatalogueItem & { readonly id: string })[] },
  newId: () => string,
): Pick<CalculationRecord, 'lines' | 'leftOut' | 'questions' | 'toldTotal'> {
  const ids = new Map(items.seen.map((item) => [item.number, item.id]));
  const fresh = checked.lines.map((line) => lineOf(line, newId(), ids, items.unseen));
  const kept = calculation.lines.filter((line) => line.changed);
  const leftOut: string[] = [];
  const leaveOut = (line: RemovedLine, sameItem: number): void => {
    const counterpart = takeCounterpart(line, fresh, sameItem);
    if (counterpart !== undefined) leftOut.push(counterpart.name);
  };
  for (const line of kept) leaveOut(line, SAME_ITEM);
  // Only by its name: the same item for another room is another service.
  for (const line of calculation.removed) leaveOut(line, SAME_NAME);
  // More than a person could save again must not get in.
  leftOut.push(...fresh.splice(Math.max(0, MAX_LINES - kept.length)).map((line) => line.name));
  const answered = calculation.questions.filter((question) => question.answer !== null);
  const asked = checked.questions.filter((question) => !answered.some((earlier) => earlier.question === question.question)).map((question) => ({ id: newId(), question: question.question, assumed: question.assumed, answer: null }));
  return { lines: [...kept, ...fresh], leftOut, questions: [...answered, ...asked], toldTotal: checked.toldTotal };
}

/** What a person sends for one line; what is left out stays as it is, null empties it. */
export interface LineChange {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly itemId?: string | null | undefined;
  readonly unit?: Unit | null | undefined;
  readonly unitName?: string | null | undefined;
  readonly quantityMilli?: number | null | undefined;
  readonly unitPrice?: number | null | undefined;
  readonly purchasePrice?: number | null | undefined;
  readonly reserve?: boolean | undefined;
}

const refused = (message: string): DomainError => new DomainError('invalid_input', message);

const NEW_LINE: Omit<CalculationLine, 'id' | 'name'> = {
  itemId: null, proposedItemId: null, unit: null, unitName: null, derivation: null, quantityMilli: null, unitPrice: null, priceFrom: null, purchasePrice: null, reserve: false, problems: [], changed: true,
};

const QUANTITY_PROBLEMS: ReadonlySet<string> = new Set(['quantity_not_convertible', 'quantity_not_positive']);
const PRICE_PROBLEMS: ReadonlySet<string> = new Set(['price_not_in_text', 'line_price_without_quantity']);

function changedLine(before: CalculationLine, change: LineChange, item: ItemRecord | null | undefined, surchargeBp: number): CalculationLine {
  const line = { ...before };
  const typed = <K extends 'name' | 'quantityMilli' | 'unitPrice' | 'purchasePrice' | 'reserve'>(key: K): boolean => change[key] !== undefined && change[key] !== before[key];
  if (typed('name')) line.name = change.name as string;

  // The item brings its unit and, where no price was said or typed, its price.
  if (item !== undefined && (item?.id ?? null) !== before.itemId) {
    line.itemId = item?.id ?? null;
    line.proposedItemId = null;
    line.problems = line.problems.filter((problem) => problem !== 'unknown_item');
    if (item === null) {
      if (line.priceFrom === 'item') line.priceFrom = 'person';
    } else {
      line.unit = item.unit;
      line.unitName = item.unitName ?? null;
      if (line.unitPrice === null || line.priceFrom === 'item') Object.assign(line, { unitPrice: item.unitPriceNet, priceFrom: 'item' });
      if (before.unit === null || !WORKING_TIME.has(before.unit) || !WORKING_TIME.has(item.unit)) line.reserve = WORKING_TIME.has(item.unit) && line.priceFrom !== 'bought';
    }
  }
  if (change.unit !== undefined && (change.unit !== before.unit || (change.unitName ?? before.unitName) !== before.unitName) && line.itemId === before.itemId) {
    if (line.itemId !== null && change.unit !== line.unit) throw refused(`The line "${line.name}" has the unit of its item; take the item out of the line to give another.`);
    line.unit = change.unit;
    line.unitName = change.unit === 'own' ? (change.unitName ?? before.unitName) : null;
    if (change.reserve === undefined) line.reserve = change.unit !== null && WORKING_TIME.has(change.unit) && line.priceFrom !== 'bought';
  }
  if (line.unit === 'own' && line.unitName === null) throw refused(`The line "${line.name}" has the unit "own" and needs its name in unitName.`);

  if (typed('quantityMilli')) {
    line.quantityMilli = change.quantityMilli as number | null;
    line.derivation = null;
    line.problems = line.problems.filter((problem) => !QUANTITY_PROBLEMS.has(problem));
  } else if (line.unit !== before.unit && line.derivation !== null) {
    const measured = measure(line.derivation as unknown as Derivation, line.unit as LineUnit | null);
    line.derivation = { ...measured.derivation };
    line.quantityMilli = measured.quantityMilli;
    line.problems = [...line.problems.filter((problem) => !QUANTITY_PROBLEMS.has(problem)), ...(measured.problem === null ? [] : [measured.problem])];
  }

  if (typed('purchasePrice')) {
    line.purchasePrice = change.purchasePrice as number | null;
    if (line.purchasePrice !== null) Object.assign(line, { unitPrice: raised(line.purchasePrice, surchargeBp), priceFrom: 'bought' });
    else if (line.priceFrom === 'bought') line.priceFrom = 'person';
    line.problems = line.problems.filter((problem) => !PRICE_PROBLEMS.has(problem));
  }
  if (typed('unitPrice')) {
    line.unitPrice = change.unitPrice as number | null;
    line.priceFrom = line.unitPrice === null ? null : 'person';
    line.problems = line.problems.filter((problem) => !PRICE_PROBLEMS.has(problem));
  }
  if (typed('reserve')) line.reserve = change.reserve as boolean;

  const same = (Object.keys(line) as (keyof CalculationLine)[]).every((key) => key === 'derivation' || key === 'problems' || line[key] === before[key]);
  return same ? before : { ...line, changed: true };
}

/** The lines a person sends: all of them, in their order. A line that is missing is taken out and does not come back with the next answer. */
export function withChanges(calculation: CalculationRecord, changes: readonly LineChange[], items: ReadonlyMap<string, ItemRecord>, surchargeBp: number, newId: () => string): Pick<CalculationRecord, 'lines' | 'removed'> {
  if (changes.length > MAX_LINES) throw refused(`A calculation has at most ${MAX_LINES} lines.`);
  const before = new Map(calculation.lines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  const lines = changes.map((change) => {
    let line: CalculationLine;
    if (change.id === undefined) {
      if (change.name === undefined) throw refused('A new line needs a name.');
      line = { ...NEW_LINE, id: newId(), name: change.name };
    } else {
      const known = before.get(change.id);
      if (known === undefined) throw new DomainError('line_not_found', `The calculation has no line ${change.id}.`);
      if (seen.has(change.id)) throw refused(`The line ${change.id} is given twice.`);
      seen.add(change.id);
      line = known;
    }
    const item = change.itemId === undefined ? undefined : change.itemId === null ? null : items.get(change.itemId);
    if (change.itemId != null && item === undefined) throw new DomainError('item_not_found', `No item ${change.itemId}.`);
    return changedLine(line, change, item, surchargeBp);
  });
  const gone = calculation.lines.filter((line) => !seen.has(line.id)).map(({ name, itemId }) => ({ name, itemId }));
  return { lines, removed: [...calculation.removed, ...gone].slice(-200) };
}

/** Another surcharge: the prices that were made from a purchase price follow. */
export const withSurcharge = (lines: readonly CalculationLine[], surchargeBp: number): CalculationLine[] =>
  lines.map((line) => (line.priceFrom === 'bought' && line.purchasePrice !== null ? { ...line, unitPrice: raised(line.purchasePrice, surchargeBp) } : line));

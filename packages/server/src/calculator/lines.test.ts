import { checkAnswer, type Answer, type AnswerLine } from '@marie/extraction/calculation';
import type { CalculationLine, CalculationRecord, ItemRecord } from '@marie/invoicing';
import { describe, expect, it } from 'vitest';
import { afterAnswer, amountOf, catalogueOf, printedQuantity, sumsOf, withChanges, withSurcharge } from './lines.js';

const item = (id: string, name: string, unit: ItemRecord['unit'], unitPriceNet: number): ItemRecord =>
  ({ id, number: null, name, description: null, unit, unitName: null, unitPriceNet, accountId: null, taxCodeKey: null, archivedAt: null, version: 1, createdAt: '', updatedAt: '' }) as unknown as ItemRecord;
const ITEMS = [item('i-paint', 'Wände ausmalen', 'm2', 950), item('i-hour', 'Malerstunde', 'hour', 6200), item('i-door', 'Tür lackieren', 'piece', 14_000)];
const TEXT = 'Wohnzimmer ausmalen, 60 Quadratmeter, und die Küche mit 20. Zwei Türen lackieren. Drei Stunden abkleben. Die Farbe kostet mich 100 Euro.';

const factor = (words: string, value: number, unit: 'none' | 'm2' | 'hour' = 'none') => ({ words, origin: 'told' as const, op: 'times' as const, value, unit, per: null });
const line = (name: string, over: Partial<AnswerLine> = {}): AnswerLine => ({ name, item: null, unit: null, unitName: null, quantity: null, waste: null, way: null, price: null, ...over });
const quantity = (...factors: ReturnType<typeof factor>[]): AnswerLine['quantity'] => [{ sign: 'plus', factors }];
const ANSWER: Answer = {
  lines: [
    line('Wohnzimmer ausmalen', { item: '1', quantity: quantity(factor('60 Quadratmeter', 60, 'm2')) }),
    line('Küche ausmalen', { item: '1', quantity: quantity(factor('mit 20', 20, 'm2')) }),
    line('Türen lackieren', { item: '3', quantity: quantity(factor('Zwei Türen', 2)) }),
    line('Abkleben', { item: '2', quantity: quantity(factor('Drei Stunden', 3, 'hour')) }),
    line('Farbe', { unit: 'flat', price: { words: 'kostet mich 100 Euro', kind: 'purchase', per: 'line', amount: 100 } }),
  ],
  questions: [{ question: 'Wie hoch sind die Räume?', assumed: null }],
  total: null,
};

let next = 0;
const newId = () => `n${(next += 1)}`;
const EMPTY: CalculationRecord = { id: 'c', title: null, text: TEXT, version: 1, lines: [], removed: [], leftOut: [], questions: [], toldTotal: null, surchargeBp: 2000, reserveBp: 1000, estimateId: null, createdAt: '', updatedAt: '' };
const answered = (calculation: CalculationRecord, answer: Answer = ANSWER, seen = true): CalculationRecord => {
  const catalogue = catalogueOf(ITEMS);
  const checked = checkAnswer(answer, { text: calculation.text, rules: [], items: seen ? catalogue : [], surchargeBp: calculation.surchargeBp });
  return { ...calculation, ...afterAnswer(calculation, checked, seen ? { seen: catalogue, unseen: [] } : { seen: [], unseen: catalogue }, newId) };
};
const byName = (calculation: Pick<CalculationRecord, 'lines'>, name: string): CalculationLine => calculation.lines.find((entry) => entry.name === name) as CalculationLine;
const change = (calculation: CalculationRecord, changes: Parameters<typeof withChanges>[1]): CalculationRecord => ({ ...calculation, ...withChanges(calculation, changes, new Map(ITEMS.map((entry) => [entry.id, entry])), calculation.surchargeBp, newId) });
const ids = (calculation: CalculationRecord) => calculation.lines.map(({ id }) => ({ id }));

describe('the lines of a calculation', () => {
  it('takes prices from the items, adds the reserve to working time only and the surcharge to what is bought', () => {
    const calculation = answered(EMPTY);
    expect(calculation.lines.map((entry) => [entry.name, entry.itemId, amountOf(entry, 1000)])).toEqual([
      ['Wohnzimmer ausmalen', 'i-paint', 57_000],
      ['Küche ausmalen', 'i-paint', 19_000],
      ['Türen lackieren', 'i-door', 28_000],
      ['Abkleben', 'i-hour', 20_460], // 3.3 hours
      ['Farbe', null, 12_000],
    ]);
    expect(printedQuantity(byName(calculation, 'Abkleben'), 1000)).toBe(3300);
    expect(byName(calculation, 'Farbe')).toMatchObject({ purchasePrice: 10_000, priceFrom: 'bought', reserve: false });
    expect(sumsOf(calculation)).toEqual({ sum: 136_460, open: 0 });
  });

  it('rounds the quantity with the reserve before it multiplies, as the printed line does', () => {
    const calculation = answered({ ...EMPTY, reserveBp: 333 });
    const hours = byName(calculation, 'Abkleben');
    expect(printedQuantity(hours, 333)).toBe(3100); // 3.0999
    expect(amountOf(hours, 333)).toBe(19_220);
  });

  it('gives a price told for a whole line no reserve', () => {
    const text = 'Für das Abkleben, drei Stunden, verrechne ich 150 Euro.';
    const calculation = answered({ ...EMPTY, text }, { lines: [line('Abkleben', { item: '2', quantity: quantity(factor('drei Stunden', 3, 'hour')), price: { words: 'verrechne ich 150 Euro', kind: 'selling', per: 'line', amount: 150 } })], questions: [], total: null });
    expect(sumsOf(calculation).sum).toBe(15_000);
  });

  it('only proposes an item when the model saw none, and measures again when the person takes it', () => {
    const calculation = answered(EMPTY, { ...ANSWER, lines: [line('Türen lackieren', { unit: 'piece', quantity: quantity(factor('Zwei Türen', 2)) }), line('Wände ausmalen', { unit: 'flat', quantity: quantity(factor('60 Quadratmeter', 60, 'm2')) })] }, false);
    const doors = byName(calculation, 'Türen lackieren');
    expect(doors).toMatchObject({ itemId: null, proposedItemId: 'i-door', unitPrice: null });
    expect(sumsOf(calculation).open).toBe(2);
    const taken = change(calculation, calculation.lines.map((entry) => ({ id: entry.id, itemId: entry.proposedItemId })));
    expect(taken.lines.map((entry) => [entry.unit, entry.quantityMilli, entry.unitPrice, entry.priceFrom, entry.changed])).toEqual([['piece', 2000, 14_000, 'item', true], ['m2', 60_000, 950, 'item', true]]);
  });

  it('opens a quantity that does not come out in the unit of another item', () => {
    const calculation = answered(EMPTY);
    const [first] = change(calculation, [{ id: byName(calculation, 'Wohnzimmer ausmalen').id, itemId: 'i-hour' }]).lines;
    expect(first).toMatchObject({ unit: 'hour', quantityMilli: null, problems: ['quantity_not_convertible'], unitPrice: 6200 });
  });

  it('keeps the derivation of a line sent back unchanged, and drops it for another number', () => {
    const calculation = answered(EMPTY);
    const hours = byName(calculation, 'Abkleben');
    const same = change(calculation, calculation.lines.map((entry) => ({ id: entry.id, name: entry.name, itemId: entry.itemId, unit: entry.unit, quantityMilli: entry.quantityMilli, unitPrice: entry.unitPrice, purchasePrice: entry.purchasePrice, reserve: entry.reserve })));
    expect(same.lines).toEqual(calculation.lines);
    const typed = change(calculation, ids(calculation).map((entry) => (entry.id === hours.id ? { ...entry, quantityMilli: 4000 } : entry)));
    expect(byName(typed, 'Abkleben')).toMatchObject({ quantityMilli: 4000, derivation: null, changed: true, reserve: true });
  });

  it('applies the surcharge to a typed purchase price, and again when the surcharge changes, but not over a typed price', () => {
    const calculation = answered(EMPTY);
    const paint = byName(calculation, 'Farbe');
    const bought = change(calculation, [{ id: paint.id, purchasePrice: 5005 }]);
    expect(bought.lines[0]).toMatchObject({ unitPrice: 6006, priceFrom: 'bought' });
    expect(withSurcharge(bought.lines, 1000)[0]).toMatchObject({ unitPrice: 5506 });
    const typed = change(bought, [{ id: paint.id, unitPrice: 7000 }]);
    expect(withSurcharge(typed.lines, 1000)[0]).toMatchObject({ unitPrice: 7000, priceFrom: 'person', purchasePrice: 5005 });
  });

  it('refuses another unit for a line with an item, an own unit without a name and an unknown line', () => {
    const calculation = answered(EMPTY);
    const [first] = calculation.lines as [CalculationLine];
    expect(() => change(calculation, [{ id: first.id, unit: 'hour' }])).toThrow(/unit of its item/u);
    expect(() => change(calculation, [{ name: 'Nacht', unit: 'own' }])).toThrow(/unitName/u);
    expect(() => change(calculation, [{ id: 'other' }])).toThrow(/no line/u);
    expect(() => change(calculation, [{ id: first.id }, { id: first.id }])).toThrow(/twice/u);
  });
});

describe('the next answer', () => {
  it('leaves changed lines alone, keeps removed ones out, and names what it did not take over', () => {
    const first = answered(EMPTY);
    const kitchen = byName(first, 'Küche ausmalen');
    const doors = byName(first, 'Türen lackieren');
    const edited = change(first, [...ids(first).filter(({ id }) => id !== doors.id).map((entry) => (entry.id === kitchen.id ? { ...entry, quantityMilli: 25_000 } : entry)), { name: 'Anfahrt', unit: 'flat', quantityMilli: 1000, unitPrice: 4000 }]);
    const second = answered(edited);
    expect(second.lines.map((entry) => entry.name)).toEqual(['Küche ausmalen', 'Anfahrt', 'Wohnzimmer ausmalen', 'Abkleben', 'Farbe']);
    expect(byName(second, 'Küche ausmalen')).toMatchObject({ id: kitchen.id, quantityMilli: 25_000 });
    expect(second.leftOut).toEqual(['Küche ausmalen', 'Türen lackieren']);
  });

  it('does not take the same item in another room for a line that was taken out', () => {
    const first = answered(EMPTY);
    const without = change(first, ids(first).filter(({ id }) => id !== byName(first, 'Küche ausmalen').id));
    const second = answered(without, { ...ANSWER, lines: [ANSWER.lines[0] as AnswerLine] });
    expect(second.lines.map((entry) => entry.name)).toEqual(['Wohnzimmer ausmalen']);
    expect(second.leftOut).toEqual([]);
  });

  it('never holds more lines than a person can save, and names the rest', () => {
    const full = change(EMPTY, Array.from({ length: 98 }, (_, at) => ({ name: `Zeile ${String.fromCharCode(65 + (at % 26)).repeat(4 + Math.floor(at / 26))}`, unit: 'flat' as const })));
    const after = answered(full);
    expect(after.lines).toHaveLength(100);
    expect(after.leftOut).toEqual(['Türen lackieren', 'Abkleben', 'Farbe']);
  });

  it('keeps answered questions and asks none of them twice', () => {
    const first = answered(EMPTY);
    const again = answered({ ...first, questions: first.questions.map((question) => ({ ...question, answer: '2,60 Meter' })) }, { ...ANSWER, questions: [...ANSWER.questions, { question: 'Welche Farbe?', assumed: 'weiß' }] });
    expect(again.questions.map(({ question, answer }) => [question, answer])).toEqual([['Wie hoch sind die Räume?', '2,60 Meter'], ['Welche Farbe?', null]]);
  });
});

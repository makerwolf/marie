import { describe, expect, it } from 'vitest';
import { AnswerSchema, checkAnswer, holdsNumber, numbersIn, proposeItem, standsIn, type Answer, type AnswerLine, type CalculationContext, type CatalogueItem, type Factor } from './index.js';

describe('the numbers in a few words', () => {
  it.each<[string, readonly number[]]>([
    ['fünf Steckdosen', [5]], ['zweiundsechzig', [62]], ['dreihundertfünfzig', [350]], ['zweitausendfünfhundert', [2500]], ['hundert', [100]], ['einundzwanzig', [21]],
    ['dreieinhalb', [3.5]], ['anderthalb Kubikmeter', [1.5]], ['eineinhalb Stunden', [1.5]], ['eindreiviertel', [1.75]], ['eine Dreiviertelstunde', [0.75]], ['drei viertel', [0.75]],
    ['eine halbe Stunde', [0.5]], ['ein halbes Jahr', [0.5]], ['zum halben Preis', [0.5]], ['zur Hälfte', [0.5, 50]], ['einem Viertel', [0.25, 25]], ['den ganzen Tag', [1]],
    ['Zweimal im Monat', [2]], ['zu zweit', [2]], ['ein Dutzend', [12]], ['halb acht', [7.5]], ['von zehn bis achtzehn Uhr', [10, 18]],
    ['14.500 Wörter', [14500]], ['5.800', [5800]], ['1,234', [1234]], ['2,60', [2.6]], ['12.5', [12.5]], ['1.234,56', [1234.56]], ['0,125', [0.125]], ['1 1/2', [1.5]], ['2½', [2.5]],
    ['zwei Meter fünfzig', [2.5]], ['2 Meter 50', [2.5]], ['3 Euro 80', [3.8]], ['zwei Meter und 5 Leisten', [2, 5]],
    ['twenty-five', [25]], ['two hundred and fifty', [250]], ['three quarters of an hour', [0.75, 1]], ['half a day', [0.5]], ['one and a half days', [1.5]], ['twice', [2]], ['a new router', [1]],
  ])('%s', (words, numbers) => {
    expect(numbersIn(words)).toEqual(numbers);
  });

  it('reads no number where there is none, and no ordinal', () => {
    for (const words of ['Einschulung', 'Achtung', 'dritter Stock', 'Dreikönig', 'Mitternacht', 'wie immer', 'Vierteltelefon']) expect(numbersIn(words), words).toEqual([]);
  });

  it('finds words as they stand in the text, whole numbers only', () => {
    const text = 'Das kostet 5.800 netto, Raumhöhe 2,60. Er sagte: „fünf  Steckdosen“.';
    expect(standsIn(text, 'Fünf Steckdosen.')).toBe(true);
    expect(standsIn(text, '5.800')).toBe(true);
    for (const words of ['5', '800', '60', '2', 'fünf Steck', 'sechs', '', '…']) expect(standsIn(text, words), words).toBe(false);
    expect(holdsNumber('ein Drittel', 0.5)).toBe(false);
  });
});

const ITEMS: CatalogueItem[] = [
  { number: '1', name: 'Wände streichen', unit: 'm2', unitPriceNet: 950 },
  { number: '2', name: 'Reinigung', unit: 'hour', unitPriceNet: 3600 },
  { number: '3', name: 'Wartungsvertrag', unit: 'month', unitPriceNet: 14_000 },
  { number: '4', name: 'Kurseinheit', unit: 'own', unitName: 'Einheit', unitPriceNet: 8500 },
];
const TEXT = 'Zwei Wände mit fünf Metern, 260 Zentimeter hoch, vier Stockwerke. Eineinhalb Stunden, zweimal im Monat, ein halbes Jahr. Material um 54 Euro, 40 Minuten, 8 Prozent. Dafür verrechne ich 95 Euro.';
const context: CalculationContext = { text: TEXT, rules: ['Ab dem zweiten Stock den Zuschlag verrechnen.', 'Mindestens 3 Stunden.'], items: ITEMS, surchargeBp: 2000 };
const told = (value: number, words: string, extra: Partial<Factor> = {}): Factor => ({ op: 'times', value, unit: 'none', convertTo: null, origin: 'told', words, ...extra });
const line = (extra: Partial<AnswerLine>): AnswerLine => ({ name: 'Zeile', item: null, unit: null, unitName: null, quantity: null, price: null, ...extra });
const check = (...lines: AnswerLine[]) => checkAnswer(AnswerSchema.parse({ lines, questions: [], total: null } satisfies Answer), context);
const one = (extra: Partial<AnswerLine>) => check(line(extra)).lines[0]!;
const product = (...factors: Factor[]): AnswerLine['quantity'] => [{ sign: 'plus', factors }];

describe('the check of an answer', () => {
  it('multiplies, converts and takes the price of the item', () => {
    const walls = one({ item: '1', quantity: product(told(2, 'Zwei Wände'), told(5, 'fünf Metern', { unit: 'm' }), told(260, '260 Zentimeter', { unit: 'cm' })) });
    expect(walls).toMatchObject({ unit: 'm2', quantityMilli: 26_000, unitPrice: 950, priceFrom: 'item', amount: 24_700, problems: [] });
    // half a year is six months where the model says so, and by itself in a line counted in months
    const months = told(0.5, 'ein halbes Jahr', { unit: 'year' });
    expect(one({ item: '2', quantity: product(told(1.5, 'Eineinhalb Stunden', { unit: 'hour' }), told(2, 'zweimal'), { ...months, convertTo: 'month' }) }).quantityMilli).toBe(18_000);
    expect(one({ item: '3', quantity: product(months) }).quantityMilli).toBe(6000);
    expect(one({ item: '2', quantity: product(told(40, '40 Minuten', { unit: 'minute' })) }).quantityMilli).toBe(667);
    expect(one({ item: '1', quantity: product(told(5, 'fünf Metern'), told(8, '8 Prozent', { unit: 'percent_more' })) }).quantityMilli).toBe(5400);
    expect(one({ item: '1', quantity: [{ sign: 'plus', factors: [told(5, 'fünf')] }, { sign: 'minus', factors: [told(2, 'Zwei')] }] }).quantityMilli).toBe(3000);
    expect(one({ item: '1', quantity: product(told(5, 'fünf'), told(2, 'Zwei', { op: 'divide' })) }).quantityMilli).toBe(2500);
  });

  it('takes a percentage said as a share between 0 and 1 for what it is', () => {
    const share = one({ item: '1', quantity: product(told(5, 'fünf Metern'), told(0.08, '8 Prozent')) });
    expect(share).toMatchObject({ quantityMilli: 400 });
    expect(share.parts![0]!.factors[1]).toMatchObject({ value: 8, unit: 'percent', origin: 'told', doubt: null });
    expect(one({ item: '1', quantity: product(told(0.5, '8 Prozent')) }).parts![0]!.factors[0]).toMatchObject({ value: 0.5, origin: 'assumed' });
  });

  it('shows a number as assumed when the text does not say it, whatever the model claims', () => {
    const [factors] = [one({ item: '2', quantity: product(told(7, 'sieben Fenster'), told(3, 'vier Stockwerke'), told(4, 'vier Stockwerke'), told(3, 'Mindestens 3 Stunden', { origin: 'rule' }), told(1, 'den Zuschlag verrechnen', { origin: 'rule' }), told(1, 'Zuschlag für Hunde', { origin: 'rule' })) }).parts![0]!.factors];
    expect(factors.map((factor) => [factor.origin, factor.doubt])).toEqual([['assumed', 'words_not_found'], ['assumed', 'number_not_in_words'], ['told', null], ['rule', null], ['rule', null], ['assumed', 'words_not_found']]);
  });

  it('lets a price that is said count as entered, and drops one that is not', () => {
    const night = { unit: 'own' as const, unitName: 'Nacht', quantity: product(told(2, 'Zwei')) };
    expect(one({ ...night, price: { kind: 'selling', per: 'unit', amount: 95, words: 'verrechne ich 95 Euro' } })).toMatchObject({ unitPrice: 9500, priceFrom: 'told', amount: 19_000, unitName: 'Nacht' });
    expect(one({ item: '1', quantity: product(told(2, 'Zwei')), price: { kind: 'selling', per: 'unit', amount: 95, words: '95 Euro' } })).toMatchObject({ unitPrice: 9500, priceFrom: 'told' });
    expect(one({ ...night, price: { kind: 'purchase', per: 'line', amount: 54, words: '54 Euro' } })).toMatchObject({ unitPrice: 3240, priceFrom: 'bought', amount: 6480 });
    expect(one({ ...night, price: { kind: 'selling', per: 'unit', amount: 120, words: '95 Euro' } })).toMatchObject({ unitPrice: null, amount: null, problems: ['price_not_in_text'] });
    expect(one({ item: '1', quantity: product(told(2, 'Zwei')), price: { kind: 'selling', per: 'unit', amount: 12, words: 'zwölf Euro' } })).toMatchObject({ unitPrice: 950, priceFrom: 'item', problems: ['price_not_in_text'] });
    expect(one({ unit: 'flat', price: { kind: 'purchase', per: 'line', amount: 54, words: '54 Euro' } })).toMatchObject({ unitPrice: null, problems: ['line_price_without_quantity'] });
  });

  it('leaves open what cannot be calculated, and counts it', () => {
    const result = check(
      line({ item: '2' }),
      line({ item: '9', unit: 'piece', quantity: product(told(2, 'Zwei')) }),
      line({ item: '2', quantity: product(told(5, 'fünf Metern', { unit: 'm', convertTo: 'hour' })) }),
      line({ item: '2', quantity: [{ sign: 'minus', factors: [told(2, 'Zwei')] }] }),
      line({ item: '4', quantity: product(told(2, 'Zwei')) }),
    );
    expect(result.lines.map((entry) => entry.problems)).toEqual([[], ['unknown_item'], ['quantity_not_convertible'], ['quantity_not_positive'], []]);
    expect(result).toMatchObject({ open: 4, sum: 17_000, toldTotal: null });
    expect(result.lines[4]).toMatchObject({ unit: 'own', unitName: 'Einheit' });
  });

  it('reports a total only when the text says it', () => {
    const total = (amount: number, words: string) => checkAnswer({ lines: [], questions: [], total: { amount, words } }, { ...context, text: 'Fixpreis 5.800 netto' }).toldTotal;
    expect(total(5800, 'Fixpreis 5.800')).toBe(580_000);
    expect(total(5900, 'Fixpreis 5.800')).toBeNull();
  });
});

describe('an item from the words alone', () => {
  const items: CatalogueItem[] = ['Steckdose setzen, mit Material', 'Lichtauslass herstellen', 'Sockelleisten montieren', 'Parkett verlegen', 'Teppich entfernen'].map((name, index) => ({ number: String(index), name, unit: 'piece', unitPriceNet: 100 }));
  it('proposes one where the words are clear, and none otherwise', () => {
    const of = (name: string) => proposeItem(name, null, items)?.name ?? null;
    expect(of('Steckdosen setzen')).toBe('Steckdose setzen, mit Material');
    expect(of('Lichtauslässe')).toBe('Lichtauslass herstellen');
    expect(of('Montieren der Sockelleisten')).toBe('Sockelleisten montieren');
    expect(of('Anfahrt')).toBeNull();
    expect(of('')).toBeNull();
  });
});

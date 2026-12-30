import { describe, expect, it } from 'vitest';
import { AnswerSchema, checkAnswer, holdsNumber, measure, numbersIn, pickItems, proposeItem, standsIn, type Answer, type AnswerLine, type CalculationContext, type CatalogueItem, type Factor, type LineUnit } from './index.js';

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
const told = (value: number, words: string, extra: Partial<Factor> = {}): Factor => ({ op: 'times', value, unit: 'none', per: null, origin: 'told', words, ...extra });
const line = (extra: Partial<AnswerLine>): AnswerLine => ({ name: 'Zeile', item: null, unit: null, unitName: null, quantity: null, waste: null, way: null, price: null, ...extra });
const check = (...lines: AnswerLine[]) => checkAnswer(AnswerSchema.parse({ lines, questions: [], total: null } satisfies Answer), context);
const one = (extra: Partial<AnswerLine>) => check(line(extra)).lines[0]!;
const product = (...factors: Factor[]): AnswerLine['quantity'] => [{ sign: 'plus', factors }];

describe('the check of an answer', () => {
  it('multiplies, converts and takes the price of the item', () => {
    const walls = one({ item: '1', quantity: product(told(2, 'Zwei Wände'), told(5, 'fünf Metern', { unit: 'm' }), told(260, '260 Zentimeter', { unit: 'cm' })) });
    expect(walls).toMatchObject({ unit: 'm2', quantityMilli: 26_000, unitPrice: 950, priceFrom: 'item', amount: 24_700, problems: [] });
    expect(one({ item: '2', quantity: product(told(40, '40 Minuten', { unit: 'minute' })) }).quantityMilli).toBe(667);
    expect(one({ item: '1', quantity: [{ sign: 'plus', factors: [told(5, 'fünf')] }, { sign: 'minus', factors: [told(2, 'Zwei')] }] }).quantityMilli).toBe(3000);
    expect(one({ item: '1', quantity: product(told(5, 'fünf'), told(2, 'Zwei', { op: 'divide' })) }).quantityMilli).toBe(2500);
  });

  const inUnit = (unit: LineUnit, ...factors: Factor[]) => {
    const { quantityMilli, parts, assumptions } = one({ unit, unitName: unit === 'own' ? 'Einheit' : null, quantity: product(...factors) });
    return { quantity: quantityMilli === null ? null : quantityMilli / 1000, leftOut: parts!.flatMap((part) => part.factors.filter((factor) => !factor.counted).map((factor) => factor.value)), assumptions };
  };
  const n = (value: number, unit: Factor['unit'] = 'none', per: Factor['per'] = null, op: Factor['op'] = 'times'): Factor => ({ op, value, unit, per, origin: 'assumed', words: 'x' });

  it.each<[string, LineUnit, Factor[], number | null]>([
    ['twice a month, half a year, an hour and a half', 'hour', [n(2, 'none', 'month'), n(0.5, 'year'), n(1.5, 'hour')], 18],
    ['half a year of something monthly', 'month', [n(0.5, 'year')], 6],
    ['the same with "once a month"', 'month', [n(0.5, 'year'), n(1, 'none', 'month')], 6],
    ['250 pictures, 25 an hour', 'hour', [n(250), n(25, 'none', 'hour', 'divide')], 10],
    ['200 m², 40 an hour', 'hour', [n(200, 'm2'), n(40, 'm2', 'hour', 'divide')], 5],
    ['200 m², 40 an hour, without the unit of the rate', 'hour', [n(200, 'm2'), n(40, 'none', 'hour', 'divide')], 5],
    ['300 m² at 30 g', 'kg', [n(300, 'm2'), n(30, 'g', 'm2')], 9],
    ['120 m² at 0.3 l, the rate not said', 'l', [n(120, 'm2'), n(0.3, 'litre')], 36],
    ['two days of six hours', 'hour', [n(2, 'day'), n(6, 'hour')], 12],
    ['two days, a day has eight hours', 'hour', [n(2, 'day'), n(8, 'hour', 'day')], 16],
    ['30 m² by 10 cm', 'm3', [n(30, 'm2'), n(10, 'cm')], 3],
    ['litres of a tank', 'l', [n(2, 'm'), n(50, 'cm'), n(50, 'cm')], 500],
    ['a height without its unit', 'm2', [n(2), n(5, 'm'), n(2.6)], 26],
    ['nights', 'own', [n(2, 'day')], 2],
    ['rooms and nights', 'own', [n(3), n(2, 'day')], 6],
    ['three times a week for eight weeks', 'own', [n(3, 'none', 'week'), n(8, 'week')], 24],
    ['days in a line of hours', 'hour', [n(2, 'day')], null],
    ['days of two people in a line of hours', 'hour', [n(2, 'day'), n(2)], null],
    ['metres in a line of areas', 'm2', [n(5, 'm')], null],
    ['an area times a length', 'm2', [n(24, 'm2'), n(2.6, 'm')], null],
    ['a frequency whose "per" was forgotten', 'hour', [n(2), n(0.5, 'year'), n(1.5, 'hour')], null],
    ['daily for a month: nobody said how many days', 'hour', [n(2, 'hour', 'day'), n(1, 'month')], null],
    ['times where it should be divided', 'hour', [n(250), n(25, 'none', 'hour')], null],
    ['rolls of 25 m', 'piece', [n(3), n(25, 'm')], null],
  ])('cancels units: %s', (_name, unit, factors, quantity) => {
    expect(inUnit(unit, ...factors).quantity).toBe(quantity);
  });

  it('counts 52 weeks a year and says so', () => {
    expect(inUnit('hour', n(2, 'none', 'week'), n(6, 'month'), n(1.5, 'hour'))).toMatchObject({ quantity: 78, assumptions: ['weeks_of_year'] });
    expect(inUnit('week', n(3, 'month'))).toMatchObject({ quantity: 13, assumptions: ['weeks_of_year'] });
  });

  it('takes the unit of the numbers where a line without an item is called flat', () => {
    const flat = (...factors: Factor[]) => one({ unit: 'flat', quantity: product(...factors) });
    expect(flat(n(14, 'm'), n(0.2, 'litre', 'm'))).toMatchObject({ unit: 'l', quantityMilli: 2800 });
    expect(flat(n(38, 'm2'), n(200, 'g', 'm2'))).toMatchObject({ unit: 'kg', quantityMilli: 7600 });
    expect(flat(n(38, 'm2'))).toMatchObject({ unit: 'm2', quantityMilli: 38_000 });
    expect(flat(n(1))).toMatchObject({ unit: 'flat', quantityMilli: 1000 });
    expect(flat(n(2, 'm'), n(3, 'kg'))).toMatchObject({ unit: 'flat', problems: ['quantity_not_convertible'] });
  });

  it('leaves out sizes where things are counted, and sides where the unit has them in it', () => {
    expect(inUnit('own', n(10), n(50, 'minute'))).toMatchObject({ quantity: 10, leftOut: [50] });
    expect(inUnit('lfm', n(40, 'm'), n(3, 'face'))).toMatchObject({ quantity: 40, leftOut: [3] });
    expect(inUnit('m2', n(20, 'm'), n(1.5, 'm'), n(2, 'face'))).toMatchObject({ quantity: 60, leftOut: [] });
    expect(inUnit('piece', n(2, 'face'))).toMatchObject({ quantity: 2, leftOut: [] });
  });

  it('adds waste to the whole quantity, also when it comes as a part of its own', () => {
    const waste = { percent: 8, words: '8 Prozent', origin: 'told' as const };
    const rooms = [{ sign: 'plus' as const, factors: [told(5, 'fünf Metern')] }, { sign: 'plus' as const, factors: [told(2, 'Zwei')] }];
    const percent = { sign: 'plus' as const, factors: [told(8, '8 Prozent', { unit: 'percent' })] };
    expect(one({ item: '1', quantity: rooms, waste })).toMatchObject({ quantityMilli: 7560, waste: { percent: 8, origin: 'told', doubt: null } });
    expect(one({ item: '1', quantity: rooms, waste: { ...waste, percent: 0.08 } }).quantityMilli).toBe(7560);
    expect(one({ item: '1', quantity: [...rooms, percent] }).quantityMilli).toBe(7560);
    expect(one({ item: '1', quantity: [...rooms, percent], waste }).quantityMilli).toBe(7560);
    expect(one({ item: '1', quantity: [...rooms, { ...percent, sign: 'minus' }] }).quantityMilli).toBe(6440);
    expect(one({ item: '1', quantity: rooms, waste: { ...waste, percent: 9 } }).waste).toMatchObject({ origin: 'assumed', doubt: 'number_not_in_words' });
  });

  it('doubles a distance told one way, once', () => {
    const km = (meaning: 'one_way' | 'both_ways' | 'not_said', words = 'fünf Metern', ...more: Factor[]) => one({ unit: 'km', quantity: product(told(5, 'fünf Metern', { unit: 'km' }), ...more), way: { words, meaning } });
    expect(km('one_way')).toMatchObject({ quantityMilli: 10_000, way: 'one_way', assumptions: ['there_and_back'] });
    expect(km('one_way', 'fünf Metern', n(2))).toMatchObject({ quantityMilli: 10_000 });
    expect(km('both_ways')).toMatchObject({ quantityMilli: 5000, assumptions: [] });
    expect(km('not_said')).toMatchObject({ quantityMilli: 5000, assumptions: ['way_not_said'] });
    expect(km('one_way', 'eine Richtung')).toMatchObject({ quantityMilli: 5000, way: 'not_said' });
    expect(one({ unit: 'flat', quantity: product(n(1)), way: { words: 'Zwei', meaning: 'one_way' } })).toMatchObject({ quantityMilli: 1000, way: null });
  });

  it('knows that two o\'clock can be the next day', () => {
    const until = (end: number, start: number, people: number) => one({ unit: 'hour', quantity: [{ sign: 'plus', factors: [n(end, 'clock'), n(people)] }, { sign: 'minus', factors: [n(start, 'clock'), n(people)] }] });
    expect(until(18, 10, 1)).toMatchObject({ quantityMilli: 8000, assumptions: [] });
    expect(until(2, 18, 2)).toMatchObject({ quantityMilli: 16_000, assumptions: ['past_midnight'] });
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

  it('takes over a size another line has quoted, but no plain count', () => {
    const [first, again, count] = check(
      line({ item: '1', quantity: product(told(5, 'fünf Metern', { unit: 'm' }), told(2, 'Zwei')) }),
      line({ item: '1', quantity: product(told(5, 'im ganzen Haus', { unit: 'm' }), told(2, 'Zwei')) }),
      line({ item: '4', quantity: product(told(2, 'wieder gleich viele')) }),
    ).lines;
    expect(again!.parts![0]!.factors[0]).toMatchObject({ origin: 'told', words: 'fünf Metern', doubt: null });
    expect(again!.quantityMilli).toBe(first!.quantityMilli);
    expect(count!.parts![0]!.factors[0]).toMatchObject({ origin: 'assumed', doubt: 'words_not_found' });
  });

  it('lets a price that is said count as entered, and drops one that is not', () => {
    const night = { unit: 'own' as const, unitName: 'Nacht', quantity: product(told(2, 'Zwei')) };
    expect(one({ ...night, price: { kind: 'selling', per: 'unit', amount: 95, words: 'verrechne ich 95 Euro' } })).toMatchObject({ unitPrice: 9500, priceFrom: 'told', amount: 19_000, unitName: 'Nacht' });
    expect(one({ item: '1', quantity: product(told(2, 'Zwei')), price: { kind: 'selling', per: 'unit', amount: 95, words: '95 Euro' } })).toMatchObject({ unitPrice: 9500, priceFrom: 'told' });
    expect(one({ ...night, price: { kind: 'purchase', per: 'line', amount: 54, words: '54 Euro' } })).toMatchObject({ unitPrice: 3240, priceFrom: 'bought', amount: 6480 });
    expect(one({ ...night, price: { kind: 'selling', per: 'unit', amount: 120, words: '95 Euro' } })).toMatchObject({ unitPrice: null, amount: null, problems: ['price_not_in_text'] });
    expect(one({ item: '1', quantity: product(told(2, 'Zwei')), price: { kind: 'selling', per: 'unit', amount: 12, words: 'zwölf Euro' } })).toMatchObject({ unitPrice: 950, priceFrom: 'item', problems: ['price_not_in_text'] });
    // a price for all of it, and no quantity: it is there once
    expect(one({ unit: 'kg', price: { kind: 'purchase', per: 'line', amount: 54, words: '54 Euro' } })).toMatchObject({ unit: 'flat', quantityMilli: 1000, unitPrice: 6480, assumptions: ['once'], problems: [] });
    expect(one({ item: '1', price: { kind: 'purchase', per: 'line', amount: 54, words: '54 Euro' } })).toMatchObject({ quantityMilli: null, problems: ['line_price_without_quantity'] });
  });

  it('leaves open what cannot be calculated, and counts it', () => {
    const result = check(
      line({ item: '2' }),
      line({ item: '9', unit: 'piece', quantity: product(told(2, 'Zwei')) }),
      line({ item: '2', quantity: product(told(5, 'fünf Metern', { unit: 'm' })) }),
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

describe('a price for the whole line that does not divide into its quantity', () => {
  const screws = (value: number, words: string, extra: Partial<AnswerLine> = {}) =>
    checkAnswer(AnswerSchema.parse({ lines: [line({ unit: 'piece', quantity: product(told(value, `${value} Stück`)), price: { kind: 'selling', per: 'line', amount: 15, words: 'um 15 Euro' }, ...extra })], questions: [], total: null }), { ...context, text: `${value} Stück Schrauben um 15 Euro. ${words}` }).lines[0]!;

  it('makes it a flat line with the exact total', () => {
    expect(screws(5000, '')).toMatchObject({ unit: 'flat', quantityMilli: 1000, unitPrice: 1500, amount: 1500, assumptions: ['as_flat'], problems: [] });
    expect(screws(5000, '').parts![0]!.factors[0]).toMatchObject({ value: 5000, counted: false });
    expect(screws(2000, '')).toMatchObject({ unit: 'flat', unitPrice: 1500, amount: 1500 });
  });

  it('adds the surcharge to the whole, and keeps the price paid exact', () => {
    const bought = screws(5000, '', { price: { kind: 'purchase', per: 'line', amount: 15, words: 'um 15 Euro' } });
    expect(bought).toMatchObject({ unit: 'flat', purchasePrice: 1500, unitPrice: 1800, amount: 1800, priceFrom: 'bought' });
  });

  it('drops an item that counts in another unit, and keeps a line that comes out to the cent', () => {
    expect(screws(5000, '', { unit: null, item: '1' })).toMatchObject({ item: null, unit: 'flat', amount: 1500 });
    expect(screws(5, '')).toMatchObject({ unit: 'piece', quantityMilli: 5000, unitPrice: 300, amount: 1500 });
  });
});

describe('numbers the arithmetic cannot hold', () => {
  const assumed = (value: number, extra: Partial<Factor> = {}): Factor => ({ op: 'times', value, unit: 'none', per: null, origin: 'assumed', words: 'x', ...extra });

  it('refuses a number that six decimals do not hold', () => {
    const answer = { lines: [line({ unit: 'piece', quantity: product(assumed(1e-7, { op: 'divide' })) })], questions: [], total: null };
    expect(AnswerSchema.safeParse(answer).success).toBe(false);
  });

  it('leaves a division by nothing open, also in a stored derivation', () => {
    const from = { parts: [{ sign: 'plus' as const, factors: [{ ...assumed(2), doubt: null, counted: true }, { ...assumed(1e-7, { op: 'divide' }), doubt: null, counted: true }] }], waste: null, way: null, assumptions: [] };
    expect(measure(from, 'piece')).toMatchObject({ quantityMilli: null, problem: 'quantity_not_convertible' });
  });

  it('leaves a quantity beyond an estimate open, also after many percentages', () => {
    const percent = Array.from({ length: 8 }, () => assumed(10_000_000, { unit: 'percent' }));
    const quantity = [{ sign: 'plus' as const, factors: [assumed(3)] }, ...Array.from({ length: 11 }, () => ({ sign: 'plus' as const, factors: percent }))];
    expect(one({ unit: 'piece', quantity })).toMatchObject({ quantityMilli: null, amount: null, problems: ['quantity_not_convertible'] });
    expect(one({ unit: 'piece', quantity: product(assumed(10_000_000), assumed(10_000_000)) }).quantityMilli).toBeNull();
  });
});

describe('the edges of the check', () => {
  const rooms = [{ sign: 'plus' as const, factors: [told(5, 'fünf Metern')] }];

  it('does not take two days for the way back', () => {
    const two: Factor = { op: 'times', value: 2, unit: 'day', per: null, origin: 'assumed', words: 'x' };
    const eight: Factor = { op: 'times', value: 8, unit: 'hour', per: 'day', origin: 'assumed', words: 'x' };
    const quantity = [{ sign: 'plus' as const, factors: [told(40, '40 Minuten', { unit: 'minute' })] }, { sign: 'plus' as const, factors: [two, eight] }];
    // 16 hours and 40 minutes, there and back
    expect(one({ unit: 'hour', quantity, way: { words: '40 Minuten', meaning: 'one_way' } }).quantityMilli).toBe(33_333);
  });

  it('adds the waste beside a part that takes the same percentage off', () => {
    const off = { sign: 'minus' as const, factors: [told(8, '8 Prozent', { unit: 'percent' })] };
    expect(one({ item: '1', quantity: [...rooms, off], waste: { percent: 8, words: '8 Prozent', origin: 'told' } }).quantityMilli).toBe(4968);
  });

  it('leaves a share to divide by open', () => {
    const divided = { sign: 'plus' as const, factors: [told(8, '8 Prozent', { unit: 'percent', op: 'divide' })] };
    expect(one({ item: '1', quantity: [...rooms, divided] })).toMatchObject({ quantityMilli: null, problems: ['quantity_not_convertible'] });
  });

  it('does not find half of a fraction, and reads nothing across a comma', () => {
    expect(standsIn('1/2 Stunde', '2 Stunde')).toBe(false);
    expect(standsIn('1/2 Stunde', '1')).toBe(false);
    expect(standsIn('1/2 Stunde', '1/2 Stunde')).toBe(true);
    expect(numbersIn('3 Meter, 20 Stück')).toEqual([3, 20]);
    expect(numbersIn('3 Meter 20')).toEqual([3.2]);
    expect(numbersIn('1.234,56 Euro')).toEqual([1234.56]);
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

describe('more items than a model should read', () => {
  it('sends those that share words with the text, in the order of the catalogue', () => {
    const items = [...Array.from({ length: 20 }, (_, at) => ({ name: `Leistung ${String.fromCharCode(97 + at).repeat(5)}` })), { name: 'Steckdose setzen' }, { name: 'Wand schlitzen' }];
    expect(pickItems('Vier Steckdosen und die Wände schlitzen', items, 2).map((item) => item.name)).toEqual(['Steckdose setzen', 'Wand schlitzen']);
    expect(pickItems('egal', items, 22)).toBe(items);
    expect(pickItems('egal', items, 3).map((item) => item.name)).toEqual(items.slice(0, 3).map((item) => item.name));
  });
});

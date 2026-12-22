import { describe, expect, it } from 'vitest';
import { splitPrivatePart } from './privateSplit';
import { emptyLine, type Derived, type LineForm } from './reviewForm';

const format = {
  amount: (minor: number) => `${Math.trunc(minor / 100)},${String(minor % 100).padStart(2, '0')}`,
  percentBp: (bp: number) => `${String(bp / 100).replace('.', ',')} %`,
};

function result(net: number, tax: number, rateBp = 2000): Derived['lines'][number] {
  return { blank: false, complete: true, errors: {}, rateBp, net, tax, gross: net + tax, snappedFromBp: null, derived: [], codeRateBp: rateBp };
}

/** The server's gross of a split line, from its texts (the two rules of `receipt.derive_amounts`). */
function grossOf(line: LineForm): number {
  const amount = Math.round(Number(line.amount.replace(',', '.')) * 100);
  const bp = Number(line.rate.replace(',', '.')) * 100;
  return line.mode === 'gross' ? amount : amount + Math.round((amount * bp) / 10_000);
}

const typed = (amount: string, description = '') => ({ amount, description, defaultDescription: 'Privat' });

function split(lines: LineForm[], index: number, of: Derived['lines'][number], amount: string, description = '') {
  const made = splitPrivatePart(lines, index, of, typed(amount, description), format);
  if (!made.ok) throw new Error(made.problem);
  return made;
}

describe('splitting a private part off a line', () => {
  it('reduces a gross line and adds a wholly private one right after it', () => {
    const fuel = emptyLine({ amount: '76,77', taxCodeKey: 'code', accountId: 'vehicle', description: 'Diesel' });
    const other = emptyLine({ amount: '5,00' });
    const made = split([fuel, other], 0, result(6398, 1279), '1,50', 'Wasser');
    expect(made.lines).toHaveLength(3);
    expect(made.lines[0]).toMatchObject({ key: fuel.key, amount: '75,27', mode: 'gross', rate: '20', rateTyped: true, taxTyped: false, accountId: 'vehicle', privateShare: null });
    expect(made.lines[1]).toMatchObject({ key: made.newKey, amount: '1,50', mode: 'gross', rate: '20', taxCodeKey: 'code', accountId: null, asset: null, description: 'Wasser', privateShare: { percent: '100', note: '' } });
    expect(made.lines[1]?.privateShare?.fromDefault).toBeUndefined();
    expect(made.lines[2]).toBe(other);
  });

  it('names the new line "Privat" when nothing is typed, and drops a typed or stored tax of the source', () => {
    const line = emptyLine({ amount: '76,77', tax: '12,80', taxTyped: true, taxStored: true });
    const made = split([line], 0, result(6397, 1280), '1,50');
    expect(made.lines[0]).toMatchObject({ tax: '', taxTyped: false, taxStored: false, rateTyped: true });
    expect(made.lines[1]?.description).toBe('Privat');
  });

  it('keeps a net line net where the two gross amounts add up to the cent', () => {
    const made = split([emptyLine({ amount: '100,00', mode: 'net', rate: '20', rateTyped: true })], 0, result(10_000, 2000), '1,20');
    expect(made.lines[0]).toMatchObject({ mode: 'net', amount: '99,00' });
    expect(grossOf(made.lines[0] as LineForm) + grossOf(made.lines[1] as LineForm)).toBe(12_000);
  });

  it('turns a net line into a gross one where no net gives the rest to the cent', () => {
    // 1,02 net is 1,22 gross; 0,23 off leaves 0,99, which no net gives at 20 % (0,82 gives 0,98 and 0,83 gives 1,00)
    const made = split([emptyLine({ amount: '1,02', mode: 'net', rate: '20', rateTyped: true })], 0, result(102, 20), '0,23');
    expect(made.lines[0]).toMatchObject({ mode: 'gross', amount: '0,99', rate: '20' });
  });

  it('adds up to the cent for every part of a net line at 20 %', () => {
    for (let part = 1; part < 122; part += 1) {
      const made = split([emptyLine({ amount: '1,02', mode: 'net', rate: '20', rateTyped: true })], 0, result(102, 20), format.amount(part));
      expect(grossOf(made.lines[0] as LineForm) + grossOf(made.lines[1] as LineForm)).toBe(122);
    }
  });

  it('adds up to the cent for every part of a gross line at 20 %', () => {
    for (let part = 1; part < 1000; part += 7) {
      const made = split([emptyLine({ amount: '10,00' })], 0, result(833, 167), format.amount(part));
      expect(grossOf(made.lines[0] as LineForm) + grossOf(made.lines[1] as LineForm)).toBe(1000);
    }
  });

  it.each([
    ['', 'amount'],
    ['viel', 'amount'],
    ['1.500', 'amount'],
    ['0', 'notPositive'],
    ['-1,50', 'notPositive'],
    ['76,77', 'tooLarge'],
    ['100', 'tooLarge'],
  ])('refuses %j as %s', (amount, problem) => {
    expect(splitPrivatePart([emptyLine({ amount: '76,77' })], 0, result(6398, 1279), typed(amount), format)).toEqual({ ok: false, problem });
  });

  it('refuses a line the server has not calculated', () => {
    expect(splitPrivatePart([emptyLine()], 0, undefined, typed('1,00'), format)).toEqual({ ok: false, problem: 'incomplete' });
  });
});

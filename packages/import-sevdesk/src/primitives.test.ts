import { describe, expect, it } from 'vitest';
import { subtractAmounts, sumAmounts, takePayment, type Amounts } from './allocate.js';
import { calendarDate, compareIds, idOf, parseBasisPoints, parseMinorUnits } from './decimal.js';

describe('decimal parsing', () => {
  it('reads amounts as integer minor units without floating point', () => {
    expect(parseMinorUnits('12.5')).toBe(1250);
    expect(parseMinorUnits('12')).toBe(1200);
    expect(parseMinorUnits('0.07')).toBe(7);
    expect(parseMinorUnits('-3.10')).toBe(-310);
    expect(parseMinorUnits('-0.00')).toBe(0);
    expect(parseMinorUnits(' 8.20 ')).toBe(820);
    expect(parseMinorUnits(8.2)).toBe(820);
    // 0.1 + 0.2 style traps: the digits are taken as they are
    expect(parseMinorUnits('1.15')).toBe(115);
    expect(parseMinorUnits('4.35')).toBe(435);
    expect(parseMinorUnits('90071992547409.91')).toBe(9007199254740991);
  });

  it('refuses what is not a plain amount', () => {
    for (const bad of ['', ' ', 'abc', '1e3', '1,5', '1.005', '--1', '1.', '.5', null, undefined, {}, [], true, Number.NaN, '90071992547409.92']) {
      expect(parseMinorUnits(bad), String(bad)).toBeNull();
    }
    // trailing zeros beyond the second decimal are no information lost
    expect(parseMinorUnits('1.2000')).toBe(120);
  });

  it('reads rates as basis points', () => {
    expect(parseBasisPoints('20')).toBe(2000);
    expect(parseBasisPoints('7.7')).toBe(770);
    expect(parseBasisPoints('0')).toBe(0);
    expect(parseBasisPoints('1000')).toBe(100_000);
    for (const bad of ['-1', '1001', 'x', '', null, '0.001']) expect(parseBasisPoints(bad), String(bad)).toBeNull();
  });

  it('takes the calendar date as printed, in the offset of the value', () => {
    expect(calendarDate('2024-03-05T00:00:00+01:00')).toBe('2024-03-05');
    expect(calendarDate('2024-12-31T23:30:00-05:00')).toBe('2024-12-31');
    expect(calendarDate('2024-03-05')).toBe('2024-03-05');
    for (const bad of ['2024-02-30T00:00:00+01:00', '24-03-05', '', null, 'x', '2024-13-01']) expect(calendarDate(bad), String(bad)).toBeNull();
  });

  it('reads ids from references and orders them numerically', () => {
    expect(idOf({ id: '12', objectName: 'Voucher' })).toBe('12');
    expect(idOf(12)).toBe('12');
    expect(idOf(null)).toBeNull();
    expect(idOf({})).toBeNull();
    expect(['10', '9', '100', 'b', 'a'].sort(compareIds)).toEqual(['9', '10', '100', 'a', 'b']);
  });
});

const position = (net: number, tax: number): Amounts => ({ net, tax, gross: net + tax });

describe('proportional allocation of a payment', () => {
  it('takes exactly what is open when the payment covers it', () => {
    const open = [position(4167, 833), position(4000, 400)];
    expect(takePayment(open, 9400)).toEqual(open);
  });

  it('splits the gross in proportion with the remainder to the largest fraction, tax rounded half away from zero', () => {
    const open = [position(4167, 833), position(4000, 400)]; // gross 5000 and 4400
    const parts = takePayment(open, 3100) as Amounts[];
    // 5000 * 3100 / 9400 = 1648.9..., 4400 * 3100 / 9400 = 1451.06...: the remainder goes to the first position
    expect(parts.map((p) => p.gross)).toEqual([1649, 1451]);
    expect(parts.map((p) => p.tax)).toEqual([Math.round((833 * 1649) / 5000), Math.round((400 * 1451) / 4400)]);
    for (const part of parts) expect(part.net + part.tax).toBe(part.gross);
    expect(sumAmounts(parts).gross).toBe(3100);
  });

  it('ties go to the earlier position', () => {
    const parts = takePayment([position(100, 0), position(100, 0)], 101) as Amounts[];
    expect(parts.map((p) => p.gross)).toEqual([51, 50]);
  });

  it('adds up to the document over any sequence of payments, to the cent, and never exceeds a position', () => {
    for (const payments of [[3100, 6300], [1, 9399], [9399, 1], [3133, 3133, 3134], [1, 1, 1, 9397], [4700, 4700], [5000, 4400]]) {
      let open = [position(4167, 833), position(4000, 400)];
      const taken = [];
      for (const payment of payments) {
        const parts = takePayment(open, payment) as Amounts[];
        expect(parts, JSON.stringify(payments)).not.toBeNull();
        expect(sumAmounts(parts).gross).toBe(payment);
        open = subtractAmounts(open, parts);
        for (const rest of open) {
          expect(Math.abs(rest.gross)).toBeGreaterThanOrEqual(0);
          expect(rest.net + rest.tax).toBe(rest.gross);
          expect(rest.gross).toBeGreaterThanOrEqual(0);
        }
        taken.push(parts);
      }
      const total = taken.flat().reduce((sum, p) => ({ net: sum.net + p.net, tax: sum.tax + p.tax, gross: sum.gross + p.gross }), { net: 0, tax: 0, gross: 0 });
      expect(total).toEqual({ net: 8167, tax: 1233, gross: 9400 });
      expect(open).toEqual([position(0, 0), position(0, 0)]);
    }
  });

  it('handles negative documents (credit notes) with the same rules', () => {
    const open = [position(-1000, -200), position(-500, 0)];
    const parts = takePayment(open, -600) as Amounts[];
    expect(sumAmounts(parts).gross).toBe(-600);
    for (const part of parts) {
      expect(part.net + part.tax).toBe(part.gross);
      expect(part.gross).toBeLessThanOrEqual(0);
    }
  });

  it('refuses what cannot be split', () => {
    const open = [position(1000, 200)];
    expect(takePayment(open, 1201)).toBeNull(); // more than open
    expect(takePayment(open, -100)).toBeNull(); // wrong sign
    expect(takePayment(open, 0)).toBeNull();
    expect(takePayment([position(0, 0)], 100)).toBeNull(); // nothing open
    const mixed = [position(1000, 200), position(-100, -20)];
    expect(takePayment(mixed, 500)).toBeNull(); // partial payment of mixed signs
    expect(takePayment(mixed, 1080)).toEqual(mixed); // the whole open amount is fine
  });

  it('survives amounts beyond 2^53 in the products', () => {
    const big = 4_000_000_000_000; // 40 billion in cents
    const parts = takePayment([position(big, 0), position(big, 0)], 7_999_999_999_999) as Amounts[];
    expect(sumAmounts(parts).gross).toBe(7_999_999_999_999);
  });
});

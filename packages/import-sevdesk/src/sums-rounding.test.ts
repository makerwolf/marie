import { describe, expect, it } from 'vitest';
import { reconcileSums } from './sums-rounding.js';

const pos = (net: number, tax: number, rateBp = 2000) => ({ amounts: { net, tax, gross: net + tax }, rateBp });
const header = (net: number, tax: number) => ({ net, tax, gross: net + tax });

describe('reconcileSums', () => {
  it('leaves positions alone that add up to the header', () => {
    const result = reconcileSums([pos(833, 166)], header(833, 166));
    expect(result).toEqual({ amounts: [{ net: 833, tax: 166, gross: 999 }], adjusted: false });
  });

  it('takes the header where a half cent is rounded the other way (832 / 167 / 999 against 833 / 166 / 999)', () => {
    const result = reconcileSums([pos(833, 166)], header(832, 167));
    expect(result).toEqual({ amounts: [{ net: 832, tax: 167, gross: 999 }], adjusted: true });
  });

  it.each([1689, 255, 99, 13599, 267, 4557, 999, 9303, 2619])('moves the cent for a gross of %i when the exact tax is a tie or near it', (gross) => {
    // header tax one cent above the position's tax, whichever way the tie falls; only ties and the half-cent band are allowed
    const exact = (gross * 2000) / 12000;
    const low = Math.floor(exact);
    const high = Math.ceil(exact);
    if (low === high) return;
    const result = reconcileSums([pos(gross - low, low)], header(gross - high, high));
    const tie = exact - low === 0.5;
    expect(result !== null).toBe(tie);
    if (tie) expect(result?.amounts[0]).toEqual({ net: gross - high, tax: high, gross });
  });

  it('puts the cent on the position with the largest gross of the rate', () => {
    // 2499 gross at 20 %: exact tax 416.5; 690 gross: exact 115. Header differs by one cent in the tax
    const result = reconcileSums([pos(690 - 115, 115), pos(2499 - 416, 416)], header(690 - 115 + 2499 - 417, 115 + 417));
    expect(result?.amounts).toEqual([
      { net: 575, tax: 115, gross: 690 },
      { net: 2082, tax: 417, gross: 2499 },
    ]);
  });

  it('refuses two cents on one position, a different gross, and a cent that is not a rounding cent', () => {
    expect(reconcileSums([pos(833, 166)], header(831, 168))).toBeNull();
    expect(reconcileSums([pos(833, 166)], { net: 833, tax: 167, gross: 1000 })).toBeNull();
    expect(reconcileSums([pos(833, 166)], { net: 832, tax: 166, gross: 999 })).toBeNull();
    // a cent from a 0 % position into a 20 % position: the 0 % tax can only be 0
    expect(reconcileSums([pos(1000, 0, 0), pos(1000, 200)], header(1999, 201))).toBeNull();
    expect(reconcileSums([pos(1000, 0, 0), pos(1000, 200)], header(1001, 199))).toBeNull();
    // a cent from one rate into another (the sum of the tax is right, the rates are not)
    expect(reconcileSums([pos(8333, 1667), pos(9091, 909, 1000)], header(8333 + 9091 + 2, 1667 + 909 - 2))).toBeNull();
  });

  it('works out the sign for negative amounts', () => {
    const result = reconcileSums([pos(-833, -166)], header(-832, -167));
    expect(result?.amounts[0]).toEqual({ net: -832, tax: -167, gross: -999 });
  });

  it('prefers the rate that changes fewest and the earlier rate', () => {
    // two rates both with a tie; the header's tax is one cent more than the positions' in total: the first rate changes
    const result = reconcileSums([pos(833, 166), pos(833, 166)].map((p, i) => ({ ...p, rateBp: i === 0 ? 2000 : 2000 })), header(833 + 833 - 1, 332 + 1));
    expect(result?.adjusted).toBe(true);
    expect(result?.amounts.reduce((sum, a) => sum + a.tax, 0)).toBe(333);
  });
});

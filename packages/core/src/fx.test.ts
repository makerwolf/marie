import { describe, expect, it } from 'vitest';
import { convertToBase, deriveRate, minorUnitExponent } from './money.js';

describe('minorUnitExponent', () => {
  it('knows the currencies that do not have two digits', () => {
    expect(minorUnitExponent('EUR')).toBe(2);
    expect(minorUnitExponent('USD')).toBe(2);
    expect(minorUnitExponent('JPY')).toBe(0);
    expect(minorUnitExponent('KRW')).toBe(0);
    expect(minorUnitExponent('KWD')).toBe(3);
    expect(minorUnitExponent('BHD')).toBe(3);
    expect(minorUnitExponent('XXX')).toBe(2);
  });
});

describe('convertToBase', () => {
  it('divides by the rate (foreign units per base unit) and rounds half away from zero', () => {
    expect(convertToBase(10850, 'USD', 'EUR', '1.0850')).toBe(10000); // 108.50 USD = 100.00 EUR
    expect(convertToBase(10000, 'USD', 'EUR', '1.0850')).toBe(9217); // 92.1659...
    expect(convertToBase(-10000, 'USD', 'EUR', '1.0850')).toBe(-9217);
    expect(convertToBase(0, 'USD', 'EUR', '1.0850')).toBe(0);
    expect(convertToBase(150, 'USD', 'EUR', '2')).toBe(75);
    expect(convertToBase(151, 'USD', 'EUR', '2')).toBe(76); // 75.5 rounds up
    expect(convertToBase(-151, 'USD', 'EUR', '2')).toBe(-76);
    expect(convertToBase(1, 'USD', 'EUR', '3')).toBe(0);
  });

  it('honours the minor units of both currencies', () => {
    expect(convertToBase(16000, 'JPY', 'EUR', '160.00')).toBe(10000); // 16 000 yen = 100.00 EUR
    expect(convertToBase(10000, 'EUR', 'JPY', '0.0062500')).toBe(16000); // 100.00 EUR at 0.00625 EUR per yen is 16 000 yen
    expect(convertToBase(30000, 'KWD', 'EUR', '0.33')).toBe(9091); // 30.000 KWD / 0.33 = 90.909...
  });

  it('does not lose precision on large amounts', () => {
    expect(convertToBase(9_000_000_000_000, 'USD', 'EUR', '1.00000000')).toBe(9_000_000_000_000);
  });

  it('rejects malformed rates and unsafe amounts', () => {
    expect(() => convertToBase(100, 'USD', 'EUR', '0')).toThrow(RangeError);
    expect(() => convertToBase(100, 'USD', 'EUR', '-1.2')).toThrow(RangeError);
    expect(() => convertToBase(100, 'USD', 'EUR', '1,2')).toThrow(RangeError);
    expect(() => convertToBase(1.5, 'USD', 'EUR', '1.2')).toThrow(RangeError);
  });
});

describe('deriveRate', () => {
  it('gives the rate with eight decimals', () => {
    expect(deriveRate(10850, 'USD', 10000, 'EUR')).toBe('1.08500000');
    expect(deriveRate(10000, 'USD', 9217, 'EUR')).toBe('1.08495172');
    expect(deriveRate(16000, 'JPY', 10000, 'EUR')).toBe('160.00000000');
    expect(deriveRate(1, 'USD', 100000, 'EUR')).toBe('0.00001000');
  });

  it('converts back to the same base amount', () => {
    const rate = deriveRate(12345, 'USD', 11111, 'EUR');
    expect(convertToBase(12345, 'USD', 'EUR', rate)).toBe(11111);
  });

  it('wants positive amounts', () => {
    expect(() => deriveRate(0, 'USD', 100, 'EUR')).toThrow(RangeError);
    expect(() => deriveRate(100, 'USD', -5, 'EUR')).toThrow(RangeError);
  });
});

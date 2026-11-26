import { describe, expect, it } from 'vitest';
import { basisPointsToInput, isQuantityText, minorToInput, parseMoneyText, parsePercentText } from './moneyInput';

describe('amounts as typed', () => {
  it('reads the usual ways to write an amount', () => {
    expect(parseMoneyText('12,50')).toEqual({ ok: true, minor: 1250 });
    expect(parseMoneyText('12.50')).toEqual({ ok: true, minor: 1250 });
    expect(parseMoneyText('1.234,56')).toEqual({ ok: true, minor: 123_456 });
    expect(parseMoneyText('1,234.56')).toEqual({ ok: true, minor: 123_456 });
    expect(parseMoneyText('1.234.567')).toEqual({ ok: true, minor: 123_456_700 });
    expect(parseMoneyText('7')).toEqual({ ok: true, minor: 700 });
    expect(parseMoneyText('7,5 €')).toEqual({ ok: true, minor: 750 });
    expect(parseMoneyText('0,05')).toEqual({ ok: true, minor: 5 });
  });

  it('refuses what could mean two things, and what is not an amount', () => {
    expect(parseMoneyText('1.234')).toEqual({ ok: false, code: 'ambiguous' });
    expect(parseMoneyText('1,234')).toEqual({ ok: false, code: 'ambiguous' });
    expect(parseMoneyText('')).toEqual({ ok: false, code: 'empty' });
    expect(parseMoneyText('abc')).toEqual({ ok: false, code: 'invalid' });
    expect(parseMoneyText('12,5x')).toEqual({ ok: false, code: 'invalid' });
    expect(parseMoneyText('12,505')).toEqual({ ok: false, code: 'ambiguous' });
    expect(parseMoneyText('12,5055')).toEqual({ ok: false, code: 'tooMany' });
    expect(parseMoneyText('-5')).toEqual({ ok: false, code: 'invalid' });
  });

  it('reads percentages into basis points', () => {
    expect(parsePercentText('10')).toEqual({ ok: true, basisPoints: 1000 });
    expect(parsePercentText('7,5 %')).toEqual({ ok: true, basisPoints: 750 });
    expect(parsePercentText('12.25')).toEqual({ ok: true, basisPoints: 1225 });
    expect(parsePercentText('0')).toEqual({ ok: false, code: 'range' });
    expect(parsePercentText('101')).toEqual({ ok: false, code: 'range' });
    expect(parsePercentText('x')).toEqual({ ok: false, code: 'invalid' });
    expect(parsePercentText('')).toEqual({ ok: false, code: 'empty' });
  });

  it('checks quantities and writes stored values back into inputs', () => {
    expect(isQuantityText('1,5')).toBe(true);
    expect(isQuantityText('0')).toBe(false);
    expect(isQuantityText('1.2345')).toBe(false);
    expect(minorToInput(123_456, 'de-AT')).toBe('1234,56');
    expect(minorToInput(5, 'en')).toBe('0.05');
    expect(basisPointsToInput(1000, 'de-AT')).toBe('10');
    expect(basisPointsToInput(750, 'en')).toBe('7.5');
  });
});

import { describe, expect, it } from 'vitest';
import { derivedRate, parseRateText } from './fxModel';

describe('parseRateText', () => {
  it('reads a comma or a point and keeps up to 8 decimals', () => {
    expect(parseRateText('1,0850')).toEqual({ ok: true, rate: '1.0850' });
    expect(parseRateText(' 1.085 ')).toEqual({ ok: true, rate: '1.085' });
    expect(parseRateText('0,00667123')).toEqual({ ok: true, rate: '0.00667123' });
  });
  it('refuses empty, zero, too many decimals and text', () => {
    expect(parseRateText('')).toEqual({ ok: false, code: 'empty' });
    expect(parseRateText('0')).toEqual({ ok: false, code: 'zero' });
    expect(parseRateText('0,0')).toEqual({ ok: false, code: 'zero' });
    expect(parseRateText('1,123456789')).toEqual({ ok: false, code: 'invalid' });
    expect(parseRateText('1.2.3')).toEqual({ ok: false, code: 'invalid' });
    expect(parseRateText('-1')).toEqual({ ok: false, code: 'invalid' });
    expect(parseRateText('abc')).toEqual({ ok: false, code: 'invalid' });
  });
});

describe('derivedRate', () => {
  it('USD 108.50 for EUR 100.00 is 1.085', () => {
    expect(derivedRate(10_850, 'USD', 10_000, 'EUR')).toBe('1.08500000');
  });
  it('rounds half up at the eighth decimal', () => {
    expect(derivedRate(100, 'USD', 300, 'EUR')).toBe('0.33333333');
    expect(derivedRate(200, 'USD', 300, 'EUR')).toBe('0.66666667');
  });
  it('knows currencies without minor units', () => {
    // JPY 16 000 (no decimals) for EUR 100.00: 160 yen for 1 euro
    expect(derivedRate(16_000, 'JPY', 10_000, 'EUR')).toBe('160.00000000');
  });
  it('is null for amounts that are not positive', () => {
    expect(derivedRate(0, 'USD', 100, 'EUR')).toBeNull();
    expect(derivedRate(100, 'USD', -5, 'EUR')).toBeNull();
  });
});

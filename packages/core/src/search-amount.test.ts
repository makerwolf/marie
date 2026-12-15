import { describe, expect, it } from 'vitest';
import { searchAmountOf } from './search-amount.js';

describe('searchAmountOf', () => {
  it('reads what the amount fields read', () => {
    expect(searchAmountOf('49,90')).toBe(4990);
    expect(searchAmountOf('49.90')).toBe(4990);
    expect(searchAmountOf('49,9')).toBe(4990);
    expect(searchAmountOf('120')).toBe(12000);
    expect(searchAmountOf('1.234,56')).toBe(123456);
    expect(searchAmountOf('1,234.56')).toBe(123456);
    expect(searchAmountOf('1.234.567')).toBe(123456700);
  });

  it('keeps an ambiguous word and anything else as text', () => {
    for (const word of ['1.234', '1,234', 'Müller', 'RE-2026-12', '-49,90', '49,901', '12,', '', '1.23.4', '1234567890']) {
      expect(searchAmountOf(word), word).toBeUndefined();
    }
  });
});

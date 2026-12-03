import { describe, expect, it } from 'vitest';
import { yearsText } from './assetModel';

describe('assetModel', () => {
  it('formats useful-life years with the locale decimal sign', () => {
    expect(yearsText(2.5, 'de-AT')).toBe('2,5');
    expect(yearsText(2.5, 'en')).toBe('2.5');
    expect(yearsText(4, 'de-AT')).toBe('4');
  });
});

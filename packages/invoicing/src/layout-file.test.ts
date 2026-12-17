import { describe, expect, it } from 'vitest';
import { freeLayoutName, resolveFonts } from './layout-file.js';

describe('freeLayoutName', () => {
  it('numbers a name that is taken and never returns a taken one, also for a name of 71 to 80 characters', () => {
    const long = 'L'.repeat(75);
    expect(freeLayoutName(long, [], 'MARIE Standard')).toBe(long);
    const second = freeLayoutName(long, [long], 'MARIE Standard');
    expect(second).not.toBe(long);
    expect(second.length).toBeLessThanOrEqual(80);
    expect(freeLayoutName(long, [long, second], 'MARIE Standard')).not.toBe(second);
    expect(freeLayoutName('  Mein Layout ', ['mein layout'], 'MARIE Standard')).toBe('Mein Layout (2)');
    expect(freeLayoutName('marie standard', [], 'MARIE Standard')).toBe('marie standard (2)');
    expect(freeLayoutName('   ', [], 'MARIE Standard')).toBe('Layout');
  });
});

describe('resolveFonts', () => {
  it('leaves a layout whose type is null, a list or missing alone instead of throwing', () => {
    for (const type of [null, [], 'x', undefined]) {
      expect(() => resolveFonts({ type }, {}, new Map())).not.toThrow();
    }
    expect(resolveFonts({ type: { baseFont: 'inter' } }, {}, new Map()).layout).toEqual({ type: { baseFont: 'inter' } });
  });
});

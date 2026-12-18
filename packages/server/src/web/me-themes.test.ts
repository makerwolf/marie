import { describe, expect, it } from 'vitest';
import { themeFileName, themeRefOf } from './me-themes.js';

describe('themeFileName', () => {
  it('makes an ASCII file name from the theme name', () => {
    expect(themeFileName('Wald')).toBe('wald.marie-theme.json');
    expect(themeFileName('  Hoher Kontrast / Nacht! ')).toBe('hoher-kontrast-nacht.marie-theme.json');
    expect(themeFileName('Größe über Äcker')).toBe('grosse-uber-acker.marie-theme.json');
    expect(themeFileName('日本語')).toBe('theme.marie-theme.json');
    expect(themeFileName('a'.repeat(60))).toBe(`${'a'.repeat(40)}.marie-theme.json`);
  });
});

describe('themeRefOf', () => {
  it('decodes a percent-encoded reference and refuses a broken one as unknown', () => {
    expect(themeRefOf('builtin%3Aforest')).toBe('builtin:forest');
    expect(() => themeRefOf('%E0%A4%A')).toThrow(/No such theme/u);
  });
});

import { BUILTIN_THEMES, paletteCssValues, resolveTheme, type Palette } from '@marie/shared-ui/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyThemeToRoot, effectiveMode, fixedModeOf, parseThemeCopy, type ThemeColors } from './themeColors';

const forest = resolveTheme(BUILTIN_THEMES.forest);
const FOREST: ThemeColors = { light: forest.light as Palette, dark: forest.dark as Palette };
const LIGHT_ONLY: ThemeColors = { light: forest.light as Palette };

beforeEach(() => {
  document.head.innerHTML = '<meta name="theme-color" content="#fbfaf8" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#141311" media="(prefers-color-scheme: dark)">';
});
afterEach(() => {
  const root = document.documentElement;
  root.removeAttribute('style');
  root.removeAttribute('data-theme');
  root.removeAttribute('data-theme-chosen');
});

const root = (): HTMLElement => document.documentElement;
const metas = (): string[] => Array.from(document.querySelectorAll('meta[name="theme-color"]'), (meta) => meta.getAttribute('content') ?? '');

describe('the browser copy of a theme', () => {
  it('reads what init.js reads: standard, complete palettes, nothing else', () => {
    expect(parseThemeCopy(undefined)).toBeUndefined();
    expect(parseThemeCopy('standard')).toBe('standard');
    expect(parseThemeCopy(JSON.stringify(FOREST))).toEqual(FOREST);
    expect(parseThemeCopy(JSON.stringify(LIGHT_ONLY))).toEqual(LIGHT_ONLY);
    expect(parseThemeCopy('not json')).toBeUndefined();
    expect(parseThemeCopy('{}')).toBeUndefined();
    expect(parseThemeCopy('[]')).toBeUndefined();
    expect(parseThemeCopy(JSON.stringify({ ...FOREST, name: 'Wald' }))).toBeUndefined();
  });

  it('ignores a copy as a whole when one value or token name is wrong', () => {
    const bad = (change: (palette: Record<string, string>) => void): string | undefined => {
      const palette = { ...(forest.light as Palette) } as Record<string, string>;
      change(palette);
      return JSON.stringify({ light: palette });
    };
    expect(parseThemeCopy(bad((p) => (p['accent'] = 'red')))).toBeUndefined();
    expect(parseThemeCopy(bad((p) => (p['accent'] = 'url(x)')))).toBeUndefined();
    expect(parseThemeCopy(bad((p) => (p['accent'] = '#12345')))).toBeUndefined();
    expect(parseThemeCopy(bad((p) => (p['accent'] = '#1f6b3aff')))).toBeUndefined();
    expect(parseThemeCopy(bad((p) => (p['backdrop'] = '#00000099')))).toEqual({ light: { ...forest.light, backdrop: '#00000099' } });
    expect(parseThemeCopy(bad((p) => (p['unknown'] = '#000000')))).toBeUndefined();
    expect(parseThemeCopy(bad((p) => delete p['text']))).toBeUndefined();
  });
});

describe('the mode of a theme', () => {
  it('follows the person with two palettes and is fixed with one', () => {
    expect(fixedModeOf(FOREST)).toBeUndefined();
    expect(fixedModeOf(LIGHT_ONLY)).toBe('light');
    expect(fixedModeOf('standard')).toBeUndefined();
    expect(effectiveMode(FOREST, 'system', true)).toBe('dark');
    expect(effectiveMode(FOREST, 'system', false)).toBe('light');
    expect(effectiveMode(FOREST, 'light', true)).toBe('light');
    expect(effectiveMode(LIGHT_ONLY, 'dark', true)).toBe('light');
  });
});

describe('applying a copy to the page', () => {
  it('nothing chosen: no attribute, no properties, the mode as before', () => {
    applyThemeToRoot(root(), undefined, 'system', false);
    expect(root().hasAttribute('data-theme-chosen')).toBe(false);
    expect(root().hasAttribute('data-theme')).toBe(false);
    expect(root().style.length).toBe(0);
    applyThemeToRoot(root(), undefined, 'dark', false);
    expect(root().dataset['theme']).toBe('dark');
  });

  it('standard chosen: the attribute, no properties', () => {
    applyThemeToRoot(root(), 'standard', 'system', true);
    expect(root().hasAttribute('data-theme-chosen')).toBe(true);
    expect(root().style.length).toBe(0);
    expect(root().hasAttribute('data-theme')).toBe(false);
  });

  it('a theme sets its palette through the CSSOM and the effective mode', () => {
    applyThemeToRoot(root(), FOREST, 'system', true);
    expect(root().hasAttribute('data-theme-chosen')).toBe(true);
    expect(root().dataset['theme']).toBe('dark');
    for (const [name, value] of Object.entries(paletteCssValues(forest.dark as Palette, 'dark'))) expect(root().style.getPropertyValue(name), name).toBe(value);
    expect(root().hasAttribute('style')).toBe(true);
    applyThemeToRoot(root(), FOREST, 'light', true);
    expect(root().dataset['theme']).toBe('light');
    expect(root().style.getPropertyValue('--accent')).toBe((forest.light as Palette).accent);
  });

  it('keeps the colour of the browser bar equal to the background in use, and gives the old ones back', () => {
    applyThemeToRoot(root(), FOREST, 'dark', false);
    expect(metas()).toEqual([(forest.dark as Palette).bg, (forest.dark as Palette).bg]);
    applyThemeToRoot(root(), undefined, 'system', false);
    expect(metas()).toEqual(['#fbfaf8', '#141311']);
  });

  it('a theme with one palette ignores the mode choice; changing the theme removes the old properties', () => {
    applyThemeToRoot(root(), LIGHT_ONLY, 'dark', true);
    expect(root().dataset['theme']).toBe('light');
    applyThemeToRoot(root(), 'standard', 'system', false);
    expect(root().style.length).toBe(0);
    expect(root().style.getPropertyValue('--accent')).toBe('');
  });
});

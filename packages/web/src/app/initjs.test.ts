// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUILTIN_THEMES, paletteCssValues, resolveTheme, type Palette, type ThemeMode } from '@marie/shared-ui/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(resolve(__dirname, '../../public/init.js'), 'utf8');
const runInit = (): void => {
  new Function(SOURCE)();
};
const root = (): HTMLElement => document.documentElement;
const forest = resolveTheme(BUILTIN_THEMES.forest);
const COPY = JSON.stringify({ light: forest.light, dark: forest.dark });

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML = '<meta name="theme-color" content="#fbfaf8" media="(prefers-color-scheme: light)">';
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const name of ['style', 'data-theme', 'data-theme-chosen', 'lang']) root().removeAttribute(name);
});

describe('init.js', () => {
  it.each(['light', 'dark'] as ThemeMode[])('sets what paletteCssValues gives for a built-in theme (%s)', (mode) => {
    localStorage.setItem('marie.themeColors', COPY);
    localStorage.setItem('marie.theme', mode);
    runInit();
    expect(root().hasAttribute('data-theme-chosen')).toBe(true);
    expect(root().dataset['theme']).toBe(mode);
    const expected = paletteCssValues(forest[mode] as Palette, mode);
    expect(Object.keys(expected)).toHaveLength(20);
    for (const [name, value] of Object.entries(expected)) expect(root().style.getPropertyValue(name), name).toBe(value);
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe((forest[mode] as Palette).bg);
  });

  it('follows the system when the person chose no mode', () => {
    localStorage.setItem('marie.themeColors', COPY);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    runInit();
    expect(root().dataset['theme']).toBe('dark');
    expect(root().style.getPropertyValue('--bg')).toBe((forest.dark as Palette).bg);
  });

  it('a theme with one palette fixes the mode', () => {
    localStorage.setItem('marie.themeColors', JSON.stringify({ light: forest.light }));
    localStorage.setItem('marie.theme', 'dark');
    runInit();
    expect(root().dataset['theme']).toBe('light');
  });

  it('standard chosen: the attribute and nothing else', () => {
    localStorage.setItem('marie.themeColors', 'standard');
    runInit();
    expect(root().hasAttribute('data-theme-chosen')).toBe(true);
    expect(root().style.length).toBe(0);
  });

  it('nothing stored: no attribute, no properties', () => {
    runInit();
    expect(root().hasAttribute('data-theme-chosen')).toBe(false);
    expect(root().style.length).toBe(0);
  });

  it.each([
    ['not json', 'oops'],
    ['an unknown token', JSON.stringify({ light: { ...forest.light, evil: '#000000' } })],
    ['a colour that is not #rrggbb', JSON.stringify({ light: { ...forest.light, accent: 'url(https://evil.example/x)' } })],
    ['an unknown top key', JSON.stringify({ light: forest.light, name: 'x' })],
    ['an incomplete palette', JSON.stringify({ light: { bg: '#ffffff' } })],
  ])('ignores %s as a whole', (_name, raw) => {
    localStorage.setItem('marie.themeColors', raw);
    runInit();
    expect(root().hasAttribute('data-theme-chosen')).toBe(false);
    expect(root().style.length).toBe(0);
  });

  it('still sets the language', () => {
    localStorage.setItem('marie.locale', 'en');
    runInit();
    expect(root().getAttribute('lang')).toBe('en');
  });
});

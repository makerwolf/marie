import { BUILTIN_THEMES, resolveTheme, type Palette } from '@marie/shared-ui/browser';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useTheme } from './theme';
import type { ThemeColors } from './themeColors';

const forest = resolveTheme(BUILTIN_THEMES.forest);
const FOREST: ThemeColors = { light: forest.light as Palette, dark: forest.dark as Palette };
const root = (): HTMLElement => document.documentElement;

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  for (const name of ['style', 'data-theme', 'data-theme-chosen']) root().removeAttribute(name);
});

function Probe() {
  const { setThemeCopy, setChoice } = useTheme();
  return (
    <>
      <button onClick={() => setThemeCopy(FOREST)}>forest</button>
      <button onClick={() => setThemeCopy(undefined)}>none</button>
      <button onClick={() => setChoice('dark')}>dark</button>
    </>
  );
}

describe('ThemeProvider and themes', () => {
  it('applies the browser copy at start', () => {
    localStorage.setItem('marie.themeColors', JSON.stringify(FOREST));
    render(<ThemeProvider><Probe /></ThemeProvider>);
    expect(root().hasAttribute('data-theme-chosen')).toBe(true);
    expect(root().style.getPropertyValue('--accent')).toBe((forest.light as Palette).accent);
  });

  it('writes the copy when the theme changes, applies the mode choice and drops the copy for nothing', () => {
    render(<ThemeProvider><Probe /></ThemeProvider>);
    act(() => screen.getByText('forest').click());
    expect(JSON.parse(localStorage.getItem('marie.themeColors') as string)).toEqual(FOREST);
    act(() => screen.getByText('dark').click());
    expect(root().dataset['theme']).toBe('dark');
    expect(root().style.getPropertyValue('--bg')).toBe((forest.dark as Palette).bg);
    act(() => screen.getByText('none').click());
    expect(localStorage.getItem('marie.themeColors')).toBeNull();
    expect(root().hasAttribute('data-theme-chosen')).toBe(false);
    expect(root().style.getPropertyValue('--bg')).toBe('');
  });

  it('applies a copy written in another tab, and ignores a bad one', () => {
    render(<ThemeProvider><Probe /></ThemeProvider>);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'marie.themeColors', newValue: JSON.stringify(FOREST) })));
    expect(root().style.getPropertyValue('--accent')).toBe((forest.light as Palette).accent);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'marie.themeColors', newValue: '{"light":{"bg":"red"}}' })));
    expect(root().hasAttribute('data-theme-chosen')).toBe(false);
  });

  it('follows the system for "as the system" while the page is open', () => {
    let listener: (() => void) | undefined;
    const query = { matches: false, addEventListener: (_: string, fn: () => void) => (listener = fn), removeEventListener: () => undefined };
    vi.stubGlobal('matchMedia', () => query);
    localStorage.setItem('marie.themeColors', JSON.stringify(FOREST));
    render(<ThemeProvider><Probe /></ThemeProvider>);
    expect(root().dataset['theme']).toBe('light');
    query.matches = true;
    act(() => listener?.());
    expect(root().dataset['theme']).toBe('dark');
  });
});

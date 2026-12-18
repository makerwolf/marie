import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_THEMES,
  BUILTIN_THEME_KEYS,
  CONTRAST_PAIRS,
  STANDARD_DARK,
  STANDARD_LIGHT,
  THEME_TOKENS,
  contrastProblems,
  contrastRatio,
  paletteCssValues,
  parseThemeFile,
  resolveTheme,
  type ThemeFile,
} from './theme.js';

const css = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');

/** The declarations of the block that starts with `header` (first occurrence after `after`). */
function declarations(header: string, after = 0): Record<string, string> {
  const start = css.indexOf(`${header} {`, after);
  expect(start, `block "${header}"`).toBeGreaterThanOrEqual(0);
  const body = css.slice(start + header.length + 2, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[a-z-]+):\s*([^;]+);/gu)].map((m) => [m[1] as string, (m[2] as string).trim()]));
}

const themeValues = (record: Record<string, string>): Record<string, string> => {
  const copy: Record<string, string> = {};
  for (const token of THEME_TOKENS) copy[`--${token}`] = record[`--${token}`] as string;
  return copy;
};

/** `rgb(29 28 26 / 45%)` and `#1d1c1a73` are the same colour up to the rounding of the opacity. */
function backdropParts(value: string): { rgb: string; percent: number } {
  const fn = /^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/u.exec(value);
  if (fn !== null) return { rgb: `${fn[1]} ${fn[2]} ${fn[3]}`, percent: Number(fn[4]) };
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/u.exec(value);
  expect(hex, value).not.toBeNull();
  const [, r, g, b, a] = hex as unknown as string[];
  return { rgb: `${parseInt(r as string, 16)} ${parseInt(g as string, 16)} ${parseInt(b as string, 16)}`, percent: Math.round((parseInt(a as string, 16) / 255) * 100) };
}

function expectSameAsCss(actual: Record<string, string>, fromCss: Record<string, string>): void {
  const { '--backdrop': wantBackdrop, ...want } = themeValues(fromCss);
  const { '--backdrop': gotBackdrop, ...got } = actual;
  expect(got).toEqual(want);
  expect(backdropParts(gotBackdrop as string)).toEqual(backdropParts(wantBackdrop as string));
}

describe('the standard palettes and tokens.css', () => {
  it('light equals the values of :root', () => {
    expectSameAsCss(paletteCssValues(STANDARD_LIGHT, 'light'), declarations(':root'));
  });

  it('dark equals both dark blocks', () => {
    const dark = paletteCssValues(STANDARD_DARK, 'dark');
    expectSameAsCss(dark, declarations(":root:not([data-theme='light'])"));
    expectSameAsCss(dark, declarations(":root[data-theme='dark']"));
  });

  it('the high-contrast palettes equal the three blocks under prefers-contrast: more', () => {
    const hc = resolveTheme(BUILTIN_THEMES['high-contrast']);
    const light = paletteCssValues(hc.light!, 'light');
    const dark = paletteCssValues(hc.dark!, 'dark');
    expect(themeValues(declarations(':root:not([data-theme-chosen])'))).toEqual(light);
    expect(themeValues(declarations(":root:not([data-theme='light']):not([data-theme-chosen])"))).toEqual(dark);
    expect(themeValues(declarations(":root[data-theme='dark']:not([data-theme-chosen])"))).toEqual(dark);
    expect(css).toContain('@media (prefers-contrast: more)');
  });

  it('the css has every colour token the module knows', () => {
    const rootNames = Object.keys(declarations(':root'));
    for (const token of THEME_TOKENS) expect(rootNames).toContain(`--${token}`);
  });
});

describe('contrast', () => {
  it('computes WCAG ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  it('every pair of the list is met by the standard palettes (none had to be left out)', () => {
    expect(CONTRAST_PAIRS.length).toBe(18 + 2 + 8 + 4);
    expect(contrastProblems(resolveTheme(BUILTIN_THEMES.standard))).toEqual([]);
  });

  it('every built-in theme passes, in both modes', () => {
    expect(BUILTIN_THEME_KEYS).toEqual(['standard', 'high-contrast', 'forest', 'graphite']);
    for (const key of BUILTIN_THEME_KEYS) {
      const resolved = resolveTheme(BUILTIN_THEMES[key]);
      expect(resolved.light, key).toBeDefined();
      expect(resolved.dark, key).toBeDefined();
      expect(contrastProblems(resolved), key).toEqual([]);
    }
  });

  it('the built-in files are valid theme files', () => {
    for (const key of BUILTIN_THEME_KEYS) expect(parseThemeFile(BUILTIN_THEMES[key]).ok, key).toBe(true);
  });

  it('high contrast has 7:1 for text, muted text, accent and the status colours on all three surfaces', () => {
    const hc = resolveTheme(BUILTIN_THEMES['high-contrast']);
    for (const palette of [hc.light!, hc.dark!]) {
      for (const fg of ['text', 'text-muted', 'accent', 'danger', 'ok', 'warn'] as const) {
        for (const bg of ['bg', 'surface', 'surface-sunken'] as const) {
          expect(contrastRatio(palette[fg], palette[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(7);
        }
      }
    }
  });

  it('names the failing pairs with the ratio found and needed, per mode', () => {
    const parsed = parseThemeFile({ format: 'marie-theme', version: 1, name: 'Pale', light: { text: '#cccccc' }, dark: { accent: '#101010' } });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const problems = contrastProblems(resolveTheme(parsed.theme));
    expect(problems).toContainEqual({ mode: 'light', foreground: 'text', background: 'bg', ratio: 1.53, needed: 4.5 });
    expect(problems.some((p) => p.mode === 'dark' && p.foreground === 'accent')).toBe(true);
  });

  it('checks only the modes the theme has', () => {
    const resolved = resolveTheme({ format: 'marie-theme', version: 1, name: 'Light only', light: {} });
    expect(resolved.dark).toBeUndefined();
    expect(contrastProblems(resolved)).toEqual([]);
  });
});

describe('parseThemeFile', () => {
  const valid: ThemeFile = { format: 'marie-theme', version: 1, name: ' Wald ', light: { accent: '#1F6B3A', bg: '#faf9f5' }, dark: { accent: '#7fd39a', backdrop: '#00000080' } };
  const codes = (input: unknown): string[] => {
    const parsed = parseThemeFile(input);
    return parsed.ok ? [] : parsed.problems.map((p) => `${p.code}:${p.path}`);
  };

  it('reads a short file, trims the name and lowercases the colours', () => {
    const parsed = parseThemeFile(valid);
    expect(parsed).toEqual({ ok: true, theme: { format: 'marie-theme', version: 1, name: 'Wald', light: { accent: '#1f6b3a', bg: '#faf9f5' }, dark: { accent: '#7fd39a', backdrop: '#00000080' } } });
  });

  it('completes missing tokens from the standard palette of the same mode', () => {
    const parsed = parseThemeFile(valid);
    if (!parsed.ok) throw new Error('expected a theme');
    const resolved = resolveTheme(parsed.theme);
    expect(resolved.light?.accent).toBe('#1f6b3a');
    expect(resolved.light?.text).toBe(STANDARD_LIGHT.text);
    expect(resolved.dark?.text).toBe(STANDARD_DARK.text);
  });

  it('refuses what is not a theme file', () => {
    expect(codes(null)).toEqual(['not_object:']);
    expect(codes([])).toEqual(['not_object:']);
    expect(codes('x')).toEqual(['not_object:']);
    expect(codes({ ...valid, format: 'layout' })).toContain('format:format');
    expect(codes({ ...valid, version: 2 })).toContain('version:version');
    expect(codes({ ...valid, version: '1' })).toContain('version:version');
  });

  it('refuses a bad name', () => {
    expect(codes({ ...valid, name: '   ' })).toContain('name:name');
    expect(codes({ ...valid, name: 'x'.repeat(61) })).toContain('name:name');
    expect(codes({ ...valid, name: 5 })).toContain('name:name');
    expect(parseThemeFile({ ...valid, name: 'x'.repeat(60) }).ok).toBe(true);
    const { name: _name, ...without } = valid;
    expect(codes(without)).toContain('name:name');
  });

  it('needs a palette, and objects as palettes', () => {
    expect(codes({ format: 'marie-theme', version: 1, name: 'A' })).toEqual(['no_palette:']);
    expect(codes({ format: 'marie-theme', version: 1, name: 'A', light: [] })).toEqual(['palette_not_object:light']);
    expect(codes({ format: 'marie-theme', version: 1, name: 'A', dark: null })).toEqual(['palette_not_object:dark']);
    expect(parseThemeFile({ format: 'marie-theme', version: 1, name: 'A', dark: {} }).ok).toBe(true);
  });

  it('refuses unknown keys anywhere', () => {
    expect(codes({ ...valid, extra: 1 })).toEqual(['unknown_key:extra']);
    expect(codes({ ...valid, light: { accent: '#112233', guide: '#112233' } })).toEqual(['unknown_key:light.guide']);
    expect(codes({ ...valid, dark: { __proto__x: '#112233' } })).toEqual(['unknown_key:dark.__proto__x']);
  });

  it('reads colours as #rrggbb only; backdrop also #rrggbbaa', () => {
    for (const bad of ['red', '#fff', '#12345', '#1234567', 'rgb(0 0 0)', 'url(x)', '#12345g', '', 5, null, '#11223344']) {
      expect(codes({ ...valid, light: { accent: bad } }), String(bad)).toEqual(['bad_color:light.accent']);
    }
    expect(codes({ ...valid, dark: { shadow: '#11223344' } })).toEqual(['bad_color:dark.shadow']);
    expect(codes({ ...valid, dark: { backdrop: '#1122' } })).toEqual(['bad_color:dark.backdrop']);
    expect(parseThemeFile({ ...valid, dark: { backdrop: '#112233' } }).ok).toBe(true);
  });

  it('reports every problem at once', () => {
    expect(codes({ format: 'x', version: 3, name: '', light: { accent: 'blue', nope: '#000000' } }).sort()).toEqual(
      ['bad_color:light.accent', 'format:format', 'name:name', 'unknown_key:light.nope', 'version:version'].sort(),
    );
  });
});

describe('paletteCssValues', () => {
  it('builds the shadow with the opacities of the mode and leaves the backdrop as stated', () => {
    const light = paletteCssValues(STANDARD_LIGHT, 'light');
    expect(light['--shadow']).toBe('0 1px 2px rgb(29 28 26 / 8%), 0 8px 24px rgb(29 28 26 / 10%)');
    expect(light['--backdrop']).toBe('#1d1c1a73');
    expect(paletteCssValues(STANDARD_DARK, 'dark')['--shadow']).toBe('0 1px 2px rgb(0 0 0 / 40%), 0 8px 24px rgb(0 0 0 / 50%)');
    expect(Object.keys(light)).toHaveLength(THEME_TOKENS.length);
  });
});

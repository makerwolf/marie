/**
 * Themes (ADR-0061): a theme is a file of colours. This module is the one place that knows the format, reads it strictly,
 * completes it, checks its contrast and holds the built-in themes. It has no Node dependency: the browser app and the server use it.
 */

/** The colour tokens of a palette, in the order of `tokens.css`. `--guide` is not part of a theme. */
export const THEME_TOKENS = [
  'bg',
  'surface',
  'surface-sunken',
  'line',
  'line-strong',
  'text',
  'text-muted',
  'accent',
  'accent-hover',
  'on-accent',
  'accent-soft',
  'danger',
  'danger-soft',
  'ok',
  'ok-soft',
  'warn',
  'warn-soft',
  'focus',
  'shadow',
  'backdrop',
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];
export type ThemeMode = 'light' | 'dark';

/** A complete palette: every token has a value. */
export type Palette = Readonly<Record<ThemeToken, string>>;

export interface ThemeFile {
  readonly format: 'marie-theme';
  readonly version: 1;
  readonly name: string;
  readonly light?: Readonly<Partial<Record<ThemeToken, string>>>;
  readonly dark?: Readonly<Partial<Record<ThemeToken, string>>>;
}

/** A theme with both palettes completed from the standard palettes; a mode the file does not hold stays absent. */
export interface ResolvedTheme {
  readonly name: string;
  readonly light?: Palette;
  readonly dark?: Palette;
}

export const THEME_FORMAT = 'marie-theme';
export const THEME_VERSION = 1;
export const THEME_FILE_MAX_BYTES = 16 * 1024;
export const THEME_NAME_MAX = 60;
export const THEMES_PER_PERSON = 20;

export type ThemeProblemCode =
  | 'not_object'
  | 'format'
  | 'version'
  | 'name'
  | 'no_palette'
  | 'palette_not_object'
  | 'unknown_key'
  | 'bad_color';

export interface ThemeProblem {
  readonly code: ThemeProblemCode;
  /** Where: `format`, `name`, `light`, `dark.accent`, … */
  readonly path: string;
  readonly message: string;
}

export type ParsedTheme = { readonly ok: true; readonly theme: ThemeFile } | { readonly ok: false; readonly problems: readonly ThemeProblem[] };

const TOKEN_SET: ReadonlySet<string> = new Set(THEME_TOKENS);
const HEX6 = /^#[0-9a-fA-F]{6}$/u;
const HEX6_OR_8 = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u;
const TOP_KEYS: ReadonlySet<string> = new Set(['format', 'version', 'name', 'light', 'dark']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePalette(mode: ThemeMode, input: unknown, problems: ThemeProblem[]): Partial<Record<ThemeToken, string>> | undefined {
  if (!isRecord(input)) {
    problems.push({ code: 'palette_not_object', path: mode, message: `"${mode}" must be an object of colours.` });
    return undefined;
  }
  const out: Partial<Record<ThemeToken, string>> = {};
  for (const [key, value] of Object.entries(input)) {
    const path = `${mode}.${key}`;
    if (!TOKEN_SET.has(key)) {
      problems.push({ code: 'unknown_key', path, message: `"${key}" is not a colour of a theme.` });
      continue;
    }
    const token = key as ThemeToken;
    const pattern = token === 'backdrop' ? HEX6_OR_8 : HEX6;
    if (typeof value !== 'string' || !pattern.test(value)) {
      problems.push({
        code: 'bad_color',
        path,
        message: token === 'backdrop' ? `"${path}" must be #rrggbb or #rrggbbaa.` : `"${path}" must be a colour as #rrggbb.`,
      });
      continue;
    }
    out[token] = value.toLowerCase();
  }
  return out;
}

/** Reads a theme file strictly: a wrong shape, an unknown key or any colour that is not `#rrggbb` (`backdrop`: also `#rrggbbaa`) is a problem. */
export function parseThemeFile(input: unknown): ParsedTheme {
  if (!isRecord(input)) {
    return { ok: false, problems: [{ code: 'not_object', path: '', message: 'A theme file is a JSON object.' }] };
  }
  const problems: ThemeProblem[] = [];
  for (const key of Object.keys(input)) {
    if (!TOP_KEYS.has(key)) problems.push({ code: 'unknown_key', path: key, message: `"${key}" is not a key of a theme file.` });
  }
  if (input['format'] !== THEME_FORMAT) problems.push({ code: 'format', path: 'format', message: `"format" must be "${THEME_FORMAT}".` });
  if (input['version'] !== THEME_VERSION) problems.push({ code: 'version', path: 'version', message: `"version" must be ${THEME_VERSION}.` });
  const rawName = input['name'];
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (typeof rawName !== 'string' || name.length < 1 || [...name].length > THEME_NAME_MAX) {
    problems.push({ code: 'name', path: 'name', message: `"name" must be 1 to ${THEME_NAME_MAX} characters.` });
  }
  const light = input['light'] === undefined ? undefined : parsePalette('light', input['light'], problems);
  const dark = input['dark'] === undefined ? undefined : parsePalette('dark', input['dark'], problems);
  if (input['light'] === undefined && input['dark'] === undefined) {
    problems.push({ code: 'no_palette', path: '', message: 'A theme needs "light", "dark" or both.' });
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    theme: { format: THEME_FORMAT, version: THEME_VERSION, name, ...(light !== undefined && { light }), ...(dark !== undefined && { dark }) },
  };
}

// --- contrast --------------------------------------------------------------------------------------------------------

const SURFACES: readonly ThemeToken[] = ['bg', 'surface', 'surface-sunken'];
const TEXT_COLOURS: readonly ThemeToken[] = ['text', 'text-muted', 'accent', 'danger', 'ok', 'warn'];
const SOFT: ReadonlyArray<readonly [ThemeToken, ThemeToken]> = [
  ['accent', 'accent-soft'],
  ['danger', 'danger-soft'],
  ['ok', 'ok-soft'],
  ['warn', 'warn-soft'],
];

export interface ContrastPair {
  readonly foreground: ThemeToken;
  readonly background: ThemeToken;
  /** 4.5 for text (WCAG 1.4.3), 3 for borders and the focus ring (1.4.11). */
  readonly needed: number;
}

/** The pairs of ADR-0061 section 3. */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  ...TEXT_COLOURS.flatMap((foreground) => SURFACES.map((background) => ({ foreground, background, needed: 4.5 }))),
  { foreground: 'on-accent', background: 'accent', needed: 4.5 },
  { foreground: 'on-accent', background: 'accent-hover', needed: 4.5 },
  ...SOFT.flatMap(([own, soft]) => [
    { foreground: 'text' as const, background: soft, needed: 4.5 },
    { foreground: own, background: soft, needed: 4.5 },
  ]),
  ...(['line-strong', 'focus'] as const).flatMap((foreground) => (['bg', 'surface'] as const).map((background) => ({ foreground, background, needed: 3 }))),
];

export interface ContrastProblem {
  readonly mode: ThemeMode;
  readonly foreground: ThemeToken;
  readonly background: ThemeToken;
  /** Found, rounded down to two decimals. */
  readonly ratio: number;
  readonly needed: number;
}

function channel(hex: string, at: number): number {
  const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of `#rrggbb`. */
export function relativeLuminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

/** WCAG contrast ratio of two `#rrggbb` colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function contrastProblemsOf(mode: ThemeMode, palette: Palette, pairs: readonly ContrastPair[]): ContrastProblem[] {
  const found: ContrastProblem[] = [];
  for (const pair of pairs) {
    const ratio = contrastRatio(palette[pair.foreground], palette[pair.background]);
    if (ratio < pair.needed) {
      found.push({ mode, foreground: pair.foreground, background: pair.background, ratio: Math.floor(ratio * 100) / 100, needed: pair.needed });
    }
  }
  return found;
}

/** The pairs of the completed palettes that miss their ratio, per mode present in the theme. `backdrop` and `shadow` are not checked. */
export function contrastProblems(resolved: ResolvedTheme): ContrastProblem[] {
  return [
    ...(resolved.light === undefined ? [] : contrastProblemsOf('light', resolved.light, CONTRAST_PAIRS)),
    ...(resolved.dark === undefined ? [] : contrastProblemsOf('dark', resolved.dark, CONTRAST_PAIRS)),
  ];
}

// --- built-in themes -------------------------------------------------------------------------------------------------

function file(name: string, light: Palette, dark: Palette): ThemeFile {
  return { format: THEME_FORMAT, version: THEME_VERSION, name, light, dark };
}

export const STANDARD_LIGHT: Palette = {
  bg: '#fbfaf8',
  surface: '#ffffff',
  'surface-sunken': '#f3f1ed',
  line: '#dedbd4',
  'line-strong': '#8d8a82',
  text: '#1d1c1a',
  'text-muted': '#5a5853',
  accent: '#2563eb',
  'accent-hover': '#1d4ed8',
  'on-accent': '#ffffff',
  'accent-soft': '#eaf1ff',
  danger: '#a8281f',
  'danger-soft': '#fbeceb',
  ok: '#1f6b3a',
  'ok-soft': '#e8f3ec',
  warn: '#7a4b00',
  'warn-soft': '#fbf1dc',
  focus: '#2563eb',
  shadow: '#1d1c1a',
  backdrop: '#1d1c1a73',
};

export const STANDARD_DARK: Palette = {
  bg: '#141311',
  surface: '#1c1b19',
  'surface-sunken': '#100f0e',
  line: '#34322e',
  'line-strong': '#85827a',
  text: '#ecebe6',
  'text-muted': '#a8a59d',
  accent: '#7ab4ff',
  'accent-hover': '#9cc6ff',
  'on-accent': '#0b1a33',
  'accent-soft': '#16294a',
  danger: '#ff8a80',
  'danger-soft': '#3a1d1b',
  ok: '#7fd39a',
  'ok-soft': '#17301f',
  warn: '#f0b95a',
  'warn-soft': '#382a0e',
  focus: '#7ab4ff',
  shadow: '#000000',
  backdrop: '#00000099',
};

const HC_LIGHT: Palette = {
  bg: '#ffffff',
  surface: '#ffffff',
  'surface-sunken': '#f0f0f0',
  line: '#767676',
  'line-strong': '#4d4d4d',
  text: '#000000',
  'text-muted': '#3d3d3d',
  accent: '#0a3cc7',
  'accent-hover': '#082e99',
  'on-accent': '#ffffff',
  'accent-soft': '#e6edff',
  danger: '#8a0000',
  'danger-soft': '#ffe9e7',
  ok: '#0b5a24',
  'ok-soft': '#e3f4e8',
  warn: '#5c3500',
  'warn-soft': '#fff0cf',
  focus: '#0a3cc7',
  shadow: '#000000',
  backdrop: '#000000b3',
};

const HC_DARK: Palette = {
  bg: '#000000',
  surface: '#121212',
  'surface-sunken': '#000000',
  line: '#6b6b6b',
  'line-strong': '#bdbdbd',
  text: '#ffffff',
  'text-muted': '#d0d0d0',
  accent: '#8fc1ff',
  'accent-hover': '#b5d6ff',
  'on-accent': '#000000',
  'accent-soft': '#0d2650',
  danger: '#ffa39b',
  'danger-soft': '#3d0f0c',
  ok: '#8ee6a6',
  'ok-soft': '#0e3a1a',
  warn: '#ffd27a',
  'warn-soft': '#402c00',
  focus: '#ffdd33',
  shadow: '#000000',
  backdrop: '#000000cc',
};

const FOREST_LIGHT: Palette = {
  bg: '#f8f6ef',
  surface: '#fffdf8',
  'surface-sunken': '#eeeadc',
  line: '#d8d3c0',
  'line-strong': '#85806c',
  text: '#1f2a1f',
  'text-muted': '#55594b',
  accent: '#2e6b3d',
  'accent-hover': '#245530',
  'on-accent': '#ffffff',
  'accent-soft': '#e3efdf',
  danger: '#9b2c22',
  'danger-soft': '#f8e8e3',
  ok: '#3f6212',
  'ok-soft': '#ecf1dc',
  warn: '#7a4b00',
  'warn-soft': '#f9efd5',
  focus: '#2e6b3d',
  shadow: '#1f2a1f',
  backdrop: '#1f2a1f73',
};

const FOREST_DARK: Palette = {
  bg: '#121612',
  surface: '#1a201a',
  'surface-sunken': '#0e110e',
  line: '#2f382f',
  'line-strong': '#7c8a7a',
  text: '#e8eee4',
  'text-muted': '#a7b3a2',
  accent: '#86d49b',
  'accent-hover': '#a6e3b7',
  'on-accent': '#0a1f10',
  'accent-soft': '#173321',
  danger: '#ff8f80',
  'danger-soft': '#3a1e1a',
  ok: '#b5d66b',
  'ok-soft': '#25300f',
  warn: '#f0b95a',
  'warn-soft': '#382a0e',
  focus: '#86d49b',
  shadow: '#000000',
  backdrop: '#00000099',
};

const GRAPHITE_LIGHT: Palette = {
  bg: '#f6f6f6',
  surface: '#ffffff',
  'surface-sunken': '#ececec',
  line: '#d6d6d6',
  'line-strong': '#858585',
  text: '#1a1a1a',
  'text-muted': '#555555',
  accent: '#3d4651',
  'accent-hover': '#2a323b',
  'on-accent': '#ffffff',
  'accent-soft': '#e8eaed',
  danger: '#a8281f',
  'danger-soft': '#fbeceb',
  ok: '#1f6b3a',
  'ok-soft': '#e8f3ec',
  warn: '#7a4b00',
  'warn-soft': '#fbf1dc',
  focus: '#3d4651',
  shadow: '#1a1a1a',
  backdrop: '#1a1a1a73',
};

const GRAPHITE_DARK: Palette = {
  bg: '#121212',
  surface: '#1b1b1b',
  'surface-sunken': '#0d0d0d',
  line: '#333333',
  'line-strong': '#858585',
  text: '#ebebeb',
  'text-muted': '#a6a6a6',
  accent: '#b8c0ca',
  'accent-hover': '#d3d9e0',
  'on-accent': '#111111',
  'accent-soft': '#2a2f36',
  danger: '#ff8a80',
  'danger-soft': '#3a1d1b',
  ok: '#7fd39a',
  'ok-soft': '#17301f',
  warn: '#f0b95a',
  'warn-soft': '#382a0e',
  focus: '#b8c0ca',
  shadow: '#000000',
  backdrop: '#00000099',
};

/** MARIE's own four themes, in the format of a theme file. The names are English here; the web app shows German and English names by key. */
export const BUILTIN_THEMES = {
  standard: file('Standard', STANDARD_LIGHT, STANDARD_DARK),
  'high-contrast': file('High contrast', HC_LIGHT, HC_DARK),
  forest: file('Forest', FOREST_LIGHT, FOREST_DARK),
  graphite: file('Graphite', GRAPHITE_LIGHT, GRAPHITE_DARK),
} as const satisfies Record<string, ThemeFile>;

export type BuiltinThemeKey = keyof typeof BUILTIN_THEMES;
export const BUILTIN_THEME_KEYS = Object.keys(BUILTIN_THEMES) as readonly BuiltinThemeKey[];

export function isBuiltinThemeKey(key: string): key is BuiltinThemeKey {
  return Object.hasOwn(BUILTIN_THEMES, key);
}

// --- completing and writing out --------------------------------------------------------------------------------------

/** A token that the file leaves out takes the value of the standard palette of the same mode. */
export function resolveTheme(theme: ThemeFile): ResolvedTheme {
  return {
    name: theme.name,
    ...(theme.light !== undefined && { light: { ...STANDARD_LIGHT, ...theme.light } }),
    ...(theme.dark !== undefined && { dark: { ...STANDARD_DARK, ...theme.dark } }),
  };
}

function rgbOf(hex: string): string {
  return `${Number.parseInt(hex.slice(1, 3), 16)} ${Number.parseInt(hex.slice(3, 5), 16)} ${Number.parseInt(hex.slice(5, 7), 16)}`;
}

/** The custom properties of a palette (`--bg`, …, `--shadow`, `--backdrop`), for a script that sets them through the CSSOM. */
export function paletteCssValues(palette: Palette, mode: ThemeMode): Record<string, string> {
  const values: Record<string, string> = {};
  for (const token of THEME_TOKENS) {
    if (token !== 'shadow') values[`--${token}`] = palette[token];
  }
  const rgb = rgbOf(palette.shadow);
  const [near, far] = mode === 'light' ? ['8%', '10%'] : ['40%', '50%'];
  values['--shadow'] = `0 1px 2px rgb(${rgb} / ${near}), 0 8px 24px rgb(${rgb} / ${far})`;
  return values;
}

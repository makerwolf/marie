/**
 * Colours of a chosen theme in the page (ADR-0061): the browser's copy of them, how it is read, and how it reaches `<html>`.
 * The content security policy allows `style-src 'self'`, so the colours go in through the CSSOM (`style.setProperty`) only.
 * `public/init.js` does the same before the first paint in plain ES5; a test holds the two equal.
 */
import { THEME_TOKENS, paletteCssValues, type Palette, type ThemeMode } from '@marie/shared-ui/browser';
import { readStored, writeStored } from '../lib/storage';

export const COLORS_KEY = 'marie.themeColors';

/** The palettes of the chosen theme, completed; a mode the theme does not hold is absent. */
export interface ThemeColors {
  readonly light?: Palette;
  readonly dark?: Palette;
}

/** `undefined`: nothing chosen. `'standard'`: MARIE's standard chosen on purpose (it stays what `tokens.css` says). */
export type ThemeCopy = ThemeColors | 'standard' | undefined;

const HEX6 = /^#[0-9a-fA-F]{6}$/u;
const HEX6_OR_8 = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u;

function readPalette(input: unknown): Palette | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== THEME_TOKENS.length) return undefined;
  const palette: Record<string, string> = {};
  for (const token of THEME_TOKENS) {
    const value = record[token];
    if (typeof value !== 'string' || !(token === 'backdrop' ? HEX6_OR_8 : HEX6).test(value)) return undefined;
    palette[token] = value;
  }
  return palette as unknown as Palette;
}

/** Any other content than the known token names with their strict values is ignored as a whole. */
export function parseThemeCopy(raw: string | undefined): ThemeCopy {
  if (raw === undefined) return undefined;
  if (raw === 'standard') return 'standard';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== 'light' && key !== 'dark')) return undefined;
  const light = record['light'] === undefined ? undefined : readPalette(record['light']);
  const dark = record['dark'] === undefined ? undefined : readPalette(record['dark']);
  if ((record['light'] !== undefined && light === undefined) || (record['dark'] !== undefined && dark === undefined)) return undefined;
  if (light === undefined && dark === undefined) return undefined;
  return { ...(light !== undefined && { light }), ...(dark !== undefined && { dark }) };
}

export function readThemeCopy(): ThemeCopy {
  return parseThemeCopy(readStored(COLORS_KEY));
}

export function writeThemeCopy(copy: ThemeCopy): void {
  if (copy === undefined) writeStored(COLORS_KEY, undefined);
  else writeStored(COLORS_KEY, copy === 'standard' ? 'standard' : JSON.stringify(copy));
}

export function sameCopy(a: ThemeCopy, b: ThemeCopy): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The one mode a theme with a single palette has; `undefined` when the person's choice counts. */
export function fixedModeOf(copy: ThemeCopy): ThemeMode | undefined {
  if (copy === undefined || copy === 'standard') return undefined;
  if (copy.light !== undefined && copy.dark === undefined) return 'light';
  if (copy.dark !== undefined && copy.light === undefined) return 'dark';
  return undefined;
}

/** `choice`: the person's mode choice of this browser. A theme with one palette ignores it. */
export function effectiveMode(colors: ThemeColors, choice: 'system' | 'light' | 'dark', systemDark: boolean): ThemeMode {
  const fixed = fixedModeOf(colors);
  if (fixed !== undefined) return fixed;
  if (choice === 'light' || choice === 'dark') return choice;
  return systemDark ? 'dark' : 'light';
}

const PROPERTIES = [...THEME_TOKENS.map((token) => `--${token}`)];

/** The page's own colour of a meta tag is kept in `data-original`, also by init.js, which may have changed the tag before the app starts. */
function setMetaThemeColor(root: HTMLElement, colour: string | undefined): void {
  for (const meta of root.ownerDocument.querySelectorAll('meta[name="theme-color"]')) {
    if (!meta.hasAttribute('data-original')) meta.setAttribute('data-original', meta.getAttribute('content') ?? '');
    meta.setAttribute('content', colour ?? (meta.getAttribute('data-original') as string));
  }
}

/** Puts the copy and the person's mode choice on `<html>`. */
export function applyThemeToRoot(root: HTMLElement, copy: ThemeCopy, modeChoice: 'system' | 'light' | 'dark', systemDark: boolean): void {
  for (const name of PROPERTIES) root.style.removeProperty(name);
  root.style.removeProperty('--shadow');
  if (copy === undefined) {
    delete root.dataset['themeChosen'];
  } else {
    root.dataset['themeChosen'] = '';
  }
  if (copy === undefined || copy === 'standard') {
    if (modeChoice === 'system') delete root.dataset['theme'];
    else root.dataset['theme'] = modeChoice;
    setMetaThemeColor(root, undefined);
    return;
  }
  const mode = effectiveMode(copy, modeChoice, systemDark);
  root.dataset['theme'] = mode;
  const palette = copy[mode] as Palette;
  for (const [name, value] of Object.entries(paletteCssValues(palette, mode))) root.style.setProperty(name, value);
  setMetaThemeColor(root, palette.bg);
}

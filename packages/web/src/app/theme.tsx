import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ThemeMode } from '@marie/shared-ui/browser';
import { readStored, writeStored } from '../lib/storage';
import { COLORS_KEY, applyThemeToRoot, fixedModeOf, parseThemeCopy, readThemeCopy, sameCopy, writeThemeCopy, type ThemeCopy } from './themeColors';

/** `system` follows the operating system; `light` and `dark` are the manual switch. Stored only in this browser. */
export type ThemeChoice = 'system' | 'light' | 'dark';
export const THEME_CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark'];

const STORAGE_KEY = 'marie.theme';

export function readThemeChoice(): ThemeChoice {
  const stored = readStored(STORAGE_KEY);
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

interface ThemeValue {
  readonly choice: ThemeChoice;
  readonly setChoice: (choice: ThemeChoice) => void;
  /** The colours of the chosen theme (ADR-0061); nothing chosen when `undefined`. */
  readonly themeCopy: ThemeCopy;
  /** Applies the colours of a theme and keeps this browser's copy of them. Called after the themes of the person are loaded or the choice changes. */
  readonly setThemeCopy: (copy: ThemeCopy) => void;
  /** The one mode of a theme with a single palette: the choice light / dark / system does not count then. */
  readonly fixedMode: ThemeMode | undefined;
}

const ThemeContext = createContext<ThemeValue | undefined>(undefined);

const DARK_QUERY = '(prefers-color-scheme: dark)';

function systemIsDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoiceState] = useState<ThemeChoice>(readThemeChoice);
  const [themeCopy, setCopyState] = useState<ThemeCopy>(readThemeCopy);
  const [systemDark, setSystemDark] = useState(systemIsDark);
  useEffect(() => applyThemeToRoot(document.documentElement, themeCopy, choice, systemDark), [choice, themeCopy, systemDark]);
  // "As the system" follows the system while the page is open.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DARK_QUERY);
    const onChange = (): void => setSystemDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  // The mode and the theme chosen in another tab apply here as well.
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === STORAGE_KEY) setChoiceState(event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'system');
      if (event.key === COLORS_KEY) setCopyState(parseThemeCopy(event.newValue ?? undefined));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const setChoice = useCallback((next: ThemeChoice) => {
    setChoiceState(next);
    writeStored(STORAGE_KEY, next === 'system' ? undefined : next);
  }, []);
  const setThemeCopy = useCallback((next: ThemeCopy) => {
    setCopyState((current) => (sameCopy(current, next) ? current : next));
    writeThemeCopy(next);
  }, []);
  const fixedMode = fixedModeOf(themeCopy);
  const value = useMemo(() => ({ choice, setChoice, themeCopy, setThemeCopy, fixedMode }), [choice, setChoice, themeCopy, setThemeCopy, fixedMode]);
  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): ThemeValue {
  const value = use(ThemeContext);
  if (value === undefined) throw new Error('useTheme needs a ThemeProvider.');
  return value;
}

import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { readStored, writeStored } from '../lib/storage';
import { LOCALES, type Locale } from './format';
import { createTranslator, type Translator } from './translator';

export { LOCALES, type Locale } from './format';
export type { MessageKey, MessageValues, Translator } from './translator';

const STORAGE_KEY = 'marie.locale';

/** Stored choice first, then the browser's languages (German or English); anything else gets German, the first language of the product. */
export function detectLocale(stored: string | undefined, browserLanguages: readonly string[]): Locale {
  if (stored !== undefined && (LOCALES as readonly string[]).includes(stored)) return stored as Locale;
  for (const language of browserLanguages) {
    const primary = language.toLowerCase().split('-')[0];
    if (primary === 'de') return 'de-AT';
    if (primary === 'en') return 'en';
  }
  return 'de-AT';
}

interface I18nValue extends Translator {
  readonly setLocale: (locale: Locale) => void;
}

const I18nContext = createContext<I18nValue | undefined>(undefined);

export function I18nProvider({ children, initialLocale }: { children: ReactNode; initialLocale?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(
    () => initialLocale ?? detectLocale(readStored(STORAGE_KEY), globalThis.navigator?.languages ?? []),
  );
  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    writeStored(STORAGE_KEY, next);
  }, []);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  // The language chosen in another tab applies here as well.
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === STORAGE_KEY && event.newValue !== null) setLocaleState(detectLocale(event.newValue, []));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const value = useMemo<I18nValue>(() => ({ ...createTranslator(locale), setLocale }), [locale, setLocale]);
  return <I18nContext value={value}>{children}</I18nContext>;
}

export function useI18n(): I18nValue {
  const value = use(I18nContext);
  if (value === undefined) throw new Error('useI18n needs an I18nProvider.');
  return value;
}

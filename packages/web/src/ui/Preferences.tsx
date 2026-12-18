import { useId } from 'react';
import { THEME_CHOICES, useTheme, type ThemeChoice } from '../app/theme';
import { LOCALES, useI18n, type Locale } from '../i18n';

const LOCALE_NAME: Record<Locale, string> = { 'de-AT': 'Deutsch (Österreich)', en: 'English' };

/** Language switch. The names are in their own language on purpose: a person who cannot read the current one must still find his. */
export function LanguageSelect({ hideLabel = false }: { hideLabel?: boolean }) {
  const { t, locale, setLocale } = useI18n();
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : undefined}>
        {t('prefs.language')}
      </label>
      <select id={id} className="select" value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
        {LOCALES.map((value) => (
          <option key={value} value={value} lang={value}>
            {LOCALE_NAME[value]}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The mode: light, dark or as the system. A theme with one palette fixes the mode; `explainFixed` then disables the select and
 * `describedBy` names the sentence that says why (the settings page). Elsewhere (the sign-in page) the select stays as it is.
 */
export function ThemeSelect({ hideLabel = false, explainFixed = false, describedBy }: { hideLabel?: boolean; explainFixed?: boolean; describedBy?: string }) {
  const { t } = useI18n();
  const { choice, setChoice, fixedMode } = useTheme();
  const id = useId();
  const label: Record<ThemeChoice, string> = { system: t('prefs.theme.system'), light: t('prefs.theme.light'), dark: t('prefs.theme.dark') };
  const fixed = explainFixed && fixedMode !== undefined;
  return (
    <div className="field">
      <label htmlFor={id} className={hideLabel ? 'visually-hidden' : undefined}>
        {t('prefs.theme')}
      </label>
      <select id={id} className="select" value={fixed ? fixedMode : choice} disabled={fixed} {...(describedBy !== undefined && { 'aria-describedby': describedBy })} onChange={(event) => setChoice(event.target.value as ThemeChoice)}>
        {THEME_CHOICES.map((value) => (
          <option key={value} value={value}>
            {label[value]}
          </option>
        ))}
      </select>
    </div>
  );
}

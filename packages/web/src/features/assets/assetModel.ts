import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';

/** The name of an asset class in the current language, from the classes of the country module; the key while they are not loaded. */
export function useAssetClassName(): (key: string) => string {
  const { locale } = useI18n();
  const classes = useCommandQuery('asset.classes', {}, { staleTime: 10 * 60_000 });
  return (key) => {
    const found = classes.data?.classes.find((candidate) => candidate.key === key);
    return found === undefined ? key : (found.labels[locale] ?? Object.values(found.labels)[0] ?? key);
  };
}

/** Years as shown: a half year with the decimal sign of the language (`2,5` / `2.5`). */
export function yearsText(years: number, locale: string): string {
  return String(years).replace('.', locale === 'en' ? '.' : ',');
}

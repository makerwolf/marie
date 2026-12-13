import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { ListFilterOptions } from '../filters';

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

/** The register keeps its year; it is narrowed by the acquisition cost only (ADR-0053). No period, no direction. */
export const ASSET_FILTER_OPTIONS: ListFilterOptions = { amount: true };

/** The years offered: the current one and the five before, and the year asked for if it lies outside. */
export function yearChoices(selected: number, thisYear: number): number[] {
  const years = Array.from({ length: 7 }, (_, index) => thisYear + 1 - index);
  if (!years.includes(selected)) years.push(selected);
  return years.sort((a, b) => b - a);
}

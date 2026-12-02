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

export interface DisposalPreview {
  /** The depreciation of the disposal year that the disposal would post; 0 when it stands already. */
  readonly depreciation: number;
  readonly depreciationPosted: boolean;
  /** What is left after it and becomes an expense (E 1a line 9210). */
  readonly bookValue: number;
}

interface PreviewAsset {
  readonly cost: number;
  readonly inServiceDate: string;
  readonly usefulLifeYears: number;
  readonly plan: readonly { year: number; amount: number; remainingValue: number; posted: { amount: number } | null }[];
}

const roundDiv = (a: number, b: number): number => Math.round(a / b);

/**
 * What a disposal on a date would post, read from the plan the detail already has and the half-year rule of the country
 * (`asset.classes`). A preview only: the server decides at booking. The rule for the year of the disposal is an assumption (Q-62 a):
 * the same half-year rule as in the year of putting into service. Null for a date before the asset was put into service.
 */
export function disposalPreview(asset: PreviewAsset, date: string, halfYear: { fullYearUpToMonth: number; fullYearUpToDay: number }): DisposalPreview | null {
  if (date < asset.inServiceDate) return null;
  const year = Number(date.slice(0, 4));
  const row = asset.plan.find((candidate) => candidate.year === year);
  if (row?.posted !== undefined && row.posted !== null) return { depreciation: 0, depreciationPosted: true, bookValue: Math.max(0, row.remainingValue) };
  const before = asset.plan.filter((candidate) => candidate.year < year).at(-1);
  const remaining = before?.remainingValue ?? asset.cost;
  if (remaining <= 0) return { depreciation: 0, depreciationPosted: false, bookValue: 0 };
  let full: boolean;
  if (asset.inServiceDate.slice(0, 4) === date.slice(0, 4)) {
    const month = (iso: string): number => Number(iso.slice(5, 7));
    const day = (iso: string): number => Number(iso.slice(8, 10));
    const elapsed = month(date) - month(asset.inServiceDate) - (day(date) < day(asset.inServiceDate) ? 1 : 0);
    full = elapsed >= halfYear.fullYearUpToMonth;
  } else {
    const month = Number(date.slice(5, 7));
    const day = Number(date.slice(8, 10));
    full = month > halfYear.fullYearUpToMonth || (month === halfYear.fullYearUpToMonth && day > halfYear.fullYearUpToDay);
  }
  const amount = full ? roundDiv(asset.cost, asset.usefulLifeYears) : roundDiv(asset.cost, 2 * asset.usefulLifeYears);
  const depreciation = Math.min(amount, remaining);
  return { depreciation, depreciationPosted: false, bookValue: Math.max(0, remaining - depreciation) };
}

/** Years as shown: a half year with the decimal sign of the language (`2,5` / `2.5`). */
export function yearsText(years: number, locale: string): string {
  return String(years).replace('.', locale === 'en' ? '.' : ',');
}

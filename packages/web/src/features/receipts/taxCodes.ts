import { useQuery } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import type { Translator } from '../../i18n';

export type TaxCodeInfo = CommandOutput<'tax_code.list'>['codes'][number];

/**
 * The codes a purchase can carry on a date: those with an input side. The list comes from the country module through the
 * server; the screen adds no tax knowledge. The date is the one the booking uses to pick the code (service end or issue date).
 */
export function useTaxCodes(on: string): { codes: readonly TaxCodeInfo[]; isPending: boolean } {
  const query = useQuery({ ...commandQuery('tax_code.list', { on }, 10 * 60_000), placeholderData: (previous) => previous });
  const codes = (query.data?.codes ?? []).filter((code) => code.direction === 'input' || code.direction === 'both');
  return { codes, isPending: query.isPending };
}

/**
 * A name for a code in the current language: the module has no labels, so the app names the codes it knows and otherwise
 * builds one from what the module says (category, rate). The key is always shown next to it where there is room.
 */
export function taxCodeLabel(i18n: Translator, code: Pick<TaxCodeInfo, 'key' | 'category' | 'rateBp' | 'inputDeductible'>): string {
  const named = `taxcode.${code.key}`;
  const category = `taxcat.${code.category}`;
  const base = i18n.has(named) ? i18n.t(named) : i18n.has(category) ? i18n.t(category) : code.category;
  const rate = i18n.percentBp(code.rateBp);
  return code.inputDeductible ? `${base} · ${rate}` : `${base} · ${rate} · ${i18n.t('taxcode.notDeductible')}`;
}

/** The rates to offer as one-click chips: the distinct rates of the codes, highest first. */
export function chipRates(codes: readonly TaxCodeInfo[]): number[] {
  const rates = new Set<number>(codes.filter((code) => code.category === 'taxable' || code.rateBp === 0).map((code) => code.rateBp));
  rates.add(0);
  return [...rates].sort((a, b) => b - a);
}

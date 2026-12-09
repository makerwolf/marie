import { useQuery } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import type { Translator } from '../../i18n';

export type TaxCodeInfo = CommandOutput<'tax_code.list'>['codes'][number];

/**
 * The codes a receipt can carry on a date: for an expense those with an input side, for an income receipt (ADR-0045) those with
 * an output side. The list comes from the country module through the server; the screen adds no tax knowledge. The date is the
 * one the booking uses to pick the code (service end or issue date).
 */
export function useTaxCodes(on: string, direction: 'expense' | 'income' = 'expense'): { codes: readonly TaxCodeInfo[]; isPending: boolean } {
  const query = useQuery({ ...commandQuery('tax_code.list', { on }, 10 * 60_000), placeholderData: (previous) => previous });
  const side = direction === 'income' ? 'output' : 'input';
  const codes = (query.data?.codes ?? []).filter((code) => code.direction === side || code.direction === 'both');
  return { codes, isPending: query.isPending };
}

/**
 * The name of a code in the current language: the country module's own label (it knows what its codes are called). A module that
 * has no label for the language gets the first one it has, and a code without labels is shown by its key.
 */
export function taxCodeLabel(i18n: Pick<Translator, 'locale'>, code: Pick<TaxCodeInfo, 'key' | 'labels'>): string {
  return code.labels[i18n.locale] ?? Object.values(code.labels)[0] ?? code.key;
}

/** The rates to offer as one-click chips: the distinct rates of the codes, highest first. */
export function chipRates(codes: readonly TaxCodeInfo[]): number[] {
  const rates = new Set<number>(codes.filter((code) => code.category === 'taxable' || code.rateBp === 0).map((code) => code.rateBp));
  rates.add(0);
  return [...rates].sort((a, b) => b - a);
}

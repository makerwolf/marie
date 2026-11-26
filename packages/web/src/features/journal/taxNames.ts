import { useQueries } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';
import type { Translator } from '../../i18n';

/**
 * The names of tax codes, from the country module (`tax_code.list`), for the dates an entry's lines refer to. Returns a function
 * from a code key and a date to the name in the current language; before the answer is in, or for a key the module does not know on
 * that date, it returns undefined and the caller shows what it has.
 */
export function useTaxCodeNames(i18n: Pick<Translator, 'locale'>, dates: readonly string[]): (key: string, date: string) => string | undefined {
  const distinct = [...new Set(dates)].sort();
  const results = useQueries({ queries: distinct.map((on) => commandQuery('tax_code.list', { on }, 10 * 60_000)) });
  const byDate = new Map<string, Map<string, string>>();
  distinct.forEach((on, index) => {
    const codes = results[index]?.data?.codes ?? [];
    byDate.set(on, new Map(codes.map((code) => [code.key, code.labels[i18n.locale] ?? Object.values(code.labels)[0] ?? code.key])));
  });
  return (key, date) => byDate.get(date)?.get(key) ?? [...byDate.values()].map((names) => names.get(key)).find((name) => name !== undefined);
}

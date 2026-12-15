/** The expense categories of the Austrian template as the extraction job offers them to the model: no system accounts, only those with examples. */
import { austria } from '@marie/country-at';
import type { BenchCandidate } from './run.js';

export function austrianExpenseCandidates(on = '2026-06-01'): BenchCandidate[] {
  const locale = austria.meta.locales[0] as string;
  const found = new Map<string, BenchCandidate>();
  for (const scheme of austria.taxProfile.schemes()) {
    for (const account of austria.chart.template(scheme.key, on)) {
      const examples = account.examples?.[locale];
      if (account.kind !== 'expense' || account.systemRole !== undefined || examples === undefined) continue;
      const id = account.key.replace(/^AT:ea\./u, '');
      if (!found.has(id)) found.set(id, { id, name: account.labels[locale] ?? id, examples });
    }
  }
  return [...found.values()];
}

import { useQuery } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';

export type EntrySummary = CommandOutput<'journal.list'>['entries'][number];
export type Entry = CommandOutput<'journal.get'>;
export type Account = CommandOutput<'account.list'>['accounts'][number];

export type DisplayStatus = 'draft' | 'posted' | 'reversal' | 'reversed';

type StatusFacts = Pick<EntrySummary, 'status' | 'reversesEntryId'> & { reversedByEntryId?: string | null };

/**
 * A reversal is a posted entry that mirrors another one; it is shown as its own kind so it is not read as new income or expense.
 * The original that a reversal cancelled is "reversed".
 */
export function displayStatus(entry: StatusFacts): DisplayStatus {
  if (entry.reversesEntryId !== null) return 'reversal';
  if (entry.reversedByEntryId !== undefined && entry.reversedByEntryId !== null) return 'reversed';
  return entry.status;
}

export function StatusBadge({ entry }: { entry: StatusFacts }) {
  const { t } = useI18n();
  const status = displayStatus(entry);
  return <span className={`status status-${status}`}>{t(`journal.status.${status}`)}</span>;
}

/** The debit side of an entry per currency: what the entry "is worth". Lines carry signed minor units, debit positive. */
export function debitTotals(lines: Entry['lines']): { currency: string; amount: number }[] {
  const totals = new Map<string, number>();
  for (const line of lines) if (line.amount > 0) totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.amount);
  return [...totals].map(([currency, amount]) => ({ currency, amount }));
}

export function useEntry(id: string, enabled = true) {
  return useQuery({ ...commandQuery('journal.get', { id }, 5 * 60_000), enabled });
}

export function useAccounts() {
  return useQuery(commandQuery('account.list', { activeOnly: false }, 5 * 60_000));
}

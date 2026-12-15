import { useQueryClient } from '@tanstack/react-query';

/** After an account was given a category (or it was taken back): the report, its ledger lines and the accounts are read again. */
export function useRefreshReport(): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    for (const name of ['annual_report.get', 'annual_report.lines', 'account.list', 'overview.get']) await client.invalidateQueries({ queryKey: ['command', name] });
  };
}

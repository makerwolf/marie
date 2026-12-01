import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { commandQuery } from '../../api/hooks';
import type { BankAccount } from './bankModel';

/** The bank accounts of the organization, oldest first. */
export function useBankAccounts() {
  const query = useQuery(commandQuery('bank_account.list', {}, 10_000));
  const accounts: readonly BankAccount[] = query.data?.bankAccounts ?? [];
  return { ...query, accounts };
}

/** What a booking at the bank changes elsewhere: the other lists that show the same facts. */
const AFFECTED = ['bank_', 'opening.', 'invoice.', 'receipt.', 'journal.', 'vat_return.'];

/** Asks again for every cached read that a bank booking, a posting or a discard can have changed. */
export function useRefreshBank(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    () =>
      client.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'command' && typeof query.queryKey[1] === 'string' && AFFECTED.some((prefix) => (query.queryKey[1] as string).startsWith(prefix)),
      }),
    [client],
  );
}

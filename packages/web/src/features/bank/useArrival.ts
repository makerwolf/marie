import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { commandQuery } from '../../api/hooks';
import type { TxFilter } from './bankModel';

/** What the address says about the list and the open transaction. */
interface Arrival {
  readonly state?: TxFilter | undefined;
  readonly tx?: string | undefined;
}

/**
 * A link from elsewhere names a transaction, not the state it is in, and the list shows the open ones by default: a transaction that is
 * prepared or matched would be missing in it. When the page is entered with a transaction and without a state, the state (and the account, if
 * another one is shown) is read from the transaction and written to the address. Only on arrival: a transaction that is booked while the
 * person works through the open ones does not take the list with it.
 */
export function useArrival(search: Arrival, shownAccountId: string | undefined, apply: (patch: { state?: TxFilter; account?: string }) => Promise<void>): { resolving: boolean; arrivedWith: string | undefined } {
  const [arrivedWith] = useState(search.tx);
  const [resolving, setResolving] = useState(search.tx !== undefined && search.state === undefined);
  const applied = useRef(false);
  const same = search.tx === arrivedWith;
  const query = useQuery({ ...commandQuery('bank_transaction.get', { id: arrivedWith ?? '' }, 0), enabled: resolving && same && arrivedWith !== undefined });
  const found = query.data?.transaction;
  const failed = query.isError;
  useEffect(() => {
    if (!resolving) return;
    if (!same || failed) {
      setResolving(false);
      return;
    }
    if (found === undefined || shownAccountId === undefined || applied.current) return;
    applied.current = true;
    const patch = { ...(found.state !== 'open' && { state: found.state }), ...(found.bankAccountId !== shownAccountId && { account: found.bankAccountId }) };
    if (Object.keys(patch).length === 0) setResolving(false);
    else void apply(patch).finally(() => setResolving(false));
  }, [resolving, same, failed, found, shownAccountId, apply]);
  return { resolving, arrivedWith };
}

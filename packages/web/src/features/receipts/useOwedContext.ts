import { useQuery } from '@tanstack/react-query';
import { commandQuery, useSession } from '../../api/hooks';

/** What the amount block says about tax the recipient owes, where the page has no asset rules of its own (`AmountBlock`, `owed`). */
export function useOwedContext(): { readonly baseCurrency: string; readonly mayDeductInputVat: boolean | null } {
  const session = useSession();
  // `asset.classes` is where the server says whether the VAT scheme of today may deduct input tax.
  const rules = useQuery({ ...commandQuery('asset.classes', {}, 10 * 60_000), retry: false });
  return { baseCurrency: session.organization.baseCurrency, mayDeductInputVat: rules.data?.mayDeductInputVat ?? null };
}

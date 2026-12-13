import { useQuery } from '@tanstack/react-query';
import { commandQuery } from '../../api/hooks';

/**
 * The proposals of the supplier history for the lines of a receipt (`receipt.line_proposals`, ADR-0057): one query for the review fields, which fill them
 * into empty fields, and for the page's note, which must not count the content marks that the quiet history mark replaces. Same key, so one request.
 */
export function useLineProposals(receiptId: string, enabled: boolean) {
  return useQuery({ ...commandQuery('receipt.line_proposals', { receiptId }, 0), enabled, retry: false, refetchOnWindowFocus: false });
}

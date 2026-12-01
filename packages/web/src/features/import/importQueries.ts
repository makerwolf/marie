import { useQuery, useQueryClient } from '@tanstack/react-query';
import { commandQuery, useCommandQuery } from '../../api/hooks';

/** The draft of the organization. With `checkSeal` the server hashes every file of the export, so only the source step asks for it. */
export function useImportDraft(options: { checkSeal?: boolean; enabled?: boolean } = {}) {
  return useCommandQuery('import_draft.get', options.checkSeal === true ? { checkSeal: true } : {}, { staleTime: 0, enabled: options.enabled ?? true });
}

/** The dry-run report. Only a draft with a plan (`plan.state === 'ready'`) has one. */
export function useImportPreview(enabled: boolean) {
  return useCommandQuery('import_draft.preview', {}, { staleTime: 0, enabled });
}

/**
 * The state of the run. It is asked again every two seconds while the job says `running`, and, until `pollUntil` (a time in
 * milliseconds), after a start: the job begins only once the command has committed, so the first answer may still say "idle".
 */
export function useRunStatus(enabled = true, pollUntil = 0) {
  return useQuery({
    ...commandQuery('import_draft.run_status', {}, 0),
    enabled,
    refetchInterval: (query) => (query.state.data?.state === 'running' || Date.now() < pollUntil ? 2000 : false),
  });
}

/** The three mapping forms: the rows with only the targets the check accepts. They need a plan (export and years). */
export function useBankMapping(enabled: boolean) {
  return useCommandQuery('import_draft.bank_mapping', {}, { staleTime: 0, enabled });
}
export function useAccountMapping(enabled: boolean) {
  return useCommandQuery('import_draft.account_mapping', {}, { staleTime: 0, enabled });
}
export function useInvoiceMapping(enabled: boolean) {
  return useCommandQuery('import_draft.invoice_mapping', {}, { staleTime: 0, enabled });
}

/** After any change of the draft or the run: every answer of the import commands may be different now. */
export function useRefreshImport() {
  const client = useQueryClient();
  return (): Promise<void> =>
    client.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'command' && typeof query.queryKey[1] === 'string' && query.queryKey[1].startsWith('import_draft.') });
}

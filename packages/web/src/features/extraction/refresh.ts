import { useQueryClient } from '@tanstack/react-query';

/** The things a changed setting makes stale: the page itself, the stored-address check, the hints, and every receipt (its `extractionState`). */
export function useRefreshAfterChange() {
  const client = useQueryClient();
  return async (): Promise<void> => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['command', 'extraction_settings.get'] }),
      client.invalidateQueries({ queryKey: ['command', 'extraction_settings.check'] }),
      client.invalidateQueries({ queryKey: ['command', 'receipt.get'] }),
      client.invalidateQueries({ queryKey: ['command', 'receipt.list'] }),
    ]);
  };
}

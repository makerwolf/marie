import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';

/** Writes the sort of the page at `to` into its address (`sort`, `order`; `next` is empty for the default); every other search key stays. */
export function useSortNavigation(to: string): (next: { sort?: string; order?: string }) => void {
  const navigate = useNavigate();
  return useCallback(
    (next) => {
      void navigate({
        to,
        search: ((previous: Record<string, unknown>) => {
          const { sort: _sort, order: _order, ...rest } = previous;
          return { ...rest, ...next };
        }) as never,
        resetScroll: false,
      } as never);
    },
    [navigate, to],
  );
}

import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { listFiltersToSearch, withoutListFilterKeys, type ListFilterOptions, type ListFilters } from './listFilters';

/**
 * Sets the filters of the page at `to` in its address: the filter keys are replaced, every other search key stays (the filters and
 * the page's own parameters keep each other). `extra` is merged on top (for example `{ tx: undefined }` to drop a selection).
 */
export function useFilterNavigation(to: string, options: Pick<ListFilterOptions, 'defaultPeriod'> = {}): (next: ListFilters, extra?: Record<string, unknown>) => void {
  const navigate = useNavigate();
  const defaultPeriod = options.defaultPeriod;
  return useCallback(
    (next, extra = {}) => {
      void navigate({
        to,
        search: ((previous: Record<string, unknown>) => {
          const merged: Record<string, unknown> = { ...withoutListFilterKeys(previous), ...listFiltersToSearch(next, defaultPeriod === undefined ? {} : { defaultPeriod }), ...extra };
          for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
          return merged;
        }) as never,
        // The person stays at the toolbar: a page that jumps to its top would take the open calendar, or the next click, from under the pointer.
        resetScroll: false,
      } as never);
    },
    [navigate, to, defaultPeriod],
  );
}

import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { todayIso } from '../../i18n/format';
import { effectiveDateField, listFiltersToSearch, withoutListFilterKeys, type ListFilterOptions, type ListFilters, type SecondDate } from './listFilters';
import { periodRange, type IsoDate } from './period';

/**
 * A list whose filters live in the URL of its route: the function that writes new filters into the address and keeps
 * everything else of it (tab, search word, kind). A removed filter leaves the address; the list shows the first page again
 * because the filters are part of its query key.
 */
export function useRouteFilterChange(to: string, options: Pick<ListFilterOptions, 'defaultPeriod'> = {}): (next: ListFilters) => void {
  const navigate = useNavigate();
  const { defaultPeriod } = options;
  return useCallback(
    (next: ListFilters) => {
      void navigate({
        to,
        search: ((previous: Record<string, unknown>) => ({ ...withoutListFilterKeys(previous), ...listFiltersToSearch(next, defaultPeriod === undefined ? {} : { defaultPeriod }) })) as never,
      });
    },
    [navigate, to, defaultPeriod],
  );
}

/** The inputs of a list command that the filters stand for (ADR-0053); `offered` is what `useVatDateChoices` says, so a date the period no longer offers is not sent. */
export function filterParams(filters: ListFilters, offered: readonly SecondDate[] | undefined, today: IsoDate = todayIso()) {
  const { from, to } = periodRange(filters.period, today);
  const dateField = effectiveDateField(filters, offered);
  return {
    ...(from !== undefined && { from }),
    ...(to !== undefined && { to }),
    ...(dateField !== undefined && { dateField }),
    ...(filters.amountFrom !== undefined && { amountFrom: filters.amountFrom }),
    ...(filters.amountTo !== undefined && { amountTo: filters.amountTo }),
    ...(filters.missing !== undefined && { missing: filters.missing }),
  };
}

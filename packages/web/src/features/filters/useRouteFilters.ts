import { todayIso } from '../../i18n/format';
import { effectiveDateField, type ListFilters, type SecondDate } from './listFilters';
import { periodRange, type IsoDate } from './period';

/** The older name of `useFilterNavigation`: one function writes the filters of every list into its address. */
export { useFilterNavigation as useRouteFilterChange } from './navigateFilters';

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

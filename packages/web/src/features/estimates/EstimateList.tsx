import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { NoteMark } from '../notes/NoteMark';
import { MarkOf, useInquiryMarks, useOpenInquiryExtra, useOpenInquiryIds } from '../inquiries/marks';
import { FilterCurrencyNote, FilteredEmpty, ListToolbar, activeFilterCount, emptyListFilters, listFiltersToSearch, periodRange, useVatDateChoices, type ListFilterBarOptions, type ListFilterOptions, type ListFilters } from '../filters';
import { filterParams, useRouteFilterChange } from '../filters/useRouteFilters';
import { todayIso } from '../../i18n/format';
import styles from '../invoices/Invoices.module.css';
import { RowTitle } from '../invoices/RowTitle';
import { MoreButton } from '../../ui/MoreButton';
import { SortHeader } from '../../ui/SortHeader';
import { useSortNavigation } from '../../lib/useSortNavigation';
import { estimateSort, type EstimateSort, type EstimateSortKey } from './estimateSort';

export const ESTIMATE_TABS = ['draft', 'issued', 'accepted', 'declined', 'expired'] as const;
export type EstimateTab = (typeof ESTIMATE_TABS)[number];
export const isEstimateTab = (value: unknown): value is EstimateTab => typeof value === 'string' && (ESTIMATE_TABS as readonly string[]).includes(value);

type Row = CommandOutput<'estimate.list'>['documents'][number];

/** What the estimate list's filters know (ADR-0053): the estimate date and the amount; no second date, direction or dropped records. */
export const ESTIMATE_FILTER_OPTIONS: ListFilterOptions = { amount: true };

/** Estimates by state; "Abgelaufen" is a filter the server derives from the validity, not a state. */
export function EstimateList({ tab, search, filters, sort = estimateSort.defaultSort }: { tab: EstimateTab; search: string; filters: ListFilters; sort?: EstimateSort }) {
  const { t, money, date } = useI18n();
  const navigate = useNavigate();
  const changeFilters = useRouteFilterChange('/estimates');
  const params = filterParams(filters, []);
  const filterSearch = listFiltersToSearch(filters);
  // The sort goes along with every change of tab, filter and search.
  const sortSearch = estimateSort.toSearch(sort);
  const toSort = useSortNavigation('/estimates');
  const barOptions: ListFilterBarOptions = { ...ESTIMATE_FILTER_OPTIONS, dateLabel: t('estimates.filter.dateLabel') };
  const canWrite = useCan('estimates:write');
  const [query, setQuery] = useState(search);
  const body = useRef<HTMLTableSectionElement>(null);
  // The server searches the number, the contact name, the title, the text of the lines and the note; the request follows the typing after a short pause.
  const [searched, setSearched] = useState(query.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSearched(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const [withInquiry, setWithInquiry] = useState(false);
  const inquiryFilter = useOpenInquiryExtra(withInquiry, setWithInquiry);
  // "With an open inquiry": the server names the ids (up to 500); the list command then loads exactly those.
  const open = useOpenInquiryIds('estimate', withInquiry);
  const ids = withInquiry ? open.data?.ids : undefined;
  const list = useInfiniteQuery({
    enabled: !withInquiry || ids !== undefined,
    queryKey: ['command', 'estimate.list', 'pages', tab, searched, params, ids ?? null, sort],
    placeholderData: keepPreviousData,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => callCommand('estimate.list', { status: tab, limit: 100, ...estimateSort.params(sort), ...params, ...(searched !== '' && { search: searched }), ...(ids !== undefined && { ids }), ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 10_000,
  });
  const all: Row[] = list.data?.pages.flatMap((page) => page.documents) ?? [];
  const rows = all;
  const marks = useInquiryMarks('estimate', rows.map((row) => row.id));

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const current = ESTIMATE_TABS.indexOf((event.target as HTMLElement).id.replace('estimates-tab-', '') as EstimateTab);
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? ESTIMATE_TABS.length - 1 : (Math.max(current, 0) + delta + ESTIMATE_TABS.length) % ESTIMATE_TABS.length;
    const value = ESTIMATE_TABS[next] as EstimateTab;
    void navigate({ to: '/estimates', search: { ...(value !== 'issued' && { tab: value }), ...(search !== '' && { q: search }), ...filterSearch, ...sortSearch } }).then(() => document.getElementById(`estimates-tab-${value}`)?.focus());
  };

  const onRowKey = (event: KeyboardEvent<HTMLTableSectionElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const links = [...(body.current?.querySelectorAll<HTMLAnchorElement>('a[data-estimate-link]') ?? [])];
    if (links.length === 0) return;
    const index = links.findIndex((link) => link === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 : Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), links.length - 1);
    event.preventDefault();
    links[next]?.focus();
  };

  const header = (key: EstimateSortKey, label: string, numeric = false) => (
    <SortHeader sortKey={key} label={label} numeric={numeric} active={sort.key === key} dir={sort.dir} onClick={() => toSort(estimateSort.toSearch(estimateSort.click(sort, key)))} />
  );

  return (
    <>
      <PageHeader
        title={t('estimates.title')}
        lead={t('estimates.lead')}
        actions={
          canWrite ? (
            <Link to="/estimates/new" className="btn btn-primary" data-testid="new-estimate">
              {t('estimates.new')}
            </Link>
          ) : undefined
        }
      />
      <div className="stack">
        <div role="tablist" aria-label={t('estimates.tabs')} className={styles['tabs']} onKeyDown={onTabKey}>
          {ESTIMATE_TABS.map((value) => (
            <Link
              key={value}
              id={`estimates-tab-${value}`}
              role="tab"
              aria-selected={value === tab}
              aria-controls="estimates-panel"
              tabIndex={value === tab ? 0 : -1}
              to="/estimates"
              search={{ ...(value !== 'issued' && { tab: value }), ...(query.trim() !== '' && { q: query.trim() }), ...filterSearch, ...sortSearch }}
              className={styles['tab']}
              data-active={value === tab}
            >
              {t(`estimates.tab.${value}`)}
            </Link>
          ))}
        </div>
        <div id="estimates-panel" role="tabpanel" aria-labelledby={`estimates-tab-${tab}`} className="stack">
          <ListToolbar
            search={{ id: 'estimate-search', label: t('estimates.search'), placeholder: t('estimates.search.placeholder'), value: query, onChange: setQuery }}
            filters={{ value: filters, onChange: changeFilters, options: barOptions }}
            extras={[inquiryFilter]}
          />
          {(filters.amountFrom !== undefined || filters.amountTo !== undefined) && rows.some((row) => row.currency !== 'EUR') && <FilterCurrencyNote />}
          {open.isError && <ErrorNotice error={open.error} />}
          {list.isError && <ErrorNotice error={list.error} />}
          {withInquiry && open.data?.capped === true && (
            <p className="hint" data-testid="open-inquiry-capped">
              {t('inq.filter.capped')}
            </p>
          )}
          {list.data === undefined && !list.isError ? (
            <p role="status" className="muted">
              {t('common.loading')}
            </p>
          ) : rows.length === 0 && activeFilterCount(filters, ESTIMATE_FILTER_OPTIONS) > 0 ? (
            <FilteredEmpty onClear={() => changeFilters(emptyListFilters())} />
          ) : rows.length === 0 ? (
            <section className="card stack" aria-labelledby="estimates-empty">
              <h2 id="estimates-empty" className="h3">
                {t(`estimates.empty.${tab}`)}
              </h2>
              <p>{t('estimates.empty.text')}</p>
            </section>
          ) : (
            <div className="table-wrap" role="region" tabIndex={0} aria-label={t(`estimates.tab.${tab}`)}>
              <table data-testid="estimate-table">
                <caption className="visually-hidden">{t(`estimates.tab.${tab}`)}</caption>
                <thead>
                  <tr>
                    {header('number', t('estimates.col.number'))}
                    {header('name', t('estimates.col.customer'))}
                    {header('date', t('estimates.col.date'))}
                    {header('validUntil', t('estimates.col.validUntil'))}
                    {header('amount', t('estimates.col.gross'), true)}
                  </tr>
                </thead>
                <tbody ref={body} onKeyDown={onRowKey}>
                  {rows.map((row) => (
                    <tr key={row.id} className={styles['row']} data-estimate-id={row.id}>
                      <th scope="row">
                        <Link to="/estimates/$estimateId" params={{ estimateId: row.id }} data-estimate-link>
                          {row.number ?? t('estimates.draft')}
                        </Link>
                        <MarkOf marks={marks} id={row.id} />
                        <NoteMark text={row.note?.text} />
                        {row.expired && (
                          <span className="status status-r-rejected" data-testid="expired-marker">
                            {' '}
                            {t('estimates.state.expired')}
                          </span>
                        )}
                      </th>
                      <td>
                        {row.contactName}
                        <RowTitle title={row.title} />
                      </td>
                      <td>{date(row.issueDate)}</td>
                      <td>{row.validUntil === null ? '–' : date(row.validUntil)}</td>
                      <td className="num">{money(row.totals.gross, row.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.hasNextPage && !list.isPlaceholderData && (
            <div>
              <MoreButton query={list} label={t('estimates.more')} />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

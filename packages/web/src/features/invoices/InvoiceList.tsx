import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { MarkOf, useInquiryMarks, useOpenInquiryExtra, useOpenInquiryIds } from '../inquiries/marks';
import { FilterCurrencyNote, FilteredEmpty, ListToolbar, activeFilterCount, emptyListFilters, listFiltersToSearch, periodRange, useVatDateChoices, type ExtraFilter, type ListFilterBarOptions, type ListFilterOptions, type ListFilters } from '../filters';
import { filterParams, useRouteFilterChange } from '../filters/useRouteFilters';
import { todayIso } from '../../i18n/format';
import styles from './Invoices.module.css';

export const INVOICE_TABS = ['draft', 'issued', 'partly_paid', 'paid', 'settled', 'cancelled', 'overdue', 'all'] as const;
export type InvoiceTab = (typeof INVOICE_TABS)[number];
export const isInvoiceTab = (value: unknown): value is InvoiceTab => typeof value === 'string' && (INVOICE_TABS as readonly string[]).includes(value);
export type InvoiceKindFilter = 'advance' | 'final' | 'regular';
export const isInvoiceKind = (value: unknown): value is InvoiceKindFilter => value === 'advance' || value === 'final' || value === 'regular';

/** The status label of a row on the tab "Alle", where the tab no longer says it; the classes are those of the invoice page. */
const statusClass = (status: string): string => (status === 'paid' || status === 'settled' ? 'status-posted' : status === 'cancelled' ? 'status-r-rejected' : status === 'partly_paid' ? 'status-v-prepared' : 'status-draft');

type Row = CommandOutput<'invoice.list'>['documents'][number];

/** What the invoice list's filters know (ADR-0053): the invoice date, both second dates and the amount; no direction, nothing dropped. */
export const INVOICE_FILTER_OPTIONS: ListFilterOptions = { dateFields: ['payment', 'supply'], amount: true };

/** Invoices by state; "Überfällig" is a filter the server derives from the due date, not a state. */
export function InvoiceList({ tab, search, kind, filters }: { tab: InvoiceTab; search: string; kind?: InvoiceKindFilter | undefined; filters: ListFilters }) {
  const { t, money, date } = useI18n();
  const navigate = useNavigate();
  const changeFilters = useRouteFilterChange('/invoices');
  const offered = useVatDateChoices(periodRange(filters.period, todayIso()));
  const params = filterParams(filters, offered);
  const filterSearch = listFiltersToSearch(filters);
  const barOptions: ListFilterBarOptions = { ...INVOICE_FILTER_OPTIONS, dateLabel: t('invoices.filter.dateLabel') };
  const canWrite = useCan('invoices:write');
  const [query, setQuery] = useState(search);
  const body = useRef<HTMLTableSectionElement>(null);
  // The server searches the number, the contact name and the text of the lines; the request follows the typing after a short pause.
  const [searched, setSearched] = useState(query.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSearched(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const [withInquiry, setWithInquiry] = useState(false);
  const inquiryFilter = useOpenInquiryExtra(withInquiry, setWithInquiry);
  const toKind = (next: InvoiceKindFilter | undefined): void => {
    void navigate({ to: '/invoices', search: { ...(tab !== 'issued' && { tab }), ...(query.trim() !== '' && { q: query.trim() }), ...(next !== undefined && { kind: next }), ...filterSearch } });
  };
  const kindFilter: ExtraFilter = {
    key: 'kind',
    control: (
      <div className="field">
        <label htmlFor="invoice-kind">{t('invoice.kind.filter')}</label>
        <select id="invoice-kind" className="select" value={kind ?? ''} onChange={(event) => toKind(isInvoiceKind(event.target.value) ? event.target.value : undefined)}>
          <option value="">{t('invoice.kind.filter.all')}</option>
          {(['regular', 'advance', 'final'] as const).map((value) => (
            <option key={value} value={value}>
              {t(`invoice.kind.${value}`)}
            </option>
          ))}
        </select>
      </div>
    ),
    chip: kind === undefined ? undefined : t('filters.chip.kind', { kind: t(`invoice.kind.${kind}`) }),
    onRemove: () => toKind(undefined),
  };
  // "With an open inquiry": the server names the ids (up to 500); the list command then loads exactly those.
  const open = useOpenInquiryIds('invoice', withInquiry);
  const ids = withInquiry ? open.data?.ids : undefined;
  const list = useInfiniteQuery({
    enabled: !withInquiry || ids !== undefined,
    queryKey: ['command', 'invoice.list', 'pages', tab, searched, kind ?? 'all', params, ids ?? null],
    placeholderData: keepPreviousData,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => callCommand('invoice.list', { ...(tab !== 'all' && { status: tab }), type: 'invoice', limit: 100, ...params, ...(kind !== undefined && { kind }), ...(searched !== '' && { search: searched }), ...(ids !== undefined && { ids }), ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 10_000,
  });
  const all: Row[] = list.data?.pages.flatMap((page) => page.documents) ?? [];
  const rows = all;
  const marks = useInquiryMarks('invoice', rows.map((row) => row.id));
  // The sum of what is still open in the rows shown, per currency: the rows' own numbers, added for the eye.
  const openByCurrency = new Map<string, number>();
  for (const row of rows) if (row.status === 'issued' || row.status === 'partly_paid') openByCurrency.set(row.currency, (openByCurrency.get(row.currency) ?? 0) + row.openAmount);

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const current = INVOICE_TABS.indexOf((event.target as HTMLElement).id.replace('invoices-tab-', '') as InvoiceTab);
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? INVOICE_TABS.length - 1 : (Math.max(current, 0) + delta + INVOICE_TABS.length) % INVOICE_TABS.length;
    const value = INVOICE_TABS[next] as InvoiceTab;
    void navigate({ to: '/invoices', search: { ...(value !== 'issued' && { tab: value }), ...(kind !== undefined && { kind }), ...(search !== '' && { q: search }), ...filterSearch } }).then(() => document.getElementById(`invoices-tab-${value}`)?.focus());
  };

  // Arrows move between the invoices, as in the receipt list; Enter opens (they are links).
  const onRowKey = (event: KeyboardEvent<HTMLTableSectionElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const links = [...(body.current?.querySelectorAll<HTMLAnchorElement>('a[data-invoice-link]') ?? [])];
    if (links.length === 0) return;
    const index = links.findIndex((link) => link === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? links.length - 1 : Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), links.length - 1);
    event.preventDefault();
    links[next]?.focus();
  };

  return (
    <>
      <PageHeader
        title={t('invoices.title')}
        lead={t('invoices.lead')}
        actions={
          canWrite ? (
            <Link to="/invoices/new" className="btn btn-primary" data-testid="new-invoice">
              {t('invoices.new')}
            </Link>
          ) : undefined
        }
      />
      <div className="stack">
        <div role="tablist" aria-label={t('invoices.tabs')} className={styles['tabs']} onKeyDown={onTabKey}>
          {INVOICE_TABS.map((value) => (
            <Link
              key={value}
              id={`invoices-tab-${value}`}
              role="tab"
              aria-selected={value === tab}
              aria-controls="invoices-panel"
              tabIndex={value === tab ? 0 : -1}
              to="/invoices"
              search={{ ...(value !== 'issued' && { tab: value }), ...(kind !== undefined && { kind }), ...(query.trim() !== '' && { q: query.trim() }), ...filterSearch }}
              className={styles['tab']}
              data-active={value === tab}
            >
              {t(`invoices.tab.${value}`)}
            </Link>
          ))}
        </div>
        <div id="invoices-panel" role="tabpanel" aria-labelledby={`invoices-tab-${tab}`} className="stack">
          <ListToolbar
            search={{ id: 'invoice-search', label: t('invoices.search'), placeholder: t('invoices.search.placeholder'), value: query, onChange: setQuery }}
            filters={{ value: filters, onChange: changeFilters, options: barOptions, secondDates: offered }}
            extras={[kindFilter, inquiryFilter]}
            onClearAll={() => void navigate({ to: '/invoices', search: { ...(tab !== 'issued' && { tab }), ...(query.trim() !== '' && { q: query.trim() }) } }).then(() => setWithInquiry(false))}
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
          ) : rows.length === 0 && activeFilterCount(filters, INVOICE_FILTER_OPTIONS) > 0 ? (
            <FilteredEmpty onClear={() => changeFilters(emptyListFilters())} />
          ) : rows.length === 0 ? (
            <section className="card stack" aria-labelledby="invoices-empty">
              <h2 id="invoices-empty" className="h3">
                {t(`invoices.empty.${tab}`)}
              </h2>
              <p>{t('invoices.empty.text')}</p>
            </section>
          ) : (
            <div className="table-wrap" role="region" tabIndex={0} aria-label={t(`invoices.tab.${tab}`)}>
              <table data-testid="invoice-table">
                <caption className="visually-hidden">{t(`invoices.tab.${tab}`)}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('invoices.col.number')}</th>
                    <th scope="col">{t('invoices.col.customer')}</th>
                    <th scope="col">{t('invoices.col.date')}</th>
                    <th scope="col">{t('invoices.col.due')}</th>
                    <th scope="col" className="num">
                      {t('invoices.col.gross')}
                    </th>
                    <th scope="col" className="num">
                      {t('invoices.col.open')}
                    </th>
                  </tr>
                </thead>
                <tbody ref={body} onKeyDown={onRowKey}>
                  {rows.map((row) => (
                    <tr key={row.id} className={styles['row']} data-invoice-id={row.id}>
                      <th scope="row">
                        <Link to="/invoices/$invoiceId" params={{ invoiceId: row.id }} data-invoice-link>
                          {row.number ?? t('invoices.draft')}
                        </Link>
                        <MarkOf marks={marks} id={row.id} />
                        {(row.kind === 'advance' || row.kind === 'final') && (
                          <span className={styles['kindMarker']} data-testid="kind-marker" data-kind={row.kind}>
                            {t(`invoice.kind.${row.kind}`)}
                          </span>
                        )}
                        {tab === 'all' && (
                          <span className={`status ${statusClass(row.status)}`} data-testid="status-marker" data-status={row.status}>
                            {' '}
                            {t(`invoices.state.${row.status}`)}
                          </span>
                        )}
                        {row.overdue && <span className="status status-r-rejected"> {t('invoices.state.overdue')}</span>}
                        {row.reopened && (
                          <span className="status status-draft" data-testid="reopened-marker">
                            {' '}
                            {t('invoices.state.reopened')}
                          </span>
                        )}
                        {row.origin === 'import' && (
                          <span className="muted" data-testid="imported-marker">
                            {' '}
                            · {t('invoices.imported.short')}
                          </span>
                        )}
                        {row.revision > 1 && (
                          <span className="muted" data-testid="revision-marker">
                            {' '}
                            · {t('invoices.revision.short', { revision: row.revision })}
                          </span>
                        )}
                      </th>
                      <td>{row.contactName}</td>
                      <td>{date(row.issueDate)}</td>
                      <td>{row.dueDate === null ? '–' : date(row.dueDate)}</td>
                      <td className="num">{money(row.totals.gross, row.currency)}</td>
                      <td className="num">{row.status === 'issued' || row.status === 'partly_paid' ? money(row.openAmount, row.currency) : '–'}</td>
                    </tr>
                  ))}
                </tbody>
                {openByCurrency.size > 0 && (
                  <tfoot>
                    <tr className={styles['sum']}>
                      <th scope="row" colSpan={5}>
                        {t('invoices.openTotal')}
                      </th>
                      <td className="num" data-testid="open-total">
                        {[...openByCurrency].map(([currency, amount]) => money(amount, currency)).join(' · ')}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          {list.hasNextPage && (
            <div>
              <button type="button" className="btn" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                {list.isFetchingNextPage ? t('common.loading') : t('invoices.more')}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

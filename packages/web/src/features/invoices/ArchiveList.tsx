import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { callCommand, type CommandInput } from '../../api/client';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { MoreButton } from '../../ui/MoreButton';
import { SortHeader } from '../../ui/SortHeader';
import { invoiceSort, type ArchiveSort, type ArchiveSortKey } from './invoiceSort';
import { FilterCurrencyNote, FilteredEmpty, type ListFilterSearch } from '../filters';
import { archiveAmount, archiveTypeWord } from './archiveModel';
import { onRowKeys } from './rowKeys';
import { NoteMark } from '../notes/NoteMark';
import { RowTitle } from './RowTitle';
import styles from './Invoices.module.css';

/** The inputs of `archived_invoice.list` that the page's period and amount stand for (issue date only). */
export type ArchiveParams = Pick<CommandInput<'archived_invoice.list'>, 'from' | 'to' | 'amountFrom' | 'amountTo'>;

const inputOf = (params: ArchiveParams, search: string): CommandInput<'archived_invoice.list'> => ({
  ...(params.from !== undefined && { from: params.from }),
  ...(params.to !== undefined && { to: params.to }),
  ...(params.amountFrom !== undefined && { amountFrom: params.amountFrom }),
  ...(params.amountTo !== undefined && { amountTo: params.amountTo }),
  ...(search !== '' && { search }),
});

/** On the other tabs, with a search: how many invoices of the closed years match too, with a link that keeps search, period and amount. */
export function ArchiveHits({ search, params, filterSearch }: { search: string; params: ArchiveParams; filterSearch: ListFilterSearch }) {
  const { t } = useI18n();
  const hits = useCommandQuery('archived_invoice.list', { ...inputOf(params, search), limit: 1 }, { staleTime: 10_000 });
  const total = hits.data?.total ?? 0;
  if (total === 0) return null;
  const { date: _date, ...kept } = filterSearch;
  return (
    <p data-testid="archive-hits">
      <Link to="/invoices" search={{ tab: 'archive', q: search, ...kept }}>
        {t(total === 1 ? 'archive.hits.one' : 'archive.hits.many', { count: total })}
      </Link>
    </p>
  );
}

/** The tab "Archiv" (ADR-0067): the invoices of the old system of closed years, for looking up. */
export function ArchiveList({ search, params, sort, onSort, filtered, amountFiltered, onClearFilters }: { search: string; params: ArchiveParams; filtered: boolean; amountFiltered: boolean; onClearFilters: () => void; sort: ArchiveSort; onSort: (next: ArchiveSort) => void }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const list = useInfiniteQuery({
    queryKey: ['command', 'archived_invoice.list', 'pages', search, params, sort],
    placeholderData: keepPreviousData,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => callCommand('archived_invoice.list', { ...inputOf(params, search), sort: sort.key, order: invoiceSort.params(sort).order, limit: 100, ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 10_000,
  });
  const rows = list.data?.pages.flatMap((page) => page.invoices) ?? [];

  if (list.isError) return <ErrorNotice error={list.error} />;
  if (list.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  if (rows.length === 0) {
    return filtered ? (
      <FilteredEmpty onClear={onClearFilters} />
    ) : (
      <section className="card stack" aria-labelledby="invoices-empty">
        <h2 id="invoices-empty" className="h3">
          {t(search === '' ? 'invoices.empty.archive' : 'archive.empty.search')}
        </h2>
        <p>{t('archive.lead')}</p>
      </section>
    );
  }
  const header = (key: ArchiveSortKey, label: string, numeric = false) => (
    <SortHeader sortKey={key} label={label} numeric={numeric} active={sort.key === key} dir={sort.dir} onClick={() => onSort(invoiceSort.click(sort, key) as ArchiveSort)} />
  );
  return (
    <>
      <p className="muted">{t('archive.lead')}</p>
      {amountFiltered && rows.some((row) => row.currency !== null && row.currency !== 'EUR') && <FilterCurrencyNote />}
      <div className="table-wrap" role="region" tabIndex={0} aria-label={t('invoices.tab.archive')}>
        <table data-testid="archive-table">
          <caption className="visually-hidden">{t('invoices.tab.archive')}</caption>
          <thead>
            <tr>
              {header('number', t('invoices.col.number'))}
              {header('name', t('invoices.col.customer'))}
              {header('date', t('invoices.col.date'))}
              {header('amount', t('invoices.col.gross'), true)}
            </tr>
          </thead>
          <tbody onKeyDown={onRowKeys}>
            {rows.map((row) => {
              const type = archiveTypeWord(i18n, row.sourceType);
              return (
                <tr key={row.id} className={styles['row']}>
                  <th scope="row">
                    <Link to="/invoices/archive/$archivedId" params={{ archivedId: row.id }} data-invoice-link>
                      {row.number ?? t('archive.noNumber')}
                    </Link>
                    <NoteMark text={row.note?.text} />
                    {type !== null && (
                      <span className={styles['kindMarker']} data-testid="archive-type">
                        {type}
                      </span>
                    )}
                  </th>
                  <td>
                    {row.contactName ?? row.customerName ?? '–'}
                    <RowTitle title={row.title} />
                  </td>
                  <td>{date(row.issueDate)}</td>
                  <td className="num">{archiveAmount(i18n, row.grossTotal, row.currency)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.hasNextPage && !list.isPlaceholderData && (
        <div>
          <MoreButton query={list} label={t('invoices.more')} />
        </div>
      )}
    </>
  );
}

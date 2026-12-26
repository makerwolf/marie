import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { MarkOf, useInquiryMarks, useOpenInquiryExtra, useOpenInquiryIds } from '../inquiries/marks';
import { FilterCurrencyNote, FilteredEmpty, ListToolbar, activeFilterCount, emptyListFilters, periodRange, type ListFilterBarOptions, type ListFilters } from '../filters';
import { todayIso } from '../../i18n/format';
import { JOURNAL_FILTER_OPTIONS } from './journalFilters';
import styles from './Journal.module.css';
import { StatusBadge, type EntrySummary } from './shared';
import { MoreButton } from '../../ui/MoreButton';
import { SortButton } from '../../ui/SortButton';
import { SortHeader } from '../../ui/SortHeader';
import { keepWhileSorting } from '../../lib/listSort';
import { NoteMark } from '../notes/NoteMark';
import { JOURNAL_SORT_KEYS, journalSort, journalSortParams, type JournalSort, type JournalSortKey } from './journalSort';

const PAGE_SIZE = 25;
/** The longest text `journal.list` takes. */
const SEARCH_MAX = 200;
type StatusFilter = 'all' | 'posted' | 'draft';

/** The filters as the command takes them (days inclusive, minor units without sign). */
function journalFilterInput(filters: ListFilters) {
  const { from, to } = periodRange(filters.period, todayIso());
  return {
    ...(from !== undefined && { from }),
    ...(to !== undefined && { to }),
    ...(filters.amountFrom !== undefined && { amountFrom: filters.amountFrom }),
    ...(filters.amountTo !== undefined && { amountTo: filters.amountTo }),
  };
}

/** The amount of an entry is the sum of its debit lines, per currency: the list command carries it, no request per row. */
function EntryAmount({ entry }: { entry: EntrySummary }) {
  const { money } = useI18n();
  return <>{entry.debitTotals.length === 0 ? '–' : entry.debitTotals.map((total) => money(total.amount, total.currency)).join(' + ')}</>;
}

function Row({ entry, marks }: { entry: EntrySummary; marks: ReadonlyMap<string, number> }) {
  const { t, date } = useI18n();
  return (
    <tr>
      <td className={styles['date']} data-label={t('journal.col.date')}>
        {date(entry.entryDate)}
      </td>
      <td className={`num ${styles['nr']}`} data-label={t('journal.col.number')}>
        {entry.sequenceNo ?? <span className="muted">–</span>}
      </td>
      <th scope="row" className={styles['desc']}>
        <Link to="/journal/$entryId" params={{ entryId: entry.id }}>
          {entry.description === '' ? t('journal.noDescription') : entry.description}
        </Link>
        <MarkOf marks={marks} id={entry.id} />
        <NoteMark text={entry.note?.text} onReceipt={entry.hasReceiptNote === true} />
        {entry.sourceType === 'receipt' && entry.sourceId !== null && (
          <>
            {' '}
            <Link to="/receipts/$receiptId" params={{ receiptId: entry.sourceId }} className={styles['receiptLink']}>
              {t('journal.receipt.fromEntry')}
            </Link>
          </>
        )}
      </th>
      <td className={styles['status']}>
        <StatusBadge entry={entry} />
      </td>
      <td className={`num ${styles['amount']}`}>
        <EntryAmount entry={entry} />
      </td>
    </tr>
  );
}

function EmptyState({ filtered }: { filtered: boolean }) {
  const { t } = useI18n();
  if (filtered) {
    return (
      <div className="card stack-sm" data-testid="journal-empty">
        <p>{t('journal.empty.filtered')}</p>
      </div>
    );
  }
  return (
    <section className="card stack" aria-labelledby="journal-empty-title" data-testid="journal-empty">
      <h2 id="journal-empty-title" className="h3">
        {t('journal.empty.title')}
      </h2>
      <p>{t('journal.empty.how')}</p>
      <ul className={styles['ways']}>
        <li>{t('journal.empty.way.receipt')}</li>
        <li>{t('journal.empty.way.approval')}</li>
        <li>{t('journal.empty.way.import')}</li>
      </ul>
      <p className="muted">{t('journal.empty.next')}</p>
    </section>
  );
}

export function JournalList({
  initialStatus = 'all',
  search = '',
  filters = emptyListFilters(),
  onFilters = () => undefined,
  sort = journalSort.defaultSort,
  onSort = () => undefined,
}: { initialStatus?: StatusFilter; search?: string; filters?: ListFilters; onFilters?: (next: ListFilters) => void; sort?: JournalSort; onSort?: (next: JournalSort) => void } = {}) {
  const { t } = useI18n();
  const barOptions: ListFilterBarOptions = { ...JOURNAL_FILTER_OPTIONS, dateLabel: t('journal.filter.entryDate') };
  const filtered = activeFilterCount(filters, barOptions) > 0;
  const [status, setStatus] = useState<StatusFilter>(initialStatus);
  const filterId = useId();
  const [withInquiry, setWithInquiry] = useState(false);
  const navigate = useNavigate();
  /** Writes keys of this page into its address, in place: the list searches what the address holds. An empty value removes a key. */
  const writeAddress = (patch: Record<string, string>): void => {
    void navigate({
      to: '/journal',
      replace: true,
      resetScroll: false,
      search: ((previous: Record<string, unknown>) => {
        const merged: Record<string, unknown> = { ...previous, ...patch };
        for (const key of Object.keys(patch)) if (patch[key] === '') delete merged[key];
        return merged;
      }) as never,
    } as never);
  };
  // The search text stands in the address (`q`), written a short pause after the typing.
  const [typed, setTyped] = useState(search);
  const written = useRef(search);
  useEffect(() => {
    // The address changed from outside (back, a link): the field follows.
    if (search === written.current) return;
    written.current = search;
    setTyped(search);
  }, [search]);
  useEffect(() => {
    const next = typed.trim();
    if (next === written.current.trim()) return;
    const timer = setTimeout(() => {
      written.current = next;
      writeAddress({ q: next });
    }, 250);
    return () => clearTimeout(timer);
    // `writeAddress` changes with every render; only typing starts the pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);
  const searched = search.trim().slice(0, SEARCH_MAX);
  // "With an open inquiry": the server names the ids (up to 500); the list command then loads exactly those.
  const open = useOpenInquiryIds('journal_entry', withInquiry);
  const inquiryFilter = useOpenInquiryExtra(withInquiry, setWithInquiry, open.data?.capped === true);
  const ids = withInquiry ? open.data?.ids : undefined;
  // The search and the sort stand last in the key: while only they change, the rows of before stay.
  const queryKey = ['command', 'journal.list', 'pages', status, filters, ids ?? null, searched, sort];
  const query = useInfiniteQuery({
    enabled: !withInquiry || ids !== undefined,
    queryKey,
    placeholderData: keepWhileSorting(queryKey, 2),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callCommand('journal.list', { limit: PAGE_SIZE, ...journalSortParams(sort), ...(status !== 'all' && { status }), ...journalFilterInput(filters), ...(searched !== '' && { text: searched }), ...(ids !== undefined && { ids }), ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 30_000,
  });
  const entries = query.data?.pages.flatMap((page) => page.entries) ?? [];
  const marks = useInquiryMarks('journal_entry', entries.map((entry) => entry.id));

  const sortLabels: Record<JournalSortKey, string> = { date: t('journal.col.date'), number: t('journal.col.number'), description: t('journal.col.description'), amount: t('journal.col.amount') };
  const header = (key: JournalSortKey, label: string, numeric = false) => (
    <SortHeader sortKey={key} label={label} numeric={numeric} active={sort.key === key} dir={sort.dir} onClick={() => onSort(journalSort.click(sort, key))} />
  );

  return (
    <>
      <PageHeader title={t('journal.title')} lead={t('journal.lead')} />
      <ListToolbar
        search={{ id: 'journal-search', label: t('journal.search'), placeholder: t('journal.search.placeholder'), value: typed, onChange: (text) => setTyped(text.slice(0, SEARCH_MAX)) }}
        filters={{ value: filters, onChange: onFilters, options: barOptions }}
        extras={[inquiryFilter]}
        views={
          <div className="field">
            <label htmlFor={filterId}>{t('journal.filter.label')}</label>
            <select id={filterId} className="select" value={status} onChange={(event) => {
              const next = event.target.value as StatusFilter;
              setStatus(next);
              writeAddress({ status: next === 'all' ? '' : next });
            }}>
              <option value="all">{t('journal.filter.all')}</option>
              <option value="posted">{t('journal.status.posted')}</option>
              <option value="draft">{t('journal.status.draft')}</option>
            </select>
          </div>
        }
      />
      {filters.amountFrom !== undefined || filters.amountTo !== undefined ? (
        entries.some((entry) => entry.debitTotals.some((total) => total.currency !== 'EUR')) && <FilterCurrencyNote />
      ) : null}
      {open.isError && <ErrorNotice error={open.error} />}
      {query.isError && <ErrorNotice error={query.error} />}
      {query.isPending && !(withInquiry && ids === undefined && open.isError) && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {query.isSuccess && entries.length === 0 && (filtered || searched !== '') && (
        <FilteredEmpty
          onClear={() => {
            written.current = '';
            setTyped('');
            // One navigation: two would each start from the address before.
            if (searched !== '') writeAddress({ q: '' });
            onFilters(emptyListFilters());
          }}
        />
      )}
      {query.isSuccess && entries.length === 0 && !filtered && searched === '' && <EmptyState filtered={status !== 'all'} />}
      {entries.length > 0 && (
        <div className="stack">
          {/* On a narrow screen the table has no header row; the buttons stand here instead. */}
          <div className={styles['sortBar']} role="group" aria-labelledby={`${filterId}-sort`} data-testid="journal-sort">
            <span id={`${filterId}-sort`} className={styles['sortLabel']}>
              {t('sort.label')}
            </span>
            {JOURNAL_SORT_KEYS.map((key) => (
              <SortButton key={key} sortKey={key} label={sortLabels[key]} active={sort.key === key} dir={sort.dir} onClick={() => onSort(journalSort.click(sort, key))} />
            ))}
          </div>
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('journal.caption')}>
            <table className={styles['table']}>
              <caption className="visually-hidden">{t('journal.caption')}</caption>
              <thead>
                <tr>
                  {header('date', t('journal.col.date'))}
                  {header('number', t('journal.col.number'), true)}
                  {header('description', t('journal.col.description'))}
                  <th scope="col">{t('journal.col.status')}</th>
                  {header('amount', t('journal.col.amount'), true)}
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <Row key={entry.id} entry={entry} marks={marks} />
                ))}
              </tbody>
            </table>
          </div>
          <div className="cluster-between">
            <p className="muted" role="status">
              {t('journal.shown', { count: entries.length })}
            </p>
            {query.hasNextPage && !query.isPlaceholderData && (
              <MoreButton query={query} label={t('journal.more')} />
            )}
          </div>
        </div>
      )}
    </>
  );
}

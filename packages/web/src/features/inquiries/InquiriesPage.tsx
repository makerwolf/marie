import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type KeyboardEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { FilteredEmpty, ListFilterBar, ListFilterChips, activeFilterCount, emptyListFilters, instantRangeOf, periodRange, type ListFilterBarOptions, type ListFilters } from '../filters';
import { todayIso } from '../../i18n/format';
import { AskDialog } from './AskDialog';
import { InquiryRow } from './InquiryRow';
import styles from './Inquiries.module.css';
import { INQUIRY_FILTER_OPTIONS, invalidateInquiries, type InquirySummary } from './inquiryModel';

export type InquiryFilter = 'waiting' | 'open' | 'done' | 'all';
export const INQUIRY_FILTERS: readonly InquiryFilter[] = ['waiting', 'open', 'done', 'all'];
const PAGE = 50;
/** The tab links and the keys keep the filters of the address; only `filter` changes. */
const tabSearch = (value: InquiryFilter) => (previous: Record<string, unknown>) => ({ ...previous, filter: value === 'waiting' ? undefined : value });

/** The outcome of "Jetzt benachrichtigen" in words; a refusal (too soon) comes as an error and is worded by its own code. */
function NotifyOutcome({ result }: { result: CommandOutput<'inquiry.notify_now'> }) {
  const { t } = useI18n();
  if (result.mailed) return <Alert kind="ok">{t('inq.notify.mailed', { count: result.recipients })}</Alert>;
  if (result.reason === 'mail_not_set_up') return <Alert kind="info">{t('inq.notify.notSetUp')}</Alert>;
  if (result.reason === 'send_failed') return <Alert kind="warn">{t('inq.notify.failed')}</Alert>;
  return <Alert kind="info">{t('inq.notify.nothing')}</Alert>;
}

/**
 * All inquiries of the organization, newest activity first, filtered by tabs: what waits for the person's side, what is not done, what is done, all.
 * "Waits for you" is the server's filter (`waitingFor: 'me'`); "not done" drops the done rows here.
 */
export function InquiriesPage({ filter, filters = emptyListFilters(), onFilters = () => undefined }: { filter: InquiryFilter; filters?: ListFilters; onFilters?: (next: ListFilters) => void }) {
  const { t } = useI18n();
  const barOptions: ListFilterBarOptions = { ...INQUIRY_FILTER_OPTIONS, dateLabel: t('inq.filter.dateLabel') };
  const filtered = activeFilterCount(filters, barOptions) > 0;
  // The days of the period are instants here: the start of the from-day to the start of the day after the to-day, in the browser's time zone.
  const instants = instantRangeOf(periodRange(filters.period, todayIso()));
  const navigate = useNavigate();
  const client = useQueryClient();
  const session = useSession();
  const canWrite = session.scopes.includes('inquiries:write');
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState(false);
  const counts = useCommandQuery('inquiry.counts', {}, { staleTime: 10_000 });
  const query = useInfiniteQuery({
    queryKey: ['command', 'inquiry.list', 'page', filter === 'done' ? 'done' : filter === 'waiting' ? 'waiting' : 'any', instants] as const,
    queryFn: ({ pageParam }) =>
      callCommand('inquiry.list', {
        limit: PAGE,
        ...instants,
        ...(filter === 'done' && { state: 'done' as const }),
        ...(filter === 'waiting' && { waitingFor: 'me' as const }),
        ...(pageParam !== undefined && { before: pageParam.before, beforeId: pageParam.beforeId }),
      }),
    initialPageParam: undefined as { before: string; beforeId: string } | undefined,
    getNextPageParam: (last) => (last.nextBefore !== null && last.nextBeforeId !== null ? { before: last.nextBefore, beforeId: last.nextBeforeId } : undefined),
    staleTime: 0,
  });
  const notify = useMutation({
    mutationFn: () => callCommand('inquiry.notify_now', {}),
    onSuccess: () => invalidateInquiries(client),
  });

  const all: InquirySummary[] = query.data?.pages.flatMap((page) => page.inquiries) ?? [];
  const rows = filter === 'open' ? all.filter((row) => row.state !== 'done') : all;
  const waiting = counts.data?.waiting;

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const index = INQUIRY_FILTERS.indexOf((event.target as HTMLElement).id.replace('inquiries-tab-', '') as InquiryFilter);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? INQUIRY_FILTERS.length - 1 : (Math.max(index, 0) + delta + INQUIRY_FILTERS.length) % INQUIRY_FILTERS.length;
    const value = INQUIRY_FILTERS[next] as InquiryFilter;
    void navigate({ to: '/inquiries', search: tabSearch(value) as never }).then(() => document.getElementById(`inquiries-tab-${value}`)?.focus());
  };

  return (
    <>
      <PageHeader
        title={t('inq.title')}
        lead={t('inq.lead')}
        actions={
          canWrite ? (
            <button type="button" className="btn btn-sm" onClick={() => { setSent(false); setAsking(true); }} data-testid="inquiry-general">
              {t('inq.page.general')}
            </button>
          ) : undefined
        }
      />
      <div className="stack">
        {sent && (
          <Alert kind="ok">
            <span>{t('inq.ask.sent')}</span>
          </Alert>
        )}
        {canWrite && (
          <div className="stack-sm">
            <div>
              <button type="button" className="btn" disabled={notify.isPending} onClick={() => notify.mutate()} data-testid="inquiry-notify">
                {t('inq.notify.button')}
              </button>
            </div>
            <p className="hint">{t('inq.notify.hint')}</p>
            {notify.error !== null && <ErrorNotice error={notify.error} />}
            {notify.data !== undefined && notify.error === null && <NotifyOutcome result={notify.data} />}
          </div>
        )}
        <div role="tablist" aria-label={t('inq.page.tabs')} className={styles['tabs']} onKeyDown={onTabKey}>
          {INQUIRY_FILTERS.map((value) => (
            <Link
              key={value}
              id={`inquiries-tab-${value}`}
              role="tab"
              aria-selected={value === filter}
              aria-controls="inquiries-panel"
              tabIndex={value === filter ? 0 : -1}
              to="/inquiries"
              search={tabSearch(value) as never}
              className={styles['tab']}
              data-active={value === filter}
            >
              {value === 'waiting' && waiting !== undefined && waiting > 0 ? t('inq.tab.waitingCount', { count: waiting }) : t(`inq.tab.${value}`)}
            </Link>
          ))}
        </div>
        <ListFilterBar value={filters} onChange={onFilters} options={barOptions} />
        <ListFilterChips value={filters} onChange={onFilters} options={barOptions} />
        <div id="inquiries-panel" role="tabpanel" aria-labelledby={`inquiries-tab-${filter}`} className="stack">
          {query.isError && query.data === undefined ? (
            <ErrorNotice error={query.error} />
          ) : query.data === undefined ? (
            <p role="status" className="muted">
              {t('common.loading')}
            </p>
          ) : rows.length === 0 && !query.hasNextPage && filtered ? (
            <FilteredEmpty onClear={() => onFilters(emptyListFilters())} />
          ) : rows.length === 0 && !query.hasNextPage ? (
            <p data-testid="inquiries-empty">{t(`inq.empty.${filter}`)}</p>
          ) : (
            <ul className={styles['list']} aria-label={t('inq.page.list')} data-testid="inquiries-list">
              {rows.map((inquiry) => (
                <InquiryRow key={inquiry.id} inquiry={inquiry} withSubject />
              ))}
            </ul>
          )}
          {query.hasNextPage && (
            <div>
              <button type="button" className="btn" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} data-testid="inquiries-more">
                {query.isFetchingNextPage ? t('common.loading') : t('inq.page.more')}
              </button>
            </div>
          )}
          {query.isError && query.data !== undefined && <ErrorNotice error={query.error} />}
        </div>
      </div>
      <AskDialog open={asking} onClose={() => setAsking(false)} onSent={() => setSent(true)} />
    </>
  );
}

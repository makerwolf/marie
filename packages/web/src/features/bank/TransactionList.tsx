import { hashKey, useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useRefreshBank } from './bankQueries';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { ErrorNotice } from '../../ui/Alert';
import { FilteredEmpty, ListToolbar, activeFilterCount, emptyListFilters, periodRange, type ListFilterBarOptions, type ListFilters } from '../filters';
import { MarkOf, useOpenInquiryExtra, useInquiryMarks, useOpenInquiryIds } from '../inquiries/marks';
import { NamedWithNote } from '../notes/NoteMark';
import { useDebounced } from '../receipts/useDebounced';
import { OwnTransferBulk, TransferRowText, useTransferProposals } from './OwnTransfers';
import { AutoBookNote, AutomaticMark, useAutomaticExtra } from './AutoBook';
import { BANK_FILTER_OPTIONS, TX_FILTERS, counterpartyOf, type TxFilter } from './bankModel';
import type { RowAnchor } from './rowAnchor';
import { SignedAmount, StateBadge } from './parts';
import { SeriesProposalsBlock } from './SeriesProposals';
import { StrongBulk } from './StrongBulk';
import { StrongProposalPart, useBookOne, useCanBookProposal, useStrongProposals } from './StrongProposals';
import styles from './Bank.module.css';
import { MoreButton } from '../../ui/MoreButton';
import { SortButton } from '../../ui/SortButton';
import { BANK_SORT_KEYS, bankSortParams, clickBankSort, type BankSort } from './bankSort';

const PAGE_SIZE = 25;
/** While the transaction a link named is looked for, a page is as large as the command allows, and this many pages are read at most. */
const SEEK_PAGE_SIZE = 200;
const SEEK_PAGES = 10;
/** What the header of the app covers at the top of the window, in pixels. */
const APP_HEADER = 64;

/** The filters as the command takes them: booking date, direction, amount (days inclusive, minor units without sign). */
function bankFilterInput(filters: ListFilters) {
  const { from, to } = periodRange(filters.period, todayIso());
  return {
    ...(from !== undefined && { from }),
    ...(to !== undefined && { to }),
    ...(filters.direction !== undefined && { direction: filters.direction as 'in' | 'out' }),
    ...(filters.amountFrom !== undefined && { amountFrom: filters.amountFrom }),
    ...(filters.amountTo !== undefined && { amountTo: filters.amountTo }),
  };
}

/** One button per sortable column above the rows, over its column on a wide list; on a narrow one in one wrapping line after the label. */
function SortBar({ sort, onSort }: { sort: BankSort; onSort: (next: BankSort) => void }) {
  const { t } = useI18n();
  return (
    <div className={styles['sortWrap']}>
      <div className={styles['sortBar']} role="group" aria-labelledby="bank-sort-label" data-testid="bank-sort">
        <span id="bank-sort-label" className={styles['sortLabel']}>
          {t('sort.label')}
        </span>
        {BANK_SORT_KEYS.map((key) => (
          <span key={key} className={styles[`sort-${key}`]}>
            <SortButton sortKey={key} label={t(`bankTx.sort.${key}`)} active={sort.key === key} dir={sort.dir} onClick={() => onSort(clickBankSort(sort, key))} />
          </span>
        ))}
      </div>
    </div>
  );
}

/** The transactions of one bank account in one state, newest first unless sorted otherwise, with a search over name, text and IBAN and paging. */
export function TransactionList({
  bankAccountId,
  filter,
  search,
  filters,
  currency,
  selectedId,
  seekId,
  wide,
  anchor,
  onFilter,
  onFilters,
  onSearch,
  sort,
  onSort,
}: {
  bankAccountId: string;
  filter: TxFilter;
  search: string;
  filters: ListFilters;
  currency: string;
  selectedId: string | undefined;
  /** The transaction the page was entered with, if it is the open one: the list loads on until its row is there and brings it into view. Read once. */
  seekId?: string | undefined;
  /** Beside a panel the page stays put; a transaction as a page of its own starts at the top. */
  wide: boolean;
  anchor: RowAnchor;
  onFilter: (filter: TxFilter) => void;
  onFilters: (filters: ListFilters) => void;
  onSearch: (text: string) => void;
  sort: BankSort;
  onSort: (next: BankSort) => void;
}) {
  const { t, date } = useI18n();
  const barOptions: ListFilterBarOptions = {
    ...BANK_FILTER_OPTIONS,
    dateLabel: t('bankTx.filter.dateLabel'),
    directionLabels: { in: t('bankTx.filter.in'), out: t('bankTx.filter.out') },
    directionName: t('bankTx.filter.direction'),
    currency,
  };
  const filtered = activeFilterCount(filters, barOptions) > 0;
  const [text, setText] = useState(search);
  const debounced = useDebounced(text.trim(), 300);
  useEffect(() => {
    if (debounced !== search) onSearch(debounced);
    // The address follows the typing, not the other way round.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const [seeking, setSeeking] = useState(seekId);
  const [pageSize] = useState(seekId === undefined ? PAGE_SIZE : SEEK_PAGE_SIZE);
  const [withInquiry, setWithInquiry] = useState(false);
  const open = useOpenInquiryIds('bank_transaction', withInquiry);
  const inquiryFilter = useOpenInquiryExtra(withInquiry, setWithInquiry, open.data?.capped === true);
  // "With an open inquiry": the server names the ids (up to 500); the list command then loads exactly those.
  const ids = withInquiry ? open.data?.ids : undefined;
  // "Automatisch gebucht": only the transactions the rule of clear proposals booked (ADR-0020, amendment of 2026-12-20).
  const [automatic, setAutomatic] = useState(false);
  const automaticFilter = useAutomaticExtra(automatic, setAutomatic);
  // The sort stands last in the key, so that the rows of the same list in another order can be told from another list.
  const queryKey = ['command', 'bank_transaction.list', 'pages', bankAccountId, filter, search, filters, ids ?? null, automatic, sort];
  const query = useInfiniteQuery({
    enabled: !withInquiry || ids !== undefined,
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callCommand('bank_transaction.list', { bankAccountId, ...bankSortParams(sort), limit: pageSize, ...(filter !== 'all' && { state: filter }), ...(search !== '' && { text: search }), ...bankFilterInput(filters), ...(ids !== undefined && { ids }), ...(automatic && { automatic: true as const }), ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    // While a new sort loads, the rows and the buttons stay (the clicked one keeps the focus); any other change shows "loading".
    placeholderData: (previous, previousQuery) => (previousQuery !== undefined && hashKey(previousQuery.queryKey.slice(0, -1)) === hashKey(queryKey.slice(0, -1)) ? previous : undefined),
    staleTime: 10_000,
  });
  const list = useRef<HTMLUListElement>(null);
  const transactions = query.data?.pages.flatMap((page) => page.transactions) ?? [];
  // The one row the Tab key reaches: the open one if it is shown (another order can move it to a later page), else the first.
  const tabbable = transactions.some((transaction) => transaction.id === selectedId) ? selectedId : transactions[0]?.id;
  // The row that was clicked or the page's anchor keeps its place once the panel (or the list again) has been drawn.
  const shown = transactions.length;
  useLayoutEffect(() => {
    anchor.track(selectedId);
    anchor.restore();
  }, [anchor, selectedId, shown]);
  const { hasNextPage, isFetching, fetchNextPage, isError } = query;
  const pages = query.data?.pages.length ?? 0;
  const isShown = seeking !== undefined && transactions.some((transaction) => transaction.id === seeking);
  useEffect(() => {
    if (seeking === undefined || pages === 0) return;
    if (isShown) {
      const row = [...(list.current?.querySelectorAll<HTMLElement>('[data-bank-row]') ?? [])].find((candidate) => candidate.dataset['txId'] === seeking);
      const place = row?.getBoundingClientRect();
      if (place !== undefined && (place.top < APP_HEADER || place.bottom > window.innerHeight)) row?.scrollIntoView?.({ block: 'center' });
      setSeeking(undefined);
    } else if (selectedId !== seeking || isError || !hasNextPage || pages >= SEEK_PAGES) setSeeking(undefined);
    else if (!isFetching) void fetchNextPage();
  }, [seeking, pages, isShown, selectedId, isError, hasNextPage, isFetching, fetchNextPage]);
  const marks = useInquiryMarks('bank_transaction', transactions.map((transaction) => transaction.id));

  // Transactions with one of the owner's private IBANs (ADR-0040): proposed, never booked by themselves.
  const refresh = useRefreshBank();
  const privateProposals = useQuery(commandQuery('bank_transaction.private_proposals', { bankAccountId }, 10_000));
  const proposals = privateProposals.data?.proposals ?? [];
  const proposalOf = new Map(proposals.map((proposal) => [proposal.transactionId, proposal.direction]));
  const [bulkDone, setBulkDone] = useState<number | undefined>(undefined);
  const bulk = useMutation({
    mutationFn: () => callCommand('bank_transaction.book_private_proposals', { ids: proposals.map((proposal) => proposal.transactionId) }),
    onSuccess: async (result) => {
      setBulkDone(result.booked.length);
      await refresh();
    },
  });

  // Transfers between own bank accounts (ADR-0076).
  const transfers = useTransferProposals(bankAccountId);
  const transferOf = new Map(transfers.map((proposal) => [proposal.transactionId, proposal]));

  // Very likely matches (ADR-0020, 2026-12-20): in the row of an open transaction, and in the bulk block above the list.
  const strong = useStrongProposals(bankAccountId, filter === 'open' || filter === 'all');
  const strongOf = new Map(strong.map((row) => [row.transactionId, row]));
  const canBookStrong = useCanBookProposal();
  const bookOne = useBookOne();

  const move = useCallback((event: KeyboardEvent<HTMLUListElement>) => {
    // The buttons of the proposals take Tab; the arrow keys move between the rows only.
    if ((event.target as HTMLElement).closest('button') !== null) return;
    const rows = Array.from(list.current?.querySelectorAll<HTMLAnchorElement>('[data-bank-row]') ?? []);
    const index = rows.findIndex((row) => row === document.activeElement);
    let target = -1;
    if (event.key === 'ArrowDown') target = Math.min(index + 1, rows.length - 1);
    else if (event.key === 'ArrowUp') target = Math.max(index - 1, 0);
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = rows.length - 1;
    if (target >= 0) {
      event.preventDefault();
      rows[target]?.focus();
    }
  }, []);

  return (
    <div className="stack">
      <ListToolbar
        search={{ id: 'bank-search', label: t('bankTx.search'), placeholder: t('bankTx.search.placeholder'), value: text, onChange: setText }}
        filters={{ value: filters, onChange: onFilters, options: barOptions }}
        extras={[inquiryFilter, automaticFilter]}
        views={
          <div className="field">
            <label htmlFor="bank-state">{t('bankTx.filter.state')}</label>
            <select id="bank-state" className="select" value={filter} onChange={(event) => onFilter(event.target.value as TxFilter)} data-testid="bank-state">
              {TX_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {value === 'all' ? t('bankTx.filter.all') : t(`bankTx.state.${value}`)}
                </option>
              ))}
            </select>
          </div>
        }
      />
      {open.isError && <ErrorNotice error={open.error} />}
      {query.isError && <ErrorNotice error={query.error} />}
      {bulk.error !== null && <ErrorNotice error={bulk.error} />}
      {bulkDone !== undefined && proposals.length === 0 && (
        <p role="status" data-testid="bank-private-done">
          {t('bankTx.private.bulk.done', { count: bulkDone })}
        </p>
      )}
      {proposals.length > 0 && (
        <div className="stack-sm" data-testid="bank-private-bulk">
          <button type="button" className="btn" disabled={bulk.isPending} onClick={() => bulk.mutate()}>
            {t('bankTx.private.bulk', { count: proposals.length })}
          </button>
          <p className="hint">{t('bankTx.private.bulk.hint')}</p>
        </div>
      )}
      <OwnTransferBulk key={bankAccountId} proposals={transfers} />
      <StrongBulk key={`${bankAccountId}-${filter}`} rows={strong} canBook={canBookStrong} bookOne={bookOne} wide={wide} />
      <AutoBookNote rows={strong} />
      <SeriesProposalsBlock bankAccountId={bankAccountId} />
      {query.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {query.data !== undefined && transactions.length === 0 && filtered && <FilteredEmpty onClear={() => onFilters(emptyListFilters())} />}
      {query.data !== undefined && transactions.length === 0 && !filtered && (
        <section className="card stack" aria-labelledby="bank-tx-empty" data-testid="bank-tx-empty">
          <h2 id="bank-tx-empty" className="h3">
            {search !== '' ? t('bankTx.empty.search') : t(`bankTx.empty.${filter}.title`)}
          </h2>
          {search === '' && <p>{t(`bankTx.empty.${filter}.body`)}</p>}
        </section>
      )}
      {transactions.length > 0 && (
        <>
          <SortBar sort={sort} onSort={onSort} />
          <ul ref={list} className={styles['txList']} aria-label={t('bankTx.list')} onKeyDown={move} data-testid="bank-tx-list">
            {transactions.map((transaction) => {
              const name = counterpartyOf(transaction);
              const proposal = strongOf.get(transaction.id);
              const transfer = transferOf.get(transaction.id);
              const failure = bookOne.failures.get(transaction.id);
              const withProposal = proposal !== undefined || failure !== undefined;
              return (
                <li key={transaction.id} className={withProposal ? styles['txItemProposal'] : undefined}>
                  <Link
                    to="/bank"
                    search={(previous) => ({ ...previous, tx: transaction.id })}
                    {...(wide ? { resetScroll: false } : {})}
                    onClick={(event) => {
                      // Only a click that changes this page: not the row already open, not "open in a new tab".
                      if (transaction.id !== selectedId && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) anchor.remember(transaction.id);
                    }}
                    className={styles['txRow']}
                    aria-current={transaction.id === selectedId ? 'true' : undefined}
                    tabIndex={transaction.id === tabbable ? 0 : -1}
                    data-bank-row
                    data-tx-id={transaction.id}
                  >
                    <span className={styles['txDate']}>{date(transaction.bookingDate)}</span>
                    <span className={styles['txMain']}>
                      <NamedWithNote name={name ?? t('bankTx.noCounterparty')} text={transaction.note?.text} />
                      <MarkOf marks={marks} id={transaction.id} />
                      <span className={`muted ${styles['txText']}`} data-testid="tx-row-text">
                        {transaction.remittance ?? ''}
                      </span>
                      {transfer !== undefined && <TransferRowText proposal={transfer} />}
                      {proposalOf.has(transaction.id) && (
                        <span data-testid="bank-private-proposal">{t(proposalOf.get(transaction.id) === 'withdrawal' ? 'bankTx.private.withdrawal' : 'bankTx.private.deposit')}</span>
                      )}
                    </span>
                    <span className={styles['txState']}>
                      <StateBadge state={transaction.state} />
                      {transaction.automatic && <AutomaticMark />}
                    </span>
                    <span className={styles['txAmount']}>
                      <SignedAmount transaction={transaction} />
                    </span>
                  </Link>
                  {withProposal && (
                    <StrongProposalPart
                      row={proposal}
                      failure={failure}
                      canBook={proposal !== undefined && canBookStrong(proposal)}
                      busy={bookOne.mutation.isPending}
                      pending={bookOne.pendingId === transaction.id}
                      onBook={(row) => bookOne.mutation.mutate(row)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          <div className="cluster-between">
            <p className="muted" role="status">
              {t('bankTx.shown', { count: transactions.length })}
            </p>
            {query.hasNextPage && !query.isPlaceholderData && (
              <MoreButton query={query} label={t('journal.more')} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

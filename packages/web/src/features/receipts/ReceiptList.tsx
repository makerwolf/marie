import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { callCommand } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { SortButton } from '../../ui/SortButton';
import { JustBookedNotice } from './JustBookedNotice';
import { MarkOf, useInquiryMarks, useOpenInquiryExtra, useOpenInquiryIds } from '../inquiries/marks';
import { DroppedNotice, FilterCurrencyNote, FilteredEmpty, ListToolbar, activeFilterCount, emptyListFilters, listFiltersToSearch, periodRange, useVatDateChoices, type ListFilterBarOptions, type ListFilters, type SecondDate } from '../filters';
import { filterParams, useRouteFilterChange } from '../filters/useRouteFilters';
import { todayIso } from '../../i18n/format';
import { NamedWithNote } from '../notes/NoteMark';
import { ExtractionListHint } from '../extraction/ExtractionHint';
import { DropZones } from './DropZones';
import { RECEIPT_FILTER_OPTIONS, RECEIPT_TABS, SEARCH_MAX, fileMarkOf, hasBookingDraft, missingOf, rejectionOf, tabQuery, type ReceiptTab, type ReceiptDirection, type ReceiptListItem } from './receiptModel';
import styles from './Receipts.module.css';
import seriesStyles from './Series.module.css';
import { clickSort, receiptSortParams, receiptSortToSearch, type ReceiptSort, type ReceiptSortKey } from './receiptSort';
import { PagesDialog } from './PagesDialog';
import { asksAboutPages, usesTouch } from './pagesModel';
import { UploadPanel } from './UploadPanel';
import { useUploadQueue } from './useUploadQueue';
import { MoreButton } from '../../ui/MoreButton';

const PAGE_SIZE = 25;
const ACCEPT = 'application/pdf,image/png,image/jpeg,application/xml,text/xml,.pdf,.png,.jpg,.jpeg,.xml';

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

/** The drop zone under an event, if the event is over one. */
function zoneOf(target: EventTarget | null): ReceiptDirection | undefined {
  const zone = target instanceof Element ? target.closest('[data-drop-direction]') : null;
  return zone === null ? undefined : (zone.getAttribute('data-drop-direction') as ReceiptDirection);
}

function Row({ receipt, tabIndex, onFocusRow, marks, bySupply, withStatus }: { receipt: ReceiptListItem; tabIndex: 0 | -1; onFocusRow: () => void; marks: ReadonlyMap<string, number>; bySupply: boolean; withStatus: boolean }) {
  const { t, money, date } = useI18n();
  const mark = fileMarkOf(receipt.fileMimeType);
  const state = hasBookingDraft(receipt) ? 'drafted' : receipt.status;
  const missing = missingOf(receipt);
  const rejection = rejectionOf(receipt);
  const reason = rejection === undefined ? undefined : 'key' in rejection ? t(rejection.key) : rejection.text;
  // The date the list is sorted by, where the row has it: the supply date under that choice; the payment date is not a field of the row.
  const shownDate = bySupply ? (receipt.serviceDateTo ?? receipt.issueDate) : receipt.issueDate;
  const title = receipt.supplierName !== null && receipt.supplierName !== '' ? receipt.supplierName : (receipt.fileName ?? t('receipts.unnamed'));
  return (
    <li>
      <Link to="/receipts/$receiptId" params={{ receiptId: receipt.id }} className={styles['row']} tabIndex={tabIndex} onFocus={onFocusRow} data-receipt-row>
        <span className={styles['mark']} data-mark={mark} title={t(`receipts.file.${mark}`)}>
          <Icon name="receipt" size={16} />
          <span>{mark === 'file' ? '?' : mark.toUpperCase()}</span>
          <span className="visually-hidden">{t(`receipts.file.${mark}`)}</span>
        </span>
        <span className={styles['rowMain']}>
          <NamedWithNote name={title} text={receipt.note?.text} />
          <MarkOf marks={marks} id={receipt.id} />
          {withStatus && (
            <span className={`status status-r-${state}`} data-testid="status-marker" data-status={state}>
              {t(`receipts.status.${state}`)}
            </span>
          )}
          <span className="muted">{receipt.documentNumber ?? '–'}</span>
          {receipt.direction === 'income' && (
            <span className={styles['incomeMark']} data-testid="income-mark">
              {t('receipts.income.mark')}
            </span>
          )}
          {receipt.series && (
            <span className={seriesStyles['marker']} title={receipt.series.name} data-testid="series-marker">
              {t('series.marker')}
              <span className="visually-hidden">: {receipt.series.name}</span>
            </span>
          )}
        </span>
        <span className={styles['rowDate']}>{shownDate === null ? <span className="muted">–</span> : date(shownDate)}</span>
        <span className={`num ${styles['rowAmount']}`}>
          {receipt.grossTotal === null ? <span className="muted">–</span> : money(receipt.grossTotal, receipt.currency ?? 'EUR')}
        </span>
        {/* A rejected receipt is no unfinished work: its reason stands where the others say what is missing. */}
        {reason !== undefined ? (
          <span className={styles['rowReason']} title={reason} data-testid="rejected-reason">
            <span className="visually-hidden">{t('receipts.reason')}: </span>
            {reason}
          </span>
        ) : (
          <span className={styles['rowMissing']}>
            {missing.length === 0 ? (
              <span className="visually-hidden">{t('receipts.complete')}</span>
            ) : (
              missing.map((item) => (
                <span key={item} className={styles['chip']}>
                  {t(item === 'supplier' && receipt.direction === 'income' ? 'receipts.missing.issuer' : `receipts.missing.${item}`)}
                </span>
              ))
            )}
          </span>
        )}
      </Link>
    </li>
  );
}

const SORT_COLUMNS: readonly ReceiptSortKey[] = ['name', 'number', 'date', 'amount'];

/**
 * One button per sortable column above the rows. On a wide screen the buttons stand over their columns (name and number share the
 * first); on a narrow one they wrap in one line after the label. The active button shows an arrow and names its direction.
 */
function SortBar({ sort, onSort, dateLabel, withReason }: { sort: ReceiptSort; onSort: (next: ReceiptSort) => void; dateLabel: string; withReason: boolean }) {
  const { t } = useI18n();
  const button = (key: ReceiptSortKey) => (
    <SortButton key={key} sortKey={key} label={key === 'date' ? dateLabel : t(`receipts.sort.${key}`)} active={sort.key === key} dir={sort.dir} onClick={() => onSort(clickSort(sort, key))} />
  );
  return (
    <div className={styles['sortBar']} role="group" aria-labelledby="receipts-sort-label" data-testid="receipts-sort">
      <span id="receipts-sort-label" className={styles['sortLabel']}>
        {t('sort.label')}
      </span>
      <span className={styles['sortSpacer']} aria-hidden="true" />
      <span className={styles['sortMain']}>
        {button('name')}
        {button('number')}
      </span>
      <span className={styles['sortDate']}>{button('date')}</span>
      <span className={styles['sortAmount']}>{button('amount')}</span>
      {/* A heading only: free text has no useful order. The rows name it themselves for a screen reader. */}
      {withReason && (
        <span className={styles['reasonHead']} aria-hidden="true">
          {t('receipts.reason')}
        </span>
      )}
    </div>
  );
}

/** The receipts of one tab, newest first, with the keyboard: arrows move, Home and End jump, Enter opens (it is a link). */
function Items({ status, search, searchAll, filters, sort, onSort, offered, withInquiry, onChange }: { status: ReceiptTab; search: string; searchAll: Record<string, unknown>; filters: ListFilters; sort: ReceiptSort; onSort: (next: ReceiptSort) => void; offered: readonly SecondDate[] | undefined; withInquiry: boolean; onChange: (next: ListFilters) => void }) {
  const { t } = useI18n();
  const params = filterParams(filters, offered);
  // "With an open inquiry": the server names the ids (up to 500); the list command then loads exactly those.
  const open = useOpenInquiryIds('receipt', withInquiry);
  const ids = withInquiry ? open.data?.ids : undefined;
  const query = useInfiniteQuery({
    queryKey: ['command', 'receipt.list', 'pages', status, filters.direction ?? 'all', params, sort, ids ?? null, search],
    // While a search is typed the rows stay until the next answer is there (each tab is its own component, see `key`).
    placeholderData: keepPreviousData,
    enabled: !withInquiry || ids !== undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callCommand('receipt.list', { ...tabQuery(status), ...(search !== '' && { search }), ...receiptSortParams(sort), limit: PAGE_SIZE, ...params, ...(filters.direction === 'expense' || filters.direction === 'income' ? { direction: filters.direction } : {}), ...(ids !== undefined && { ids }), ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 10_000,
  });
  const list = useRef<HTMLUListElement>(null);
  const [current, setCurrent] = useState(0);
  const receipts = query.data?.pages.flatMap((page) => page.receipts) ?? [];
  const marks = useInquiryMarks('receipt', receipts.map((receipt) => receipt.id));

  const move = useCallback((event: KeyboardEvent<HTMLUListElement>) => {
    const rows = Array.from(list.current?.querySelectorAll<HTMLAnchorElement>('[data-receipt-row]') ?? []);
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

  if (open.isError) return <ErrorNotice error={open.error} />;
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.isPending) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const first = query.data.pages[0];
  const filtered = activeFilterCount(filters, RECEIPT_FILTER_OPTIONS) > 0;
  const showMissing = (kind: 'date' | 'amount'): void => onChange({ ...filters, missing: kind });
  const notices = (
    <>
      <DroppedNotice count={first?.withoutDate ?? 0} kind={params.dateField === 'payment' ? 'unpaid' : 'date'} onShow={() => showMissing('date')} />
      <DroppedNotice count={first?.withoutAmount ?? 0} kind="amount" onShow={() => showMissing('amount')} />
    </>
  );
  // A search that finds nothing in one tab offers the same search and filters over all receipts (ADR-0067 section 5).
  const inAll =
    search !== '' && status !== 'all' ? (
      <p>
        <Link to="/receipts" search={searchAll} data-testid="search-all">
          {t('receipts.search.all')}
        </Link>
      </p>
    ) : null;
  if (receipts.length === 0 && filtered) {
    return (
      <div className="stack">
        {notices}
        <FilteredEmpty onClear={() => onChange(emptyListFilters())} />
        {inAll}
      </div>
    );
  }
  if (receipts.length === 0 && search !== '') {
    return (
      <section className="card stack" aria-labelledby="receipts-empty" data-testid="receipts-search-empty">
        <h2 id="receipts-empty" className="h3">
          {status === 'all' ? t('receipts.search.none') : t('receipts.search.noneInTab', { tab: t(`receipts.tab.${status}`) })}
        </h2>
        {inAll}
      </section>
    );
  }
  if (receipts.length === 0) {
    return (
      <section className="card stack" aria-labelledby="receipts-empty" data-testid="receipts-empty">
        <h2 id="receipts-empty" className="h3">
          {t(`receipts.empty.${status}.title`)}
        </h2>
        <p>{t(`receipts.empty.${status}.body`)}</p>
        {status === 'inbox' && (
          <ul className={styles['ways']}>
            <li>{t('receipts.empty.way.upload')}</li>
            <li>{t('receipts.empty.way.agents')}</li>
          </ul>
        )}
      </section>
    );
  }
  return (
    <div className="stack">
      {notices}
      {(filters.amountFrom !== undefined || filters.amountTo !== undefined) && receipts.some((receipt) => receipt.currency !== null && receipt.currency !== 'EUR') && <FilterCurrencyNote />}
      {sort.key === 'amount' && new Set(receipts.map((receipt) => receipt.currency ?? 'EUR')).size > 1 && <FilterCurrencyNote message={t('receipts.sort.currency')} />}
      <div className={styles['table']} data-reason={status === 'rejected'}>
        <SortBar sort={sort} onSort={onSort} dateLabel={t(params.dateField === undefined ? 'receipts.filter.dateLabel' : `filters.date.${params.dateField}`)} withReason={status === 'rejected'} />
        <ul ref={list} className={styles['list']} aria-label={t(`receipts.tab.${status}`)} onKeyDown={move}>
          {receipts.map((receipt, index) => (
            <Row key={receipt.id} receipt={receipt} tabIndex={index === Math.min(current, receipts.length - 1) ? 0 : -1} onFocusRow={() => setCurrent(index)} marks={marks} bySupply={params.dateField === 'supply'} withStatus={status === 'all'} />
          ))}
        </ul>
      </div>
      {withInquiry && open.data?.capped === true && (
        <p className="hint" data-testid="open-inquiry-capped">
          {t('inq.filter.capped')}
        </p>
      )}
      <div className="cluster-between">
        <p className="muted" role="status">
          {t('receipts.shown', { count: receipts.length })}
        </p>
        {query.hasNextPage && (
          <MoreButton query={query} label={t('journal.more')} data-testid="receipts-more" />
        )}
      </div>
    </div>
  );
}

/** The inbox: upload by button or by dropping files on one of two zones (expense, income), and the receipts by status. */
export function ReceiptList({ status, search, filters, sort }: { status: ReceiptTab; search: string; filters: ListFilters; sort: ReceiptSort }) {
  const { t } = useI18n();
  const changeFilters = useRouteFilterChange('/receipts');
  const offered = useVatDateChoices(periodRange(filters.period, todayIso()));
  const barOptions: ListFilterBarOptions = {
    ...RECEIPT_FILTER_OPTIONS,
    dateLabel: t('receipts.filter.dateLabel'),
    directionName: t('receipts.filter.label'),
    directionLabels: { expense: t('receipts.filter.expense'), income: t('receipts.filter.income') },
    allDirectionsLabel: t('receipts.filter.all'),
  };
  const navigate = useNavigate();
  // The search text stands in the address (`q`), written a short pause after the typing; the list searches what the address holds.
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
      void navigate({
        to: '/receipts',
        replace: true,
        search: ((previous: Record<string, unknown>) => {
          const rest: Record<string, unknown> = { ...previous };
          delete rest['q'];
          return { ...rest, ...(next !== '' && { q: next }) };
        }) as never,
      } as never);
    }, 250);
    return () => clearTimeout(timer);
  }, [typed, navigate]);
  const filterSearch = { ...(typed.trim() !== '' && { q: typed.trim() }), ...listFiltersToSearch(filters), ...receiptSortToSearch(sort) };
  const onSort = (next: ReceiptSort): void => {
    void navigate({
      to: '/receipts',
      search: ((previous: Record<string, unknown>) => {
        const rest: Record<string, unknown> = { ...previous };
        delete rest['sort'];
        delete rest['order'];
        return { ...rest, ...receiptSortToSearch(next) };
      }) as never,
    } as never);
  };
  const client = useQueryClient();
  const canWrite = useCan('receipts:write');
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [withInquiry, setWithInquiry] = useState(false);
  const inquiryFilter = useOpenInquiryExtra(withInquiry, setWithInquiry);
  // What the files of the picker are uploaded as: set by the button that opened it.
  const pickedAs = useRef<ReceiptDirection>('expense');
  const pick = (direction: ReceiptDirection): void => {
    pickedAs.current = direction;
    picker.current?.click();
  };
  const queue = useUploadQueue(() => {
    void client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
  });

  // Files that wait for the answer "one receipt or several?" (ADR-0065 section 6); the direction is that of the moment they were chosen.
  const [asking, setAsking] = useState<{ files: File[]; direction: ReceiptDirection } | undefined>(undefined);
  const askingRef = useRef(asking);
  askingRef.current = asking;
  const offer = useCallback(
    (files: File[], direction: ReceiptDirection): void => {
      if (asksAboutPages(files, usesTouch())) {
        setAsking({ files, direction });
        return;
      }
      queue.add(files, direction);
    },
    [queue.add],
  );
  const offerRef = useRef(offer);
  offerRef.current = offer;

  // Files dragged anywhere over the page show the two zones, which cover the window; the zone of the drop says what the files are.
  const [over, setOver] = useState<ReceiptDirection | undefined>(undefined);
  const depth = useRef(0);
  const endDrag = useCallback((): void => {
    depth.current = 0;
    setDragging(false);
    setOver(undefined);
  }, []);
  useEffect(() => {
    if (!canWrite) return;
    const enter = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth.current += 1;
      setDragging(true);
    };
    const move = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setOver(zoneOf(event.target));
    };
    const leave = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) endDrag();
    };
    const drop = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      endDrag();
      // A drop while the question is open changes nothing: the question is about the files it was opened with.
      if (askingRef.current !== undefined) return;
      // Before the zones are drawn a drop has none: it is an expense, the usual case.
      offerRef.current(Array.from(event.dataTransfer?.files ?? []), zoneOf(event.target) ?? 'expense');
    };
    document.addEventListener('dragenter', enter);
    document.addEventListener('dragover', move);
    document.addEventListener('dragleave', leave);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragenter', enter);
      document.removeEventListener('dragover', move);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('drop', drop);
    };
  }, [canWrite, endDrag]);

  // Tabs: arrows move between them and open the tab (automatic activation: the list is only a query away).
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const focused = (event.target as HTMLElement).id.replace('receipts-tab-', '');
    const index = Math.max(RECEIPT_TABS.indexOf(focused as ReceiptTab), 0);
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? RECEIPT_TABS.length - 1 : (index + delta + RECEIPT_TABS.length) % RECEIPT_TABS.length;
    void navigate({ to: '/receipts', search: { status: RECEIPT_TABS[next] as ReceiptTab, ...filterSearch } }).then(() => {
      document.getElementById(`receipts-tab-${RECEIPT_TABS[next]}`)?.focus();
    });
  };

  return (
    <>
      <PageHeader
        title={t('nav.receipts')}
        lead={t('receipts.lead')}
        actions={
          canWrite ? (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                accept={ACCEPT}
                className="visually-hidden"
                tabIndex={-1}
                aria-hidden="true"
                data-testid="file-input"
                onChange={(event) => {
                  offer(Array.from(event.target.files ?? []), pickedAs.current);
                  event.target.value = '';
                }}
              />
              <button type="button" className="btn btn-primary" onClick={() => pick('expense')}>
                <Icon name="download" />
                <span>{t('receipts.upload')}</span>
              </button>
              <button type="button" className="btn" title={t('receipts.direction.income.hint')} data-testid="upload-income" onClick={() => pick('income')}>
                <span>{t('receipts.upload.income')}</span>
              </button>
            </>
          ) : undefined
        }
      />
      <JustBookedNotice on="list" />
      <PagesDialog
        files={asking?.files}
        onCancel={() => setAsking(undefined)}
        onSend={(files, asOne) => {
          if (asking === undefined) return;
          if (asOne) queue.addAsOne(files, asking.direction);
          else queue.add(files, asking.direction);
          setAsking(undefined);
        }}
      />
      {dragging && <DropZones over={over} onDismiss={endDrag} />}
      <div className="stack">
        <ExtractionListHint />
        <UploadPanel items={queue.items} onDismiss={queue.dismiss} onClear={queue.clearFinished} onAnswer={queue.setAnswer} onRead={queue.read} />
        <div role="tablist" aria-label={t('receipts.tabs')} className={styles['tabs']} onKeyDown={onTabKey}>
          {RECEIPT_TABS.map((value) => (
            <Link
              key={value}
              id={`receipts-tab-${value}`}
              role="tab"
              aria-selected={value === status}
              aria-controls="receipts-panel"
              tabIndex={value === status ? 0 : -1}
              to="/receipts"
              search={{ status: value, ...filterSearch }}
              className={styles['tab']}
              data-active={value === status}
            >
              {t(`receipts.tab.${value}`)}
            </Link>
          ))}
        </div>
        <ListToolbar search={{ id: 'receipt-search', label: t('receipts.search'), placeholder: t('receipts.search.placeholder'), value: typed, onChange: (text) => setTyped(text.slice(0, SEARCH_MAX)) }} filters={{ value: filters, onChange: changeFilters, options: barOptions, secondDates: offered }} extras={[inquiryFilter]} />
        <div id="receipts-panel" role="tabpanel" aria-labelledby={`receipts-tab-${status}`}>
          <Items key={status} status={status} search={search.trim()} searchAll={{ status: 'all', ...filterSearch }} filters={filters} sort={sort} onSort={onSort} offered={offered} withInquiry={withInquiry} onChange={changeFilters} />
        </div>
        <p>
          <Link to="/receipts/series" data-testid="series-link">
            {t('series.link')}
          </Link>
        </p>
      </div>
    </>
  );
}

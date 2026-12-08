import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { callCommand } from '../../api/client';
import { useCan, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { INBOX_STATUSES, fileMarkOf, missingOf, type InboxStatus, type ReceiptListItem } from './receiptModel';
import styles from './Receipts.module.css';
import seriesStyles from './Series.module.css';
import { UploadPanel } from './UploadPanel';
import { useUploadQueue } from './useUploadQueue';

const PAGE_SIZE = 25;
const ACCEPT = 'application/pdf,image/png,image/jpeg,application/xml,text/xml,.pdf,.png,.jpg,.jpeg,.xml';

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function Row({ receipt, tabIndex, onFocusRow }: { receipt: ReceiptListItem; tabIndex: 0 | -1; onFocusRow: () => void }) {
  const { t, money, date } = useI18n();
  const mark = fileMarkOf(receipt.fileMimeType);
  const missing = missingOf(receipt);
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
          <strong>{title}</strong>
          <span className="muted">{receipt.documentNumber ?? '–'}</span>
          {receipt.series !== null && (
            <span className={seriesStyles['marker']} title={receipt.series.name} data-testid="series-marker">
              {t('series.marker')}
              <span className="visually-hidden">: {receipt.series.name}</span>
            </span>
          )}
        </span>
        <span className={styles['rowDate']}>{receipt.issueDate === null ? <span className="muted">–</span> : date(receipt.issueDate)}</span>
        <span className={`num ${styles['rowAmount']}`}>
          {receipt.grossTotal === null ? <span className="muted">–</span> : money(receipt.grossTotal, receipt.currency ?? 'EUR')}
        </span>
        <span className={styles['rowMissing']}>
          {missing.length === 0 ? (
            <span className="visually-hidden">{t('receipts.complete')}</span>
          ) : (
            missing.map((item) => (
              <span key={item} className={styles['chip']}>
                {t(`receipts.missing.${item}`)}
              </span>
            ))
          )}
        </span>
      </Link>
    </li>
  );
}

/** The receipts of one status, newest first, with the keyboard: arrows move, Home and End jump, Enter opens (it is a link). */
function Items({ status }: { status: InboxStatus }) {
  const { t } = useI18n();
  const query = useInfiniteQuery({
    queryKey: ['command', 'receipt.list', 'pages', status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callCommand('receipt.list', { status, order: 'newest', limit: PAGE_SIZE, ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 10_000,
  });
  const list = useRef<HTMLUListElement>(null);
  const [current, setCurrent] = useState(0);
  const receipts = query.data?.pages.flatMap((page) => page.receipts) ?? [];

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

  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.isPending) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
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
      <ul ref={list} className={styles['list']} aria-label={t(`receipts.tab.${status}`)} onKeyDown={move}>
        {receipts.map((receipt, index) => (
          <Row key={receipt.id} receipt={receipt} tabIndex={index === Math.min(current, receipts.length - 1) ? 0 : -1} onFocusRow={() => setCurrent(index)} />
        ))}
      </ul>
      <div className="cluster-between">
        <p className="muted" role="status">
          {t('receipts.shown', { count: receipts.length })}
        </p>
        {query.hasNextPage && (
          <button type="button" className="btn" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {query.isFetchingNextPage ? t('common.loading') : t('journal.more')}
          </button>
        )}
      </div>
    </div>
  );
}

/** The inbox: upload by button or by dropping files anywhere on the page, and the receipts by status. */
export function ReceiptList({ status }: { status: InboxStatus }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('receipts:write');
  const picker = useRef<HTMLInputElement>(null);
  const hasSeries = (useCommandQuery('receipt_series.list', { limit: 1 }, { staleTime: 60_000 }).data?.series.length ?? 0) > 0;
  const [dragging, setDragging] = useState(false);
  const queue = useUploadQueue(() => {
    void client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
  });

  // Files dropped anywhere on the page, not only on a drop zone: the page is the target.
  useEffect(() => {
    if (!canWrite) return;
    let depth = 0;
    const enter = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const over = (event: DragEvent): void => {
      if (hasFiles(event)) event.preventDefault();
    };
    const leave = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      queue.add(Array.from(event.dataTransfer?.files ?? []));
    };
    document.addEventListener('dragenter', enter);
    document.addEventListener('dragover', over);
    document.addEventListener('dragleave', leave);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragenter', enter);
      document.removeEventListener('dragover', over);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('drop', drop);
    };
  }, [canWrite, queue.add]);

  // Tabs: arrows move between them and open the tab (automatic activation: the list is only a query away).
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const focused = (event.target as HTMLElement).id.replace('receipts-tab-', '');
    const index = Math.max(INBOX_STATUSES.indexOf(focused as InboxStatus), 0);
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? INBOX_STATUSES.length - 1 : (index + delta + INBOX_STATUSES.length) % INBOX_STATUSES.length;
    void navigate({ to: '/receipts', search: { status: INBOX_STATUSES[next] as InboxStatus } }).then(() => {
      document.getElementById(`receipts-tab-${INBOX_STATUSES[next]}`)?.focus();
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
                  queue.add(Array.from(event.target.files ?? []));
                  event.target.value = '';
                }}
              />
              <button type="button" className="btn btn-primary" onClick={() => picker.current?.click()}>
                <Icon name="download" />
                <span>{t('receipts.upload')}</span>
              </button>
            </>
          ) : undefined
        }
      />
      {dragging && (
        <div className={styles['drop']} role="presentation" data-testid="drop-overlay">
          <p>{t('receipts.drop')}</p>
        </div>
      )}
      <div className="stack">
        <UploadPanel items={queue.items} onDismiss={queue.dismiss} onClear={queue.clearFinished} />
        <div role="tablist" aria-label={t('receipts.tabs')} className={styles['tabs']} onKeyDown={onTabKey}>
          {INBOX_STATUSES.map((value) => (
            <Link
              key={value}
              id={`receipts-tab-${value}`}
              role="tab"
              aria-selected={value === status}
              aria-controls="receipts-panel"
              tabIndex={value === status ? 0 : -1}
              to="/receipts"
              search={{ status: value }}
              className={styles['tab']}
              data-active={value === status}
            >
              {t(`receipts.tab.${value}`)}
            </Link>
          ))}
        </div>
        <div id="receipts-panel" role="tabpanel" aria-labelledby={`receipts-tab-${status}`}>
          <Items status={status} />
        </div>
        {hasSeries && (
          <p>
            <Link to="/receipts/series" data-testid="series-link">
              {t('series.link')}
            </Link>
          </p>
        )}
      </div>
    </>
  );
}

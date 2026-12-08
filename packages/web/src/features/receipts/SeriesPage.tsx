import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ReceiptStatus } from './ReviewPage';
import styles from './Series.module.css';
import { SeriesDocument, useIntervalLabel } from './SeriesParts';

/** One series: what it is, its document, and the receipts the old system made from it, newest first. */
export function SeriesPage({ seriesId }: { seriesId: string }) {
  const { t, date, money } = useI18n();
  const interval = useIntervalLabel();
  const canFiles = useCan('files:read');
  const series = useQuery({ ...commandQuery('receipt_series.get', { id: seriesId }, 0), refetchOnMount: 'always' });

  if (series.isError) {
    return (
      <>
        <PageHeader title={t('series.title')} />
        <ErrorNotice error={series.error} />
        <p>
          <Link to="/receipts/series">{t('series.back')}</Link>
        </p>
      </>
    );
  }
  if (series.data === undefined) {
    return (
      <>
        <PageHeader title={t('series.title')} />
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </>
    );
  }
  const data = series.data;
  const receipts = [...data.receipts].reverse();
  const caption = t('series.receipts.caption', { name: data.name });
  return (
    <div className="stack">
      <PageHeader
        title={data.name}
        titleSuffix={t('series.title')}
        lead={t('series.lead')}
        actions={
          <Link to="/receipts/series" className="btn btn-sm">
            {t('series.back')}
          </Link>
        }
      />
      <section className="card stack" aria-label={t('series.head')} data-testid="series-head">
        <dl className={styles['facts']}>
          <dt>{t('series.supplier')}</dt>
          <dd>{data.supplierName === null || data.supplierName === '' ? <span className="muted">–</span> : data.supplierName}</dd>
          <dt>{t('series.interval')}</dt>
          <dd data-testid="series-interval">{interval(data.intervalMonths)}</dd>
          <dt>{t('series.start')}</dt>
          <dd>{date(data.startDate)}</dd>
          <dt>{t('series.end')}</dt>
          <dd data-testid="series-end">{data.endDate === null ? t('series.running') : date(data.endDate)}</dd>
          {data.description !== null && data.description !== '' && (
            <>
              <dt>{t('series.description')}</dt>
              <dd>{data.description}</dd>
            </>
          )}
        </dl>
      </section>

      <section className="stack" aria-labelledby="series-document">
        <h2 id="series-document" className="h3">
          {t('series.document')}
        </h2>
        {data.file === null ? (
          <p className="muted" data-testid="series-no-file">
            {t('series.noFile')}
          </p>
        ) : canFiles ? (
          <div className={styles['viewer']}>
            <SeriesDocument seriesId={data.id} mimeType={data.file.mimeType} fileName={data.file.originalName} />
          </div>
        ) : (
          <Alert kind="info" live={false}>
            <span>{t('review.noFileAccess')}</span>
          </Alert>
        )}
      </section>

      <section className="stack" aria-labelledby="series-receipts">
        <h2 id="series-receipts" className="h3">
          {t('series.receipts')}
        </h2>
        <p className="muted" role="status" data-testid="series-count">
          {t('series.count', { count: data.receiptCount })}
        </p>
        {receipts.length > 0 && (
          <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
            <table data-testid="series-receipts">
              <caption className="visually-hidden">{caption}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('series.col.date')}</th>
                  <th scope="col" className="num">
                    {t('series.col.gross')}
                  </th>
                  <th scope="col">{t('series.col.status')}</th>
                </tr>
              </thead>
              <tbody>
                {receipts.map((receipt) => (
                  <tr key={receipt.id} data-testid="series-receipt">
                    <th scope="row">
                      <Link to="/receipts/$receiptId" params={{ receiptId: receipt.id }}>
                        {receipt.issueDate === null ? t('series.noDate') : date(receipt.issueDate)}
                      </Link>
                    </th>
                    <td className="num">{receipt.grossTotal === null ? <span className="muted">–</span> : money(receipt.grossTotal, receipt.currency ?? 'EUR')}</td>
                    <td>
                      <ReceiptStatus status={receipt.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

const PAGE = 50;

/** All series, oldest first (as the server lists them). */
export function SeriesList() {
  const { t, date } = useI18n();
  const interval = useIntervalLabel();
  const list = useInfiniteQuery({
    queryKey: ['command', 'receipt_series.list', 'pages'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => callCommand('receipt_series.list', { limit: PAGE, ...(pageParam !== undefined && { afterId: pageParam }) }, { signal }),
    getNextPageParam: (last) => last.nextAfterId ?? undefined,
    staleTime: 10_000,
  });
  const rows = list.data?.pages.flatMap((page) => page.series) ?? [];
  return (
    <div className="stack">
      <PageHeader
        title={t('series.list.title')}
        lead={t('series.list.lead')}
        actions={
          <Link to="/receipts" className="btn btn-sm">
            {t('series.list.back')}
          </Link>
        }
      />
      {list.isError ? (
        <ErrorNotice error={list.error} />
      ) : list.isPending ? (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      ) : rows.length === 0 ? (
        <section className="card" data-testid="series-empty">
          <p>{t('series.list.empty')}</p>
        </section>
      ) : (
        <>
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('series.list.title')}>
            <table data-testid="series-table">
              <caption className="visually-hidden">{t('series.list.title')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('series.col.name')}</th>
                  <th scope="col">{t('series.interval')}</th>
                  <th scope="col">{t('series.start')}</th>
                  <th scope="col">{t('series.end')}</th>
                  <th scope="col" className="num">
                    {t('series.col.receipts')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-testid="series-row">
                    <th scope="row">
                      <Link to="/receipts/series/$seriesId" params={{ seriesId: row.id }}>
                        {row.name}
                      </Link>
                      {row.supplierName !== null && row.supplierName !== '' && <span className="muted"> · {row.supplierName}</span>}
                    </th>
                    <td>{interval(row.intervalMonths)}</td>
                    <td>{date(row.startDate)}</td>
                    <td>{row.endDate === null ? t('series.running') : date(row.endDate)}</td>
                    <td className="num">{row.receiptCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.hasNextPage && (
            <div>
              <button type="button" className="btn" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                {list.isFetchingNextPage ? t('common.loading') : t('journal.more')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

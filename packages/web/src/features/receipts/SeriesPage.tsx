import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { ReceiptStatus } from './ReviewPage';
import styles from './Series.module.css';
import { todayIso } from '../../i18n/format';
import { EditPanel, EndDialog } from './SeriesEdit';
import { runStateOf } from './seriesForm';
import { SeriesDocument, useIntervalLabel } from './SeriesParts';
import { SeriesHintLists } from './SeriesHints';
import { PeriodTable } from './SeriesPeriods';
import { NoTemplateCall, TemplatePanel, VersionList } from './SeriesTemplate';

/** One series: what it is, its document, and the receipts the old system made from it, newest first. */
export function SeriesPage({ seriesId, openEnd = false }: { seriesId: string; openEnd?: boolean }) {
  const { t, date, money } = useI18n();
  const interval = useIntervalLabel();
  const canFiles = useCan('files:read');
  const canWrite = useCan('receipts:write');
  const [panel, setPanel] = useState<'edit' | 'version' | 'template' | null>(null);
  // `openEnd`: the link of a hint on the overview of the series asks for the end dialog (it opens once the series is loaded and still running).
  const [ending, setEnding] = useState(openEnd);
  const opener = useRef<HTMLButtonElement | null>(null);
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
  // The receipts with a period are in the periods table; the others (an imported series) keep their own list.
  const receipts = data.receipts.filter((receipt) => (receipt.seriesPeriod ?? null) === null).reverse();
  const state = runStateOf(data, todayIso());
  const hasTemplate = state !== 'no_template';
  const closePanel = (): void => {
    setPanel(null);
    opener.current?.focus();
  };
  const open = (which: 'edit' | 'version' | 'template') => (event: { currentTarget: HTMLButtonElement }): void => {
    opener.current = event.currentTarget;
    setPanel(which);
  };
  const caption = t('series.receipts.caption', { name: data.name });
  return (
    <div className="stack">
      <PageHeader
        title={data.name}
        titleSuffix={t('series.title')}
        lead={data.origin === 'manual' ? t('series.lead.manual') : t('series.lead')}
        actions={
          <>
            {canWrite && panel === null && (
              <button type="button" className="btn btn-sm" onClick={open('edit')} data-testid="series-edit-open">
                {t('series.edit')}
              </button>
            )}
            {canWrite && state === 'running' && (
              <button type="button" className="btn btn-sm btn-danger" onClick={() => setEnding(true)} data-testid="series-end-open">
                {t('series.end.action')}
              </button>
            )}
            <Link to="/receipts/series" className="btn btn-sm">
              {t('series.back')}
            </Link>
          </>
        }
      />
      <EndDialog series={data} open={ending && state === 'running'} onClose={() => setEnding(false)} />
      {panel === 'edit' && <EditPanel series={data} onClose={closePanel} />}
      {!hasTemplate && canWrite && panel !== 'template' && <NoTemplateCall onOpen={() => setPanel('template')} />}
      {panel === 'template' && <TemplatePanel series={data} mode="initial" onClose={closePanel} />}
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
          <dt>{t('series.state')}</dt>
          <dd data-testid="series-state">{t(`series.state.${state}`)}</dd>
          {data.kind !== null && (
            <>
              <dt>{t('series.form.kind')}</dt>
              <dd data-testid="series-kind">{t(`series.form.kind.${data.kind}.short`)}</dd>
            </>
          )}
          {data.firstPeriod !== null && (
            <>
              <dt>{t('series.form.firstPeriod')}</dt>
              <dd>{date(data.firstPeriod)}</dd>
            </>
          )}
          {data.description !== null && data.description !== '' && (
            <>
              <dt>{t('series.description')}</dt>
              <dd>{data.description}</dd>
            </>
          )}
        </dl>
      </section>

      {hasTemplate && (
        <section className="stack" aria-labelledby="series-versions">
          <div className="cluster-between">
            <h2 id="series-versions" className="h3">
              {t('series.versions')}
            </h2>
            {canWrite && panel !== 'version' && (
              <button type="button" className="btn btn-sm" onClick={open('version')} data-testid="version-new">
                {t('series.version.new')}
              </button>
            )}
          </div>
          {panel === 'version' && <TemplatePanel series={data} mode="version" onClose={closePanel} />}
          <VersionList series={data} onRemoved={() => undefined} />
        </section>
      )}

      {hasTemplate && (
        <section className="stack" aria-labelledby="series-periods">
          <h2 id="series-periods" className="h3">
            {t('series.periods')}
          </h2>
          <p className="muted">{t('series.periods.lead')}</p>
          <PeriodTable series={data} />
        </section>
      )}

      {(data.file !== null || data.origin === 'import') && (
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
      )}

      {(receipts.length > 0 || data.origin === 'import') && (
      <section className="stack" aria-labelledby="series-receipts">
        <h2 id="series-receipts" className="h3">
          {t('series.receipts')}
        </h2>
        <p className="muted" role="status" data-testid="series-count">
          {t('series.count', { count: receipts.length })}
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
      )}
    </div>
  );
}

const PAGE = 50;

/** All series, oldest first (as the server lists them). */
export function SeriesList() {
  const { t, date } = useI18n();
  const canWrite = useCan('receipts:write');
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
          <>
            {canWrite && (
              <Link to="/receipts/series/new" className="btn btn-primary btn-sm" data-testid="series-new">
                {t('series.list.new')}
              </Link>
            )}
            <Link to="/receipts" className="btn btn-sm">
              {t('series.list.back')}
            </Link>
          </>
        }
      />
      <SeriesHintLists />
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
                  <th scope="col">{t('series.state')}</th>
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
                    <td>{row.endDate === null ? '–' : date(row.endDate)}</td>
                    <td data-testid="series-row-state">{t(`series.state.${runStateOf(row, todayIso())}`)}</td>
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

import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { bytesOfBase64, intervalKey } from './seriesModel';
import { DocumentViewer } from './viewer/DocumentViewer';

/** Words an interval in months: "monthly", "quarterly", "half-yearly", "yearly", else "every N months". */
export function useIntervalLabel(): (months: number) => string {
  const { t } = useI18n();
  return (months) => {
    const key = intervalKey(months);
    return key === 'every' ? t('series.interval.every', { count: months }) : t(`series.interval.${key}`);
  };
}

/**
 * The document of a series (a contract), read through its own command (the file endpoint knows no series): the read is in the
 * file access log. Mount it only when a person asked to see the document.
 */
export function SeriesDocument({ seriesId, versionId, mimeType, fileName }: { seriesId: string; versionId?: string; mimeType: string; fileName: string }) {
  const { t } = useI18n();
  const file = useQuery({ ...commandQuery('receipt_series.get_file', { seriesId, ...(versionId !== undefined && { versionId }) }, 0), refetchOnMount: 'always' });
  const bytes = useMemo(() => (file.data === undefined ? undefined : bytesOfBase64(file.data.contentBase64)), [file.data]);
  if (file.isError) return <ErrorNotice error={file.error} />;
  if (bytes === undefined || file.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  return <DocumentViewer fileId={file.data.fileId} mimeType={mimeType} fileName={fileName} bytes={bytes} />;
}

/** "Recurring receipt: <name>, monthly", on the review page of a receipt that belongs to a series. */
export function SeriesNote({ series }: { series: { id: string; name: string } }) {
  const { t } = useI18n();
  const interval = useIntervalLabel();
  const detail = useQuery(commandQuery('receipt_series.get', { id: series.id }));
  return (
    <p data-testid="receipt-series">
      {t('series.note')}:{' '}
      <Link to="/receipts/series/$seriesId" params={{ seriesId: series.id }}>
        {series.name}
      </Link>
      {detail.data !== undefined && <span className="muted">, {interval(detail.data.intervalMonths)}</span>}
    </p>
  );
}

/**
 * Where a receipt of a series has no file of its own: the document of the series, when it has one, is offered instead. It is read
 * only after the person asked for it (the read is logged).
 */
export function SeriesFallback({ series, canFiles }: { series: { id: string; name: string }; canFiles: boolean }) {
  const { t } = useI18n();
  const detail = useQuery(commandQuery('receipt_series.get', { id: series.id }));
  const [shown, setShown] = useState(false);
  // The document of an imported series, else that of the newest version that has one (what `get_file` answers without a version).
  const file = detail.data?.file ?? [...(detail.data?.versions ?? [])].sort((a, b) => b.validFrom.localeCompare(a.validFrom)).find((version) => version.file !== null)?.file ?? null;
  if (!canFiles || file === null) return null;
  if (shown) return <SeriesDocument seriesId={series.id} mimeType={file.mimeType} fileName={file.originalName} />;
  return (
    <button type="button" className="btn" onClick={() => setShown(true)} data-testid="series-document-open">
      {t('series.document.open')}
    </button>
  );
}

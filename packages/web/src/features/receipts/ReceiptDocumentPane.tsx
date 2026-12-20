import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { AddFileDialog } from './AddFileDialog';
import { ArrangeFilesDialog } from './ArrangeFilesDialog';
import { AttachDocument } from './AttachDocument';
import { ReceiptFileStrip } from './ReceiptFileStrip';
import { fileModeOf } from './receiptFilesModel';
import type { ReceiptDetail } from './receiptModel';
import { SeriesFallback } from './SeriesParts';
import styles from './ReceiptFiles.module.css';
import { DocumentViewer } from './viewer/DocumentViewer';

/**
 * The document pane of the review (ADR-0065): the strip of the files when the receipt has several, the viewer with the shown one, and the buttons that add a file, hand one
 * in later (a booked or imported receipt) and arrange the files. With one file and no right to write it is the viewer alone, as before.
 */
export function ReceiptDocumentPane({ receipt, canWrite, canFiles, unsaved }: { receipt: ReceiptDetail; canWrite: boolean; canFiles: boolean; unsaved: boolean }) {
  const { t } = useI18n();
  const files = receipt.files;
  const [shownId, setShownId] = useState<string | undefined>(undefined);
  const [landOn, setLandOn] = useState<'first' | 'last'>('first');
  const [adding, setAdding] = useState(false);
  const [arranging, setArranging] = useState(false);
  // Older answers and test doubles may lack the fields.
  const mergedInto = receipt.mergedInto ?? null;
  const mode = mergedInto !== null ? 'none' : fileModeOf(receipt);
  const index = Math.max(
    0,
    files.findIndex((file) => file.id === shownId),
  );
  const shown = files[index];
  // A file that is gone (split off, taken over by another receipt) falls back to the first.
  useEffect(() => {
    if (shownId !== undefined && !files.some((file) => file.id === shownId)) setShownId(undefined);
  }, [files, shownId]);

  const show = (fileId: string, at: 'first' | 'last' = 'first'): void => {
    setLandOn(at);
    setShownId(fileId);
  };
  const next = files[index + 1];
  const previous = index > 0 ? files[index - 1] : undefined;
  const canAdd = canWrite && mode !== 'none';
  const canArrange = canWrite && mode === 'open' && files.length > 1;

  const buttons = (
    <div className={styles['actions']}>
      {canAdd && (
        <button type="button" className="btn btn-sm" onClick={() => setAdding(true)} data-testid="add-file">
          {t(mode === 'late' ? 'rfiles.addLate' : 'rfiles.add')}
        </button>
      )}
      {canArrange && (
        <button type="button" className="btn btn-sm" onClick={() => setArranging(true)} data-testid="arrange-files">
          {t('rfiles.arrange')}
        </button>
      )}
    </div>
  );

  let body;
  if (shown === undefined) {
    const series = receipt.series ?? null;
    body = (
      <div className="card stack">
        <p>{t(mergedInto !== null ? 'rfiles.merged.body' : 'review.noFile')}</p>
        {canWrite && mode === 'open' && <AttachDocument receiptId={receipt.id} label={t('attach.action')} />}
        {mode === 'late' && <p className="muted">{t('rfiles.noFile.late')}</p>}
        {mode === 'late' && canWrite && (
          <p>
            <button type="button" className="btn btn-sm" onClick={() => setAdding(true)} data-testid="add-file">
              {t('rfiles.addLate')}
            </button>
          </p>
        )}
        {series !== null && <SeriesFallback series={series} canFiles={canFiles} />}
      </div>
    );
  } else if (canFiles) {
    body = (
      <DocumentViewer
        fileId={shown.id}
        mimeType={shown.mimeType}
        fileName={shown.originalName}
        neighbours={{ ...(next !== undefined && { next: () => show(next.id) }), ...(previous !== undefined && { previous: () => show(previous.id, 'last') }), landOn }}
      />
    );
  } else {
    body = (
      <div className="card">
        <Alert kind="info" live={false}>
          <span>{t('review.noFileAccess')}</span>
        </Alert>
      </div>
    );
  }

  return (
    <div className={styles['pane']}>
      {shown !== undefined && (files.length > 1 || canAdd) && (
        <div className={styles['bar']}>
          {files.length > 1 && <ReceiptFileStrip files={files} shownId={shown.id} onShow={show} canView={canFiles} />}
          {buttons}
        </div>
      )}
      <div className={styles['viewerBox']}>{body}</div>
      {canAdd && <AddFileDialog receipt={receipt} mode={mode === 'late' ? 'late' : 'open'} open={adding} onClose={() => setAdding(false)} />}
      {canWrite && mode === 'open' && <ArrangeFilesDialog receipt={receipt} open={arranging} onClose={() => setArranging(false)} unsaved={unsaved} />}
    </div>
  );
}

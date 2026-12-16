import { Link } from '@tanstack/react-router';
import { describeError } from '../../i18n/errors';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import styles from './Receipts.module.css';
import type { UploadItem } from './useUploadQueue';

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The field of the hint is empty again after an upload, so each file says what became of the hint it was sent with. */
function hintTextOf(item: UploadItem): 'upload.hint.sent' | 'upload.hint.taken' | 'upload.hint.duplicate' | 'upload.hint.notRead' {
  if (item.state === 'duplicate') return 'upload.hint.duplicate';
  if (item.state === 'new') return item.hintTaken === true ? 'upload.hint.taken' : 'upload.hint.notRead';
  return 'upload.hint.sent';
}

/** The files being uploaded and what became of each: new, already there (link to the existing receipt), refused (with the reason). */
export function UploadPanel({ items, onDismiss, onClear }: { items: readonly UploadItem[]; onDismiss: (id: number) => void; onClear: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  if (items.length === 0) return null;
  const finished = items.filter((item) => item.state !== 'waiting' && item.state !== 'uploading').length;
  return (
    <section className={`card stack-sm ${styles['uploads']}`} aria-labelledby="uploads-title" data-testid="uploads">
      <div className="cluster-between">
        <h2 id="uploads-title" className="h3">
          {t('upload.title')}
        </h2>
        <p className="muted" role="status">
          {t('upload.summary', { done: finished, total: items.length })}
        </p>
      </div>
      <ul className={styles['uploadList']}>
        {items.map((item) => {
          const finishedItem = item.state !== 'waiting' && item.state !== 'uploading';
          const described = item.state === 'refused' && item.error !== undefined ? describeError(item.error, i18n) : undefined;
          return (
            <li key={item.id} className={styles['uploadRow']} data-state={item.state}>
              <div className={styles['uploadName']}>
                <strong>{item.name}</strong> <span className="muted">{sizeText(item.size)}</span>
                {item.direction === 'income' && <span className={`${styles['incomeMark']} ${styles['uploadMark']}`}>{t('receipts.income.mark')}</span>}
                {item.extractionHint !== undefined && (
                  <small className={`muted ${styles['uploadHint']}`} data-testid="upload-item-hint">
                    {t(hintTextOf(item), { hint: item.extractionHint })}
                  </small>
                )}
              </div>
              <div className={styles['uploadResult']}>
                {item.state === 'waiting' && <span className="muted">{t('upload.state.waiting')}</span>}
                {item.state === 'uploading' && (
                  <>
                    <progress max={1} value={item.progress} aria-label={t('upload.progress', { name: item.name })} />
                    <span className="muted">{Math.round(item.progress * 100)} %</span>
                  </>
                )}
                {item.state === 'new' && item.receiptId !== undefined && (
                  <span className="status status-posted">
                    {t('upload.state.new')} ·{' '}
                    <Link to="/receipts/$receiptId" params={{ receiptId: item.receiptId }}>
                      {t('upload.open')}
                    </Link>
                  </span>
                )}
                {item.state === 'duplicate' && item.receiptId !== undefined && (
                  <span className="status status-reversal">
                    {t('upload.state.duplicate')} ·{' '}
                    <Link to="/receipts/$receiptId" params={{ receiptId: item.receiptId }}>
                      {t('upload.openExisting')}
                    </Link>
                  </span>
                )}
                {item.state === 'refused' && (
                  <span className={styles['refused']} role="alert">
                    <Icon name="error" size={16} /> {t('upload.state.refused')}: {described?.message}
                    {described?.detail !== undefined && <small className="mono"> {described.detail}</small>}
                  </span>
                )}
              </div>
              {finishedItem && (
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => onDismiss(item.id)} aria-label={t('upload.dismiss', { name: item.name })}>
                  ×
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {finished > 0 && (
        <div>
          <button type="button" className="btn btn-sm" onClick={onClear}>
            {t('upload.clear')}
          </button>
        </div>
      )}
    </section>
  );
}

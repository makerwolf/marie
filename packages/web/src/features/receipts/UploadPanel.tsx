import { useEffect, useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { ApiError } from '../../api/errors';
import { describeError } from '../../i18n/errors';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { ExtractionHintField } from './ExtractionHintField';
import styles from './Receipts.module.css';
import type { UploadItem } from './useUploadQueue';

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The field of the hint is empty again after an upload, so each file says what became of the hint it was sent with. */
function hintTextOf(item: UploadItem): 'upload.hint.sent' | 'upload.hint.taken' | 'upload.hint.duplicate' | 'upload.hint.notRead' {
  // An answer to the question after the upload is saved with the receipt, also when the file itself was a duplicate.
  if (item.hintTaken === true) return 'upload.hint.taken';
  if (item.state === 'duplicate') return 'upload.hint.duplicate';
  if (item.state === 'new') return 'upload.hint.notRead';
  return 'upload.hint.sent';
}

/** Why a page was not added: the same bytes belong to another receipt, or the server's own words. */
function pageReason(error: unknown, i18n: ReturnType<typeof useI18n>): string {
  if (error instanceof ApiError && error.code === 'duplicate_file') return i18n.t('upload.pages.duplicateFile');
  return describeError(error, i18n).message;
}

const isOpen = (item: UploadItem): boolean => item.question === 'open' || item.question === 'asking';

/**
 * The question before the model runs: what the document is for, and the button that starts the reading. The first question takes the focus,
 * unless the person is typing somewhere; Enter starts the reading, and so does a button with a hint used before (with that hint).
 */
function ReadQuestion({ item, onAnswer, onRead }: { item: UploadItem; onAnswer: (answer: string) => void; onRead: () => void }) {
  const { t } = useI18n();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (document.activeElement?.matches('input, textarea, select') === true) return;
    form.current?.querySelector('input')?.focus();
  }, []);
  return (
    <form
      ref={form}
      className={`stack-sm ${styles['uploadQuestion']}`}
      aria-label={t('upload.ask.group', { name: item.name })}
      data-testid="upload-question"
      onSubmit={(event) => {
        event.preventDefault();
        onRead();
      }}
    >
      <ExtractionHintField
        value={item.answer ?? ''}
        onChange={onAnswer}
        label={t('upload.ask.label')}
        help={t('upload.ask.help')}
        readOnly={item.question === 'asking'}
        testId="upload-question-hint"
        onTake={onRead}
      />
      {item.questionError !== undefined && <ErrorNotice error={item.questionError} />}
      <div>
        <button type="submit" className="btn btn-primary btn-sm" disabled={item.question === 'asking'}>
          {t('upload.ask.read')}
        </button>
      </div>
    </form>
  );
}

/** The files being uploaded and what became of each: new, already there (link to the existing receipt), refused (with the reason). */
export function UploadPanel({
  items,
  onDismiss,
  onClear,
  onAnswer,
  onRead,
}: {
  items: readonly UploadItem[];
  onDismiss: (id: number) => void;
  onClear: () => void;
  onAnswer: (id: number, answer: string) => void;
  onRead: (id: number) => Promise<boolean>;
}) {
  const panel = useRef<HTMLElement>(null);
  const i18n = useI18n();
  const { t } = i18n;
  if (items.length === 0) return null;
  const questions = items.filter(isOpen);
  const clearable = items.some((item) => item.state !== 'waiting' && item.state !== 'uploading' && !isOpen(item));
  // The answered question leaves the page: the focus goes on to the next one, else to the link of the file.
  const read = async (id: number): Promise<void> => {
    if (!(await onRead(id))) return;
    const next = panel.current?.querySelector<HTMLElement>(`li:not([data-item="${id}"]) form input`) ?? panel.current?.querySelector<HTMLElement>(`li[data-item="${id}"] a`);
    next?.focus();
  };
  const finished = items.filter((item) => item.state !== 'waiting' && item.state !== 'uploading').length;
  return (
    <section ref={panel} className={`card stack-sm ${styles['uploads']}`} aria-labelledby="uploads-title" data-testid="uploads">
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
            <li key={item.id} className={styles['uploadRow']} data-state={item.state} data-item={item.id}>
              <div className={styles['uploadName']}>
                <strong>{item.name}</strong> <span className="muted">{sizeText(item.size)}</span>
                {item.pages !== undefined && (
                  <span className={`${styles['incomeMark']} ${styles['uploadMark']}`} data-testid="upload-item-pages">
                    {t('upload.pages.mark', { count: item.pages })}
                  </span>
                )}
                {item.direction === 'income' && <span className={`${styles['incomeMark']} ${styles['uploadMark']}`}>{t('receipts.income.mark')}</span>}
                {item.extractionHint !== undefined && (
                  <small className={`muted ${styles['uploadHint']}`} data-testid="upload-item-hint">
                    {t(hintTextOf(item), { hint: item.extractionHint })}
                  </small>
                )}
                {item.pagesNotSent === true && item.pages !== undefined && (
                  <small className={`muted ${styles['uploadHint']}`} role="status" data-testid="upload-item-pages-duplicate">
                    {t('upload.pages.duplicate', { count: item.pages - 1 })}
                  </small>
                )}
                {item.pagesFailed !== undefined && item.pagesFailed.length > 0 && (
                  <small className={`${styles['uploadHint']}`} role="status" data-testid="upload-item-pages-failed">
                    {t('upload.pages.failed', {
                      count: item.pagesFailed.length,
                    })}
                    <ul>
                      {item.pagesFailed.map((failed, index) => (
                        <li key={index}>
                          {failed.name}: {pageReason(failed.error, i18n)}
                        </li>
                      ))}
                    </ul>
                  </small>
                )}
                {item.structured === true && (
                  <small className={`muted ${styles['uploadHint']}`} role="status" data-testid="upload-item-pages-structured">
                    {t('upload.pages.structured')}
                  </small>
                )}
                {item.readError !== undefined && (
                  <small className={styles['uploadHint']} role="status" data-testid="upload-item-pages-read-error">
                    {t('upload.pages.readError')} {describeError(item.readError, i18n).message}
                  </small>
                )}
                {item.question === 'reading' && (
                  <small className={`muted ${styles['uploadHint']}`} role="status" data-testid="upload-item-reading">
                    {t('upload.ask.reading')}
                  </small>
                )}
                {item.textReading === 'running' && (
                  <small className={`muted ${styles['uploadHint']}`} role="status" data-testid="upload-item-text-reading">
                    {t('upload.text.running')}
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
                    {t(item.textReading === 'read' ? 'upload.state.read' : 'upload.state.new')} ·{' '}
                    <Link to="/receipts/$receiptId" params={{ receiptId: item.receiptId }}>
                      {t('upload.open')}
                    </Link>
                  </span>
                )}
                {item.state === 'duplicate' && item.receiptId !== undefined && (
                  <span className="status status-reversal">
                    {t('upload.state.duplicate')} ·{' '}
                    {item.receiptIds !== undefined ? (
                      <span data-testid="upload-item-holders">
                        {t('upload.duplicate.several', {
                          count: item.receiptIds.length,
                        })}{' '}
                        {item.receiptIds.map((id, index) => (
                          <span key={id}>
                            {index > 0 && ', '}
                            <Link to="/receipts/$receiptId" params={{ receiptId: id }}>
                              {t('upload.duplicate.link', {
                                number: index + 1,
                              })}
                            </Link>
                          </span>
                        ))}
                      </span>
                    ) : (
                      <Link to="/receipts/$receiptId" params={{ receiptId: item.receiptId }}>
                        {t('upload.openExisting')}
                      </Link>
                    )}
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
              {isOpen(item) && <ReadQuestion item={item} onAnswer={(answer) => onAnswer(item.id, answer)} onRead={() => void read(item.id)} />}
            </li>
          );
        })}
      </ul>
      {(clearable || questions.length > 1) && (
        <div className="cluster">
          {questions.length > 1 && (
            <button type="button" className="btn btn-sm" onClick={() => questions.forEach((item) => void onRead(item.id))} data-testid="upload-read-all">
              {t('upload.ask.readAll', { count: questions.length })}
            </button>
          )}
          {clearable && (
            <button type="button" className="btn btn-sm" onClick={onClear}>
              {t('upload.clear')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

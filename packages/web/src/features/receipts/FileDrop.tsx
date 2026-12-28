import { useEffect, useId, useRef, useState, type DragEvent, type RefObject } from 'react';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { pageKindOf } from './pagesModel';
import styles from './ReceiptFiles.module.css';

/** What a receipt can keep: PDF, JPEG, PNG and XML. */
export const RECEIPT_ACCEPT = 'application/pdf,image/jpeg,image/png,application/xml,text/xml,.pdf,.jpg,.jpeg,.png,.xml';

/** The file picker filters by `accept`, a drop does not: the same question for dropped files. */
export const isReceiptFile = (file: Pick<File, 'name' | 'type'>): boolean =>
  pageKindOf(file) !== undefined || file.type === 'application/xml' || file.type === 'text/xml' || (file.type === '' && /\.xml$/iu.test(file.name));

const carriesFiles = (transfer: DataTransfer | null): boolean => transfer !== null && Array.from(transfer.types).includes('Files');

/**
 * An area that takes dropped files, with a button that opens the file picker. The button is the way for keyboard, screen reader and phone; the
 * words about dragging are hidden where nothing can be dragged (`ReceiptFiles.module.css`). A file dropped beside the area does nothing:
 * without that the browser would open it and leave the page with its unsaved input.
 */
export function FileDrop({
  onFiles,
  buttonLabel,
  multiple = false,
  disabled = false,
  testId,
  buttonTestId = `${testId}-pick`,
  buttonRef,
}: {
  onFiles: (files: File[]) => void;
  buttonLabel: string;
  multiple?: boolean;
  disabled?: boolean;
  testId: string;
  buttonTestId?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState<{ skipped: string[]; tooMany: boolean }>({ skipped: [], tooMany: false });

  useEffect(() => {
    const keepPage = (event: globalThis.DragEvent): void => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', keepPage);
    window.addEventListener('drop', keepPage);
    return () => {
      window.removeEventListener('dragover', keepPage);
      window.removeEventListener('drop', keepPage);
    };
  }, []);

  const offer = (files: File[]): void => {
    if (files.length === 0) return;
    const taken = files.filter(isReceiptFile);
    const tooMany = !multiple && taken.length > 1;
    setRefused({ skipped: files.filter((file) => !isReceiptFile(file)).map((file) => file.name), tooMany });
    if (taken.length > 0 && !tooMany) onFiles(taken);
  };
  const hover = (event: DragEvent): void => {
    if (disabled || !carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setOver(true);
  };

  return (
    <div className="stack-sm">
      <div
        className={styles['fileDrop']}
        data-over={over}
        data-testid={`${testId}-area`}
        onDragEnter={hover}
        onDragOver={hover}
        onDragLeave={(event) => {
          // Moving onto the button or the words inside is not leaving.
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false);
        }}
        onDrop={(event) => {
          setOver(false);
          if (disabled || !carriesFiles(event.dataTransfer)) return;
          event.preventDefault();
          offer(Array.from(event.dataTransfer.files));
        }}
      >
        <strong className={styles['fileDropWords']}>{t(multiple ? 'rfiles.drop.many' : 'rfiles.drop.one')}</strong>
        <span className={`muted ${styles['fileDropWords']}`}>{t('rfiles.drop.or')}</span>
        <input
          ref={input}
          type="file"
          multiple={multiple}
          accept={RECEIPT_ACCEPT}
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          data-testid={`${testId}-input`}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            offer(files);
          }}
        />
        <button ref={buttonRef} type="button" className="btn" disabled={disabled} aria-describedby={hintId} onClick={() => input.current?.click()} data-testid={buttonTestId}>
          <Icon name="receipt" />
          <span>{buttonLabel}</span>
        </button>
        <span id={hintId} className="muted">
          {t('rfiles.drop.formats')}
        </span>
      </div>
      {refused.skipped.length > 0 && (
        <Alert kind="warn">
          <span data-testid={`${testId}-skipped`}>{t('rfiles.drop.skipped', { names: refused.skipped.join(', ') })}</span>
        </Alert>
      )}
      {refused.tooMany && (
        <Alert kind="warn">
          <span data-testid={`${testId}-too-many`}>{t('rfiles.drop.tooMany')}</span>
        </Alert>
      )}
    </div>
  );
}

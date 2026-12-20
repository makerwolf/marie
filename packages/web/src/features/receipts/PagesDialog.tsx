import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { MAX_PAGES, pageKindOf } from './pagesModel';
import styles from './ReceiptFiles.module.css';

const TITLE_ID = 'pages-dialog-title';
const ACCEPT = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png';

interface Entry {
  /** Not the file name: a phone gives every photo the same one. */
  readonly key: number;
  readonly file: File;
}

/** A small picture of a photo; the object URL is given back when the row goes. */
function Thumb({ file }: { file: File }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | undefined>(undefined);
  const image = pageKindOf(file) === 'image';
  useEffect(() => {
    if (!image || typeof URL.createObjectURL !== 'function') return;
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file, image]);
  if (url === undefined) {
    return (
      <span className={styles['pagesThumbEmpty']} aria-hidden="true">
        {image ? '' : 'PDF'}
      </span>
    );
  }
  return <img className={styles['pagesThumb']} src={url} alt={t('pages.thumb', { name: file.name })} />;
}

/**
 * The question before files go to the queue (ADR-0065 section 6): one receipt with these pages, or a receipt each. The files are shown in order ("Seite 1 ..."), can be moved,
 * taken out and added to ("Weitere Seite"); nothing is chosen beforehand and "Abbrechen" sends nothing. With one file (a photo on a phone) the question is whether another page follows.
 * The buttons that send stay at the foot of the dialog while the list scrolls.
 */
export function PagesDialog({ files, onSend, onCancel }: { files: readonly File[] | undefined; onSend: (files: File[], asOne: boolean) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const next = useRef(0);
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const [notes, setNotes] = useState<{ skipped: string[]; cut: string[] }>({ skipped: [], cut: [] });
  // Every opening starts from the files it was opened with (state set while rendering, so that no frame shows the list of the last time).
  const [from, setFrom] = useState<readonly File[] | undefined>(undefined);
  if (files !== from) {
    setFrom(files);
    setEntries(files === undefined ? [] : files.map((file) => ({ key: next.current++, file })));
    setNotes({ skipped: [], cut: [] });
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  // Set by the first change of the list: the late focus on the heading must not take the focus from a button that was used meanwhile.
  const touched = useRef(false);
  const refocus = useRef<{ key: number; control: string } | 'add' | undefined>(undefined);
  const count = entries.length;
  const full = count >= MAX_PAGES;
  const open = files !== undefined;

  // The focus starts on the heading, not on a button that sends: nobody sends by accident. The native dialog opens after the first effects, hence the timer.
  useEffect(() => {
    if (!open) return;
    touched.current = false;
    const timer = setTimeout(() => {
      if (!touched.current) heading.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [open]);
  useEffect(() => {
    const target = refocus.current;
    if (target === undefined) return;
    refocus.current = undefined;
    if (target === 'add') {
      addButton.current?.focus();
      return;
    }
    const row = list.current?.querySelector<HTMLElement>(`[data-key="${target.key}"]`);
    (row?.querySelector<HTMLElement>(`[data-control="${target.control}"]:not(:disabled)`) ?? row?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
  }, [entries]);

  const move = (index: number, direction: -1 | 1): void => {
    const other = index + direction;
    const moved = entries[index];
    const swapped = entries[other];
    if (moved === undefined || swapped === undefined) return;
    touched.current = true;
    const order = [...entries];
    order[index] = swapped;
    order[other] = moved;
    refocus.current = { key: moved.key, control: direction < 0 ? 'up' : 'down' };
    setEntries(order);
  };
  const remove = (index: number): void => {
    if (count <= 1) return;
    touched.current = true;
    const rest = entries.filter((_, at) => at !== index);
    const neighbour = rest[Math.min(index, rest.length - 1)];
    // With one file left the controls of a row are gone: the focus goes to "Weitere Seite".
    refocus.current = neighbour === undefined || rest.length === 1 ? 'add' : { key: neighbour.key, control: 'remove' };
    setEntries(rest);
  };
  const addPicked = (picked: File[]): void => {
    const readable = picked.filter((file) => pageKindOf(file) !== undefined);
    const taken = readable.slice(0, Math.max(MAX_PAGES - count, 0));
    setNotes({ skipped: picked.filter((file) => pageKindOf(file) === undefined).map((file) => file.name), cut: readable.slice(taken.length).map((file) => file.name) });
    if (taken.length > 0) setEntries((current) => [...current, ...taken.map((file) => ({ key: next.current++, file }))]);
  };
  const send = (asOne: boolean): void => onSend(entries.map((entry) => entry.file), asOne);

  const footer = (
    <div className="cluster">
      {count === 1 ? (
        <button type="button" className="btn btn-primary" onClick={() => send(false)} data-testid="pages-done">
          {t('pages.done')}
        </button>
      ) : (
        <>
          <button type="button" className="btn" onClick={() => send(true)} data-testid="pages-one">
            {t('pages.one', { count })}
          </button>
          <button type="button" className="btn" onClick={() => send(false)} data-testid="pages-each">
            {t('pages.each', { count })}
          </button>
        </>
      )}
      <button type="button" className="btn btn-quiet" onClick={onCancel} data-testid="pages-cancel">
        {t('pages.cancel')}
      </button>
    </div>
  );

  return (
    <Dialog open={open} onClose={onCancel} labelledBy={TITLE_ID} footer={footer} wide backdropCloses={false}>
      <div className="stack" data-testid="pages-dialog">
        <h2 id={TITLE_ID} ref={heading} tabIndex={-1} className={styles['pagesHeading']} data-testid="pages-title">
          {count === 1 ? t('pages.title.one') : t('pages.title.many', { count })}
        </h2>
        <p>{count === 1 ? t('pages.lead.one') : t('pages.lead.many')}</p>
        <ol ref={list} className={styles['arrangeList']} aria-label={t('pages.list')}>
          {entries.map((entry, index) => {
            const label = `${t('pages.page', { number: index + 1 })}: ${entry.file.name}`;
            return (
              <li key={entry.key} className={styles['pagesRow']} data-key={entry.key} data-testid="pages-row">
                <Thumb file={entry.file} />
                <span className={styles['pagesName']}>
                  <strong>{t('pages.page', { number: index + 1 })}</strong> <span className="muted">{entry.file.name}</span>
                </span>
                {count > 1 && (
                  <>
                    <button type="button" className="btn btn-sm" data-control="up" disabled={index === 0} aria-label={t('pages.up.for', { name: label })} onClick={() => move(index, -1)} data-testid="pages-up">
                      ↑ {t('pages.up')}
                    </button>
                    <button type="button" className="btn btn-sm" data-control="down" disabled={index === count - 1} aria-label={t('pages.down.for', { name: label })} onClick={() => move(index, 1)} data-testid="pages-down">
                      ↓ {t('pages.down')}
                    </button>
                    <button type="button" className="btn btn-sm" data-control="remove" aria-label={t('pages.remove.for', { name: label })} onClick={() => remove(index)} data-testid="pages-remove">
                      {t('pages.remove')}
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ol>
        <div className={styles['pagesAdd']}>
          <input
            ref={picker}
            type="file"
            multiple
            accept={ACCEPT}
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="pages-input"
            onChange={(event) => {
              addPicked(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
          <button ref={addButton} type="button" className="btn" disabled={full} onClick={() => picker.current?.click()} data-testid="pages-add">
            {t('pages.add')}
          </button>
          {full && <span className="muted">{t('pages.full')}</span>}
        </div>
        {notes.cut.length > 0 && (
          <Alert kind="warn">
            <span>{t('pages.cut', { names: notes.cut.join(', ') })}</span>
          </Alert>
        )}
        {notes.skipped.length > 0 && (
          <Alert kind="warn">
            <span>{t('pages.skipped', { names: notes.skipped.join(', ') })}</span>
          </Alert>
        )}
      </div>
    </Dialog>
  );
}

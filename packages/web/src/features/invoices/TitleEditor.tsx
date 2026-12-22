import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { callCommand } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import styles from './Invoices.module.css';

/**
 * The title of a document that is not edited as a draft (ADR-0068): shown under the page heading, and changed there at any time. `printedTitle` is given
 * for a document MARIE issued itself: null says that the PDF has no title, and a title that differs from it is named as not being in the PDF.
 */
export function TitleEditor({ id, kind, title, printedTitle }: { id: string; kind: 'invoice' | 'estimate' | 'archived_invoice'; title: string | null | undefined; printedTitle?: string | null | undefined }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const canWrite = useCan('invoices:write');
  const current = title ?? '';
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(current);
  const form = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const save = useMutation({
    mutationFn: (value: string) => callCommand(kind === 'archived_invoice' ? 'archived_invoice.set_title' : 'document.set_title', { id, title: value === '' ? null : value }),
    onSuccess: async () => {
      for (const action of ['get', 'list']) await client.invalidateQueries({ queryKey: ['command', `${kind}.${action}`] });
      setEditing(false);
    },
  });

  // Into the field when the form opens, back to the button when it closes.
  useEffect(() => {
    if (editing) form.current?.querySelector('input')?.focus();
    else if (wasEditing.current) button.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const open = (): void => {
    setText(current);
    save.reset();
    setEditing(true);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!save.isPending) save.mutate(text.trim());
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    setEditing(false);
  };
  const differs = printedTitle !== undefined && current !== (printedTitle ?? '');

  return (
    <div className="stack-sm" data-testid="document-title">
      {editing ? (
        <form ref={form} className={styles['titleForm']} onSubmit={submit} onKeyDown={onKey} noValidate>
          <TextField label={t('doc.title')} value={text} maxLength={200} onChange={(event) => setText(event.target.value)} />
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          <button type="button" className="btn" onClick={() => setEditing(false)}>
            {t('common.cancel')}
          </button>
        </form>
      ) : (
        <div className="cluster">
          {current !== '' && (
            <span className={styles['titleText']} data-testid="document-title-text">
              {current}
            </span>
          )}
          {canWrite && (
            <button ref={button} type="button" className="btn btn-sm" onClick={open} data-testid="edit-title">
              {t(current === '' ? 'doc.title.add' : 'doc.title.change')}
            </button>
          )}
        </div>
      )}
      {editing && save.error !== null && <ErrorNotice error={save.error} />}
      {differs && (
        <p className="hint" data-testid="title-not-printed">
          {printedTitle === null || printedTitle === '' ? t('doc.title.pdfNone') : t('doc.title.pdfOld', { title: printedTitle })}
        </p>
      )}
    </div>
  );
}

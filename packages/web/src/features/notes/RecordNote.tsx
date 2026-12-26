import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import { callCommand } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { RecordBlock } from '../../ui/RecordBlock';
import { UnsavedGuard } from '../import/UnsavedGuard';
import { refreshNoteLists, writeNote, type NoteFields, type NoteKind } from './noteCache';
import styles from './Notes.module.css';

const MAX = 2000;
const WRITE_SCOPE = { journal_entry: 'ledger:write', receipt: 'receipts:write', bank_transaction: 'bank:write', invoice: 'invoices:write', estimate: 'estimates:write', archived_invoice: 'invoices:write' } as const;
const SET = { journal_entry: 'journal.set_note', receipt: 'receipt.set_note', bank_transaction: 'bank_transaction.set_note', invoice: 'invoice.set_note', estimate: 'estimate.set_note', archived_invoice: 'archived_invoice.set_note' } as const;

/** Leaving the record: another page, or on the bank page another open movement. A filter or a tab is no leaving. */
const leaves = (current: { pathname: string; search: object }, next: { pathname: string; search: object }): boolean =>
  current.pathname !== next.pathname || ('tx' in current.search ? current.search.tx : undefined) !== ('tx' in next.search ? next.search.tx : undefined);

/** As the server stores it: line breaks as LF, no white space at both ends. */
const normalize = (text: string): string => text.replace(/\r\n?/g, '\n').trim();

async function readNote(kind: NoteKind, id: string): Promise<NoteFields> {
  if (kind === 'bank_transaction') return (await callCommand('bank_transaction.get', { id })).transaction;
  if (kind === 'invoice') return (await callCommand('invoice.get', { id })).document;
  if (kind === 'estimate') return (await callCommand('estimate.get', { id })).document;
  if (kind === 'archived_invoice') return (await callCommand('archived_invoice.get', { id })).invoice;
  return kind === 'receipt' ? callCommand('receipt.get', { id }) : callCommand('journal.get', { id });
}

/** What a page needs that has its own question on leaving: the note saves itself on request. */
export interface NoteApi {
  save(): Promise<boolean>;
}

export interface RecordNoteProps {
  readonly kind: NoteKind;
  readonly id: string;
  readonly note: NoteFields['note'];
  readonly noteVersion: number;
  /** False when the page asks on leaving itself; it then hears about unsaved text through `onDirtyChange`. */
  readonly guard?: boolean;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly apiRef?: RefObject<NoteApi | null>;
}

/** The note of a person beside a booking, receipt, bank movement, invoice or estimate (ADR-0075). */
export function RecordNote(props: RecordNoteProps) {
  // Another record is another note: nothing typed for one carries over.
  return <Note key={`${props.kind}:${props.id}`} {...props} />;
}

function Note({ kind, id, note, noteVersion, guard = true, onDirtyChange, apiRef }: RecordNoteProps) {
  const { t, dateTime } = useI18n();
  const client = useQueryClient();
  const canWrite = useCan(WRITE_SCOPE[kind]);
  const fieldId = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  // What the person started from: the version a save replaces, and the text that counts as "nothing changed".
  const [base, setBase] = useState({ version: 0, text: '' });
  // Somebody else was faster: their note is shown beside the typed text.
  const [newer, setNewer] = useState<NoteFields['note'] | undefined>(undefined);
  // What was saved here, until the cached record says the same: the page is told a moment later, and the keyboard needs the right button now.
  const [saved, setSaved] = useState<NoteFields | undefined>(undefined);
  const shown = saved !== undefined && saved.noteVersion > noteVersion ? saved : { note, noteVersion };
  const field = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  const save = useMutation({
    mutationFn: async (value: string | null) => {
      try {
        return await callCommand(SET[kind], { id, note: value, expectedVersion: base.version });
      } catch (error: unknown) {
        if (error instanceof ApiError && error.code === 'note_changed') {
          const current = await readNote(kind, id).catch(() => undefined);
          if (current !== undefined) {
            await writeNote(client, kind, id, current);
            setBase({ version: current.noteVersion, text: current.note?.text ?? '' });
            setNewer(current.note);
          }
        }
        throw error;
      }
    },
    onSuccess: async (result) => {
      await writeNote(client, kind, id, result);
      setSaved(result);
      setEditing(false);
      void refreshNoteLists(client, kind);
    },
  });

  const dirty = editing && normalize(text) !== base.text;
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  // Into the field when it opens, back to the button when it closes.
  useEffect(() => {
    if (editing) {
      field.current?.focus();
      field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
    } else if (wasEditing.current) button.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const open = (): void => {
    const current = shown.note?.text ?? '';
    setText(current);
    setBase({ version: shown.noteVersion, text: current });
    setNewer(undefined);
    save.reset();
    setEditing(true);
  };
  const close = (): void => {
    save.reset();
    setEditing(false);
  };
  const submit = async (): Promise<boolean> => {
    if (save.isPending) return false;
    if (!editing) return true;
    const value = normalize(text);
    if (value === base.text) {
      close();
      return true;
    }
    return save.mutateAsync(value === '' ? null : value).then(
      () => true,
      () => false,
    );
  };
  useEffect(() => {
    if (apiRef === undefined) return;
    apiRef.current = { save: submit };
    return () => {
      apiRef.current = null;
    };
  });

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      // Not to the page: on a receipt the same keys book it.
      event.preventDefault();
      event.stopPropagation();
      void submit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!dirty) close();
    }
  };

  if (!canWrite && shown.note === null) return null;
  const titleId = `${fieldId}-title`;

  return (
    <>
      {guard && <UnsavedGuard dirty={dirty} blocks={leaves} />}
      <RecordBlock
        icon="note"
        title={t('note.title')}
        titleId={titleId}
        noteHeading={shown.note !== null}
        testId="record-note"
        action={
          !editing &&
          canWrite && (
            <button ref={button} type="button" className="btn btn-sm" onClick={open} data-testid={shown.note === null ? 'note-add' : 'note-change'}>
              {t(shown.note === null ? 'note.add' : 'note.change')}
            </button>
          )
        }
      >
        {editing ? (
          <form
            className="stack-sm"
            noValidate
            onKeyDown={onKey}
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="field">
              <label htmlFor={fieldId} className="visually-hidden">
                {t('note.title')}
              </label>
              <textarea ref={field} id={fieldId} className="input" rows={3} maxLength={MAX} value={text} readOnly={save.isPending} onChange={(event) => setText(event.target.value)} aria-describedby={`${fieldId}-hint`} />
              <div id={`${fieldId}-hint`} className="hint">
                {t('note.hint')}
              </div>
            </div>
            {save.error !== null && <ErrorNotice error={save.error} />}
            {newer !== undefined && (
              <div className="stack-sm" data-testid="note-newer">
                {newer === null ? (
                  <p>{t('note.removedMeanwhile')}</p>
                ) : (
                  <>
                    <p>
                      <strong>{t('note.newer')}</strong>
                    </p>
                    <p className={styles['text']}>{newer.text}</p>
                  </>
                )}
                <p className="hint">{t('note.replaceHint')}</p>
              </div>
            )}
            <div className="cluster">
              <button type="submit" className="btn btn-primary btn-sm" disabled={save.isPending} data-testid="note-save">
                {t('common.save')}
              </button>
              <button type="button" className="btn btn-sm" disabled={save.isPending} onClick={close}>
                {t('common.cancel')}
              </button>
              {base.text !== '' && (
                <button type="button" className="btn btn-quiet btn-sm" disabled={save.isPending} onClick={() => save.mutate(null)} data-testid="note-remove">
                  {t('note.remove')}
                </button>
              )}
            </div>
          </form>
        ) : (
          shown.note !== null && (
            <>
              <p className={styles['text']} data-testid="note-text">
                {shown.note.text}
              </p>
              <p className="hint">{t('note.updated', { date: dateTime(shown.note.updatedAt) })}</p>
            </>
          )
        )}
      </RecordBlock>
    </>
  );
}

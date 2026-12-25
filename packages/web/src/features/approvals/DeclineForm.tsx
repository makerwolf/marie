import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n';
import styles from './Approvals.module.css';

/** The longest note the server takes. */
const NOTE_MAX = 500;

/**
 * Declining, with room for a word to the agent. It stands in the card in place of the buttons. The text lives here and nowhere else:
 * it stays through a new reading of the list and a failed attempt, and is gone once the form is closed.
 */
export function DeclineForm({
  id,
  title,
  discardsDraft,
  busy,
  onDecline,
  onCancel,
}: {
  id: string;
  title: string;
  /** Declining also discards the draft of the booking; the form says so first. */
  discardsDraft: boolean;
  busy: boolean;
  /** The note without surrounding space; undefined when there is none. */
  onDecline: (note: string | undefined) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [note, setNote] = useState('');
  const fieldId = `decline-${id}`;
  const send = (): void => {
    if (!busy) onDecline(note.trim() === '' ? undefined : note.trim());
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>): void => {
    // A key that ends the composing of a character (IME) is not meant for the form.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onCancel();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send();
    }
  };
  return (
    <form className="stack-sm" aria-label={t('approvals.decline.label', { title })} onSubmit={submit} onKeyDown={onKeyDown}>
      {discardsDraft && <p>{t('approvals.decline.discards')}</p>}
      <div className="field">
        <label htmlFor={fieldId}>{t('approvals.decline.note')}</label>
        <textarea
          id={fieldId}
          className="input"
          rows={3}
          maxLength={NOTE_MAX}
          readOnly={busy}
          value={note}
          data-decline-note=""
          aria-describedby={`${fieldId}-hint`}
          onChange={(event) => setNote(event.target.value)}
        />
        <p id={`${fieldId}-hint`} className="hint">
          {t('approvals.decline.note.hint')}
        </p>
      </div>
      <div className={styles['actions']}>
        <button type="submit" className="btn btn-primary" disabled={busy} aria-label={t('approvals.decline.label', { title })}>
          <span aria-hidden="true">{busy ? t('approvals.declining') : t('approvals.decline')}</span>
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          {t('approvals.decline.cancel')}
        </button>
      </div>
    </form>
  );
}

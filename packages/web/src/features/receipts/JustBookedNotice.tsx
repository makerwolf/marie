import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import styles from './JustBookedNotice.module.css';

/**
 * "Buchen und weiter" of the booking dialog leaves the entry it posted behind: the page it leads to (the next receipt, or the list when
 * there is no next one) says so in one line at its top, naming the receipt that was booked, with a link to the entry and a button that closes it. The note belongs to that one page: it does not travel on to the
 * receipt after it. It lives in the query cache, so it is gone after a reload.
 */
export interface JustBooked {
  readonly entryId: string;
  readonly number: number | null;
  /** The page the note is for: a receipt id, or `list`. */
  readonly on: string;
  /** The receipt that was booked, by its supplier or file name (null when it has neither). */
  readonly label: string | null;
}

const KEY: string[] = ['just-booked'];

export function useRememberJustBooked(): (entry: { id: string; sequenceNo: number | null }, on: string, label: string | null) => void {
  const client = useQueryClient();
  return useCallback(
    (entry, on, label) => {
      const note: JustBooked = { entryId: entry.id, number: entry.sequenceNo, on, label };
      client.setQueryData<JustBooked | null>(KEY, () => note);
    },
    [client],
  );
}

export function JustBookedNotice({ on }: { on: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const note = useQuery<JustBooked | null>({ queryKey: KEY, queryFn: () => null, enabled: false, staleTime: Infinity, gcTime: Infinity }).data;
  if (note === undefined || note === null || note.on !== on) return null;
  const close = (): void => {
    client.setQueryData<JustBooked | null>(KEY, () => null);
  };
  const values = { number: note.number ?? 0, label: note.label ?? '' };
  return (
    <div className={`alert alert-ok ${styles['notice']}`} role="status" data-testid="just-booked-notice">
      <Icon name="check" />
      <p className={styles['text']}>
        <span data-testid="just-booked">{t(note.label === null ? 'book.justBooked.previous' : 'book.justBooked.previousNamed', values)}</span>{' '}
        <Link to="/journal/$entryId" params={{ entryId: note.entryId }} data-testid="just-booked-link">
          {t('book.justBooked.link')}
        </Link>
      </p>
      <button type="button" className="btn btn-sm" onClick={close} data-testid="just-booked-close">
        {t('book.justBooked.close')}
      </button>
    </div>
  );
}

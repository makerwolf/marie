import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';

/**
 * "Buchen und weiter" of the booking dialog leaves the entry it posted behind: the page it leads to (the next receipt, or the list when
 * there is no next one) says so in one line with a link to the entry. The note belongs to that one page: it does not travel on to the
 * receipt after it. It lives in the query cache, so it is gone after a reload.
 */
export interface JustBooked {
  readonly entryId: string;
  readonly number: number | null;
  /** The page the note is for: a receipt id, or `list`. */
  readonly on: string;
}

const KEY: string[] = ['just-booked'];

export function useRememberJustBooked(): (entry: { id: string; sequenceNo: number | null }, on: string) => void {
  const client = useQueryClient();
  return useCallback(
    (entry, on) => {
      const note: JustBooked = { entryId: entry.id, number: entry.sequenceNo, on };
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
  return (
    <Alert kind="ok" live={false}>
      <span data-testid="just-booked">{t('book.justBooked', { number: note.number ?? 0 })}</span>{' '}
      <Link to="/journal/$entryId" params={{ entryId: note.entryId }} data-testid="just-booked-link">
        {t('book.justBooked.link')}
      </Link>{' '}
      <button type="button" className="btn btn-quiet btn-sm" onClick={() => client.setQueryData<JustBooked | null>(KEY, () => null)}>
        {t('book.justBooked.close')}
      </button>
    </Alert>
  );
}

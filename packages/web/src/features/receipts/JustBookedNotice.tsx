import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';

/**
 * "Buchen und weiter" of the booking dialog leaves the entry it posted behind: the page of the next receipt (or the list, when there is no
 * next one) says so in one line with a link to the entry. It lives in the query cache, so it is gone after a reload, and for at most a
 * minute after the booking (a person who looks at it later has left the flow).
 */
export interface JustBooked {
  readonly entryId: string;
  readonly number: number | null;
  readonly at: number;
}

const KEY: string[] = ['just-booked'];
const SHOWN_MS = 60_000;

export function useRememberJustBooked(): (entry: { id: string; sequenceNo: number | null }) => void {
  const client = useQueryClient();
  return (entry) => {
    const note: JustBooked = { entryId: entry.id, number: entry.sequenceNo, at: Date.now() };
    client.setQueryData<JustBooked | null>(KEY, () => note);
  };
}

export function JustBookedNotice() {
  const { t } = useI18n();
  const client = useQueryClient();
  const note = useQuery<JustBooked | null>({ queryKey: KEY, queryFn: () => null, enabled: false, staleTime: Infinity, gcTime: Infinity }).data;
  if (note === undefined || note === null || Date.now() - note.at > SHOWN_MS) return null;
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

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';

/**
 * What followed when a document became available (ADR-0020, "when a document becomes available"): a payment that was on the account already was matched and
 * booked by itself. The answer of `receipt.mark_ready` or `invoice.issue` holds it; the page that follows reads it from the query cache, where the
 * mutation put it (the answer is gone after a reload, the booking stays in the books and on the transaction).
 */
export interface AutoBookedFollow {
  readonly booked: ReadonlyArray<{ readonly transactionId: string; readonly entryId: string }>;
  readonly refused: number;
}
export type AutoBookedKind = 'receipt' | 'invoice';

const keyOf = (kind: AutoBookedKind, id: string) => ['auto-booked', kind, id] as const;

/** Remembers the follow-up of an answer (no-op when the answer has none). */
export function useRememberAutoBooked(): (kind: AutoBookedKind, id: string, follow: AutoBookedFollow | undefined) => void {
  const client = useQueryClient();
  return (kind, id, follow) => {
    if (follow !== undefined) client.setQueryData(keyOf(kind, id), follow);
  };
}

function Booked({ kind, transactionId }: { kind: AutoBookedKind; transactionId: string }) {
  const { t, date } = useI18n();
  const query = useQuery(commandQuery('bank_transaction.get', { id: transactionId }, 60_000));
  const transaction = query.data?.transaction;
  return (
    <Alert kind="info" live={false}>
      <span data-testid="auto-booked-notice">
        {transaction === undefined ? t(`bankAuto.ready.${kind}.nodate`) : t(`bankAuto.ready.${kind}`, { date: date(transaction.bookingDate) })} {t('bankAuto.ready.reverse')}
      </span>{' '}
      <Link to="/bank" search={transaction === undefined ? { tx: transactionId } : { account: transaction.bankAccountId, tx: transactionId }} data-testid="auto-booked-link">
        {t('bankAuto.ready.link')}
      </Link>
    </Alert>
  );
}

/** The notice on the page of the receipt or the invoice; nothing when the answer had no follow-up. */
export function AutoBookedNotice({ kind, id }: { kind: AutoBookedKind; id: string }) {
  const { t } = useI18n();
  const follow = useQuery<AutoBookedFollow | null>({ queryKey: keyOf(kind, id), queryFn: () => null, enabled: false, staleTime: Infinity, gcTime: Infinity }).data;
  if (follow === undefined || follow === null) return null;
  return (
    <>
      {follow.booked.map((booking) => (
        <Booked key={booking.transactionId} kind={kind} transactionId={booking.transactionId} />
      ))}
      {follow.refused > 0 && (
        <Alert kind="warn" live={false}>
          <span data-testid="auto-refused-notice">{t('bankAuto.result.refused', { count: follow.refused })}</span>
        </Alert>
      )}
    </>
  );
}

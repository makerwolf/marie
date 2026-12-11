import { Link } from '@tanstack/react-router';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import type { AskSubject } from './AskDialog';
import { useCanReadInquiries } from './marks';

/**
 * One sentence where a thing is booked: "There is an open inquiry about this receipt", with a link to it (ADR-0048 section 5). It informs and holds
 * nothing up; it shows nothing without `inquiries:read`, while loading, on an error or when no inquiry about the thing is open.
 */
export function OpenInquiryHint({ subject }: { subject: AskSubject }) {
  const can = useCanReadInquiries();
  return can ? <Hint subject={subject} /> : null;
}

function Hint({ subject }: { subject: AskSubject }) {
  const { t } = useI18n();
  // The same call as the section "Rückfragen" of the page: one request serves both.
  const list = useCommandQuery('inquiry.list', { subject: { kind: subject.kind, id: subject.id }, limit: 50 }, { staleTime: 0 });
  const open = (list.data?.inquiries ?? []).filter((inquiry) => inquiry.state !== 'done');
  const first = open[0];
  if (first === undefined) return null;
  return (
    <Alert kind="info" live={false}>
      <span data-testid="open-inquiry-hint">
        {t('inq.hint.receipt', { count: open.length })}{' '}
        {open.length === 1 ? (
          <Link to="/inquiries/$inquiryId" params={{ inquiryId: first.id }}>
            {t('inq.hint.receipt.link')}
          </Link>
        ) : (
          <Link to="/inquiries" search={{ filter: 'open' }}>
            {t('inq.hint.receipt.link')}
          </Link>
        )}
      </span>
    </Alert>
  );
}

/**
 * One sentence on the page of a VAT period, before "prepare" and "mark as submitted": how many inquiries that are not done concern things of the period
 * (a receipt by its document date, an invoice by its issue date, an entry by its date, a bank transaction by its booking date), with a link to the page
 * "Rückfragen". It blocks nothing and shows nothing without `inquiries:read`, on an error or when none is open.
 */
export function OpenInPeriodHint({ from, to }: { from: string; to: string }) {
  const can = useCanReadInquiries();
  return can ? <PeriodHint from={from} to={to} /> : null;
}

function PeriodHint({ from, to }: { from: string; to: string }) {
  const { t } = useI18n();
  const found = useCommandQuery('inquiry.open_in_period', { from, to }, { staleTime: 0 });
  const count = found.data?.count ?? 0;
  if (count === 0) return null;
  return (
    <Alert kind="info" live={false}>
      <span data-testid="open-in-period-hint">
        {t('inq.hint.vat', { count })}{' '}
        <Link to="/inquiries" search={{ filter: 'open' }}>
          {t('inq.hint.vat.link')}
        </Link>
      </span>
    </Alert>
  );
}

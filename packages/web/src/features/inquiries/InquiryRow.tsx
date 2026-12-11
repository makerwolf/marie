import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import styles from './Inquiries.module.css';
import { SubjectLink } from './SubjectLink';
import type { InquirySummary } from './inquiryModel';

/** The state in a word with a shape (hollow, half, filled), as the other status marks of the app. */
export function InquiryStateMark({ state }: { state: InquirySummary['state'] }) {
  const { t } = useI18n();
  return <span className={`status status-q-${state}`}>{t(`inq.state.${state}`)}</span>;
}

/** One inquiry in a list: state in words, who asked and when, the first lines, a mark for what is unread. `withSubject` adds the thing it is about. */
export function InquiryRow({ inquiry, withSubject = false }: { inquiry: InquirySummary; withSubject?: boolean }) {
  const { t, date } = useI18n();
  return (
    <li className={styles['row']} data-unread={inquiry.unread > 0} data-testid="inquiry-row">
      <div className={styles['rowHead']}>
        <InquiryStateMark state={inquiry.state} />
        {inquiry.unread > 0 && <span className={styles['unread']}>{t('inq.unread', { count: inquiry.unread })}</span>}
        {inquiry.hasDraft && <span className="muted">{t('inq.draftMark')}</span>}
        <Link to="/inquiries/$inquiryId" params={{ inquiryId: inquiry.id }} className={styles['rowLink']}>
          {t('inq.row.asked', { name: inquiry.askedBy.name, date: date(inquiry.createdAt.slice(0, 10)) })}
        </Link>
      </div>
      {withSubject && (
        <p className={styles['meta']}>{inquiry.subject === null ? t('inq.subject.general') : <SubjectLink subject={inquiry.subject} />}</p>
      )}
      <p className={styles['lines']}>{inquiry.firstLines}</p>
      {inquiry.lastPostAt !== null && inquiry.lastPostSide !== null && (
        <p className={styles['meta']}>{t('inq.row.last', { side: t(`inq.side.${inquiry.lastPostSide}`), date: date(inquiry.lastPostAt.slice(0, 10)) })}</p>
      )}
    </li>
  );
}

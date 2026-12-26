import { useId, useState } from 'react';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { RecordBlock } from '../../ui/RecordBlock';
import { AskDialog, NoAdvisorNote, type AskSubject } from './AskDialog';
import { InquiryRow } from './InquiryRow';
import styles from './Inquiries.module.css';
import { inForce, sideOfRole } from './inquiryModel';

/**
 * The quiet section "Rückfragen" on the page of a thing (ADR-0048 section 5): the inquiries about this one thing and one button. The button's
 * words are the caller's side's own. Without a tax advisor the organization side gets one sentence instead, and with `members:read` the way
 * to invite one. A person without `inquiries:read` sees nothing.
 */
export function InquiryPanel({ subject }: { subject: AskSubject }) {
  const scopes = useSession().scopes;
  return scopes.includes('inquiries:read') ? <Panel subject={subject} /> : null;
}

function Panel({ subject }: { subject: AskSubject }) {
  const { t } = useI18n();
  const session = useSession();
  const titleId = useId();
  const side = sideOfRole(session.organization.role);
  const canWrite = session.scopes.includes('inquiries:write');
  const canSeeMembers = side === 'organization' && session.scopes.includes('members:read');
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState(false);
  const list = useCommandQuery('inquiry.list', { subject: { kind: subject.kind, id: subject.id }, limit: 50 }, { staleTime: 0 });
  const members = useCommandQuery('member.list', {}, { enabled: canSeeMembers, staleTime: 60_000 });
  const noAdvisor = canSeeMembers && members.data !== undefined && !members.data.members.some((member) => (member.role === 'advisor_reads' || member.role === 'advisor_books') && inForce(member));
  const rows = list.data?.inquiries ?? [];

  return (
    <RecordBlock
      icon="inquiry"
      title={t('inq.panel.title')}
      titleId={titleId}
      testId="inquiry-panel"
      action={
        canWrite &&
        !noAdvisor && (
          <button type="button" className="btn btn-sm" onClick={() => { setSent(false); setAsking(true); }} data-testid="inquiry-ask">
            {t(`inq.panel.ask.${side}`)}
          </button>
        )
      }
    >
      {sent && (
        <Alert kind="ok">
          <span>{t('inq.ask.sent')}</span>
        </Alert>
      )}
      {noAdvisor && <NoAdvisorNote canInvite />}
      {list.isError && list.data === undefined ? (
        <ErrorNotice error={list.error} />
      ) : list.data === undefined ? (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      ) : rows.length === 0 ? (
        // Without a tax advisor the sentence above says it all.
        !noAdvisor && <p className="muted">{t('inq.panel.none')}</p>
      ) : (
        <ul className={`${styles['list']} ${styles['inBlock']}`} aria-label={t('inq.panel.list')}>
          {rows.map((inquiry) => (
            <InquiryRow key={inquiry.id} inquiry={inquiry} />
          ))}
        </ul>
      )}
      <AskDialog open={asking} onClose={() => setAsking(false)} subject={subject} onSent={() => setSent(true)} />
    </RecordBlock>
  );
}

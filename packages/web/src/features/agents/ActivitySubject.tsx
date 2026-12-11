import { Link } from '@tanstack/react-router';
import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';

export type ActivitySubject = NonNullable<CommandOutput<'agent.list_activity'>['entries'][number]['subject']>;

/** The link to what an audited command worked on (a booking, an invoice, a contact, a receipt), or a quiet dash when there is none. Shared by the agents page and the activity of a member. */
export function ActivitySubjectLink({ subject }: { subject: ActivitySubject | null }) {
  const { t } = useI18n();
  if (subject === null) return <span className="muted">{t('agents.activity.noTarget')}</span>;
  switch (subject.kind) {
    case 'journal_entry':
      return (
        <Link to="/journal/$entryId" params={{ entryId: subject.id }}>
          {t('agents.activity.entry')}
        </Link>
      );
    case 'invoice':
      return (
        <Link to="/invoices/$invoiceId" params={{ invoiceId: subject.id }}>
          {t('agents.activity.invoice')}
        </Link>
      );
    case 'contact':
      return (
        <Link to="/contacts/$contactId" params={{ contactId: subject.id }}>
          {t('agents.activity.contact')}
        </Link>
      );
    case 'receipt':
      return (
        <Link to="/receipts/$receiptId" params={{ receiptId: subject.id }}>
          {t('agents.activity.receipt')}
        </Link>
      );
  }
}

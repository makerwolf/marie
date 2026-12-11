import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field } from '../../ui/Field';
import { TEXT_MAX, invalidateInquiries, sideOfRole, type InquirySubjectKind } from './inquiryModel';

export interface AskSubject {
  readonly kind: InquirySubjectKind;
  readonly id: string;
}

/** The sentence for an organization without a tax advisor, with the way to invite one for who may. */
export function NoAdvisorNote({ canInvite }: { canInvite: boolean }) {
  const { t } = useI18n();
  return (
    <p data-testid="inquiry-no-advisor">
      {t('inq.panel.noAdvisor')}
      {canInvite && (
        <>
          {' '}
          <Link to="/settings/members">{t('inq.panel.noAdvisor.link')}</Link>
        </>
      )}
    </p>
  );
}

function AskForm({ subject, onClose, onSent }: { subject: AskSubject | undefined; onClose: () => void; onSent: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const side = sideOfRole(useSession().organization.role);
  const canInvite = useCan('members:read');
  const [text, setText] = useState('');
  const [missing, setMissing] = useState(false);
  const mutation = useMutation({
    mutationFn: () => callCommand('inquiry.ask', { text: text.trim(), ...(subject !== undefined && { subject: { kind: subject.kind, id: subject.id } }) }),
    onSuccess: async () => {
      await invalidateInquiries(client);
      onSent();
      onClose();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (text.trim() === '') {
      setMissing(true);
      return;
    }
    mutation.mutate();
  };
  const noAdvisor = mutation.error instanceof ApiError && mutation.error.code === 'no_advisor';
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <h2 id="inquiry-ask-title">{t(`inq.ask.title.${side}`)}</h2>
      {noAdvisor ? <NoAdvisorNote canInvite={canInvite} /> : mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <Field label={t('inq.ask.text')} hint={t('inq.ask.hint', { max: TEXT_MAX })} error={missing && text.trim() === '' ? t('form.required') : undefined}>
        {(aria) => <textarea className="input" rows={6} maxLength={TEXT_MAX} {...aria} value={text} onChange={(event) => setText(event.target.value)} />}
      </Field>
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
          {mutation.isPending ? t('inq.ask.sending') : t('inq.ask.send')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('inq.ask.cancel')}
        </button>
      </div>
    </form>
  );
}

/** One text field and "Senden": asks about a thing (or about none). The title says the side's own words. */
export function AskDialog({ open, onClose, subject, onSent }: { open: boolean; onClose: () => void; subject?: AskSubject; onSent: () => void }) {
  // The dialog renders its content only while open, so the form starts empty every time.
  return (
    <Dialog open={open} onClose={onClose} labelledBy="inquiry-ask-title">
      <AskForm subject={subject} onClose={onClose} onSent={onSent} />
    </Dialog>
  );
}

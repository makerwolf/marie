import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { AuthPage } from '../auth/AuthPage';
import authStyles from '../auth/Auth.module.css';
import { SetupProgress } from '../auth/Setup';
import { TaxProfileForm } from './TaxProfileForm';
import { startLaterSet } from './startLater';

export { schemeName } from './TaxProfileForm';

/** The first question (ADR-0033, section 1): where does the data come from? */
function OriginQuestion({ onNew, onSevdesk, onLater }: { onNew: () => void; onSevdesk: () => void; onLater: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const session = useSession();
  const answer = useMutation({
    mutationFn: async (origin: 'sevdesk' | 'new') => {
      await callCommand('setup.set_origin', { origin });
      return origin;
    },
    onSuccess: async (origin) => {
      await client.invalidateQueries({ queryKey: ['command'] });
      if (origin === 'new') onNew();
      else onSevdesk();
    },
  });
  return (
    <div className="stack-lg">
      {answer.error !== null && <ErrorNotice error={answer.error} />}
      <p>
        {t('start.organization')}: <strong>{session.organization.name}</strong>
      </p>
      <div className={authStyles['choices']}>
        <div className="stack-sm">
          <button type="button" className="btn btn-primary" disabled={answer.isPending} onClick={() => answer.mutate('sevdesk')}>
            {t('start.origin.sevdesk')}
          </button>
          <p className="hint">{t('start.origin.sevdesk.hint')}</p>
        </div>
        <div className="stack-sm">
          <button type="button" className="btn" disabled={answer.isPending} onClick={() => answer.mutate('new')}>
            {t('start.origin.new')}
          </button>
          <p className="hint">{t('start.origin.new.hint')}</p>
        </div>
      </div>
      <div className="stack-sm">
        <div>
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={answer.isPending}
            onClick={() => {
              startLaterSet(session.organization.id);
              onLater();
            }}
          >
            {t('start.origin.later')}
          </button>
        </div>
        <p className="hint">{t('start.origin.later.hint')}</p>
      </div>
    </div>
  );
}

function NewStart({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const { t } = useI18n();
  const options = useCommandQuery('tax_profile.options', {}, { staleTime: 5 * 60_000 });
  return (
    <div className="stack-lg">
      {options.isError && <ErrorNotice error={options.error} />}
      {options.isPending && <p role="status">{t('common.loading')}</p>}
      {options.data !== undefined && <TaxProfileForm options={options.data} onDone={onDone} />}
      <p>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onBack}>
          {t('start.origin.back')}
        </button>
      </p>
    </div>
  );
}

/**
 * The first set-up after signing in: first the question where the data comes from, then, for "start new", the VAT scheme and the
 * start date. Shown until a tax profile exists. `onSevdesk` and `onLater` leave for the import and the overview.
 */
export function OrganizationStartPage({ onDone, onSevdesk, onLater }: { onDone: () => void; onSevdesk: () => void; onLater: () => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'question' | 'new'>('question');
  return (
    <AuthPage title={mode === 'question' ? t('start.origin.title') : t('start.title')} lead={mode === 'question' ? t('start.origin.lead') : t('start.lead')}>
      <div className="stack-lg">
        <SetupProgress current="organization" />
        {mode === 'question' ? <OriginQuestion onNew={() => setMode('new')} onSevdesk={onSevdesk} onLater={onLater} /> : <NewStart onDone={onDone} onBack={() => setMode('question')} />}
      </div>
    </AuthPage>
  );
}

export const taxProfilesQuery = () => commandQuery('tax_profile.list', {}, 5 * 60_000);

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { authApi, type SessionListItem, type SessionView } from '../../api/auth';
import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { Section } from './SettingsSection';
import { summarizeAgent } from './sessionsModel';
import styles from './Settings.module.css';

function SessionRow({ item, onEnd, busy }: { item: SessionListItem; onEnd: (id: string) => void; busy: boolean }) {
  const { t, dateTime } = useI18n();
  return (
    <li className={styles['sessionRow']}>
      <div className="stack-sm">
        <p>
          <strong>{item.userAgent === null || item.userAgent === '' ? t('settings.sessions.unknownClient') : summarizeAgent(item.userAgent)}</strong>
          {item.current && <span className={styles['current']}> {t('settings.sessions.current')}</span>}
        </p>
        <small>
          {item.clientAddress ?? t('settings.sessions.unknownAddress')} · {t('settings.sessions.lastSeen', { when: dateTime(item.lastSeenAt) })} · {t('settings.sessions.started', { when: dateTime(item.createdAt) })}
        </small>
      </div>
      {!item.current && (
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onEnd(item.id)} aria-label={t('settings.sessions.endLabel', { agent: summarizeAgent(item.userAgent ?? '') })}>
          {t('settings.sessions.end')}
        </button>
      )}
    </li>
  );
}

/** How many days "Angemeldet bleiben" lasts for this person; the installation sets the maximum. */
function RememberDaysForm() {
  const { t } = useI18n();
  const client = useQueryClient();
  const session = useSession();
  const [days, setDays] = useState(String(session.rememberDays));
  const [problem, setProblem] = useState<string | undefined>();
  const mutation = useMutation({
    mutationFn: (value: number) => authApi.setRememberDays(value),
    onSuccess: (result) => {
      setDays(String(result.rememberDays));
      client.setQueryData<SessionView>(['session'], (old) => (old === undefined ? old : { ...old, ...result }));
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const value = Number(days);
    const valid = days.trim() !== '' && Number.isInteger(value) && value >= 1 && value <= session.rememberMaxDays;
    setProblem(valid ? undefined : t('settings.remember.invalid', { max: session.rememberMaxDays }));
    if (valid) mutation.mutate(value);
  };
  return (
    <form className="stack-sm" onSubmit={submit} noValidate>
      {mutation.isSuccess && <Alert kind="ok">{t('settings.remember.done', { count: mutation.data.rememberDays })}</Alert>}
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <TextField
        label={t('settings.remember.label')}
        name="rememberDays"
        type="number"
        inputMode="numeric"
        min={1}
        max={session.rememberMaxDays}
        step={1}
        value={days}
        onChange={(event) => setDays(event.target.value)}
        hint={t('settings.remember.hint', { max: session.rememberMaxDays })}
        error={problem}
      />
      <div>
        <button type="submit" className="btn" disabled={mutation.isPending}>
          {t('settings.remember.save')}
        </button>
      </div>
    </form>
  );
}

function SessionsSection() {
  const { t } = useI18n();
  const client = useQueryClient();
  const sessions = useQuery({ queryKey: ['auth', 'sessions'], queryFn: () => authApi.sessions(), staleTime: 0 });
  const refresh = (): Promise<void> => client.invalidateQueries({ queryKey: ['auth', 'sessions'] });
  const endOne = useMutation({ mutationFn: (id: string) => authApi.endSession(id), onSuccess: refresh });
  const endOthers = useMutation({ mutationFn: () => authApi.endOtherSessions(), onSuccess: refresh });
  const others = sessions.data?.sessions.filter((item) => !item.current).length ?? 0;
  return (
    <Section id="settings-sessions" title={t('settings.sessions.title')} lead={t('settings.sessions.lead')}>
      {sessions.isError && <ErrorNotice error={sessions.error} />}
      {endOne.error !== null && <ErrorNotice error={endOne.error} />}
      {endOthers.error !== null && <ErrorNotice error={endOthers.error} />}
      {endOthers.isSuccess && <Alert kind="ok">{t('settings.sessions.endedOthers', { count: endOthers.data.ended })}</Alert>}
      {sessions.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {sessions.data !== undefined && (
        <ul className={styles['sessionList']} aria-label={t('settings.sessions.title')}>
          {sessions.data.sessions.map((item) => (
            <SessionRow key={item.id} item={item} busy={endOne.isPending} onEnd={(id) => endOne.mutate(id)} />
          ))}
        </ul>
      )}
      <div>
        <button type="button" className="btn btn-danger" disabled={others === 0 || endOthers.isPending} onClick={() => endOthers.mutate()}>
          {t('settings.sessions.endOthers')}
        </button>
      </div>
    </Section>
  );
}

/** "Sitzungen": the signed-in devices and how long "Angemeldet bleiben" lasts. */
export function SessionsPage() {
  const { t } = useI18n();
  return (
    <>
      <SettingsBreadcrumb current={t('settings.sessions.page')} />
      <PageHeader title={t('settings.sessions.page')} lead={t('settings.sessions.pageLead')} />
      <div className="stack-lg">
        <SessionsSection />
        <Section id="settings-remember" title={t('settings.remember.title')} lead={t('settings.remember.lead')}>
          <RememberDaysForm />
        </Section>
      </div>
    </>
  );
}

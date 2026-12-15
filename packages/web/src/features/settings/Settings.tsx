import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { authApi, type SessionListItem, type SessionView, type TotpEnrolment as Enrolment } from '../../api/auth';
import { callCommand } from '../../api/client';
import { useCan, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { CodeField, PasswordField, TextField, UsernameHint } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { LanguageSelect, ThemeSelect } from '../../ui/Preferences';
import { PASSWORD_MAX, PASSWORD_MIN, normalizeCode, passwordProblem, passwordStrength } from '../auth/code';
import { RecoveryCodes } from '../auth/RecoveryCodes';
import { TotpEnrolment } from '../auth/TotpEnrolment';
import styles from './Settings.module.css';

function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section className={`card stack ${styles['section']}`} aria-labelledby={id}>
      <div className="stack-sm">
        <h2 id={id} className="h3">
          {title}
        </h2>
        {lead !== undefined && <p className="muted">{lead}</p>}
      </div>
      {children}
    </section>
  );
}

/** Password and a code: the re-authentication every change of the sign-in asks for. */
export function useReauthFields() {
  const { t } = useI18n();
  const { user } = useSession();
  const [currentPassword, setCurrentPassword] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<{ password?: string; code?: string }>({});
  const validate = (): boolean => {
    const next = { ...(currentPassword === '' && { password: t('form.required') }), ...(normalizeCode(code) === '' && { code: t('form.required') }) };
    setErrors(next);
    return Object.keys(next).length === 0;
  };
  const reset = (): void => {
    setCurrentPassword('');
    setCode('');
    setErrors({});
  };
  const fields = (
    <>
      <UsernameHint email={user.email} />
      <PasswordField label={t('settings.reauth.password')} name="currentPassword" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} error={errors.password} />
      <CodeField label={t('settings.reauth.code')} hint={t('settings.reauth.codeHint')} recovery name="code" value={code} onChange={(event) => setCode(event.target.value)} error={errors.code} />
    </>
  );
  return { fields, validate, reset, currentPassword, code: normalizeCode(code) };
}

function ProfileSection() {
  const { t } = useI18n();
  const session = useSession();
  const { organization } = session;
  return (
    <Section id="settings-account" title={t('settings.account.title')}>
      <dl className={styles['facts']}>
        <dt>{t('settings.account.name')}</dt>
        <dd>{session.user.displayName}</dd>
        <dt>{t('field.email')}</dt>
        <dd>{session.user.email}</dd>
        <dt>{t('settings.account.organization')}</dt>
        <dd>{organization.name}</dd>
        <dt>{t('settings.account.role')}</dt>
        <dd>{t(`settings.role.${organization.role}`)}</dd>
      </dl>
      {organization.role === 'advisor_reads' && (
        <Alert kind="info" title={t('settings.readonly.title')}>
          <span>{t('settings.readonly.body')}</span>
          <small>
            {t('settings.readonly.scopes')}: <code>{session.scopes.join(', ')}</code>
          </small>
        </Alert>
      )}
      {organization.role === 'advisor_books' && (
        <Alert kind="info" title={t('settings.advisorBooks.title')}>
          <span>{t('settings.advisorBooks.body')}</span>
        </Alert>
      )}
    </Section>
  );
}

function PreferencesSection() {
  const { t } = useI18n();
  return (
    <Section id="settings-prefs" title={t('settings.prefs.title')} lead={t('settings.prefs.lead')}>
      <div className={styles['pair']}>
        <LanguageSelect />
        <ThemeSelect />
      </div>
    </Section>
  );
}

function PasswordSection() {
  const { t } = useI18n();
  const reauth = useReauthFields();
  const [newPassword, setNewPassword] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const session = useSession();
  const mutation = useMutation({
    mutationFn: () => authApi.changePassword({ currentPassword: reauth.currentPassword, newPassword, code: reauth.code }),
    onSuccess: () => {
      reauth.reset();
      setNewPassword('');
    },
  });
  const level = passwordStrength(newPassword);
  const rule = passwordProblem(newPassword, session.user.email);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const valid = reauth.validate();
    const issue = newPassword === '' ? t('form.required') : rule === undefined ? undefined : t(`error.password.${rule}`, { min: PASSWORD_MIN, max: PASSWORD_MAX });
    setProblem(issue);
    if (valid && issue === undefined) mutation.mutate();
  };

  return (
    <Section id="settings-password" title={t('settings.password.title')} lead={t('settings.password.lead')}>
      <form className="stack" onSubmit={submit} noValidate>
        {mutation.isSuccess && <Alert kind="ok">{t('settings.password.done', { count: mutation.data.endedSessions })}</Alert>}
        {mutation.error !== null && <ErrorNotice error={mutation.error} />}
        {reauth.fields}
        <PasswordField
          label={t('settings.password.new')}
          name="newPassword"
          autoComplete="new-password"
          hint={newPassword === '' ? t('password.rules', { min: PASSWORD_MIN, max: PASSWORD_MAX }) : rule === undefined ? t(`password.strength.${level}`) : t(`error.password.${rule}`, { min: PASSWORD_MIN, max: PASSWORD_MAX })}
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          error={problem}
        />
        <div>
          <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
            {t('settings.password.submit')}
          </button>
        </div>
      </form>
    </Section>
  );
}

function AuthenticatorSection() {
  const { t } = useI18n();
  const session = useSession();
  const reauth = useReauthFields();
  const [stage, setStage] = useState<{ step: 'idle' } | { step: 'enrol'; enrolment: Enrolment } | { step: 'codes'; codes: readonly string[] }>({ step: 'idle' });
  const begin = useMutation({
    mutationFn: () => authApi.beginTotp({ currentPassword: reauth.currentPassword, code: reauth.code }),
    onSuccess: (enrolment) => {
      reauth.reset();
      setStage({ step: 'enrol', enrolment });
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (reauth.validate()) begin.mutate();
  };
  return (
    <Section id="settings-totp" title={t('settings.totp.title')} lead={t('settings.totp.lead')}>
      {stage.step === 'idle' && (
        <form className="stack" onSubmit={submit} noValidate>
          {begin.error !== null && <ErrorNotice error={begin.error} />}
          {reauth.fields}
          <div>
            <button type="submit" className="btn" disabled={begin.isPending}>
              {t('settings.totp.begin')}
            </button>
          </div>
        </form>
      )}
      {stage.step === 'enrol' && (
        <>
          <Alert kind="info">{t('settings.totp.oldStillWorks')}</Alert>
          <TotpEnrolment
            enrolment={stage.enrolment}
            submitLabel={t('settings.totp.confirm')}
            confirm={async (code) => {
              const { recoveryCodes } = await authApi.confirmTotp({ code });
              setStage({ step: 'codes', codes: recoveryCodes });
            }}
          />
        </>
      )}
      {stage.step === 'codes' && (
        <>
          <Alert kind="ok">{t('settings.totp.done')}</Alert>
          <RecoveryCodes codes={stage.codes} account={session.user.email} continueLabel={t('settings.codes.close')} onDone={() => setStage({ step: 'idle' })} />
        </>
      )}
    </Section>
  );
}

function RecoveryCodesSection() {
  const { t } = useI18n();
  const session = useSession();
  const reauth = useReauthFields();
  const [codes, setCodes] = useState<readonly string[] | undefined>();
  const mutation = useMutation({
    mutationFn: () => authApi.newRecoveryCodes({ currentPassword: reauth.currentPassword, code: reauth.code }),
    onSuccess: (answer) => {
      reauth.reset();
      setCodes(answer.recoveryCodes);
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (reauth.validate()) mutation.mutate();
  };
  return (
    <Section id="settings-codes" title={t('settings.codes.title')} lead={t('settings.codes.lead')}>
      {codes === undefined ? (
        <form className="stack" onSubmit={submit} noValidate>
          {mutation.error !== null && <ErrorNotice error={mutation.error} />}
          {reauth.fields}
          <div>
            <button type="submit" className="btn" disabled={mutation.isPending}>
              {t('settings.codes.submit')}
            </button>
          </div>
        </form>
      ) : (
        <RecoveryCodes codes={codes} account={session.user.email} continueLabel={t('settings.codes.close')} onDone={() => setCodes(undefined)} />
      )}
    </Section>
  );
}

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

/** "Chrome on macOS" from a user agent string: enough to recognise a session, not an exact parser. */
export function summarizeAgent(userAgent: string): string {
  const browser = /Edg\//u.test(userAgent) ? 'Edge' : /Firefox\//u.test(userAgent) ? 'Firefox' : /Chrome\//u.test(userAgent) ? 'Chrome' : /Safari\//u.test(userAgent) ? 'Safari' : undefined;
  const system = /Windows/u.test(userAgent) ? 'Windows' : /Android/u.test(userAgent) ? 'Android' : /iPhone|iPad/u.test(userAgent) ? 'iOS' : /Mac OS X/u.test(userAgent) ? 'macOS' : /Linux/u.test(userAgent) ? 'Linux' : undefined;
  if (browser !== undefined && system !== undefined) return `${browser} · ${system}`;
  return browser ?? system ?? (userAgent.slice(0, 40) || '?');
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
      <RememberDaysForm />
    </Section>
  );
}

/** "Meine Firma": the data printed on invoices and the number series live on their own page. */
function CompanyLink() {
  const { t } = useI18n();
  return (
    <section className="card stack-sm" aria-labelledby="settings-company">
      <h2 id="settings-company" className="h3">
        {t('company.title')}
      </h2>
      <p className="muted">{t('company.settingsLead')}</p>
      <p>
        <Link to="/settings/company" className="btn" data-testid="company-link">
          {t('company.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Layouts": how invoices and estimates look (ADR-0050). */
function LayoutsLink() {
  const { t } = useI18n();
  return (
    <section className="card stack-sm" aria-labelledby="settings-layouts">
      <h2 id="settings-layouts" className="h3">
        {t('layouts.title')}
      </h2>
      <p className="muted">{t('layouts.settingsLead')}</p>
      <p>
        <Link to="/settings/layouts" className="btn" data-testid="layouts-link">
          {t('layouts.open')}
        </Link>
      </p>
    </section>
  );
}

/** "E-Mail-Versand": the mail server settings, for the people who may read them (owners). */
function MailLink() {
  const { t } = useI18n();
  const canRead = useCan('mail_settings:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-mail">
      <h2 id="settings-mail" className="h3">
        {t('mail.title')}
      </h2>
      <p className="muted">{t('mail.settingsLead')}</p>
      <p>
        <Link to="/settings/mail" className="btn" data-testid="mail-link">
          {t('mail.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Personen": who has access, invitations, the tax advisor levels (ADR-0048); the owner only. */
function MembersLink() {
  const { t } = useI18n();
  const canRead = useCan('members:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-members">
      <h2 id="settings-members" className="h3">
        {t('members.title')}
      </h2>
      <p className="muted">{t('members.settingsLead')}</p>
      <p>
        <Link to="/settings/members" className="btn" data-testid="members-link">
          {t('members.open')}
        </Link>
      </p>
    </section>
  );
}

/** The handover package: the books of a period as files, for the people who may export them. */
function HandoverLink() {
  const { t } = useI18n();
  const can = useCan('handover:export');
  if (!can) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-handover">
      <h2 id="settings-handover" className="h3">
        {t('handover.title')}
      </h2>
      <p className="muted">{t('handover.settingsLead')}</p>
      <p>
        <Link to="/handover" className="btn" data-testid="handover-link">
          {t('handover.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Bankabruf": the key of the organization's own YAXI account, for the people who may read it. */
function BankFetchKeyLink() {
  const { t } = useI18n();
  const canRead = useCan('bank_fetch_key:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-bank-fetch">
      <h2 id="settings-bank-fetch" className="h3">
        {t('bankKey.title')}
      </h2>
      <p className="muted">{t('bankKey.settingsLead')}</p>
      <p>
        <Link to="/settings/bank-fetch" className="btn" data-testid="bank-fetch-link">
          {t('bankKey.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Bankkonten": the accounts statements are imported for, for the people who may read them. */
function BankAccountsLink() {
  const { t } = useI18n();
  const canRead = useCan('bank:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-bank-accounts">
      <h2 id="settings-bank-accounts" className="h3">
        {t('bankAccounts.title')}
      </h2>
      <p className="muted">{t('bankAccounts.settingsLead')}</p>
      <p>
        <Link to="/settings/bank-accounts" className="btn" data-testid="bank-accounts-link">
          {t('bankAccounts.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Fahrzeuge": the vehicles of the business and when they were used (ADR-0038, section 8). */
function VehiclesLink() {
  const { t } = useI18n();
  const canRead = useCan('ledger:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-vehicles">
      <h2 id="settings-vehicles" className="h3">
        {t('vehicles.title')}
      </h2>
      <p className="muted">{t('vehicles.settingsLead')}</p>
      <p>
        <Link to="/settings/vehicles" className="btn" data-testid="vehicles-link">
          {t('vehicles.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Kategorien": the preset private share of an expense category and the place of an own one in the annual report (ADR-0052). */
function CategoriesLink() {
  const { t } = useI18n();
  const canRead = useCan('ledger:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-categories">
      <h2 id="settings-categories" className="h3">
        {t('categories.title')}
      </h2>
      <p className="muted">{t('categories.settingsLead')}</p>
      <p>
        <Link to="/settings/categories" className="btn" data-testid="categories-link">
          {t('categories.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Eröffnungssalden": the balances of the bank accounts and the cash box on the first day MARIE keeps. */
function OpeningBalancesLink() {
  const { t } = useI18n();
  const canRead = useCan('bank:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-opening-balances">
      <h2 id="settings-opening-balances" className="h3">
        {t('opening.title')}
      </h2>
      <p className="muted">{t('opening.settingsLead')}</p>
      <p>
        <Link to="/settings/opening-balances" className="btn" data-testid="opening-balances-link">
          {t('opening.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Import aus dem alten System": for the people who may read it (it shows names and amounts of the old books). */
function ImportLink() {
  const { t } = useI18n();
  const canRead = useCan('import:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-import">
      <h2 id="settings-import" className="h3">
        {t('import.title')}
      </h2>
      <p className="muted">{t('import.settingsLead')}</p>
      <p>
        <Link to="/settings/import" className="btn" data-testid="import-link">
          {t('import.open')}
        </Link>
      </p>
    </section>
  );
}

/** The set-up list of the overview, shown again after it was dismissed (ADR-0033, section 2). */
function SetupListLink() {
  const { t } = useI18n();
  const client = useQueryClient();
  const canWrite = useCan('setup:write');
  const setup = useCommandQuery('setup.get', {}, { staleTime: 0, enabled: canWrite });
  const show = useMutation({
    mutationFn: () => callCommand('setup.set_list_dismissed', { dismissed: false }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['command'] }),
  });
  if (!canWrite || setup.data === undefined || !setup.data.listDismissed) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-setup-list">
      <h2 id="settings-setup-list" className="h3">
        {t('setup.title')}
      </h2>
      <p className="muted">{t('setup.settings.lead')}</p>
      {show.error !== null && <ErrorNotice error={show.error} />}
      <p>
        <button type="button" className="btn" disabled={show.isPending} onClick={() => show.mutate()}>
          {t('setup.settings.show')}
        </button>
      </p>
    </section>
  );
}

/** "Sicherung": the status of the backups and, for the installation owner, the backup key (ADR-0034). */
function BackupLink() {
  const { t } = useI18n();
  return (
    <section className="card stack-sm" aria-labelledby="settings-backup">
      <h2 id="settings-backup" className="h3">
        {t('backup.title')}
      </h2>
      <p className="muted">{t('backup.settingsLead')}</p>
      <p>
        <Link to="/settings/backup" className="btn" data-testid="backup-link">
          {t('backup.open')}
        </Link>
      </p>
    </section>
  );
}

/** "Belegerkennung": whether a local model reads receipts (ADR-0056); everyone who reads receipts sees the state, the owner changes it. */
function ExtractionLink() {
  const { t } = useI18n();
  const canRead = useCan('receipts:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-extraction">
      <h2 id="settings-extraction" className="h3">
        {t('extractionSetup.title')}
      </h2>
      <p className="muted">{t('extractionSetup.settingsLead')}</p>
      <p>
        <Link to="/settings/extraction" className="btn" data-testid="extraction-link">
          {t('extractionSetup.open')}
        </Link>
      </p>
    </section>
  );
}

function AccessLogLink() {
  const { t } = useI18n();
  // Only the owner reads the file access log (ADR-0048, section 3).
  const canRead = useCan('file_access:read');
  if (!canRead) return null;
  return (
    <section className="card stack-sm" aria-labelledby="settings-access-log">
      <h2 id="settings-access-log" className="h3">
        {t('accessLog.title')}
      </h2>
      <p className="muted">{t('accessLog.lead')}</p>
      <p>
        <Link to="/settings/access-log" className="btn" data-testid="access-log-link">
          {t('accessLog.link')}
        </Link>
      </p>
    </section>
  );
}

export function SettingsPage() {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('settings.title')} lead={t('settings.lead')} />
      <div className="stack-lg">
        <CompanyLink />
        <LayoutsLink />
        <MailLink />
        <MembersLink />
        <HandoverLink />
        <BankFetchKeyLink />
        <BankAccountsLink />
        <VehiclesLink />
        <CategoriesLink />
        <OpeningBalancesLink />
        <ImportLink />
        <SetupListLink />
        <ExtractionLink />
        <BackupLink />
        <AccessLogLink />
        <ProfileSection />
        <PreferencesSection />
        <SessionsSection />
        <PasswordSection />
        <AuthenticatorSection />
        <RecoveryCodesSection />
      </div>
    </>
  );
}

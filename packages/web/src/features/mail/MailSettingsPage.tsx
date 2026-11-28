import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Field, PasswordField, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { LOCAL_HOSTS, isAddress } from './model';

type Settings = CommandOutput<'mail_settings.get'>;
type Security = Settings['security'];
/** keep: the stored password stays; change: a new one is typed; remove: it is removed on save. Without a stored password the field is just empty or typed. */
type PasswordMode = 'keep' | 'change' | 'remove';

interface Form {
  host: string;
  port: string;
  security: Security;
  username: string;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  bccSelf: boolean;
}

const formOf = (settings: Settings): Form => ({
  host: settings.host,
  port: String(settings.port),
  security: settings.security,
  username: settings.username ?? '',
  fromName: settings.fromName,
  fromAddress: settings.fromAddress,
  replyTo: settings.replyTo ?? '',
  bccSelf: settings.bccSelf,
});

function SettingsForm({ settings }: { settings: Settings }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [form, setForm] = useState<Form>(() => formOf(settings));
  const [mode, setMode] = useState<PasswordMode>('keep');
  const [password, setPassword] = useState('');
  const [showMissing, setShowMissing] = useState(false);
  const [saved, setSaved] = useState(false);
  const stored = settings.passwordSet;
  const typing = !stored || mode === 'change';

  const save = useMutation({
    mutationFn: (state: Form) => {
      const typed = typing && password !== '' ? password : undefined;
      return callCommand('mail_settings.set', {
        host: state.host.trim(),
        port: Number(state.port),
        security: state.security,
        username: state.username.trim() === '' ? null : state.username.trim(),
        ...(typed !== undefined && { password: typed }),
        ...(stored && mode === 'remove' && { password: null }),
        fromName: state.fromName.trim(),
        fromAddress: state.fromAddress.trim(),
        replyTo: state.replyTo.trim() === '' ? null : state.replyTo.trim(),
        bccSelf: state.bccSelf,
      });
    },
    onSuccess: async (result) => {
      setSaved(true);
      setMode('keep');
      setPassword('');
      setShowMissing(false);
      setForm(formOf(result));
      await client.invalidateQueries({ queryKey: ['command', 'mail_settings.get'] });
    },
  });

  const set = <K extends keyof Form>(name: K, value: Form[K]): void => {
    setSaved(false);
    setForm((current) => ({ ...current, [name]: value }));
  };
  const required = (value: string): string | undefined => (showMissing && value.trim() === '' ? t('form.required') : undefined);
  const addressProblem = (value: string, mandatory: boolean): string | undefined => {
    if (value.trim() === '') return mandatory ? required(value) : undefined;
    return showMissing && !isAddress(value.trim()) ? t('mail.invalidAddress') : undefined;
  };
  const portProblem = showMissing && !(/^\d{1,5}$/u.test(form.port.trim()) && Number(form.port) >= 1 && Number(form.port) <= 65_535) ? t('mail.invalidPort') : undefined;
  const securityProblem = showMissing && form.security === 'none' && !LOCAL_HOSTS.includes(form.host.trim().toLowerCase()) ? t('mail.security.rule') : undefined;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    const problems = [
      form.host.trim() === '',
      form.fromName.trim() === '',
      !isAddress(form.fromAddress.trim()),
      form.replyTo.trim() !== '' && !isAddress(form.replyTo.trim()),
      !(/^\d{1,5}$/u.test(form.port.trim()) && Number(form.port) >= 1 && Number(form.port) <= 65_535),
      form.security === 'none' && !LOCAL_HOSTS.includes(form.host.trim().toLowerCase()),
    ];
    if (problems.some(Boolean)) return;
    save.mutate(form);
  };

  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="mail-form">
      {!settings.configured && (
        <Alert kind="info" live={false}>
          <span>{t('mail.notConfigured')}</span>
        </Alert>
      )}
      {save.error !== null && <ErrorNotice error={save.error} />}
      {saved && <Alert kind="ok">{t('mail.saved')}</Alert>}
      <fieldset className="stack">
        <legend>{t('mail.group.server')}</legend>
        <TextField label={t('mail.host')} value={form.host} onChange={(event) => set('host', event.target.value)} error={required(form.host)} required spellCheck={false} autoComplete="off" />
        <div className="cluster">
          <TextField label={t('mail.port')} value={form.port} onChange={(event) => set('port', event.target.value)} error={portProblem} inputMode="numeric" required autoComplete="off" />
          <Field label={t('mail.security')} hint={form.security === 'none' ? t('mail.security.rule') : undefined} error={securityProblem}>
            {(aria) => (
              <select className="select" {...aria} value={form.security} onChange={(event) => set('security', event.target.value as Security)}>
                <option value="tls">{t('mail.security.tls')}</option>
                <option value="starttls">{t('mail.security.starttls')}</option>
                <option value="none">{t('mail.security.none')}</option>
              </select>
            )}
          </Field>
        </div>
        <TextField label={t('mail.username')} value={form.username} onChange={(event) => set('username', event.target.value)} spellCheck={false} autoComplete="off" />
        {stored && mode !== 'change' ? (
          <div className="field" data-testid="mail-password-stored">
            <span id="mail-password-label">{t('mail.password')}</span>
            <p>
              <strong>{mode === 'remove' ? t('mail.password.willRemove') : t('mail.password.stored')}</strong>
            </p>
            {mode === 'keep' && <small className="hint">{t('mail.password.storedHint')}</small>}
            <div className="cluster">
              {mode === 'remove' ? (
                <button type="button" className="btn btn-sm" onClick={() => setMode('keep')}>
                  {t('mail.password.keep')}
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-sm" onClick={() => setMode('change')}>
                    {t('mail.password.change')}
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setMode('remove')}>
                    {t('mail.password.remove')}
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <>
            <PasswordField label={stored ? t('mail.password.new') : t('mail.password')} value={password} onChange={(event) => { setSaved(false); setPassword(event.target.value); }} autoComplete="new-password" name="mail-password" />
            {stored && (
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setMode('keep');
                    setPassword('');
                  }}
                >
                  {t('mail.password.keep')}
                </button>
              </div>
            )}
          </>
        )}
      </fieldset>
      <fieldset className="stack">
        <legend>{t('mail.group.sender')}</legend>
        <TextField label={t('mail.fromName')} value={form.fromName} onChange={(event) => set('fromName', event.target.value)} error={required(form.fromName)} required autoComplete="off" />
        <TextField label={t('mail.fromAddress')} type="email" value={form.fromAddress} onChange={(event) => set('fromAddress', event.target.value)} error={addressProblem(form.fromAddress, true)} required autoComplete="off" />
        <TextField label={t('mail.replyTo')} type="email" value={form.replyTo} onChange={(event) => set('replyTo', event.target.value)} error={addressProblem(form.replyTo, false)} autoComplete="off" />
        <label className="cluster">
          <input type="checkbox" checked={form.bccSelf} onChange={(event) => set('bccSelf', event.target.checked)} />
          <span>{t('mail.bccSelf')}</span>
        </label>
      </fieldset>
      <div>
        <button type="submit" className="btn btn-primary" disabled={save.isPending} data-testid="mail-save">
          {t('mail.save')}
        </button>
      </div>
    </form>
  );
}

function TestMail({ configured }: { configured: boolean }) {
  const { t } = useI18n();
  const session = useSession();
  const [to, setTo] = useState(session.user.email ?? '');
  const [invalid, setInvalid] = useState(false);
  const test = useMutation({ mutationFn: (address: string) => callCommand('mail_settings.test', { to: address }) });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const address = to.trim();
    setInvalid(!isAddress(address));
    if (isAddress(address)) test.mutate(address);
  };
  return (
    <section className="card stack" aria-labelledby="mail-test-title">
      <div className="stack-sm">
        <h2 id="mail-test-title" className="h3">
          {t('mail.test.title')}
        </h2>
        <p className="muted">{configured ? t('mail.test.lead') : t('mail.test.saveFirst')}</p>
      </div>
      <form className="stack" onSubmit={submit} noValidate>
        <TextField label={t('mail.test.to')} type="email" value={to} onChange={(event) => setTo(event.target.value)} error={invalid ? t('mail.invalidAddress') : undefined} autoComplete="off" disabled={!configured} />
        {test.error !== null && <ErrorNotice error={test.error} />}
        {test.data?.ok === true && <Alert kind="ok"><span data-testid="mail-test-ok">{t('mail.test.ok', { to: test.variables ?? '' })}</span></Alert>}
        {test.data?.ok === false && <Alert kind="error"><span data-testid="mail-test-error">{t('mail.test.failed', { error: test.data.error ?? '' })}</span></Alert>}
        <div>
          <button type="submit" className="btn" disabled={!configured || test.isPending} data-testid="mail-test-send">
            {t('mail.test.send')}
          </button>
        </div>
      </form>
    </section>
  );
}

/** "E-Mail-Versand": the mail server (SMTP) the documents leave through. Owners only; the password is never shown. */
export function MailSettingsPage() {
  const { t } = useI18n();
  const canWrite = useCan('mail_settings:write');
  const settings = useQuery(commandQuery('mail_settings.get', {}, 0));
  return (
    <>
      <PageHeader title={t('mail.title')} lead={t('mail.lead')} actions={<Link to="/settings" className="btn btn-sm">{t('mail.back')}</Link>} />
      {settings.isError && <ErrorNotice error={settings.error} />}
      {settings.data === undefined && !settings.isError && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {settings.data !== undefined && (
        <div className="stack-lg">
          <section className="card stack">
            <SettingsForm settings={settings.data} />
          </section>
          {canWrite && <TestMail configured={settings.data.configured} />}
        </div>
      )}
    </>
  );
}

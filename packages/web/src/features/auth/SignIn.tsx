import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authApi, type SessionView } from '../../api/auth';
import { ApiError } from '../../api/errors';
import { useI18n } from '../../i18n';
import { useCountdown } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { CodeField, PasswordField, TextField, UsernameHint } from '../../ui/Field';
import { AuthPage } from './AuthPage';
import { normalizeCode } from './code';
import styles from './Auth.module.css';

/** Seconds until a new attempt is allowed, when the last answer was a 429. */
function waitOf(error: unknown): number | undefined {
  return error instanceof ApiError && error.reason === 'too_many_attempts' ? (error.retryAfterSeconds ?? 30) : undefined;
}

/** The submit button of a form that can be told to wait: `Wait 28 s` instead of a button that silently does nothing. */
function SubmitButton({ label, pending, wait }: { label: string; pending: boolean; wait: number }) {
  const { t } = useI18n();
  return (
    <button type="submit" className="btn btn-primary" disabled={pending || wait > 0} aria-disabled={pending || wait > 0}>
      {wait > 0 ? t('signin.wait', { seconds: wait }) : label}
    </button>
  );
}

export function PasswordStep({
  onNext,
  notice,
  remember = false,
  onRememberChange,
}: {
  onNext: (next: { pendingToken: string; email: string }) => void;
  notice: string | undefined;
  remember?: boolean;
  onRememberChange?: (value: boolean) => void;
}) {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const mutation = useMutation({
    mutationFn: (credentials: { email: string; password: string }) => authApi.signIn(credentials),
    onSuccess: (answer, credentials) => onNext({ pendingToken: answer.pendingToken, email: credentials.email }),
  });
  const wait = useCountdown(waitOf(mutation.error), mutation.submittedAt);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const next = {
      ...(email.trim() === '' && { email: t('form.required') }),
      ...(password === '' && { password: t('form.required') }),
    };
    setErrors(next);
    if (Object.keys(next).length === 0) mutation.mutate({ email: email.trim(), password });
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {notice !== undefined && <Alert kind="info">{notice}</Alert>}
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      <TextField label={t('field.email')} type="email" name="email" autoComplete="username" autoCapitalize="none" spellCheck={false} value={email} onChange={(event) => setEmail(event.target.value)} error={errors.email} />
      <PasswordField label={t('field.password')} name="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} error={errors.password} />
      {onRememberChange !== undefined && (
        <div>
          <label className={styles['remember']}>
            <input type="checkbox" name="remember" checked={remember} onChange={(event) => onRememberChange(event.target.checked)} aria-describedby="signin-remember-hint" />
            <span>{t('signin.remember')}</span>
          </label>
          <p className="hint" id="signin-remember-hint">
            {t('signin.remember.hint')}
          </p>
        </div>
      )}
      <div>
        <SubmitButton label={t('signin.submit')} pending={mutation.isPending} wait={wait} />
      </div>
    </form>
  );
}

export function SecondFactorStep({
  pendingToken,
  email,
  onSignedIn,
  onExpired,
  hint,
  remember,
}: {
  pendingToken: string;
  email: string;
  onSignedIn: (session: SessionView) => void;
  onExpired: () => void;
  hint?: string;
  /** "Stay signed in", chosen on the password step. Left out where there is no such choice (first-run setup). */
  remember?: boolean;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [missing, setMissing] = useState(false);
  const input = useRef<HTMLDivElement>(null);
  const mutation = useMutation({
    mutationFn: (value: string) => authApi.secondFactor({ pendingToken, code: value, ...(remember !== undefined && { remember }) }),
    onSuccess: onSignedIn,
    onError: (error) => {
      if (error instanceof ApiError && error.reason === 'invalid_pending_token') onExpired();
      setCode('');
      input.current?.querySelector('input')?.focus();
    },
  });
  const wait = useCountdown(waitOf(mutation.error), mutation.submittedAt);

  useEffect(() => {
    input.current?.querySelector('input')?.focus();
  }, [recovery]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const value = normalizeCode(code);
    setMissing(value === '');
    if (value !== '') mutation.mutate(value);
  };

  const failure = mutation.error;
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <p className="muted">{t('signin.code.lead', { email })}</p>
      {hint !== undefined && <Alert kind="info">{hint}</Alert>}
      {failure !== null && failure !== undefined && <ErrorNotice error={failure} />}
      <UsernameHint email={email} />
      <div ref={input}>
        <CodeField
          label={recovery ? t('signin.recovery.label') : t('signin.code.label')}
          hint={recovery ? t('signin.recovery.hint') : t('signin.code.hint')}
          error={missing ? t('form.required') : undefined}
          recovery={recovery}
          name="code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </div>
      <div className="cluster">
        <SubmitButton label={t('signin.code.submit')} pending={mutation.isPending} wait={wait} />
        <button type="button" className="btn btn-quiet" onClick={() => { setRecovery((value) => !value); setCode(''); setMissing(false); }}>
          {recovery ? t('signin.recovery.off') : t('signin.recovery.on')}
        </button>
      </div>
    </form>
  );
}

/** Password, then the code (or a recovery code). `onSignedIn` is where the app stores the session and goes to the intended page. */
export function SignInPage({ onSignedIn, notice }: { onSignedIn: (session: SessionView) => void; notice?: string }) {
  const { t } = useI18n();
  const [pending, setPending] = useState<{ pendingToken: string; email: string } | undefined>();
  const [expired, setExpired] = useState(false);
  const [remember, setRemember] = useState(false);
  return (
    <AuthPage title={pending === undefined ? t('signin.title') : t('signin.code.title')} {...(pending === undefined && { lead: t('signin.lead') })}>
      {pending === undefined ? (
        <PasswordStep
          notice={expired ? t('signin.expired') : notice}
          remember={remember}
          onRememberChange={setRemember}
          onNext={(next) => {
            setExpired(false);
            setPending(next);
          }}
        />
      ) : (
        <SecondFactorStep
          pendingToken={pending.pendingToken}
          email={pending.email}
          remember={remember}
          onSignedIn={onSignedIn}
          onExpired={() => {
            setExpired(true);
            setPending(undefined);
          }}
        />
      )}
    </AuthPage>
  );
}

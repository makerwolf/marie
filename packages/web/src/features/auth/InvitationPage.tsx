import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { authApi, invitationApi, type InvitationView, type TotpEnrolment as Enrolment } from '../../api/auth';
import { ApiError } from '../../api/errors';
import { sessionQuery, useSessionUpdater } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PasswordField } from '../../ui/Field';
import { AuthPage } from './AuthPage';
import { RecoveryCodes } from './RecoveryCodes';
import { StrengthHint } from './Setup';
import { TotpEnrolment } from './TotpEnrolment';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from './code';

type NewPersonState =
  | { readonly step: 'password' }
  | { readonly step: 'authenticator'; readonly enrolment: Enrolment }
  | { readonly step: 'codes'; readonly codes: readonly string[] };

/** A person without a sign-in: password, authenticator, recovery codes; then the sign-in page. */
function NewPerson({ token, view }: { token: string; view: InvitationView }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [state, setState] = useState<NewPersonState>({ step: 'password' });
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const begin = useMutation({
    mutationFn: (value: string) => invitationApi.begin(token, value),
    onSuccess: (answer) => setState({ step: 'authenticator', enrolment: answer.totp }),
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const problem = passwordProblem(password, view.email);
    const next = password === '' ? t('form.required') : problem !== undefined ? t(`error.password.${problem}`, { min: PASSWORD_MIN, max: PASSWORD_MAX }) : undefined;
    setError(next);
    if (next === undefined) begin.mutate(password);
  };

  if (state.step === 'authenticator') {
    return (
      <>
        <h2 className="h3">{t('invitation.authenticator.title')}</h2>
        <TotpEnrolment
          enrolment={state.enrolment}
          submitLabel={t('invitation.authenticator.submit')}
          confirm={async (code) => {
            const { recoveryCodes } = await invitationApi.confirm(token, code);
            setState({ step: 'codes', codes: recoveryCodes });
          }}
        />
        <p>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setState({ step: 'password' })}>
            {t('invitation.back')}
          </button>
        </p>
      </>
    );
  }
  if (state.step === 'codes') {
    return (
      <>
        <h2 className="h3">{t('invitation.codes.title')}</h2>
        <RecoveryCodes codes={state.codes} account={view.email} continueLabel={t('invitation.codes.continue')} onDone={() => void navigate({ to: '/sign-in' })} />
      </>
    );
  }
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <p className="muted">{t('invitation.password.lead')}</p>
      {begin.error !== null && <ErrorNotice error={begin.error} />}
      <PasswordField
        label={t('setup.password.label')}
        name="password"
        autoComplete="new-password"
        hint={<StrengthHint password={password} email={view.email} />}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={error}
      />
      <div>
        <button type="submit" className="btn btn-primary" disabled={begin.isPending}>
          {t('invitation.password.submit')}
        </button>
      </div>
    </form>
  );
}

/** A person who has a sign-in: sign in first, then say yes; a session of another address is told so. */
function ExistingPerson({ token, view }: { token: string; view: InvitationView }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const updater = useSessionUpdater();
  const session = useQuery(sessionQuery);
  const accept = useMutation({ mutationFn: () => invitationApi.acceptExisting(token) });
  const signOut = useMutation({
    mutationFn: () => authApi.signOut(),
    onSuccess: () => updater.clear(),
  });
  const go = useMutation({
    mutationFn: (organizationId: string) => authApi.switchOrganization(organizationId),
    onSuccess: (next) => {
      updater.set(next);
      void navigate({ to: '/' });
    },
  });

  if (accept.data !== undefined) {
    const { organizationId, organizationName } = accept.data;
    return (
      <div className="stack">
        <Alert kind="ok">{t('invitation.existing.done', { organization: organizationName })}</Alert>
        {go.error !== null && <ErrorNotice error={go.error} />}
        <div>
          <button type="button" className="btn btn-primary" disabled={go.isPending} onClick={() => go.mutate(organizationId)}>
            {t('invitation.existing.go', { organization: organizationName })}
          </button>
        </div>
      </div>
    );
  }
  if (session.isPending) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const current = session.data;
  if (current === undefined) {
    return (
      <div className="stack">
        <p>{t('invitation.existing.signin')}</p>
        <div>
          <Link to="/sign-in" search={{ redirect: `/invitation/${token}` }} className="btn btn-primary">
            {t('invitation.existing.signin.button')}
          </Link>
        </div>
      </div>
    );
  }
  if (current.user.email.toLowerCase() !== view.email.toLowerCase()) {
    return (
      <div className="stack">
        <Alert kind="warn">{t('invitation.existing.other', { current: current.user.email, email: view.email })}</Alert>
        {signOut.error !== null && <ErrorNotice error={signOut.error} />}
        <div>
          <button type="button" className="btn" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
            {t('invitation.existing.signout')}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      <p>{t('invitation.existing.confirm', { email: current.user.email, organization: view.organizationName })}</p>
      {accept.error !== null && <ErrorNotice error={accept.error} />}
      <div>
        <button type="button" className="btn btn-primary" disabled={accept.isPending} onClick={() => accept.mutate()}>
          {t('invitation.existing.accept')}
        </button>
      </div>
    </div>
  );
}

/** The page of an invitation link: reachable without a session. Says who invites to what, and takes the person in. */
export function InvitationPage({ token }: { token: string }) {
  const { t, date } = useI18n();
  const view = useQuery({ queryKey: ['invitation', token], queryFn: () => invitationApi.view(token), retry: false, staleTime: 0, gcTime: 0 });

  if (view.isPending) {
    return (
      <AuthPage title={t('invitation.title')}>
        <p role="status" className="muted">
          {t('invitation.loading')}
        </p>
      </AuthPage>
    );
  }
  if (view.isError) {
    const dead = view.error instanceof ApiError && view.error.status === 404;
    return (
      <AuthPage title={t('invitation.title')}>
        {dead ? (
          <div className="stack" data-testid="invitation-dead">
            <p>{t('invitation.dead')}</p>
            <p>{t('invitation.dead.next')}</p>
          </div>
        ) : (
          <ErrorNotice error={view.error} />
        )}
      </AuthPage>
    );
  }
  const invitation = view.data;
  return (
    <AuthPage title={t('invitation.title.org', { organization: invitation.organizationName })}>
      <div className="stack-lg">
        <div className="stack-sm">
          <p>{t('invitation.who', { organization: invitation.organizationName, level: t(`members.level.${invitation.role}`) })}</p>
          <p className="muted">{t(`members.level.${invitation.role}.text`)}</p>
          <p className="muted">
            {t('invitation.email', { email: invitation.email })} {t('invitation.until', { date: date(invitation.expiresAt.slice(0, 10)) })}
          </p>
        </div>
        {invitation.hasLogin ? <ExistingPerson token={token} view={invitation} /> : <NewPerson token={token} view={invitation} />}
      </div>
    </AuthPage>
  );
}

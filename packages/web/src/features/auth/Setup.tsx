import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { authApi, setupApi, type SessionView, type SetupRestoreState, type SetupStage, type TotpEnrolment as Enrolment } from '../../api/auth';
import { useI18n } from '../../i18n';
import { ApiError } from '../../api/errors';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PasswordField, TextField } from '../../ui/Field';
import { AuthPage } from './AuthPage';
import styles from './Auth.module.css';
import { RecoveryCodes } from './RecoveryCodes';
import { SecondFactorStep } from './SignIn';
import { RestoreOffer, SetupRestore } from './SetupRestore';
import { TotpEnrolment } from './TotpEnrolment';
import { forgetSetupLinkToken, takeSetupLinkToken } from './setupLink';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem, passwordStrength } from './code';

export type SetupStep = 'account' | 'authenticator' | 'codes' | 'signin' | 'organization';
const STEPS: readonly SetupStep[] = ['account', 'authenticator', 'codes', 'signin', 'organization'];

export function SetupProgress({ current }: { current: SetupStep }) {
  const { t } = useI18n();
  const index = STEPS.indexOf(current);
  return (
    <ol className={styles['progress']} aria-label={t('setup.progress.label', { current: index + 1, total: STEPS.length })}>
      {STEPS.map((step, position) => (
        <li key={step} {...(step === current && { 'aria-current': 'step' as const })} data-done={position < index}>
          <span className="visually-hidden">{position < index ? t('setup.progress.done') : step === current ? t('setup.progress.current') : t('setup.progress.todo')}: </span>
          {t(`setup.step.${step}`)}
        </li>
      ))}
    </ol>
  );
}

export function StrengthHint({ password, email }: { password: string; email: string }) {
  const { t } = useI18n();
  const problem = passwordProblem(password, email);
  const level = passwordStrength(password);
  const word = password === '' ? t('password.rules', { min: PASSWORD_MIN, max: PASSWORD_MAX }) : problem !== undefined ? t(`error.password.${problem}`, { min: PASSWORD_MIN, max: PASSWORD_MAX }) : t(`password.strength.${level}`);
  return (
    <>
      <span>{word}</span>
      <span className={styles['meter']} aria-hidden="true">
        {[1, 2, 3, 4].map((segment) => (
          <span key={segment} data-on={problem === undefined && level >= segment} />
        ))}
      </span>
    </>
  );
}

interface Account {
  readonly setupToken: string;
  readonly email: string;
  readonly displayName: string;
  readonly password: string;
  readonly organizationName: string;
}

interface AccountStepProps {
  readonly stage: SetupStage;
  readonly initial: Account | undefined;
  /** The token of the setup link: the field is not shown while there is one. */
  readonly linkToken: string | undefined;
  readonly onTokenRefused: () => void;
  readonly onStarted: (account: Account, enrolment: Enrolment) => void;
  readonly restore: SetupRestoreState;
  readonly onRestore: () => void;
}

function AccountStep({ stage, initial, linkToken, onTokenRefused, onStarted, restore, onRestore }: AccountStepProps) {
  const { t } = useI18n();
  const [values, setValues] = useState<Account>(initial ?? { setupToken: linkToken ?? '', email: '', displayName: '', password: '', organizationName: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof Account, string>>>({});
  const mutation = useMutation({
    mutationFn: (account: Account) => setupApi.start({ ...account, country: 'AT' }),
    onSuccess: (answer, account) => onStarted(account, answer.totp),
    onError: (error) => {
      // A refused token from the link is forgotten: the field comes back, empty, with the error above it.
      if (linkToken !== undefined && error instanceof ApiError && error.reason === 'invalid_setup_token') {
        setValues((current) => ({ ...current, setupToken: '' }));
        onTokenRefused();
      }
    },
  });
  const set = (name: keyof Account) => (event: { target: { value: string } }) => setValues((current) => ({ ...current, [name]: event.target.value }));

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const required = t('form.required');
    const problem = passwordProblem(values.password, values.email);
    const next: Partial<Record<keyof Account, string>> = {
      ...(values.setupToken.trim() === '' && { setupToken: required }),
      ...(values.email.trim() === '' && { email: required }),
      ...(values.displayName.trim() === '' && { displayName: required }),
      ...(values.organizationName.trim() === '' && { organizationName: required }),
      ...(values.password === '' ? { password: required } : problem !== undefined && { password: t(`error.password.${problem}`, { min: PASSWORD_MIN, max: PASSWORD_MAX }) }),
    };
    setErrors(next);
    if (Object.keys(next).length === 0) mutation.mutate({ ...values, setupToken: values.setupToken.trim(), email: values.email.trim(), displayName: values.displayName.trim(), organizationName: values.organizationName.trim() });
  };

  return (
    <>
      <RestoreOffer restore={restore} onOpen={onRestore} />
      <form className="stack" onSubmit={submit} noValidate>
        {stage === 'enrolment_pending' && <Alert kind="info">{t('setup.account.pending')}</Alert>}
        {mutation.error !== null && <ErrorNotice error={mutation.error} />}
        {linkToken === undefined ? (
          <TextField label={t('setup.token.label')} hint={t('setup.token.hint')} name="setupToken" autoComplete="off" autoCapitalize="none" spellCheck={false} value={values.setupToken} onChange={set('setupToken')} error={errors.setupToken} />
        ) : (
          <p className="hint" data-testid="setup-token-from-link">{t('setup.token.fromLink')}</p>
        )}
        <TextField label={t('setup.name.label')} name="displayName" autoComplete="name" value={values.displayName} onChange={set('displayName')} error={errors.displayName} />
        <TextField label={t('field.email')} type="email" name="email" autoComplete="username" autoCapitalize="none" spellCheck={false} value={values.email} onChange={set('email')} error={errors.email} />
        <PasswordField label={t('setup.password.label')} name="password" autoComplete="new-password" hint={<StrengthHint password={values.password} email={values.email} />} value={values.password} onChange={set('password')} error={errors.password} />
        <TextField label={t('setup.organization.label')} hint={t('setup.organization.hint')} name="organizationName" autoComplete="organization" value={values.organizationName} onChange={set('organizationName')} error={errors.organizationName} />
        <TextField label={t('setup.country.label')} hint={t('setup.country.hint')} name="country" value={t('setup.country.value')} readOnly />
        <div>
          <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
            {t('setup.account.submit')}
          </button>
        </div>
      </form>
    </>
  );
}

type State =
  | { readonly step: 'account'; readonly account?: Account }
  | { readonly step: 'restore' }
  | { readonly step: 'authenticator'; readonly account: Account; readonly enrolment: Enrolment }
  | { readonly step: 'codes'; readonly account: Account; readonly codes: readonly string[] }
  | { readonly step: 'signin'; readonly account: Account; readonly pendingToken: string };

/** First-run setup: account, authenticator, recovery codes, the first sign-in. The organization's tax settings follow on /start. */
export function SetupPage({ stage, restore = 'none', resumeJobId, onRestoreLeft, onSignedIn }: { stage: SetupStage; restore?: SetupRestoreState; resumeJobId?: string | undefined; /** The progress of a restore was left: the setup status may have changed. */ onRestoreLeft?: () => void; onSignedIn: (session: SessionView) => void }) {
  const { t } = useI18n();
  const [state, setState] = useState<State>(resumeJobId !== undefined ? { step: 'restore' } : { step: 'account' });
  // Read once, before anything can drop the address fragment; the module keeps it for a reload.
  const [linkToken, setLinkToken] = useState<string | undefined>(() => takeSetupLinkToken());
  const refuseLinkToken = (): void => {
    forgetSetupLinkToken();
    setLinkToken(undefined);
  };
  const signIn = useMutation({
    mutationFn: (account: Account) => authApi.signIn({ email: account.email, password: account.password }),
    onSuccess: (answer, account) => setState({ step: 'signin', account, pendingToken: answer.pendingToken }),
  });

  if (state.step === 'restore') return <SetupRestore availability={restore} resumeJobId={resumeJobId} linkToken={linkToken} onTokenRefused={refuseLinkToken} onLeft={onRestoreLeft} onBack={() => setState({ step: 'account' })} />;

  const titles: Record<Exclude<State['step'], 'restore'>, string> = {
    account: t('setup.account.title'),
    authenticator: t('setup.authenticator.title'),
    codes: t('setup.codes.title'),
    signin: t('setup.signin.title'),
  };

  return (
    <AuthPage title={titles[state.step]} {...(state.step === 'account' && { lead: t('setup.account.lead') })}>
      <div className="stack-lg">
        <SetupProgress current={state.step} />
        {state.step === 'account' && (
          <AccountStep
            stage={stage}
            initial={state.account}
            restore={restore}
            onRestore={() => setState({ step: 'restore' })}
            linkToken={linkToken}
            onTokenRefused={refuseLinkToken}
            onStarted={(account, enrolment) => setState({ step: 'authenticator', account, enrolment })}
          />
        )}
        {state.step === 'authenticator' && (
          <>
            <TotpEnrolment
              enrolment={state.enrolment}
              submitLabel={t('setup.authenticator.submit')}
              confirm={async (code) => {
                const { recoveryCodes } = await setupApi.confirm({ setupToken: state.account.setupToken, code });
                forgetSetupLinkToken();
                setState({ step: 'codes', account: state.account, codes: recoveryCodes });
              }}
            />
            <p>
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setState({ step: 'account', account: state.account })}>
                {t('setup.back')}
              </button>
            </p>
          </>
        )}
        {state.step === 'codes' && (
          <>
            {signIn.error !== null && <ErrorNotice error={signIn.error} />}
            <RecoveryCodes
              codes={state.codes}
              account={state.account.email}
              continueLabel={t('setup.codes.continue')}
              busy={signIn.isPending}
              onDone={() => signIn.mutate(state.account)}
            />
          </>
        )}
        {state.step === 'signin' && (
          <SecondFactorStep
            pendingToken={state.pendingToken}
            email={state.account.email}
            hint={t('setup.signin.hint')}
            onSignedIn={onSignedIn}
            onExpired={() => signIn.mutate(state.account)}
          />
        )}
      </div>
    </AuthPage>
  );
}

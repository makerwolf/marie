import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { authApi, type TotpEnrolment as Enrolment } from '../../api/auth';
import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PasswordField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem, passwordStrength } from '../auth/code';
import { RecoveryCodes } from '../auth/RecoveryCodes';
import { TotpEnrolment } from '../auth/TotpEnrolment';
import { useReauthFields } from './reauth';
import { Section } from './SettingsSection';

/** The two buttons under a form that opens in place: the action and "Abbrechen". */
function FormButtons({ submit, busy, primary = false, onCancel }: { submit: string; busy: boolean; primary?: boolean; onCancel: () => void }) {
  const { t } = useI18n();
  return (
    <div className="cluster">
      <button type="submit" className={primary ? 'btn btn-primary' : 'btn'} disabled={busy}>
        {submit}
      </button>
      <button type="button" className="btn btn-quiet" onClick={onCancel}>
        {t('settings.security.cancel')}
      </button>
    </div>
  );
}

function PasswordSection() {
  const { t } = useI18n();
  const reauth = useReauthFields();
  const [open, setOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const session = useSession();
  const mutation = useMutation({
    mutationFn: () => authApi.changePassword({ currentPassword: reauth.currentPassword, newPassword, code: reauth.code }),
    onSuccess: () => {
      reauth.reset();
      setNewPassword('');
      setOpen(false);
    },
  });
  const level = passwordStrength(newPassword);
  const rule = passwordProblem(newPassword, session.user.email);

  const close = (): void => {
    reauth.reset();
    setNewPassword('');
    setProblem(undefined);
    mutation.reset();
    setOpen(false);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const valid = reauth.validate();
    const issue = newPassword === '' ? t('form.required') : rule === undefined ? undefined : t(`error.password.${rule}`, { min: PASSWORD_MIN, max: PASSWORD_MAX });
    setProblem(issue);
    if (valid && issue === undefined) mutation.mutate();
  };

  return (
    <Section id="settings-password" title={t('settings.password.title')} lead={t('settings.password.lead')}>
      {!open && mutation.isSuccess && <Alert kind="ok">{t('settings.password.done', { count: mutation.data.endedSessions })}</Alert>}
      {!open ? (
        <div>
          <button
            type="button"
            className="btn"
            onClick={() => {
              mutation.reset();
              setOpen(true);
            }}
          >
            {t('settings.password.submit')}
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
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
          <FormButtons submit={t('settings.password.submit')} busy={mutation.isPending} primary onCancel={close} />
        </form>
      )}
    </Section>
  );
}

function AuthenticatorSection() {
  const { t } = useI18n();
  const session = useSession();
  const reauth = useReauthFields();
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<{ step: 'idle' } | { step: 'enrol'; enrolment: Enrolment } | { step: 'codes'; codes: readonly string[] }>({ step: 'idle' });
  const begin = useMutation({
    mutationFn: () => authApi.beginTotp({ currentPassword: reauth.currentPassword, code: reauth.code }),
    onSuccess: (enrolment) => {
      reauth.reset();
      setOpen(false);
      setStage({ step: 'enrol', enrolment });
    },
  });
  const close = (): void => {
    reauth.reset();
    begin.reset();
    setOpen(false);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (reauth.validate()) begin.mutate();
  };
  let body: ReactNode;
  if (stage.step === 'idle') {
    body = !open ? (
      <div>
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          {t('settings.totp.open')}
        </button>
      </div>
    ) : (
      <form className="stack" onSubmit={submit} noValidate>
        {begin.error !== null && <ErrorNotice error={begin.error} />}
        {reauth.fields}
        <FormButtons submit={t('settings.totp.begin')} busy={begin.isPending} onCancel={close} />
      </form>
    );
  } else if (stage.step === 'enrol') {
    body = (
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
        <div>
          <button type="button" className="btn btn-quiet" onClick={() => setStage({ step: 'idle' })}>
            {t('settings.security.cancel')}
          </button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <Alert kind="ok">{t('settings.totp.done')}</Alert>
        <RecoveryCodes codes={stage.codes} account={session.user.email} continueLabel={t('settings.codes.close')} onDone={() => setStage({ step: 'idle' })} />
      </>
    );
  }
  return (
    <Section id="settings-totp" title={t('settings.totp.title')} lead={t('settings.totp.lead')}>
      {body}
    </Section>
  );
}

function RecoveryCodesSection() {
  const { t } = useI18n();
  const session = useSession();
  const reauth = useReauthFields();
  const [open, setOpen] = useState(false);
  const [codes, setCodes] = useState<readonly string[] | undefined>();
  const mutation = useMutation({
    mutationFn: () => authApi.newRecoveryCodes({ currentPassword: reauth.currentPassword, code: reauth.code }),
    onSuccess: (answer) => {
      reauth.reset();
      setOpen(false);
      setCodes(answer.recoveryCodes);
    },
  });
  const close = (): void => {
    reauth.reset();
    mutation.reset();
    setOpen(false);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (reauth.validate()) mutation.mutate();
  };
  return (
    <Section id="settings-codes" title={t('settings.codes.title')} lead={t('settings.codes.lead')}>
      {codes !== undefined ? (
        <RecoveryCodes codes={codes} account={session.user.email} continueLabel={t('settings.codes.close')} onDone={() => setCodes(undefined)} />
      ) : !open ? (
        <div>
          <button type="button" className="btn" onClick={() => setOpen(true)}>
            {t('settings.codes.submit')}
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
          {mutation.error !== null && <ErrorNotice error={mutation.error} />}
          {reauth.fields}
          <FormButtons submit={t('settings.codes.submit')} busy={mutation.isPending} onCancel={close} />
        </form>
      )}
    </Section>
  );
}

/** "Anmeldung und Sicherheit": password, authenticator and recovery codes; each form opens only on its button. */
export function SecurityPage() {
  const { t } = useI18n();
  return (
    <>
      <SettingsBreadcrumb current={t('settings.security.page')} />
      <PageHeader title={t('settings.security.page')} lead={t('settings.security.pageLead')} />
      <div className="stack-lg">
        <PasswordSection />
        <AuthenticatorSection />
        <RecoveryCodesSection />
      </div>
    </>
  );
}

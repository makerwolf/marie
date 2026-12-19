import { useState } from 'react';
import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { CodeField, PasswordField, UsernameHint } from '../../ui/Field';
import { normalizeCode } from '../auth/code';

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

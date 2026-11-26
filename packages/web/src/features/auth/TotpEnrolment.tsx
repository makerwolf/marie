import { useMutation } from '@tanstack/react-query';
import { Suspense, lazy, useState, type FormEvent } from 'react';
import type { TotpEnrolment as Enrolment } from '../../api/auth';
import { useI18n } from '../../i18n';
import { useCopy } from '../../lib/hooks';
import { ErrorNotice } from '../../ui/Alert';
import { CodeField } from '../../ui/Field';
import { Icon } from '../../ui/Icon';
import styles from './Auth.module.css';
import { normalizeCode } from './code';

// The QR code library is its own file: it is fetched only when a code is to be drawn.
const QrCode = lazy(() => import('./QrCode').then((module) => ({ default: module.QrCode })));

/** The key in groups of four, as authenticator apps show it: `JBSW Y3DP EHPK 3PXP`. */
export function groupKey(secret: string): string {
  return secret.replace(/\s+/gu, '').replace(/(.{4})/gu, '$1 ').trim();
}

/**
 * Scan or type the key, then prove it with a code. Used by first-run setup and by re-enrolment in the settings: the
 * caller decides what confirming does (`confirm`), this component shows the key and handles the code and its errors.
 */
export function TotpEnrolment({ enrolment, confirm, submitLabel }: { enrolment: Enrolment; confirm: (code: string) => Promise<void>; submitLabel: string }) {
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [missing, setMissing] = useState(false);
  const { copy, copied, failed } = useCopy();
  const mutation = useMutation({ mutationFn: (value: string) => confirm(value) });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const value = normalizeCode(code);
    setMissing(value === '');
    if (value !== '') mutation.mutate(value);
  };

  return (
    <div className="stack">
      <ol className={styles['steps']}>
        <li>{t('totp.step.install')}</li>
        <li>{t('totp.step.scan')}</li>
        <li>{t('totp.step.confirm')}</li>
      </ol>
      <div className={styles['enrol']}>
        <Suspense fallback={<div className={styles['qrPlaceholder']} role="status" aria-label={t('common.loading')} />}>
          <QrCode text={enrolment.otpauthUri} label={t('totp.qr.label')} />
        </Suspense>
        <div className="stack-sm">
          <p className="label" id="totp-key-label">
            <strong>{t('totp.key.label')}</strong>
          </p>
          <code className={styles['key']} aria-labelledby="totp-key-label" data-testid="totp-secret">
            {groupKey(enrolment.secret)}
          </code>
          <div>
            <button type="button" className="btn btn-sm" onClick={() => void copy(enrolment.secret)}>
              <Icon name={copied ? 'check' : 'copy'} />
              <span>{copied ? t('action.copied') : t('totp.key.copy')}</span>
            </button>
          </div>
          {failed && <small className="field-error">{t('action.copyFailed')}</small>}
          <small>{t('totp.key.hint')}</small>
        </div>
      </div>
      <form className="stack" onSubmit={submit} noValidate>
        {mutation.error !== null && <ErrorNotice error={mutation.error} />}
        <CodeField
          label={t('totp.code.label')}
          hint={t('totp.code.hint')}
          error={missing ? t('form.required') : undefined}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          name="code"
        />
        <div>
          <button type="submit" className="btn btn-primary" disabled={mutation.isPending}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

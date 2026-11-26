import { useState } from 'react';
import { useI18n } from '../../i18n';
import { downloadText, useCopy } from '../../lib/hooks';
import { Alert } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import styles from './Auth.module.css';

/**
 * Recovery codes are shown once. They can be copied or saved as a text file, and the person has to say that he has kept
 * them before the flow goes on: the server never shows them again.
 */
export function RecoveryCodes({
  codes,
  account,
  continueLabel,
  onDone,
  busy = false,
}: {
  codes: readonly string[];
  account: string;
  continueLabel: string;
  onDone: () => void;
  busy?: boolean;
}) {
  const { t, date } = useI18n();
  const [saved, setSaved] = useState(false);
  const { copy, copied, failed } = useCopy();
  const text = codes.join('\n');
  const file = `${t('recovery.file.header', { account, date: date(new Date().toISOString().slice(0, 10)) })}\n\n${text}\n`;
  return (
    <div className="stack">
      <Alert kind="warn" title={t('recovery.once.title')}>
        <span>{t('recovery.once.body', { count: codes.length })}</span>
      </Alert>
      <ul className={styles['codes']} aria-label={t('recovery.list.label')} data-testid="recovery-codes">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="cluster">
        <button type="button" className="btn" onClick={() => void copy(text)}>
          <Icon name={copied ? 'check' : 'copy'} />
          <span>{copied ? t('action.copied') : t('recovery.copy')}</span>
        </button>
        <button type="button" className="btn" onClick={() => downloadText('marie-recovery-codes.txt', file)}>
          <Icon name="download" />
          <span>{t('recovery.download')}</span>
        </button>
      </div>
      {failed && <small className="field-error">{t('action.copyFailed')}</small>}
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
        <span>{t('recovery.saved')}</span>
      </label>
      <div>
        <button type="button" className="btn btn-primary" disabled={!saved || busy} onClick={onDone}>
          {continueLabel}
        </button>
      </div>
    </div>
  );
}

import { Link } from '@tanstack/react-router';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import styles from './SetupNotice.module.css';

/** The link that leads to what is missing without a tax profile: the start step of the import after "sevdesk", the first question otherwise. */
export function TaxProfileLink({ origin }: { origin: 'sevdesk' | 'new' | null }) {
  const { t } = useI18n();
  return origin === 'sevdesk' ? (
    <Link to="/settings/import" search={{ step: 'start' }}>
      {t('setup.notice.link.import')}
    </Link>
  ) : (
    <Link to="/start">{t('setup.notice.link.start')}</Link>
  );
}

/** On every page of the shell while no tax profile exists (ADR-0033, section 1): the set-up is not finished. */
export function SetupNotice() {
  const { t } = useI18n();
  const profiles = useCommandQuery('tax_profile.list', {}, { staleTime: 5 * 60_000 });
  const missing = profiles.data !== undefined && profiles.data.periods.length === 0;
  const setup = useCommandQuery('setup.get', {}, { enabled: missing, staleTime: 0 });
  if (!missing) return null;
  return (
    <div className={styles['notice']}>
      <Alert kind="warn" title={t('setup.notice.title')} live={false}>
        <span>{t('setup.notice.body')}</span>
        {setup.data !== undefined && <TaxProfileLink origin={setup.data.origin} />}
      </Alert>
    </div>
  );
}

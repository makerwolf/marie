import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { Section } from './SettingsSection';
import styles from './Settings.module.css';

/** "Profil": who is signed in, in which organization and with which role. */
export function AccountPage() {
  const { t } = useI18n();
  const session = useSession();
  const { organization } = session;
  return (
    <>
      <SettingsBreadcrumb current={t('settings.account.page')} />
      <PageHeader title={t('settings.account.page')} lead={t('settings.account.pageLead')} />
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
    </>
  );
}

import { useI18n } from '../../i18n';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { AppearanceBody } from './Appearance';
import { Section } from './SettingsSection';

/** "Erscheinungsbild": language, light or dark and the colour theme. */
export function AppearancePage() {
  const { t } = useI18n();
  return (
    <>
      <SettingsBreadcrumb current={t('settings.prefs.title')} />
      <PageHeader title={t('settings.prefs.title')} lead={t('settings.prefs.lead')} />
      <Section id="settings-prefs" title={t('settings.prefs.section')}>
        <AppearanceBody />
      </Section>
    </>
  );
}

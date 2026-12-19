import { Link } from '@tanstack/react-router';
import { useI18n } from '../i18n';
import styles from './SettingsBreadcrumb.module.css';

/** The way back on every page below the settings: "Einstellungen / This page", above the page's heading. */
export function SettingsBreadcrumb({ current }: { current: string }) {
  const { t } = useI18n();
  return (
    <nav className={styles['crumb']} aria-label={t('hub.crumb.label')}>
      <ol>
        <li>
          <Link to="/settings">{t('nav.settings')}</Link>
        </li>
        <li aria-current="page">{current}</li>
      </ol>
    </nav>
  );
}

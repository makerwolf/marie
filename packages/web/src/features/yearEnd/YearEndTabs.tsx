import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import styles from './YearEnd.module.css';

/** The two parts of the year-end: the report E 1a and closing the year. Both keep the chosen year when a person switches. */
export function YearEndTabs({ year, current = 'report' }: { year: number; current?: 'report' | 'close' }) {
  const { t } = useI18n();
  return (
    <nav aria-label={t('yearEnd.tabs.label')} className={styles['tabs']}>
      <Link to="/year-end" search={{ year }} {...(current === 'report' && { 'aria-current': 'page' as const })}>
        {t('yearEnd.tabs.report')}
      </Link>
      <Link to="/year-end/close" search={{ year }} {...(current === 'close' && { 'aria-current': 'page' as const })}>
        {t('yearEnd.tabs.close')}
      </Link>
    </nav>
  );
}

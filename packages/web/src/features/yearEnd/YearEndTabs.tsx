import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import styles from './YearEnd.module.css';

/**
 * The parts of the year-end. Only the report exists in slice 1; closing a year (slice 2) adds an entry here and a sub-route
 * `/year-end/close`, with no dead link before that.
 */
export function YearEndTabs({ year }: { year: number }) {
  const { t } = useI18n();
  return (
    <nav aria-label={t('yearEnd.tabs.label')} className={styles['tabs']}>
      <Link to="/year-end" search={{ year }} aria-current="page">
        {t('yearEnd.tabs.report')}
      </Link>
    </nav>
  );
}

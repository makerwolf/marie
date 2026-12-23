import { useI18n } from '../i18n';
import type { SortDirection } from '../lib/listSort';
import { Icon } from './Icon';
import styles from './SortButton.module.css';

/** The button of one sortable column; the active one shows an arrow and names its direction to a screen reader. */
export function SortButton({ sortKey, label, active, dir, onClick }: { sortKey: string; label: string; active: boolean; dir: SortDirection; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className={styles['sortButton']} aria-pressed={active} data-sort={sortKey} onClick={onClick}>
      <span>{label}</span>
      {active && <Icon name={dir === 'asc' ? 'chevronUp' : 'chevronDown'} size={14} />}
      {active && <span className="visually-hidden">: {t(`sort.${dir}`)}</span>}
    </button>
  );
}

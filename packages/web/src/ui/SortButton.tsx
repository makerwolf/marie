import { useI18n } from '../i18n';
import type { SortDirection } from '../lib/listSort';
import { Icon } from './Icon';
import styles from './SortButton.module.css';

/**
 * The button of one sortable column; the active one shows an arrow. Outside a table it also says so itself (pressed, and the direction for a screen
 * reader); in a table header (`header`, see SortHeader) the header says the direction with `aria-sort`, and the arrow's place is kept free so that no
 * column moves when it appears.
 */
export function SortButton({ sortKey, label, active, dir, onClick, header = false }: { sortKey: string; label: string; active: boolean; dir: SortDirection; onClick: () => void; header?: boolean }) {
  const { t } = useI18n();
  return (
    <button type="button" className={styles['sortButton']} aria-pressed={header ? undefined : active} data-active={active} data-sort={sortKey} onClick={onClick}>
      <span>{label}</span>
      {header ? (
        <span className={styles['arrowSlot']} aria-hidden="true">
          {active && <Icon name={dir === 'asc' ? 'chevronUp' : 'chevronDown'} size={14} />}
        </span>
      ) : (
        active && <Icon name={dir === 'asc' ? 'chevronUp' : 'chevronDown'} size={14} />
      )}
      {!header && active && <span className="visually-hidden">: {t(`sort.${dir}`)}</span>}
    </button>
  );
}

import type { SortDirection } from '../lib/listSort';
import { SortButton } from './SortButton';

/** The header cell of a sortable table column. `numeric`: a column of numbers, its label stays over them and the arrow stands before it. */
export function SortHeader({ sortKey, label, active, dir, onClick, numeric = false }: { sortKey: string; label: string; active: boolean; dir: SortDirection; onClick: () => void; numeric?: boolean }) {
  return (
    <th scope="col" className={numeric ? 'num' : undefined} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <SortButton header sortKey={sortKey} label={label} active={active} dir={dir} onClick={onClick} />
    </th>
  );
}

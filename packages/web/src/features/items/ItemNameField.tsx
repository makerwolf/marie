import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n';
import styles from '../../ui/Combobox.module.css';
import { useUnitText } from '../invoices/UnitField';
import { matchItems, type Item } from './model';

/**
 * The name of a line (one line, ADR-0054), which also finds items: typing narrows the active items of the catalogue by number, name and
 * text of the description; arrow keys move, Enter chooses the highlighted one, Escape closes. Free text stays possible: with no match the
 * list is not shown and Enter does nothing (the name is one line). Enter chooses only an option that is shown; while the items are
 * still loading the list says so and Enter keeps the text. Tab leaves without choosing. Alt+arrows are left to the row.
 */
export function ItemNameField({
  id,
  value,
  onChange,
  onChoose,
  disabled,
  invalid,
  describedBy,
  items,
  loading,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onChoose: (item: Item) => void;
  disabled: boolean;
  invalid: boolean;
  describedBy: string | undefined;
  /** The active items of the catalogue (empty for a person who may not read them). */
  items: readonly Item[];
  /** The items are still being fetched. */
  loading: boolean;
}) {
  const { t } = useI18n();
  const unitText = useUnitText();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const results = useMemo(() => matchItems(items, value), [items, value]);
  // A list with nothing to say stays closed: a person with no catalogue sees no change.
  const shown = open && !disabled && (loading || results.length > 0);
  const current = results.length === 0 ? -1 : Math.min(active, results.length - 1);
  const activeId = shown && current >= 0 ? `${listId}-option-${current}` : undefined;

  const choose = (item: Item | undefined): void => {
    if (item !== undefined) onChoose(item);
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowDown' && !event.shiftKey) {
      if (!open) {
        if (results.length === 0 && !loading) return;
        event.preventDefault();
        setOpen(true);
        return;
      }
      if (shown) {
        event.preventDefault();
        setActive(Math.min(current + 1, Math.max(results.length - 1, 0)));
      }
    } else if (event.key === 'ArrowUp' && shown) {
      event.preventDefault();
      setActive(Math.max(current - 1, 0));
    } else if (event.key === 'Enter') {
      // one line: Enter never adds a line break, and chooses the highlighted option while the list is shown
      event.preventDefault();
      if (shown && current >= 0) choose(results[current]);
    } else if (event.key === 'Escape' && shown) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className={styles['wrap']}>
      <input
        id={id}
        className="input"
        type="text"
        autoComplete="off"
        maxLength={300}
        value={value}
        disabled={disabled}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-autocomplete="list"
        aria-controls={shown ? listId : undefined}
        {...(activeId !== undefined && { 'aria-activedescendant': activeId })}
        onChange={(event) => {
          onChange(event.target.value);
          setActive(0);
          setOpen(event.target.value.trim() !== '');
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
      />
      {shown && (
        <ul id={listId} role="listbox" aria-label={t('item.picker.label')} className={styles['list']} onMouseDown={(event) => event.preventDefault()}>
          {results.map((item, index) => (
            <li
              key={item.id}
              id={`${listId}-option-${index}`}
              role="option"
              aria-selected={index === current}
              data-active={index === current}
              className={styles['option']}
              onMouseMove={() => setActive(index)}
              onClick={() => choose(item)}
            >
              <span>{item.name}</span>
              <span className={styles['hint']}>{[item.number, unitText(item)].filter((part): part is string => part !== null && part !== '').join(' · ')}</span>
            </li>
          ))}
          {results.length === 0 && (
            <li role="presentation" className={styles['empty']}>
              {t('combobox.loading')}
            </li>
          )}
        </ul>
      )}
      <div className="visually-hidden" role="status">
        {shown ? (results.length === 0 ? t('combobox.loading') : t('item.picker.count', { count: results.length })) : ''}
      </div>
    </div>
  );
}

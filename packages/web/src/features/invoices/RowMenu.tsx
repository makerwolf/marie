import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useDismiss } from '../../lib/hooks';
import { useFocusAfterRender } from '../../lib/useFocusAfterRender';
import { Icon } from '../../ui/Icon';
import styles from './Invoices.module.css';

export interface RowMenuItem {
  readonly key: string;
  readonly label: string;
  readonly onSelect: () => void;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

/**
 * The "…" button of a row with the less frequent actions. A menu button in the ARIA sense: Enter, Space or the down arrow open
 * it and put the focus on the first item, the arrow keys move, Home and End jump, Enter or Space choose, Escape closes it and
 * gives the focus back to the button, Tab closes it. `marker` shows a small dot on the button when something behind it
 * differs from the default.
 */
export function RowMenu({ label, items, marker, markerLabel }: { label: string; items: readonly RowMenuItem[]; marker?: boolean; markerLabel?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const focusAfterRender = useFocusAfterRender();

  useDismiss(root, open, () => {
    setOpen(false);
    trigger.current?.focus();
  });

  const enabled = (): HTMLButtonElement[] => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? []);
  const openAndFocus = (last = false): void => {
    setOpen(true);
    focusAfterRender(() => {
      const list = enabled();
      (last ? list.at(-1) : list[0])?.focus();
    });
  };
  const onTriggerKey = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openAndFocus(event.key === 'ArrowUp');
    }
  };
  const onMenuKey = (event: KeyboardEvent): void => {
    const list = enabled();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'ArrowDown') next = list[(at + 1) % list.length];
    else if (event.key === 'ArrowUp') next = list[(at - 1 + list.length) % list.length];
    else if (event.key === 'Home') next = list[0];
    else if (event.key === 'End') next = list.at(-1);
    else if (event.key === 'Tab') {
      setOpen(false);
      return;
    } else return;
    event.preventDefault();
    next?.focus();
  };

  return (
    <div ref={root} className={styles['rowMenu']}>
      <button
        ref={trigger}
        type="button"
        className={`btn btn-sm btn-quiet ${styles['menuButton']}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        onClick={() => (open ? setOpen(false) : openAndFocus())}
        onKeyDown={onTriggerKey}
      >
        <Icon name="more" size={16} />
        {marker === true && (
          <span className={styles['menuMarker']} title={markerLabel}>
            <span className="visually-hidden">{markerLabel}</span>
          </span>
        )}
      </button>
      {open && (
        <div ref={menu} id={menuId} role="menu" aria-label={label} className={styles['menuPanel']} onKeyDown={onMenuKey}>
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className={`${styles['menuItem']} ${item.danger === true ? styles['menuDanger'] : ''}`}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                // The focus goes back to the button first: an action that puts it somewhere else (the copy of a line) has the last word.
                trigger.current?.focus();
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

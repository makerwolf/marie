import { useId, useRef, useState, type ReactNode } from 'react';
import { useDismiss } from '../lib/hooks';
import styles from './Popover.module.css';

/**
 * A button that opens a small panel of links and buttons (user menu, organization switch). It is a disclosure, not an
 * ARIA menu: the panel follows the button in the tab order, Escape closes it and returns focus to the button, and so
 * does a click or Tab outside. The panel's content closes it by calling `close`.
 */
export function Popover({
  button,
  label,
  align = 'end',
  children,
  className,
}: {
  button: ReactNode;
  /** Accessible name of the button when `button` is an icon or a name that does not say what it opens. */
  label: string;
  align?: 'start' | 'end';
  children: (close: () => void) => ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const close = (): void => setOpen(false);

  useDismiss(root, open, () => {
    setOpen(false);
    trigger.current?.focus();
  });

  return (
    <div
      ref={root}
      className={`${styles['root']} ${className ?? ''}`}
      onBlur={(event) => {
        if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button ref={trigger} type="button" className={`btn btn-quiet ${styles['trigger']}`} aria-expanded={open} aria-controls={open ? panelId : undefined} aria-label={label} onClick={() => setOpen((value) => !value)}>
        {button}
      </button>
      {open && (
        <div id={panelId} className={`${styles['panel']} ${align === 'end' ? styles['end'] : styles['start']}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

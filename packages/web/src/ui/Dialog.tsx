import { useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './Dialog.module.css';

/**
 * A modal dialog on the native `<dialog>`: the browser traps focus, makes the rest of the page inert, closes on Escape
 * and gives focus back to what opened it. This wrapper only keeps React's `open` and the element in step and closes on
 * a click on the backdrop.
 */
export function Dialog({
  open,
  onClose,
  labelledBy,
  children,
  footer,
  wide = false,
  backdropCloses = true,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  children: ReactNode;
  /** Actions that stay visible while the content scrolls (small windows): they do not scroll away with the body. */
  footer?: ReactNode;
  /** `true`: a wide dialog; `'entry'`: wider, for the lines of a booking; `'table'`: wider still, for a table of several columns. */
  wide?: boolean | 'entry' | 'table';
  /** `false`: a click or tap beside the dialog does nothing, for a dialog that holds something that would be lost (photos just taken). Escape still closes. */
  backdropCloses?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // A body that scrolls must be reachable by keyboard (WCAG 2.1.1): it takes a tab stop only when it overflows.
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    if (!open) {
      setScrolls(false);
      return;
    }
    const element = body.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => setScrolls(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      setScrolls(false);
    };
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`${styles['dialog']} ${wide === 'table' ? styles['table'] : wide === 'entry' ? styles['entry'] : wide ? styles['wide'] : ''}`}
      aria-labelledby={labelledBy}
      // The `close` event arrives a task after `close()`: a dialog opened again in between is open, and the late event is not its own.
      onClose={() => {
        if (ref.current?.open !== true) onClose();
      }}
      onClick={(event) => {
        if (backdropCloses && event.target === ref.current) onClose();
      }}
    >
      {open && (
        <>
          <div ref={body} className={styles['body']} {...(scrolls && { tabIndex: 0 })}>
            {children}
          </div>
          {footer !== undefined && <div className={styles['footer']}>{footer}</div>}
        </>
      )}
    </dialog>
  );
}

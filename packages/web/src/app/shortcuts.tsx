import { useEffect, useId, useRef } from 'react';
import { useI18n } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { type NavItem } from './nav';

/** Keys that are not a shortcut when the focus is in something one types into. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

const CHORD_TIMEOUT_MS = 1500;

export interface ShortcutHandlers {
  readonly openPalette: () => void;
  readonly openHelp: () => void;
  readonly go: (item: NavItem) => void;
  readonly items: readonly NavItem[];
}

/**
 * Global keys: Ctrl/Cmd+K (palette, also while typing), `?` (this help), `g` then a letter (go to an area). Nothing here
 * runs while a modal dialog is open (it has its own keys) or while the person types into a field.
 */
export function useGlobalShortcuts({ openPalette, openHelp, go, items }: ShortcutHandlers): void {
  const chord = useRef<{ timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  useEffect(() => {
    const clear = (): void => {
      if (chord.current !== undefined) clearTimeout(chord.current.timer);
      chord.current = undefined;
    };
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        clear();
        openPalette();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target) || document.querySelector('dialog[open]') !== null) return;
      if (chord.current !== undefined) {
        const target = items.find((item) => item.chord === event.key.toLowerCase());
        clear();
        if (target !== undefined) {
          event.preventDefault();
          go(target);
        }
        return;
      }
      if (event.key === '?') {
        event.preventDefault();
        openHelp();
      } else if (event.key === 'g') {
        chord.current = { timer: setTimeout(clear, CHORD_TIMEOUT_MS) };
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      clear();
    };
  }, [openPalette, openHelp, go, items]);
}

export function isMac(): boolean {
  return /Mac|iPhone|iPad/u.test(globalThis.navigator?.platform ?? '');
}

export function ShortcutsHelp({ open, onClose, items }: { open: boolean; onClose: () => void; items: readonly NavItem[] }) {
  const { t } = useI18n();
  const titleId = useId();
  const modifier = isMac() ? '⌘' : 'Ctrl';
  const rows: { keys: string[]; label: string }[] = [
    { keys: [modifier, 'K'], label: t('shortcuts.palette') },
    { keys: ['?'], label: t('shortcuts.help') },
    ...items.map((item) => ({ keys: ['g', item.chord.toUpperCase()], label: t('shortcuts.go', { area: t(item.label) }) })),
    { keys: ['Esc'], label: t('shortcuts.close') },
    { keys: ['Tab'], label: t('shortcuts.tab') },
  ];
  const reviewRows: { keys: string[]; label: string }[] = [
    { keys: [modifier, 'S'], label: t('shortcuts.review.save') },
    { keys: [modifier, 'Enter'], label: t('shortcuts.review.step') },
    { keys: ['n'], label: t('shortcuts.review.next') },
    { keys: ['h'], label: t('shortcuts.review.fitHeight') },
    { keys: ['w'], label: t('shortcuts.review.fitWidth') },
    { keys: ['+', '-'], label: t('shortcuts.review.zoom') },
    { keys: ['r'], label: t('shortcuts.review.rotate') },
    { keys: ['PageUp', 'PageDown'], label: t('shortcuts.review.pages') },
  ];
  const invoiceRows: { keys: string[]; label: string }[] = [
    { keys: [modifier, 'S'], label: t('shortcuts.invoice.save') },
    { keys: ['p'], label: t('shortcuts.invoice.preview') },
    { keys: ['Alt', '↑ ↓'], label: t('shortcuts.invoice.move') },
    { keys: ['15.3.2026'], label: t('shortcuts.date.formats') },
  ];
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId}>
      <div className="stack">
        <h2 id={titleId}>{t('shortcuts.title')}</h2>
        <table>
          <thead className="visually-hidden">
            <tr>
              <th scope="col">{t('shortcuts.keys')}</th>
              <th scope="col">{t('shortcuts.action')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <td>
                  {row.keys.map((key, index) => (
                    <span key={key}>
                      {index > 0 && <span className="muted"> {row.keys[0] === 'g' ? t('shortcuts.then') : '+'} </span>}
                      <kbd>{key}</kbd>
                    </span>
                  ))}
                </td>
                <td>{row.label}</td>
              </tr>
            ))}
            <tr>
              <th scope="colgroup" colSpan={2}>
                {t('shortcuts.review.title')}
              </th>
            </tr>
            {reviewRows.map((row) => (
              <tr key={row.label}>
                <td>
                  {row.keys.map((key, index) => (
                    <span key={key}>
                      {index > 0 && <span className="muted"> {row.keys.length === 2 && row.keys[0] === modifier ? '+' : '/'} </span>}
                      <kbd>{key}</kbd>
                    </span>
                  ))}
                </td>
                <td>{row.label}</td>
              </tr>
            ))}
            <tr>
              <th scope="colgroup" colSpan={2}>
                {t('shortcuts.invoice.title')}
              </th>
            </tr>
            {invoiceRows.map((row) => (
              <tr key={row.label}>
                <td>
                  {row.keys.map((key, index) => (
                    <span key={key}>
                      {index > 0 && <span className="muted"> + </span>}
                      <kbd>{key}</kbd>
                    </span>
                  ))}
                </td>
                <td>{row.label}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}


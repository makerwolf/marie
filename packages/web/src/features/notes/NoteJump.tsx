import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { cutNote } from './NoteMark';
import styles from './Notes.module.css';

/** Scrolls to the first note inside `target` and puts the keyboard on its heading. */
function leadTo(target: string): void {
  const heading = document.getElementById(target)?.querySelector<HTMLElement>('[data-note-heading]');
  if (!heading) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
}

/**
 * The sign beside a title that there is a note further down (ADR-0075); nothing without a note. `onBefore` shows the part of the page that holds the
 * note, where that is hidden: it must have rendered when it returns (`flushSync`).
 */
export function NoteJump({ text, target, onBefore }: { text: string | null | undefined; target: string; onBefore?: () => void }) {
  const { t } = useI18n();
  if (!text) return null;
  return (
    <button
      type="button"
      className={styles['jump']}
      aria-label={t('note.jump')}
      title={t('note.mark', { text: cutNote(text) })}
      data-note-jump
      data-testid="note-jump"
      onClick={() => {
        onBefore?.();
        leadTo(target);
      }}
    >
      <Icon name="note" size={18} />
    </button>
  );
}

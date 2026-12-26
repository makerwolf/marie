import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import styles from './Notes.module.css';

const CUT = 200;

export const cutNote = (text: string): string => (text.length > CUT ? `${text.slice(0, CUT)}…` : text);

/** The small mark of a row with a note (ADR-0075): an icon with the text as tooltip and for assistive technology. */
export function NoteMark({ text, onReceipt = false, onInvoice = false }: { text?: string | null | undefined; onReceipt?: boolean; onInvoice?: boolean }) {
  const { t } = useI18n();
  if (!text && !onReceipt && !onInvoice) return null;
  const label = text ? t('note.mark', { text: cutNote(text) }) : t(onReceipt ? 'note.mark.receipt' : 'note.mark.invoice');
  return (
    <span className={styles['mark']} title={label} data-testid="note-mark">
      <Icon name="note" size={14} />
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

/** For list rows that stack their lines: the mark stands beside the name, not on a line of its own. */
export function NamedWithNote({ name, text }: { name: string; text?: string | null | undefined }) {
  return (
    <span className={styles['named']}>
      <strong>{name}</strong>
      <NoteMark text={text} />
    </span>
  );
}

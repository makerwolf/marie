import { useI18n } from '../../i18n';
import type { ReceiptDirection } from './receiptModel';
import styles from './Receipts.module.css';

/**
 * What a drag of files shows: two zones that fill the window, a large one for an expense and a smaller one for income (ADR-0045).
 * The zone of the drop says what the files are uploaded as; the listeners of the page read it from `data-drop-direction`. A click
 * closes the zones, should a drag ever end without the browser saying so.
 */
export function DropZones({ over, onDismiss }: { over: ReceiptDirection | undefined; onDismiss: () => void }) {
  const { t } = useI18n();
  return (
    <div className={styles['drop']} role="presentation" data-testid="drop-overlay" onClick={onDismiss}>
      {(['expense', 'income'] as const).map((direction) => (
        <div key={direction} className={styles['dropZone']} data-drop-direction={direction} data-over={over === direction} data-testid={`drop-${direction}`}>
          <div className={styles['dropText']}>
            <strong>{t(`receipts.drop.${direction}`)}</strong>
            <span>{t(`receipts.direction.${direction}.hint`)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

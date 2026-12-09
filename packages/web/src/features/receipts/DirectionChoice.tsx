import { useId } from 'react';
import { useI18n } from '../../i18n';
import type { ReceiptDirection } from './receiptModel';
import styles from './Receipts.module.css';

/**
 * The choice made before an upload (ADR-0045): is the document about money paid out (expense, the default) or about money
 * received (income)? Each choice says in one sentence what belongs there. A group of two radio buttons: reachable by Tab, the
 * arrow keys move between them.
 */
export function DirectionChoice({ value, onChange }: { value: ReceiptDirection; onChange: (value: ReceiptDirection) => void }) {
  const { t } = useI18n();
  const name = useId();
  return (
    <fieldset className={styles['directionChoice']} data-testid="direction-choice">
      <legend className="h3">{t('receipts.direction.legend')}</legend>
      <div className={styles['directionOptions']}>
        {(['expense', 'income'] as const).map((direction) => (
          <label key={direction} className="choice">
            <input type="radio" name={name} value={direction} checked={value === direction} onChange={() => onChange(direction)} />
            <span className="stack-sm">
              <strong>{t(`receipts.direction.${direction}`)}</strong>
              <span className="hint">{t(`receipts.direction.${direction}.hint`)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

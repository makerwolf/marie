import { useBookPaymentData } from './BookPayment';
import { preselectedMovement } from './bookPaymentModel';
import { counterpartyLabel } from './MovementOption';
import type { ReceiptDetail } from './receiptModel';
import { useI18n } from '../../i18n';
import styles from './Review.module.css';

/**
 * The payment the booking will take, in the action bar before the person clicks "Buchen": the movement the rules choose beforehand (the same
 * decision as the dialog's, `preselectedMovement`), the number of movements to choose from, or nothing found. The suggestions come from the
 * stored receipt, so while the form has unsaved input the line says it waits for the save. "Andere Zahlung" opens the dialog at its form.
 */
export function PaymentPreview({ receipt, dirty, foreign, onOther, busy }: { receipt: ReceiptDetail; dirty: boolean; foreign: boolean; onOther: () => void; busy: boolean }) {
  const { t, money, date } = useI18n();
  const data = useBookPaymentData(receipt, !dirty);
  if (!dirty && (!data.movements || data.failed)) return null;
  if (dirty) {
    return (
      <p className={`${styles['paymentPreview']} ${styles['paymentMuted']}`} data-testid="payment-preview">
        {t('review.payment.dirty')}
      </p>
    );
  }
  if (data.loading || data.answer === undefined) {
    return (
      <p className={`${styles['paymentPreview']} ${styles['paymentMuted']}`} data-testid="payment-preview">
        {t('review.payment.loading')}
      </p>
    );
  }
  const chosen = preselectedMovement(data, receipt, foreign, receipt.kind === 'till_receipt');
  if (chosen !== undefined) {
    const party = counterpartyLabel(chosen);
    const account = data.allAccounts.find((entry) => entry.id === chosen.bankAccountId)?.name;
    const parts = [date(chosen.bookingDate), money(Math.abs(chosen.openAmount), chosen.currency), ...(party === null ? [] : [party]), ...(account === undefined ? [] : [account])];
    return (
      <div className={styles['paymentPreview']} data-testid="payment-preview">
        <span>
          <strong>{t('review.payment.label')}</strong> {parts.join(' · ')}
        </span>
        <button type="button" className="btn btn-sm btn-quiet" onClick={onOther} disabled={busy} data-testid="payment-other">
          {t('review.payment.other')}
        </button>
      </div>
    );
  }
  const count = data.answer.suggestions.length + data.answer.collective.length;
  return (
    <p className={`${styles['paymentPreview']} ${styles['paymentMuted']}`} data-testid="payment-preview">
      {count > 0 ? t('review.payment.choose', { count }) : t('review.payment.none')}
    </p>
  );
}

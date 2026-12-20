import { useBookPaymentData } from './BookPayment';
import { preselectedMovement } from './bookPaymentModel';
import { counterpartyLabel } from './MovementOption';
import type { ReceiptDetail } from './receiptModel';
import { reasonText } from '../bank/Matching';
import type { Reason } from '../bank/bankModel';
import { useI18n } from '../../i18n';
import styles from './Review.module.css';

const isMacKey = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.platform);

const SHORT = 140;
const shortened = (text: string): string => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > SHORT ? `${flat.slice(0, SHORT - 1)}…` : flat;
};

/**
 * The card "Zahlung" over the action bar of the review: the payment the booking will take (the movement the rules choose beforehand, the
 * same decision as the dialog's, `preselectedMovement`), why, and the primary "Buchen". The suggestions come from the stored receipt, so
 * while the form has unsaved input the card says it waits for the save. "Andere Zahlung" opens the dialog at its form.
 */
export function PaymentCard({
  receipt,
  dirty,
  foreign,
  busy,
  ready,
  onBook,
  onOther,
}: {
  receipt: ReceiptDetail;
  dirty: boolean;
  foreign: boolean;
  busy: boolean;
  /** The receipt is ready and unchanged: the button books at once (`book`), else it marks ready first (`ready-and-book`). */
  ready: boolean;
  onBook: () => void;
  onOther: () => void;
}) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const data = useBookPaymentData(receipt, !dirty);
  const hasPayment = !dirty && data.movements && !data.failed;
  const loading = hasPayment && (data.loading || data.answer === undefined);
  const chosen = hasPayment && !loading ? preselectedMovement(data, receipt, foreign, receipt.kind === 'till_receipt') : undefined;
  const suggestion = chosen === undefined ? undefined : data.answer?.suggestions.find((entry) => entry.transaction.id === chosen.id);
  const count = hasPayment && data.answer !== undefined ? data.answer.suggestions.length + data.answer.collective.length : 0;
  const decide = hasPayment && !loading && chosen === undefined;
  const kbd = isMacKey() ? '⌘↵' : 'Ctrl ↵';
  const label = decide ? t('review.payment.bookChoose') : t('review.book');

  let body: React.ReactNode = null;
  if (dirty) body = <p className={`${styles['paymentLine']} ${styles['paymentMuted']}`}>{t('review.payment.dirty')}</p>;
  else if (loading) body = <p className={`${styles['paymentLine']} ${styles['paymentMuted']}`}>{t('review.payment.loading')}</p>;
  else if (decide) body = <p className={styles['paymentLine']}>{count > 0 ? t('review.payment.choose', { count }) : t('review.payment.none')}</p>;
  else if (chosen !== undefined) {
    const party = counterpartyLabel(chosen);
    const account = data.allAccounts.find((entry) => entry.id === chosen.bankAccountId)?.name;
    const facts = [date(chosen.bookingDate), money(Math.abs(chosen.openAmount), chosen.currency), ...(party === null ? [] : [party]), ...(account === undefined ? [] : [account])];
    const remittance = chosen.remittance === null ? '' : shortened(chosen.remittance);
    const reasons = (suggestion?.reasons ?? []) as readonly Reason[];
    body = (
      <div className={styles['paymentFacts']}>
        <p className={styles['paymentLine']} data-testid="payment-facts">
          {facts.join(' · ')}
        </p>
        {remittance !== '' && (
          <p className={`${styles['paymentLine']} ${styles['paymentRemittance']}`} title={chosen.remittance ?? undefined}>
            {remittance}
          </p>
        )}
        {reasons.length > 0 && (
          <p className={`${styles['paymentLine']} ${styles['paymentReasons']}`} data-testid="payment-reasons">
            {t('review.payment.why')} {reasons.map((reason) => reasonText(i18n, reason, chosen.currency)).join(' · ')}
          </p>
        )}
      </div>
    );
  }

  return (
    <section className={styles['paymentCard']} aria-labelledby="payment-card-title" data-testid="payment-card">
      <div className={styles['paymentBody']}>
        <h2 id="payment-card-title" className={styles['paymentTitle']}>
          {t('review.payment.title')}
        </h2>
        {body}
      </div>
      <div className={`cluster ${styles['paymentButtons']}`}>
        {chosen !== undefined && (
          <button type="button" className="btn btn-quiet" onClick={onOther} disabled={busy} data-testid="payment-other">
            {t('review.payment.other')}
          </button>
        )}
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onBook} data-testid={ready ? 'book' : 'ready-and-book'}>
          {label} <kbd>{kbd}</kbd>
        </button>
      </div>
    </section>
  );
}

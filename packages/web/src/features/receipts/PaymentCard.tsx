import { useBookPaymentData } from './BookPayment';
import { chargesToSend, preselectedMovement } from './bookPaymentModel';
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

/** The payment the booking will take, when there is one the rules choose beforehand (the same decision as the dialog's). */
export function usePaymentChoice(receipt: ReceiptDetail, dirty: boolean, foreign: boolean, enabled: boolean, allowsDifference = false) {
  const data = useBookPaymentData(receipt, enabled && !dirty);
  const hasPayment = enabled && !dirty && data.movements && !data.failed;
  const loading = hasPayment && (data.loading || data.answer === undefined);
  const chosen = hasPayment && !loading ? preselectedMovement(data, receipt, foreign, receipt.kind === 'till_receipt', data.charges) : undefined;
  const suggestion = chosen === undefined ? undefined : data.answer?.suggestions.find((entry) => entry.transaction.id === chosen.id);
  // A movement a few cents off (step 6) is never chosen: when it is the best there is, the card names it so that the difference can be entered.
  const best = data.answer?.collective.length === 0 ? data.answer.suggestions[0] : undefined;
  const near = chosen === undefined && hasPayment && !loading && allowsDifference && best?.step === 6 ? best : undefined;
  const charges = chosen === undefined ? undefined : chargesToSend(chosen, receipt, foreign, data.charges);
  return { data, chosen, suggestion, near, charges };
}

export type PaymentChoice = ReturnType<typeof usePaymentChoice>;

/**
 * The card "Zahlung" above the action bar of the review (sticky with it): shown only when `usePaymentChoice` names a payment. It says which payment the
 * booking will take and why, and holds the primary "Buchen". "Andere Zahlung" opens the dialog at its form.
 */
export function PaymentCard({
  choice,
  busy,
  ready,
  onBook,
  onOther,
  onDifference,
}: {
  choice: PaymentChoice;
  busy: boolean;
  /** The receipt is ready and unchanged: the button books at once (`book`), else it marks ready first (`ready-and-book`). */
  ready: boolean;
  onBook: () => void;
  onOther: () => void;
  /** "Differenz übernehmen" for a movement a few cents off: what is open of it becomes what was paid. */
  onDifference: (paid: number) => void;
}) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const { data, near } = choice;
  const chosen = choice.chosen ?? near?.transaction;
  const suggestion = choice.suggestion ?? near;
  if (chosen === undefined) return null;
  const kbd = isMacKey() ? '⌘↵' : 'Ctrl ↵';
  const party = counterpartyLabel(chosen);
  const account = data.allAccounts.find((entry) => entry.id === chosen.bankAccountId)?.name;
  const charges = choice.charges === undefined ? [] : [t(chosen.openAmount > 0 ? 'review.payment.charges.credit' : 'review.payment.charges', { amount: money(choice.charges, chosen.currency) })];
  const facts = [date(chosen.bookingDate), money(Math.abs(chosen.openAmount), chosen.currency), ...charges, ...(party === null ? [] : [party]), ...(account === undefined ? [] : [account])];
  const remittance = chosen.remittance === null ? '' : shortened(chosen.remittance);
  const reasons = (suggestion?.reasons ?? []) as readonly Reason[];

  return (
    <section className={styles['paymentCard']} aria-labelledby="payment-card-title" data-testid="payment-card">
      <div className={styles['paymentBody']}>
        <h2 id="payment-card-title" className={styles['paymentTitle']}>
          {t('review.payment.title')}
        </h2>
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
            <div className={styles['paymentReasons']} data-testid="payment-reasons">
              <p className={styles['paymentLine']}>{t('review.payment.why')}</p>
              <ul className={styles['paymentReasonList']}>
                {reasons.map((reason, index) => (
                  <li key={index}>{reasonText(i18n, reason, chosen.currency)}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
      <div className={`${styles['actionButtons']} ${styles['paymentButtons']}`}>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onOther} disabled={busy} data-testid="payment-other">
          {t('review.payment.other')}
        </button>
        {near !== undefined ? (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onDifference(Math.abs(chosen.openAmount))} data-testid="payment-difference-take">
            {t('payDiff.take')}
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onBook} data-testid={ready ? 'book' : 'ready-and-book'}>
            {t('review.book')} <kbd>{kbd}</kbd>
          </button>
        )}
      </div>
    </section>
  );
}

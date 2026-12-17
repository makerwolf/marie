import { useI18n } from '../../i18n';
import { reasonText } from '../bank/Matching';
import type { Reason } from '../bank/bankModel';
import type { Movement } from './bookPaymentModel';
import styles from './Book.module.css';

const SHORT = 90;
const shortened = (text: string): string => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > SHORT ? `${flat.slice(0, SHORT - 1)}…` : flat;
};

/** What a movement is called in a line: the counterparty by name, else by IBAN. */
export const counterpartyLabel = (movement: Pick<Movement, 'counterpartyName' | 'counterpartyIban'>): string | null => movement.counterpartyName ?? movement.counterpartyIban;

/**
 * One bank movement as a radio of the payment question: what is open of it, the booking date, the counterparty, the bank account, the
 * remittance in one line and, for a suggestion, why it fits in words. Third-party texts are shown as plain text.
 */
export function MovementOption({
  movement,
  accountName,
  checked,
  value,
  onChoose,
  strong = false,
  reasons,
  tooSmallFor,
  title,
  children,
}: {
  movement: Movement;
  accountName: string | undefined;
  checked: boolean;
  value: string;
  onChoose: () => void;
  strong?: boolean;
  reasons?: readonly Reason[];
  /** The gross amount of a receipt that does not fit into the open rest: the option cannot be chosen. */
  tooSmallFor?: number | null | undefined;
  /** A heading of the option instead of the amount line (a payment of several documents). */
  title?: string | undefined;
  children?: React.ReactNode;
}) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const disabled = tooSmallFor !== undefined;
  const party = counterpartyLabel(movement);
  return (
    <label className={`choice ${styles['option']} ${disabled ? styles['disabled'] : ''}`} data-testid="book-movement">
      <input type="radio" name="paymentAccount" value={value} checked={checked} disabled={disabled} onChange={onChoose} />
      <span className={`stack-sm ${styles['optionBody']}`}>
        <span className={styles['optionHead']}>
          {title !== undefined && <strong>{title}</strong>}
          <strong className="num">{money(Math.abs(movement.openAmount), movement.currency)}</strong>
          <span>{date(movement.bookingDate)}</span>
          {party !== null && <span>{party}</span>}
          {accountName !== undefined && <span className="muted">{accountName}</span>}
          {strong && <span className={styles['mark']}>{t('bankStrong.title')}</span>}
        </span>
        {movement.remittance !== null && movement.remittance.trim() !== '' && <span className={styles['remittance']}>{shortened(movement.remittance)}</span>}
        {reasons !== undefined && reasons.length > 0 && (
          <ul className={styles['list']} aria-label={t('bankSuggest.reasons')}>
            {reasons.map((reason, index) => (
              <li key={`${reason.code}-${index}`}>{reasonText(i18n, reason, movement.currency)}</li>
            ))}
          </ul>
        )}
        {disabled && <span className="hint">{t('bookPay.tooSmall', { open: money(Math.abs(movement.openAmount), movement.currency), gross: money(tooSmallFor ?? 0, movement.currency) })}</span>}
        {children}
      </span>
    </label>
  );
}

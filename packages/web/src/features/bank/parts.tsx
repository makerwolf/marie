import { useI18n } from '../../i18n';
import { isCredit, type Transaction, type TxState } from './bankModel';
import styles from './Bank.module.css';

const STATE_CLASS: Record<TxState, string> = {
  open: 'status-draft',
  drafted: 'status-r-ready',
  matched: 'status-posted',
  ignored: 'status-reversal',
  before_start: 'status-v-unavailable',
};

/** The state of a transaction: a word and a shape (hollow, half, filled, diamond, dashed square); colour only supports. */
export function StateBadge({ state }: { state: TxState }) {
  const { t } = useI18n();
  return <span className={`status ${STATE_CLASS[state]}`}>{t(`bankTx.state.${state}`)}</span>;
}

/**
 * An amount of the account: credits with a plus and an arrow in, debits with a minus and an arrow out, and the direction in
 * words for a screen reader, so that colour is never the only difference.
 */
export function SignedAmount({ transaction, value }: { transaction: Pick<Transaction, 'amount' | 'currency'>; value?: number }) {
  const { t, money } = useI18n();
  const amount = value ?? transaction.amount;
  const credit = isCredit(transaction);
  return (
    <span className={`num ${credit ? styles['credit'] : styles['debit']}`}>
      <span className={styles['dir']} aria-hidden="true">
        {credit ? '↓' : '↑'}
      </span>
      <span className="visually-hidden">{credit ? t('bankTx.direction.credit') : t('bankTx.direction.debit')} </span>
      {credit && amount > 0 ? '+' : ''}
      {money(amount, transaction.currency)}
    </span>
  );
}

/** The text the bank sent with a transaction, as it is; when it sent none, a sentence says so instead of a dash nobody can read. */
export function BankText({ text }: { text: string | null }) {
  const { t } = useI18n();
  return text === null || text.trim() === '' ? <span className="muted">{t('bankTx.remittance.none')}</span> : <span className={styles['plain']}>{text}</span>;
}

/** The parts of a batch the bank booked as one entry; nothing for an ordinary transaction. */
export function BatchDetails({ transaction }: { transaction: Pick<Transaction, 'currency' | 'details'> }) {
  const { t, money } = useI18n();
  if (transaction.details.length === 0) return null;
  return (
    <div className="stack-sm">
      <h4 className={styles['subhead']}>{t('bankTx.batch', { count: transaction.details.length })}</h4>
      <ul className={styles['batch']} data-testid="tx-batch">
        {transaction.details.map((detail, index) => (
          <li key={index}>
            <span className={styles['plain']}>{detail.counterpartyName ?? '–'}</span>
            {detail.amount !== null && <span className="num"> · {money(detail.amount, transaction.currency)}</span>}
            {detail.counterpartyIban !== null && <span className={`mono ${styles['plain']}`}> · {detail.counterpartyIban}</span>}
            {detail.remittance !== null && <span className={`muted ${styles['plain']}`}> · {detail.remittance}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

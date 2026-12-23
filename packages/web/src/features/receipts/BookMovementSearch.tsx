import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/translator';
import { ErrorNotice } from '../../ui/Alert';
import type { BankAccount } from '../bank/bankModel';
import { MovementOption } from './MovementOption';
import { movementTakes, type Movement, type Payable } from './bookPaymentModel';
import { paidOf } from './paymentDifferenceModel';
import { useDebounced } from './useDebounced';
import styles from './Book.module.css';

/**
 * "Andere Kontobewegung suchen": the open movements of the direction of the receipt (money out for an expense, money in for an income
 * receipt or a credit note), newest first, 20 at most; the text is a name, a remittance, an IBAN or an amount (the server reads 49,90 as an
 * amount). Enter in the field does not send the form around it. A movement whose open rest cannot hold a receipt in the base currency is shown but cannot be chosen.
 */
export function BookMovementSearch({
  credit,
  receipt,
  foreign,
  mayCharge,
  focusField,
  accounts,
  chosenId,
  onPick,
  w,
}: {
  credit: boolean;
  receipt: Payable;
  foreign: boolean;
  /** The bank's charges of a movement can be booked beside the receipt. */
  mayCharge: boolean;
  /** Focus the field when the search appears. */
  focusField: boolean;
  accounts: readonly BankAccount[];
  chosenId: string | undefined;
  onPick: (movement: Movement) => void;
  w: (key: MessageKey, values?: Record<string, string | number>) => string;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusField) input.current?.focus();
  }, [focusField]);
  const settled = useDebounced(text.trim(), 300);
  const query = useQuery({
    ...commandQuery('bank_transaction.list', { state: 'open', direction: credit ? 'in' : 'out', order: 'newest', limit: 20, ...(settled === '' ? {} : { text: settled }) }, 0),
    refetchOnMount: 'always',
  });
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const active = new Set(accounts.map((account) => account.id));
  const rows = (query.data?.transactions ?? []).filter((transaction) => active.size === 0 || active.has(transaction.bankAccountId));
  return (
    <div className="stack-sm" data-testid="book-search">
      <div className="field">
        <label htmlFor={fieldId}>{t('bookPay.search.label')}</label>
        <input ref={input} id={fieldId} className="input" type="search" autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()} aria-describedby={`${fieldId}-hint`} />
        <div id={`${fieldId}-hint`} className="hint">
          {w('bookPay.search.hint')}
        </div>
      </div>
      {query.isError && <ErrorNotice error={query.error} />}
      {chosenId === undefined && <p className="hint">{t('bookPay.search.choose')}</p>}
      <p role="status" className="hint">
        {query.isFetching && query.data === undefined ? t('common.loading') : query.data !== undefined && rows.length === 0 ? t('bookPay.search.empty') : ''}
      </p>
      <ul className={styles['results']} aria-label={t('bookPay.search.results')} data-testid="book-search-results">
        {rows.map((transaction) => {
          const fits = movementTakes(transaction, receipt, foreign, mayCharge);
          return (
            <li key={transaction.id}>
              <MovementOption
                movement={transaction}
                accountName={names.get(transaction.bankAccountId)}
                checked={chosenId === transaction.id}
                value={`mov:${transaction.id}`}
                onChoose={() => onPick(transaction)}
                tooSmallFor={fits ? undefined : paidOf(receipt)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

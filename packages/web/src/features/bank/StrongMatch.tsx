import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { reasonsOf, type Transaction } from './bankModel';
import { ChargesLine, chargesOfSuggestion, reasonText, targetWith, useMatch, useMatchRights, type MatchResult } from './Matching';
import { useStrongView } from './strongView';
import styles from './Bank.module.css';

/**
 * A very likely match at the top of the panel (ADR-0020, "As built (2026-12-16)"): the one suggestion the server marks as `strong`.
 * It shares the suggestions query with the list below. A hint only: the button makes the same draft entry as in the list, never
 * with a part amount, and nothing is posted. While the query loads or fails, nothing is shown here (the list says so).
 */
export function StrongMatch({ transaction, onMatched }: { transaction: Transaction; onMatched: (result: MatchResult) => void }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const rights = useMatchRights();
  const view = useStrongView(transaction);
  const match = useMatch(transaction, onMatched);
  const [pressed, setPressed] = useState(false);
  // Nothing while an answer is on its way (no flash before the card of a collective payment), nothing on an error (the list says so).
  const strong = view.ready ? view.single : undefined;
  if (strong === undefined) return null;
  const others = view.suggestions.some((suggestion) => suggestion.openAmount === strong.openAmount && suggestion.currency === strong.currency);
  const allowed = strong.kind === 'invoice' ? rights.invoice : rights.receipt;
  const label = strong.number ?? strong.name ?? '';
  const charges = chargesOfSuggestion(strong, rights);
  const titleId = `strong-match-${transaction.id}`;
  return (
    <section className={styles['strong']} aria-labelledby={titleId} data-testid="strong-match">
      <h3 id={titleId} className={`h3 ${styles['strongTitle']}`}>
        <Icon name="check" />
        {t('bankStrong.title')}
      </h3>
      <div className={styles['strongBody']}>
        <div className="stack-sm">
          <p className="cluster">
            <span className={styles['kind']}>{t(`bankSuggest.kind.${strong.kind}`)}</span>
            {strong.receiptDirection === 'income' && (
              <span className={styles['incomeMark']} data-testid="income-mark">
                {t('bankSuggest.income')}
              </span>
            )}
            <strong>{strong.number ?? t('bankSuggest.noNumber')}</strong>
            {strong.name !== null && <span>{strong.name}</span>}
          </p>
          <p>
            <span className={`num ${styles['strongAmount']}`}>{money(strong.openAmount, strong.currency)}</span>
            {strong.date !== null && <span className="muted"> · {date(strong.date)}</span>}
            {charges !== undefined && (
              <>
                {' · '}
                <ChargesLine charges={charges} currency={transaction.currency} credit={transaction.amount > 0} />
              </>
            )}
          </p>
          <ul className={styles['reasons']} aria-label={t('bankSuggest.reasons')}>
            {reasonsOf(strong).map((reason, index) => (
              <li key={`${reason.code}-${index}`}>{reasonText(i18n, reason, transaction.currency)}</li>
            ))}
          </ul>
          <p>
            {strong.kind === 'invoice' ? (
              <Link to="/invoices/$invoiceId" params={{ invoiceId: strong.id }} data-testid="strong-open">
                {t('bankStrong.open.invoice')}
              </Link>
            ) : (
              <Link to="/receipts/$receiptId" params={{ receiptId: strong.id }} data-testid="strong-open">
                {t('bankStrong.open.receipt')}
              </Link>
            )}
          </p>
        </div>
        <div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!allowed || match.isPending}
            aria-label={t('bankSuggest.assign.label', { kind: t(`bankSuggest.kind.${strong.kind}`), name: label })}
            onClick={() => {
              setPressed(true);
              match.mutate(targetWith(strong.kind, strong.id, undefined, charges));
            }}
            data-testid="strong-assign"
          >
            {match.isPending && pressed ? t('common.loading') : t('bankSuggest.assign')}
          </button>
        </div>
      </div>
      {others && (
        <p className="hint" data-testid="strong-others">
          {t('bankStrong.others')}
        </p>
      )}
      {match.error !== null && <ErrorNotice error={match.error} />}
      {!allowed && <p className="hint">{t('bankSuggest.noRights')}</p>}
    </section>
  );
}

import { Link } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { callCommand } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import type { Transaction } from './bankModel';
import { settleRequestParts } from './settleModel';
import type { SettleResult } from './SettleEditor';
import { useStrongView } from './strongView';
import styles from './Bank.module.css';

/**
 * A collective payment that is very likely, at the top of the panel (ADR-0025, "As built (2026-12-16)"): the proposal the server marks
 * as `strong` (all numbers in the remittance, the sum exact). A hint only: "Alle zuordnen" makes the same draft entry as the editor with
 * these documents as parts, never with part amounts, and nothing is posted. While the queries load or fail, nothing is shown here.
 */
export function StrongSettlement({ transaction, onSettled }: { transaction: Transaction; onSettled: (result: SettleResult) => void }) {
  const { t, money, date } = useI18n();
  const bank = useCan('bank:write');
  const ledger = useCan('ledger:write');
  const receipts = useCan('receipts:write');
  const view = useStrongView(transaction);
  const settle = useMutation({
    mutationFn: (parts: ReturnType<typeof settleRequestParts>) => callCommand('bank_transaction.settle', { id: transaction.id, parts }),
    onSuccess: onSettled,
  });
  const group = view.ready ? view.group : undefined;
  if (group === undefined) return null;
  const allowed = bank && ledger && receipts;
  const currency = transaction.currency;
  const numbers = group.documents.map((document) => document.number ?? t('settle.prop.noNumber')).join(', ');
  const titleId = `strong-settlement-${transaction.id}`;
  return (
    <section className={styles['strong']} aria-labelledby={titleId} data-testid="strong-settlement">
      <h3 id={titleId} className={`h3 ${styles['strongTitle']}`}>
        <Icon name="check" />
        {t('bankStrongSettle.title')}
      </h3>
      <div className={styles['strongBody']}>
        <div className="stack-sm">
          <p>
            <span className={`num ${styles['strongAmount']}`} data-testid="strong-settlement-sum">
              {money(group.sum, currency)}
            </span>
            <span className="muted"> · {t('bankStrongSettle.count', { count: group.documents.length })}</span>
          </p>
          <ul className="stack-sm" aria-label={t('bankStrongSettle.list')} data-testid="strong-settlement-documents">
            {group.documents.map((document) => (
              <li key={`${document.kind}-${document.id}`} data-testid="strong-settlement-document">
                <span className="cluster">
                  <span className={styles['kind']}>{t(`bankSuggest.kind.${document.kind}`)}</span>
                  {document.receiptDirection === 'income' && (
                    <span className={styles['incomeMark']} data-testid="income-mark">
                      {t('bankSuggest.income')}
                    </span>
                  )}
                  {document.kind === 'invoice' ? (
                    <Link to="/invoices/$invoiceId" params={{ invoiceId: document.id }}>
                      <strong>{document.number ?? t('bankSuggest.noNumber')}</strong>
                    </Link>
                  ) : (
                    <Link to="/receipts/$receiptId" params={{ receiptId: document.id }}>
                      <strong>{document.number ?? t('bankSuggest.noNumber')}</strong>
                    </Link>
                  )}
                  {document.name !== null && <span>{document.name}</span>}
                  {document.date !== null && <span className="muted">{date(document.date)}</span>}
                  <span className="num">{money(document.openAmount, currency)}</span>
                </span>
              </li>
            ))}
          </ul>
          <p>{t('bankStrongSettle.reason')}</p>
          <p className="hint">{t('bankStrongSettle.note')}</p>
        </div>
        <div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!allowed || settle.isPending}
            aria-label={t('bankStrongSettle.assign.label', { numbers })}
            onClick={() => settle.mutate(settleRequestParts(group))}
            data-testid="strong-settlement-assign"
          >
            {settle.isPending ? t('common.loading') : t('bankStrongSettle.assign')}
          </button>
        </div>
      </div>
      {settle.error !== null && <ErrorNotice error={settle.error} />}
      {!allowed && <p className="hint">{t('bankSuggest.noRights')}</p>}
    </section>
  );
}

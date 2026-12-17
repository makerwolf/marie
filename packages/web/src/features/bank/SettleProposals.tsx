import { useI18n } from '../../i18n';
import type { Transaction } from './bankModel';
import { proposalParts, type DraftPart, type SettleProposal } from './settleModel';
import { useSettlementQuery, useStrongView } from './strongView';
import styles from './Bank.module.css';

/**
 * Proposals of a combination of open invoices or receipts for a credit or a debit (`bank_transaction.suggest_settlement`). The server's
 * fixed rules decide; the person looks, and "Vorschlag übernehmen" opens the editor with the documents as parts. Nothing is booked before
 * the person books there. The strong proposal has its own card at the top (StrongSettlement.tsx) and is not repeated here.
 */
export function SettleProposals({ transaction, onTake }: { transaction: Transaction; onTake: (parts: DraftPart[]) => void }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const query = useSettlementQuery(transaction);
  const view = useStrongView(transaction);
  const data = query.data;
  if (!view.ready || data === undefined || view.proposals.length === 0) return null;
  const currency = transaction.currency;
  const numbersOf = (proposal: SettleProposal): string => proposal.documents.map((document) => document.number ?? t('settle.prop.noNumber')).join(', ');
  const credit = transaction.amount > 0;

  return (
    <div className="stack" data-testid="settle-proposals">
      <h4 className={styles['subhead']}>{t('settle.prop.title')}</h4>
      <ul className={styles['settleProposals']}>
        {view.proposals.map((proposal, index) => (
          <li key={proposal.documents.map((document) => `${document.kind}-${document.id}`).join('|')} className={styles['settlePart']} data-testid="settle-proposal" data-rule={proposal.rule}>
            <div className={styles['settlePartBody']}>
              <p>
                <strong>{t(proposal.rule === 'numbers' ? 'settle.prop.numbers' : proposal.documents[0]?.kind === 'receipt' ? 'settle.prop.customer.receipt' : 'settle.prop.customer')}</strong>
              </p>
              <ul aria-label={t('settle.prop.invoices', { n: index + 1 })}>
                {proposal.documents.map((document) => (
                  <li key={`${document.kind}-${document.id}`} className="num">
                    {t(document.kind === 'invoice' ? 'settle.prop.invoice' : 'settle.prop.receipt', { number: document.number ?? t('settle.prop.noNumber'), name: document.name ?? '–', amount: money(document.openAmount, currency) })}
                    {document.receiptDirection === 'income' && <span className="muted"> ({t('bankSuggest.income')})</span>}
                    {document.date !== null && <span className="muted"> ({date(document.date)})</span>}
                  </li>
                ))}
              </ul>
              <p className="num" data-testid="settle-proposal-sum">
                {t('settle.prop.sum', { amount: money(proposal.sum, currency) })}
              </p>
              {proposal.difference < 0 && <p data-testid="settle-proposal-difference">{t(credit ? 'settle.prop.less' : 'settle.prop.less.out', { amount: money(-proposal.difference, currency) })}</p>}
              {proposal.difference > 0 && <p data-testid="settle-proposal-difference">{t(credit ? 'settle.prop.more' : 'settle.prop.more.out', { amount: money(proposal.difference, currency) })}</p>}
              {proposal.ambiguous && (
                <p className="hint" data-testid="settle-proposal-ambiguous">
                  {t('settle.prop.ambiguous')}
                </p>
              )}
              <p className="hint">{t('settle.prop.note')}</p>
            </div>
            <button
              type="button"
              className={`btn ${view.hasStrong ? '' : 'btn-primary'}`}
              aria-label={t('settle.prop.take.label', { numbers: numbersOf(proposal) })}
              onClick={() => onTake(proposalParts(proposal, currency, i18n.locale))}
              data-testid="settle-proposal-take"
            >
              {t('settle.prop.take')}
            </button>
          </li>
        ))}
      </ul>
      {data.searchCut && <p className="hint">{t('settle.prop.cut')}</p>}
    </div>
  );
}

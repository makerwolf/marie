import { useQuery } from '@tanstack/react-query';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { Transaction } from './bankModel';
import { proposalParts, type DraftPart, type SettleProposal } from './settleModel';
import styles from './Bank.module.css';

/**
 * Proposals of a combination of open invoices for a credit (`bank_transaction.suggest_settlement`). The server's fixed rules decide; the
 * person looks, and "Vorschlag übernehmen" opens the editor with the invoices as parts. Nothing is booked before the person books there.
 */
export function SettleProposals({ transaction, onTake }: { transaction: Transaction; onTake: (parts: DraftPart[]) => void }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const canRead = useCan('invoices:read');
  const wanted = canRead && transaction.state === 'open' && transaction.openAmount > 0;
  const query = useQuery({ ...commandQuery('bank_transaction.suggest_settlement', { id: transaction.id }, 0), refetchOnMount: 'always', enabled: wanted });
  const data = query.data;
  if (!wanted || data === undefined || data.proposals.length === 0) return null;
  const currency = transaction.currency;
  const numbersOf = (proposal: SettleProposal): string => proposal.invoices.map((invoice) => invoice.number ?? t('settle.prop.noNumber')).join(', ');

  return (
    <div className="stack" data-testid="settle-proposals">
      <h4 className={styles['subhead']}>{t('settle.prop.title')}</h4>
      <ul className={styles['settleProposals']}>
        {data.proposals.map((proposal, index) => (
          <li key={proposal.invoices.map((invoice) => invoice.id).join('|')} className={styles['settlePart']} data-testid="settle-proposal" data-rule={proposal.rule}>
            <div className={styles['settlePartBody']}>
              <p>
                <strong>{t(proposal.rule === 'numbers' ? 'settle.prop.numbers' : 'settle.prop.customer')}</strong>
              </p>
              <ul aria-label={t('settle.prop.invoices', { n: index + 1 })}>
                {proposal.invoices.map((invoice) => (
                  <li key={invoice.id} className="num">
                    {t('settle.prop.invoice', { number: invoice.number ?? t('settle.prop.noNumber'), name: invoice.contactName ?? '–', amount: money(invoice.openAmount, currency) })}
                    {invoice.dueDate !== null && <span className="muted"> ({date(invoice.dueDate)})</span>}
                  </li>
                ))}
              </ul>
              <p className="num" data-testid="settle-proposal-sum">
                {t('settle.prop.sum', { amount: money(proposal.sum, currency) })}
              </p>
              {proposal.difference < 0 && <p data-testid="settle-proposal-difference">{t('settle.prop.less', { amount: money(-proposal.difference, currency) })}</p>}
              {proposal.difference > 0 && <p data-testid="settle-proposal-difference">{t('settle.prop.more', { amount: money(proposal.difference, currency) })}</p>}
              {proposal.ambiguous && (
                <p className="hint" data-testid="settle-proposal-ambiguous">
                  {t('settle.prop.ambiguous')}
                </p>
              )}
              <p className="hint">{t('settle.prop.note')}</p>
            </div>
            <button
              type="button"
              className="btn btn-primary"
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

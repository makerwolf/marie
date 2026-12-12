import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useCan, useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { LedgerLines } from './LedgerLines';
import { AccountAmounts } from './ReportLines';
import { categoryChoices, type LedgerAccount, type Unassigned, type UsualCategories } from './yearEndModel';
import { useRefreshReport } from './useRefreshReport';
import styles from './YearEnd.module.css';

function Row({ year, account, accounts, currency, usual }: { year: number; account: Unassigned; accounts: readonly LedgerAccount[]; currency: string; usual: UsualCategories }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState('');
  const base = useId();
  const canPost = useCan('ledger:post');
  const refresh = useRefreshReport();
  const assign = useCommandMutation('account.set_report_category', { onSuccess: refresh });
  const choices = categoryChoices(accounts, account.kind, usual?.[account.kind] ?? null);
  return (
    <li className={styles['account']} data-testid="unassigned-row">
      <button type="button" className={styles['toggle']} aria-expanded={open} aria-controls={`${base}-lines`} onClick={() => setOpen(!open)}>
        <span className={styles['chevron']} aria-hidden="true">›</span>
        <span>
          {account.name}
          <span className={styles['marks']}>
            <span className={styles['mark']}>{t(`yearEnd.unassigned.kind.${account.kind}`)}</span>
            {account.origin === 'import' && <span className={styles['mark']}>{t('yearEnd.unassigned.imported')}</span>}
            {account.archived && <span className={styles['mark']}>{t('yearEnd.unassigned.archived')}</span>}
          </span>
        </span>
      </button>
      <AccountAmounts amount={account.amount} previousAmount={account.previousAmount} currency={currency} />
      {canPost && (
        <div className={styles['assign']}>
          <div className="field">
            <label htmlFor={`${base}-select`}>{t('yearEnd.unassigned.countsAs')}</label>
            <select id={`${base}-select`} className="select" value={choice} onChange={(event) => setChoice(event.target.value)}>
              <option value="">{t('yearEnd.unassigned.choose')}</option>
              {choices.map((category) => (
                <option key={category.key} value={category.key}>
                  {category.usual ? `${category.name} (${t('yearEnd.unassigned.usual')})` : category.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={choice === '' || assign.isPending}
            aria-label={t('yearEnd.unassigned.assignFor', { name: account.name })}
            onClick={() => assign.mutate({ accountId: account.accountId, reportsAs: choice })}
          >
            {t('yearEnd.unassigned.assign')}
          </button>
        </div>
      )}
      {assign.isError && (
        <div className={styles['accountDetail']}>
          <ErrorNotice error={assign.error} />
        </div>
      )}
      {open && (
        <div id={`${base}-lines`} className={styles['accountDetail']}>
          <LedgerLines year={year} accountId={account.accountId} part={null} name={account.name} currency={currency} />
        </div>
      )}
    </li>
  );
}

/** The accounts with an amount and no line of the form: they count in the profit; an own account gets a category here. */
export function UnassignedBlock({ year, rows, accounts, currency, usual }: { year: number; rows: readonly Unassigned[]; accounts: readonly LedgerAccount[]; currency: string; usual: UsualCategories }) {
  const { t } = useI18n();
  return (
    <section aria-labelledby="year-end-unassigned" className="stack-sm" data-testid="unassigned">
      <h2 id="year-end-unassigned">{t('yearEnd.unassigned.title')}</h2>
      <p className="muted">{t('yearEnd.unassigned.lead')}</p>
      <p className="muted">
        {t('categories.fromYearEnd')} <Link to="/settings/categories">{t('categories.fromYearEnd.link')}</Link>.
      </p>
      <ul className={styles['accounts']} aria-label={t('yearEnd.unassigned.caption', { year: String(year) })}>
        {rows.map((row) => (
          <Row key={row.accountId} year={year} account={row} accounts={accounts} currency={currency} usual={usual} />
        ))}
      </ul>
    </section>
  );
}

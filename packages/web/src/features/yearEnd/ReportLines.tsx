import { useId, useState } from 'react';
import { useCan, useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { LedgerLines } from './LedgerLines';
import { categoryName, isEmptyLine, labelOf, type AmountPair, type LedgerAccount, type ReportAccount, type ReportLine } from './yearEndModel';
import { useRefreshReport } from './useRefreshReport';
import styles from './YearEnd.module.css';

function Amounts({ amount, previousAmount, currency, labels = false }: { amount: number; previousAmount: number; currency: string; labels?: boolean }) {
  const { t, money } = useI18n();
  const none = amount === 0 && previousAmount === 0;
  return (
    <>
      <td className={`${amount < 0 ? 'num neg' : 'num'} ${styles['amount']}`}>
        {labels && <span className={styles['cell-label']}>{t('yearEnd.col.amount')}</span>}
        <span>{money(amount, currency)}</span>
      </td>
      <td className={`${previousAmount < 0 ? 'num neg' : 'num'} ${styles['previous']} ${none ? styles['optional'] : ''}`}>
        {labels && <span className={styles['cell-label']}>{t('yearEnd.col.previous')}</span>}
        <span>{none ? '–' : money(previousAmount, currency)}</span>
      </td>
      <td className={`num ${styles['difference']} ${none ? styles['optional'] : ''}`}>
        {labels && <span className={styles['cell-label']}>{t('yearEnd.col.difference')}</span>}
        <span>{none ? '–' : money(amount - previousAmount, currency)}</span>
      </td>
    </>
  );
}

/** The three amounts of an account row; the labels show on a phone only, an all-zero row keeps its amount only there. */
export function AccountAmounts({ amount, previousAmount, currency }: { amount: number; previousAmount: number; currency: string }) {
  const { t, money } = useI18n();
  const none = amount === 0 && previousAmount === 0;
  return (
    <>
      <span className={`${amount < 0 ? 'num neg' : 'num'} ${styles['figure']}`}>
        <span className={styles['cell-label']}>{t('yearEnd.col.amount')}</span>
        <span>{money(amount, currency)}</span>
      </span>
      <span className={`num ${styles['figure']} ${none ? styles['optional'] : ''}`}>
        <span className={styles['cell-label']}>{t('yearEnd.col.previous')}</span>
        <span>{none ? '–' : money(previousAmount, currency)}</span>
      </span>
      <span className={`num ${styles['figure']} ${none ? styles['optional'] : ''}`}>
        <span className={styles['cell-label']}>{t('yearEnd.col.difference')}</span>
        <span>{none ? '–' : money(amount - previousAmount, currency)}</span>
      </span>
    </>
  );
}

function AccountRow({ year, account, accounts, currency }: { year: number; account: ReportAccount; accounts: readonly LedgerAccount[]; currency: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const base = useId();
  const canPost = useCan('ledger:post');
  const refresh = useRefreshReport();
  const takeBack = useCommandMutation('account.set_report_category', { onSuccess: refresh });
  const own = accounts.find((candidate) => candidate.id === account.accountId);
  const countsAs = own?.reportsAs ?? null;
  const part = account.part === 'category' ? null : t(`yearEnd.part.${account.part}`);
  return (
    <li className={styles['account']} data-testid="report-account">
      <button type="button" className={styles['toggle']} aria-expanded={open} aria-controls={`${base}-lines`} onClick={() => setOpen(!open)}>
        <span className={styles['chevron']} aria-hidden="true">›</span>
        <span>
          {account.name}
          {part !== null && <span className={styles['sub']}> ({part})</span>}
        </span>
      </button>
      <AccountAmounts amount={account.amount} previousAmount={account.previousAmount} currency={currency} />
      {countsAs !== null && (
        <div className={`${styles['countsAs']} ${styles['accountDetail']}`}>
          <span data-testid="counts-as">{t('yearEnd.account.countsAs', { category: categoryName(accounts, countsAs) })}</span>
          {canPost && (
            <button type="button" className="btn btn-sm" disabled={takeBack.isPending} aria-label={t('yearEnd.account.takeBackFor', { name: account.name })} onClick={() => takeBack.mutate({ accountId: account.accountId, reportsAs: null })}>
              {t('yearEnd.account.takeBack')}
            </button>
          )}
        </div>
      )}
      {takeBack.isError && (
        <div className={styles['accountDetail']}>
          <ErrorNotice error={takeBack.error} />
        </div>
      )}
      {open && (
        <div id={`${base}-lines`} className={styles['accountDetail']}>
          <LedgerLines year={year} accountId={account.accountId} part={account.part === 'category' ? null : account.part} name={account.name} currency={currency} />
        </div>
      )}
    </li>
  );
}

function LineRow({ year, line, accounts, currency }: { year: number; line: ReportLine; accounts: readonly LedgerAccount[]; currency: string }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const detail = useId();
  const label = labelOf(line, locale);
  const expandable = line.accounts.length > 0;
  const muted = isEmptyLine(line);
  const none = line.amount === 0 && line.previousAmount === 0;
  return (
    <>
      <tr className={`${muted ? styles['mutedRow'] : ''} ${none ? styles['emptyRow'] : ''}`} data-testid="report-line" data-line={line.lineKey}>
        <td className={styles['key']}>{line.lineKey}</td>
        <th scope="row">
          {expandable ? (
            <button type="button" className={styles['toggle']} aria-expanded={open} aria-controls={detail} onClick={() => setOpen(!open)}>
              <span className={styles['chevron']} aria-hidden="true">›</span>
              <span>{label}</span>
            </button>
          ) : (
            label
          )}
          {line.mandatory && isEmptyLine(line) && <div className={styles['sub']}>{t('yearEnd.line.mandatory')}</div>}
        </th>
        <Amounts amount={line.amount} previousAmount={line.previousAmount} currency={currency} labels />
      </tr>
      {open && (
        <tr id={detail} className={styles['detail']}>
          <td colSpan={5}>
            <ul className={styles['accounts']} data-testid="report-accounts">
              {line.accounts.map((account) => (
                <AccountRow key={`${account.accountId}-${account.part}`} year={year} account={account} accounts={accounts} currency={currency} />
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
}

/** One section of the report: its kept lines in form order and, below, the sum of the section. */
export function SectionTable({
  year,
  caption,
  lines,
  accounts,
  currency,
  totalLabel,
  total,
  testId,
}: {
  year: number;
  caption: string;
  lines: readonly ReportLine[];
  accounts: readonly LedgerAccount[];
  currency: string;
  totalLabel: string;
  total: AmountPair;
  testId: string;
}) {
  const { t } = useI18n();
  return (
    <div className="table-wrap">
      <table className={styles['report']} data-testid={testId}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t('yearEnd.col.line')}</th>
            <th scope="col">{t('yearEnd.col.label')}</th>
            <th scope="col" className="num">
              {t('yearEnd.col.amount')}
            </th>
            <th scope="col" className="num">
              {t('yearEnd.col.previous')}
            </th>
            <th scope="col" className="num">
              {t('yearEnd.col.difference')}
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <LineRow key={line.lineKey} year={year} line={line} accounts={accounts} currency={currency} />
          ))}
          <tr className={`${styles['total']} ${styles['totalRow']}`} data-testid={`${testId}-total`}>
            <td />
            <th scope="row">{totalLabel}</th>
            <Amounts amount={total.amount} previousAmount={total.previousAmount} currency={currency} labels />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** A single figure of the totals (the result): one row with its amounts. */
export function ResultTable({ caption, label, total, currency, testId }: { caption: string; label: string; total: AmountPair; currency: string; testId: string }) {
  const { t } = useI18n();
  return (
    <div className="table-wrap">
      <table className={styles['report']} data-testid={testId}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t('yearEnd.col.line')}</th>
            <th scope="col">{t('yearEnd.col.label')}</th>
            <th scope="col" className="num">
              {t('yearEnd.col.amount')}
            </th>
            <th scope="col" className="num">
              {t('yearEnd.col.previous')}
            </th>
            <th scope="col" className="num">
              {t('yearEnd.col.difference')}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr className={`${styles['total']} ${styles['totalRow']}`}>
            <td />
            <th scope="row">{label}</th>
            <Amounts amount={total.amount} previousAmount={total.previousAmount} currency={currency} labels />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

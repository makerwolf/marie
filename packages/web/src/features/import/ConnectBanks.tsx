import { useI18n } from '../../i18n';
import { groupIban } from '../bank/BankAccountsPage';
import { BankConnectEntry } from '../bank/BankConnectEntry';
import { useBankAccounts } from '../bank/bankQueries';
import styles from './Import.module.css';

/**
 * After a completed run: the bank accounts with an IBAN, each with "connect to the bank" (ADR-0033, section 3). It is optional
 * and a person's step; the import itself never calls the bank provider.
 */
export function ConnectBanks() {
  const { t, date } = useI18n();
  const { accounts, isPending, isError } = useBankAccounts();
  if (isPending || isError) return null;
  const withIban = accounts.filter((account) => account.iban !== null);
  return (
    <section className="stack-sm" aria-labelledby="import-connect-banks" data-testid="import-connect-banks">
      <h3 id="import-connect-banks" className="h4">
        {t('import.run.bank.title')}
      </h3>
      <p className="muted">{t('import.run.bank.lead')}</p>
      {withIban.length === 0 ? (
        <p>{t('import.run.bank.none')}</p>
      ) : (
        <ul className="stack-sm" aria-labelledby="import-connect-banks">
          {withIban.map((account) => (
            <li key={account.id} className="card stack-sm" data-testid="import-connect-bank">
              <strong>{account.name}</strong>
              <dl className={styles['facts']}>
                <dt>{t('bankAccounts.iban')}</dt>
                <dd className="mono">{account.iban === null ? '' : groupIban(account.iban)}</dd>
                <dt>{t('bankAccounts.seam')}</dt>
                <dd>{account.seamDate === null ? t('bankAccounts.seam.none') : date(account.seamDate)}</dd>
              </dl>
              <BankConnectEntry account={account} back="import" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

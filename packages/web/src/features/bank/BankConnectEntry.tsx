import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { BankAccount } from './bankModel';
import { ConnectDialog } from './BankConnection';
import type { KeyBackTarget } from './connectionModel';

/**
 * "Connect to the bank" for one bank account with an IBAN (ADR-0033, sections 3 and 4): the state of the connection, or the
 * button that opens the connect dialog of ADR-0032; without the key of the YAXI account it says so and leads to the page
 * "Bankabruf", which leads back to `back`. Connecting stays optional; nothing here calls the bank by itself.
 */
export function BankConnectEntry({ account, back }: { account: BankAccount; back: KeyBackTarget }) {
  const { t, date } = useI18n();
  const canWrite = useCan('bank_connections:write');
  const canReadKey = useCan('bank_fetch_key:read');
  const list = useQuery(commandQuery('bank_connection.list', {}, 10_000));
  const statements = useQuery(commandQuery('bank_statement.list', { bankAccountId: account.id }, 10_000));
  const [connecting, setConnecting] = useState<BankAccount | undefined>(undefined);
  if (account.iban === null) return null;
  if (list.data === undefined) return list.isError ? null : <p className="muted">{t('common.loading')}</p>;
  const connection = list.data.accounts.find((entry) => entry.bankAccountId === account.id)?.connection ?? null;
  const open = connection !== null && connection.status !== 'ended';

  if (open) {
    return (
      <div className="stack-sm" data-testid="connect-entry-connected">
        <p>{t('bankEntry.connected', { bank: connection.bankName, date: date(connection.fetchedFrom) })}</p>
        {connection.status === 'needs_person' && (
          <p>
            {t('bankEntry.needsPerson')} <Link to="/bank" search={{ account: account.id }}>{t('bankEntry.toBank')}</Link>
          </p>
        )}
      </div>
    );
  }
  if (!list.data.available) {
    return (
      <p data-testid="connect-entry-unavailable">
        {t('bankConn.unavailable')} {canReadKey && <Link to="/settings/bank-fetch" search={{ back }}>{t('bankConn.keyLink')}</Link>}
      </p>
    );
  }
  if (!canWrite) return null;
  return (
    <div>
      <button type="button" className="btn" onClick={() => setConnecting(account)} aria-label={t('bankEntry.connectLabel', { name: account.name })} data-testid="connect-entry-button">
        {t('bankConn.connect')}
      </button>
      <ConnectDialog account={connecting} statements={statements.data?.statements} onClose={() => setConnecting(undefined)} />
    </div>
  );
}

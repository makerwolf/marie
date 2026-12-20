import { useMutation } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { hasSavedMapping, type BankAccount } from './bankModel';
import { AutoBookSwitch } from './AutoBook';
import { BankConnectEntry } from './BankConnectEntry';
import { useBankAccounts, useRefreshBank } from './bankQueries';
import styles from './Bank.module.css';

/** `AT61 1904 3002 3457 3201`: the IBAN in groups of four, as it is printed. */
export function groupIban(iban: string): string {
  return iban.replace(/\s+/gu, '').replace(/(.{4})/gu, '$1 ').trim();
}

function AccountForm({ account, titleId, onClose }: { account: BankAccount | 'new'; titleId: string; onClose: () => void }) {
  const { t } = useI18n();
  const refresh = useRefreshBank();
  const editing = account === 'new' ? undefined : account;
  const [name, setName] = useState(editing?.name ?? '');
  const [iban, setIban] = useState(editing?.iban == null ? '' : groupIban(editing.iban));
  const [startText, setStartText] = useState(isoToInput(editing?.startDate ?? `${new Date().getFullYear()}-01-01`));
  const [seamText, setSeamText] = useState(editing?.seamDate == null ? '' : isoToInput(editing.seamDate));
  const [active, setActive] = useState(editing?.active ?? true);
  const [showMissing, setShowMissing] = useState(false);
  const start = parseDateText(startText);
  const seam = parseDateText(seamText);
  const seamValid = seam.ok || seam.code === 'empty';

  const save = useMutation({
    mutationFn: () => {
      const cleanIban = iban.replace(/\s+/gu, '').toUpperCase();
      const startDate = start.ok ? start.iso : '';
      const seamDate = seam.ok ? seam.iso : null;
      return editing === undefined
        ? callCommand('bank_account.create', { name: name.trim(), ...(cleanIban !== '' && { iban: cleanIban }), startDate, ...(seamDate !== null && { seamDate }) })
        : callCommand('bank_account.update', { id: editing.id, name: name.trim(), iban: cleanIban === '' ? null : cleanIban, startDate, seamDate, active });
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (name.trim() === '' || !start.ok || !seamValid) return;
    save.mutate();
  };

  return (
    <>
      <form className="stack" onSubmit={submit} noValidate data-testid="bank-account-form">
        <h2 id={titleId}>{editing === undefined ? t('bankAccounts.new') : t('bankAccounts.edit', { name: editing.name })}</h2>
        {save.error !== null && <ErrorNotice error={save.error} />}
        <TextField label={t('bankAccounts.name')} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" required error={showMissing && name.trim() === '' ? t('form.required') : undefined} />
        <TextField label={t('bankAccounts.iban')} hint={t('bankAccounts.iban.hint')} value={iban} onChange={(event) => setIban(event.target.value)} autoComplete="off" spellCheck={false} />
        <DateField label={t('bankAccounts.start')} text={startText} onTextChange={setStartText} hint={t('bankAccounts.start.hint')} required error={showMissing && !start.ok && start.code === 'empty' ? t('form.required') : undefined} />
        <DateField label={t('bankAccounts.seam')} text={seamText} onTextChange={setSeamText} hint={t('bankAccounts.seam.hint')} />
        {editing !== undefined && (
          <label className="check">
            <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />
            <span className="stack-sm">
              <strong>{t('bankAccounts.active')}</strong>
              <span className="hint">{t('bankAccounts.active.hint')}</span>
            </span>
          </label>
        )}
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </>
  );
}

function AccountDialog({ account, onClose }: { account: BankAccount | 'new' | undefined; onClose: () => void }) {
  const titleId = useId();
  return (
    <Dialog open={account !== undefined} onClose={onClose} labelledBy={titleId}>
      {account !== undefined && <AccountForm key={account === 'new' ? 'new' : account.id} account={account} titleId={titleId} onClose={onClose} />}
    </Dialog>
  );
}

/** Settings: the bank accounts, with start date and whether a CSV column mapping is saved. */
export function BankAccountsPage() {
  const { t, date } = useI18n();
  const canWrite = useCan('bank:write');
  const { accounts, isError, error, isPending } = useBankAccounts();
  const [dialog, setDialog] = useState<BankAccount | 'new' | undefined>(undefined);
  return (
    <>
      <SettingsBreadcrumb current={t('bankAccounts.title')} />
      <PageHeader
        title={t('bankAccounts.title')}
        lead={t('bankAccounts.lead')}
        actions={
          canWrite ? (
            <button type="button" className="btn btn-primary" onClick={() => setDialog('new')} data-testid="new-bank-account">
              {t('bankAccounts.new')}
            </button>
          ) : undefined
        }
      />
      <div className="stack">
        {isError && <ErrorNotice error={error} />}
        {!isPending && !isError && accounts.length > 0 && <AutoBookSwitch />}
        {isPending && !isError && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {!isPending && !isError && accounts.length === 0 && (
          <section className="card stack" aria-labelledby="bank-accounts-empty">
            <h2 id="bank-accounts-empty" className="h3">
              {t('bankAccounts.empty.title')}
            </h2>
            <p>{t('bankAccounts.empty.body')}</p>
          </section>
        )}
        {accounts.length > 0 && (
          <ul className={styles['accountList']} aria-label={t('bankAccounts.title')}>
            {accounts.map((account) => (
              <li key={account.id} className={`card ${styles['accountCard']}`} data-testid="bank-account-row">
                <div className="stack-sm">
                  <h2 className="h3">{account.name}</h2>
                  <dl className={styles['facts']}>
                    <dt>{t('bankAccounts.iban')}</dt>
                    <dd className="mono">{account.iban === null ? t('bankAccounts.noIban') : groupIban(account.iban)}</dd>
                    <dt>{t('bankAccounts.start')}</dt>
                    <dd>{date(account.startDate)}</dd>
                    <dt>{t('bankAccounts.seam')}</dt>
                    <dd data-testid="bank-account-seam">{account.seamDate === null ? t('bankAccounts.seam.none') : date(account.seamDate)}</dd>
                    <dt>{t('bankAccounts.state')}</dt>
                    <dd>{account.active ? t('bankAccounts.state.active') : t('bankAccounts.state.inactive')}</dd>
                    <dt>{t('bankAccounts.mapping')}</dt>
                    <dd>{hasSavedMapping(account) ? t('bankAccounts.mapping.saved') : t('bankAccounts.mapping.none')}</dd>
                  </dl>
                  {account.iban !== null && <BankConnectEntry account={account} back="bank-accounts" />}
                </div>
                {canWrite && (
                  <div>
                    <button type="button" className="btn btn-sm" onClick={() => setDialog(account)} aria-label={t('bankAccounts.editLabel', { name: account.name })}>
                      {t('bankAccounts.editButton')}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <AccountDialog account={dialog} onClose={() => setDialog(undefined)} />
    </>
  );
}

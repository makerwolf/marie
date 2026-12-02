import { useState, type FormEvent } from 'react';
import { useCommandMutation } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Field, TextField } from '../../ui/Field';
import type { Draft } from './importModel';
import { useBankMapping, useRefreshImport } from './importQueries';
import { PlanGate, SaveBar, SavedState, type SaveMutation } from './MappingParts';
import { UnsavedGuard } from './UnsavedGuard';
import styles from './Import.module.css';

type BankData = CommandOutput<'import_draft.bank_mapping'>;
type Target = '' | 'bank_account' | 'cash' | 'none';

interface AccountForm {
  readonly target: Target;
  readonly bankName: string;
  readonly bankIban: string;
  readonly seamText: string;
}

const initialOf = (data: BankData): Record<string, AccountForm> =>
  Object.fromEntries(
    data.mapping.checkAccounts.map((account) => [
      account.id,
      { target: account.target ?? '', bankName: account.bankAccount.name ?? '', bankIban: account.bankAccount.iban ?? '', seamText: isoToInput(account.seamDate) },
    ]),
  );

function BankForm({ data, canWrite, mutation }: { data: BankData; canWrite: boolean; mutation: SaveMutation }) {
  const { t, date, number } = useI18n();
  const initial = initialOf(data);
  const [forms, setForms] = useState<Record<string, AccountForm>>(initial);
  const [showErrors, setShowErrors] = useState(false);
  const dirty = JSON.stringify(forms) !== JSON.stringify(initial);
  const change = (id: string, patch: Partial<AccountForm>): void => setForms((current) => ({ ...current, [id]: { ...(current[id] as AccountForm), ...patch } }));
  const accounts = data.mapping.checkAccounts;
  // A seam date that is typed but cannot be read is never sent: the server would store it and refuse it later with a code the person cannot place.
  const unreadable = accounts.some((account) => {
    const form = forms[account.id] as AccountForm;
    return form.target === 'bank_account' && form.seamText.trim() !== '' && !parseDateText(form.seamText).ok;
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowErrors(true);
    if (unreadable) return;
    mutation.mutate({
      version: 1,
      until: data.mapping.until,
      checkAccounts: accounts.map((account) => {
        const form = forms[account.id] as AccountForm;
        const seam = parseDateText(form.seamText);
        return {
          id: account.id,
          name: account.name,
          iban: account.iban,
          type: account.type,
          transactionsBeforeUntil: account.transactionsBeforeUntil,
          firstTransaction: account.firstTransaction,
          lastTransaction: account.lastTransaction,
          target: form.target === '' ? null : form.target,
          bankAccount: { name: form.bankName.trim() === '' ? null : form.bankName.trim(), iban: form.bankIban.trim() === '' ? null : form.bankIban.trim() },
          seamDate: seam.ok ? seam.iso : null,
        };
      }),
    });
  };

  return (
    <form className="stack" onSubmit={submit} noValidate data-testid="import-bank-form">
      {accounts.length === 0 && <p className="muted">{t('import.bank.none')}</p>}
      <ul className={styles['blocks']}>
        {accounts.map((account) => {
          const form = forms[account.id] as AccountForm;
          const titleId = `import-bank-${account.id}`;
          const isBank = form.target === 'bank_account';
          return (
            <li key={account.id}>
              <section className={styles['block']} aria-labelledby={titleId}>
                <div className="stack-sm">
                  <h3 id={titleId} className="h4">
                    {account.name ?? t('import.bank.noName')}
                  </h3>
                  <dl className={styles['facts']}>
                    <dt>{t('import.bank.iban')}</dt>
                    <dd>{account.iban ?? t('import.bank.noIban')}</dd>
                    <dt>{t('import.bank.type')}</dt>
                    <dd>{account.type ?? '–'}</dd>
                    <dt>{t('import.bank.transactions')}</dt>
                    <dd>
                      {account.transactionsBeforeUntil === 0
                        ? t('import.bank.transactions.none', { until: date(data.mapping.until) })
                        : t('import.bank.transactions.range', {
                            count: number(account.transactionsBeforeUntil),
                            from: account.firstTransaction === null ? '–' : date(account.firstTransaction),
                            to: account.lastTransaction === null ? '–' : date(account.lastTransaction),
                          })}
                    </dd>
                  </dl>
                </div>
                <Field label={t('import.bank.target')}>
                  {(aria) => (
                    <select className="select" {...aria} value={form.target} disabled={!canWrite} onChange={(event) => change(account.id, { target: event.target.value as Target })}>
                      <option value="">{t('import.bank.target.undecided')}</option>
                      <option value="bank_account">{t('import.bank.target.bank_account')}</option>
                      <option value="cash">{t('import.bank.target.cash')}</option>
                      <option value="none">{t('import.bank.target.none')}</option>
                    </select>
                  )}
                </Field>
                {form.target === 'cash' && <p className="hint">{t('import.bank.cash.hint')}</p>}
                {form.target === 'none' && <p className="hint">{t('import.bank.none.hint')}</p>}
                {isBank && (
                  <div className={styles['fields']}>
                    <TextField label={t('import.bank.bankName')} name={`bankName-${account.id}`} value={form.bankName} readOnly={!canWrite} maxLength={200} onChange={(event) => change(account.id, { bankName: event.target.value })} />
                    <TextField label={t('import.bank.bankIban')} name={`bankIban-${account.id}`} value={form.bankIban} readOnly={!canWrite} autoComplete="off" spellCheck={false} onChange={(event) => change(account.id, { bankIban: event.target.value })} />
                    <DateField
                      label={t('import.bank.seam')}
                      text={form.seamText}
                      onTextChange={(text) => change(account.id, { seamText: text })}
                      hint={t('import.bank.seam.hint')}
                      readOnly={!canWrite}
                      max={data.mapping.until}
                      error={showErrors && form.seamText.trim() !== '' && !parseDateText(form.seamText).ok ? t('import.bank.seam.invalid') : undefined}
                    />
                  </div>
                )}
              </section>
            </li>
          );
        })}
      </ul>
      <SaveBar canWrite={canWrite} dirty={dirty} mutation={mutation} localError={showErrors && unreadable ? t('import.bank.seam.invalid') : undefined} />
      <UnsavedGuard dirty={dirty} />
    </form>
  );
}

function useSaveBank(draft: Draft) {
  const refresh = useRefreshImport();
  const save = useCommandMutation('import_draft.set_bank_mapping', { onSuccess: () => refresh(), onError: () => refresh() });
  return { mutate: (mapping: Record<string, unknown>) => save.mutate({ mapping, expectedVersion: draft.draft?.version ?? 0 }), isPending: save.isPending, isSuccess: save.isSuccess, error: save.error };
}

/** Bank accounts: which check account of the old system is which bank account of MARIE, the cash box, or nothing (ADR-0022, section 5; ADR-0024, section 6). */
export function BankStep({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const { t } = useI18n();
  const ready = draft.plan.state === 'ready';
  const read = useBankMapping(ready);
  const mutation = useSaveBank(draft);
  return (
    <div className="stack">
      <p className="muted">{t('import.bank.lead')}</p>
      <PlanGate draft={draft}>
        {read.isError && <ErrorNotice error={read.error} />}
        {read.data === undefined && !read.isError && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {read.data !== undefined && (
          <>
            <SavedState state={read.data.state} problems={read.data.problems} rows={draft.mappings.bank.rows} />
            {/* Rebuilt when what the server holds changes, so the form always starts from the saved state. */}
            <BankForm key={JSON.stringify(read.data.mapping)} data={read.data} canWrite={canWrite} mutation={mutation} />
          </>
        )}
      </PlanGate>
    </div>
  );
}

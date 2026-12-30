import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { callCommand, type CommandInput } from '../../api/client';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Combobox, type ComboOption } from '../../ui/Combobox';
import styles from './BookingFile.module.css';
import { isOpen, numberOptions, type AssignableAccount, type BookingFileState } from './bookingFileModel';

type Assignment = CommandInput<'booking_file.assign'>['assignments'][number];

function Row({ account, options, editable, busy, assign }: { account: AssignableAccount; options: readonly ComboOption[]; editable: boolean; busy: boolean; assign: (assignments: Assignment[]) => void }) {
  const { t } = useI18n();
  const proposal = options.find((option) => option.value === String(account.proposal));
  const numberOf = (value: string | null): number | null => (value === null ? null : Number(value));
  return (
    <li className={styles['row']} data-testid="assignment-row">
      <div className="stack-sm">
        <strong>{account.name}</strong>
        <span className="muted">
          {t('bookingFile.assign.lines', { count: account.lines })}
          {account.vat && ` ${t('bookingFile.assign.vat')}`}
        </span>
      </div>
      <div className="stack-sm">
        <Combobox
          label={t('bookingFile.assign.number', { account: account.name })}
          options={options}
          value={account.number === null ? null : String(account.number)}
          disabled={!editable || busy}
          placeholder={t('bookingFile.assign.placeholder')}
          {...(account.lostNumber !== null && { error: t('bookingFile.assign.lost', { number: String(account.lostNumber) }) })}
          onChange={(value) => assign([{ accountId: account.accountId, taxCode: null, number: numberOf(value) }])}
        />
        {proposal !== undefined && editable && (
          <p className={styles['proposal']}>
            <span>{t('bookingFile.assign.proposal', { account: proposal.label })}</span>
            <button type="button" className="btn btn-sm" disabled={busy} aria-label={t('bookingFile.assign.take.label', { account: account.name })} onClick={() => assign([{ accountId: account.accountId, taxCode: null, number: account.proposal }])}>
              {t('bookingFile.assign.take')}
            </button>
          </p>
        )}
        {account.taxCodes.length > 0 && (
          <details open={account.taxCodes.some((code) => code.number !== null)}>
            <summary>{t('bookingFile.assign.byTax')}</summary>
            <div className={styles['codes']}>
              {account.taxCodes.map((code) => (
                <Combobox
                  key={code.taxCode}
                  label={t('bookingFile.assign.byTax.label', { account: account.name, code: code.label })}
                  options={options}
                  value={code.number === null ? null : String(code.number)}
                  disabled={!editable || busy}
                  placeholder={t('bookingFile.assign.byTax.placeholder')}
                  onChange={(value) => assign([{ accountId: account.accountId, taxCode: code.taxCode, number: numberOf(value) }])}
                />
              ))}
            </div>
          </details>
        )}
      </div>
    </li>
  );
}

/** Which number of the office's chart stands for each account of MARIE. Every choice is stored at once. */
export function Assignments({ state, editable }: { state: BookingFileState; editable: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [onlyOpen, setOnlyOpen] = useState(false);
  const options = useMemo(() => numberOptions(state.chartAccounts), [state.chartAccounts]);
  const save = useMutation({
    mutationFn: (assignments: Assignment[]) => callCommand('booking_file.assign', { assignments }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'booking_file.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'booking_file.preview'] });
    },
  });
  const open = state.accounts.filter(isOpen);
  const proposed = state.accounts.flatMap((account): Assignment[] => (account.proposal === null || account.vat ? [] : [{ accountId: account.accountId, taxCode: null, number: account.proposal }]));
  const shown = onlyOpen ? open : state.accounts;
  if (state.accounts.length === 0) return <p>{t('bookingFile.assign.none')}</p>;
  return (
    <div className="stack">
      <p>{t('bookingFile.assign.lead')}</p>
      <p role="status" data-testid="assignments-open">
        <strong>{open.length === 0 ? t('bookingFile.assign.complete') : t('bookingFile.assign.open', { count: open.length })}</strong>
      </p>
      {editable && proposed.length > 1 && (
        <div className="stack-sm">
          <div>
            <button type="button" className="btn" disabled={save.isPending} onClick={() => save.mutate(proposed)}>
              {t('bookingFile.assign.takeAll', { count: proposed.length })}
            </button>
          </div>
          <p className="hint">{t('bookingFile.assign.takeAll.hint')}</p>
        </div>
      )}
      <label className="check">
        <input type="checkbox" checked={onlyOpen} onChange={(event) => setOnlyOpen(event.target.checked)} />
        <span>{t('bookingFile.assign.onlyOpen')}</span>
      </label>
      {save.isError && <ErrorNotice error={save.error} />}
      <ul className={styles['rows']}>
        {shown.map((account) => (
          <Row key={account.accountId} account={account} options={options} editable={editable} busy={save.isPending} assign={(assignments) => save.mutate(assignments)} />
        ))}
      </ul>
    </div>
  );
}

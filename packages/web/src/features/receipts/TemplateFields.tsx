import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useId, useMemo, useState, type ChangeEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useOwedContext } from './useOwedContext';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import { AmountBlock } from './AmountBlock';
import { deriveInputOf, needsConfirmation, readPickedFile, taxesOf, type Problems, type SeriesKind, type TemplateForm } from './seriesForm';
import styles from './Series.module.css';
import { useTaxCodes } from './taxCodes';
import { useDebounced } from './useDebounced';
import type { Derived } from './reviewForm';

const ACCEPT = 'application/pdf,image/png,image/jpeg,application/xml,text/xml,.pdf,.png,.jpg,.jpeg,.xml';

export interface TemplateData {
  readonly derived: Derived | undefined;
  readonly pending: boolean;
  readonly accounts: readonly { id: string; key: string; name: string; defaultTaxCode: string | null }[];
  readonly accountsLoading: boolean;
}

/** The server's calculation of the lines of a template and the categories to choose from; the page builds its command from them. */
export function useTemplateData(form: TemplateForm, on: string): TemplateData & { taxCodes: ReturnType<typeof useTaxCodes>['codes'] } {
  const typed = form.currency.trim().toUpperCase();
  const currency = /^[A-Z]{3}$/u.test(typed) ? typed : 'EUR';
  const taxCodes = useTaxCodes(on).codes;
  const text = JSON.stringify(deriveInputOf(form.lines, on, currency));
  const debounced = useDebounced(text, 300);
  const derive = useQuery({
    queryKey: ['command', 'receipt.derive_amounts', debounced],
    queryFn: ({ signal }) => callCommand('receipt.derive_amounts', JSON.parse(debounced) as Parameters<typeof callCommand<'receipt.derive_amounts'>>[1], { signal }),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const accountsQuery = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const accounts = useMemo(
    () => (accountsQuery.data?.accounts ?? []).filter((account) => account.kind === 'expense').map((account) => ({ id: account.id, key: account.key, name: account.name, defaultTaxCode: account.defaultTaxCode })),
    [accountsQuery.data],
  );
  return { derived: derive.data, pending: debounced !== text || derive.isFetching, accounts, accountsLoading: accountsQuery.isPending, taxCodes };
}

/**
 * The template of a series: supplier, payment hint, due days and the lines (the amount block of the receipt review), and for a document
 * for all periods the document and what it must show. Used by the new series, a new version and the template of an imported series.
 */
export function TemplateFields({
  form,
  onForm,
  data,
  kind,
  errors,
  disabled = false,
  fileOptional = false,
  confirmWhenNeeded = true,
  confirmed,
  onConfirmed,
  noteId,
}: {
  form: TemplateForm;
  onForm: (form: TemplateForm) => void;
  data: TemplateData & { taxCodes: ReturnType<typeof useTaxCodes>['codes'] };
  kind: SeriesKind | null;
  errors: Problems;
  disabled?: boolean;
  /** A new version may leave out the document (the earlier one holds; a hint says what that means). */
  fileOptional?: boolean;
  /** False: the confirmation is not asked for (a new version without a new document). */
  confirmWhenNeeded?: boolean;
  confirmed: boolean;
  onConfirmed: (value: boolean) => void;
  noteId?: string;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const fileId = useId();
  const owed = useOwedContext();
  const confirmId = useId();
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const set = (change: Partial<TemplateForm>): void => onForm({ ...form, ...change });
  const message = (key: string | undefined): string | undefined => (key === undefined ? undefined : i18n.has(key) ? i18n.t(key as 'form.required') : key);
  const lineErrors: Record<string, string> = {};
  for (const [field, key] of Object.entries(errors)) if (field.startsWith('line.')) lineErrors[field] = message(key) ?? key;
  const standing = kind === 'standing';
  const confirmNeeded = confirmWhenNeeded && needsConfirmation(kind, taxesOf(data.derived));

  const pick = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (chosen === undefined) return;
    try {
      set({ file: await readPickedFile(chosen) });
      setFileError(undefined);
    } catch {
      setFileError(t('series.form.file.unreadable'));
    }
  };

  return (
    <div className="stack">
      <fieldset className={styles['group']} disabled={disabled}>
        <legend className="h3">{t('series.form.template')}</legend>
        <p className="muted">{t('series.form.template.lead')}</p>
        <div className={styles['grid']}>
          <TextField label={t('review.supplier')} value={form.supplierName} onChange={(event) => set({ supplierName: event.target.value })} error={message(errors['supplierName'])} autoComplete="off" name="supplierName" />
          <TextField label={t('review.supplierVatId')} value={form.supplierVatId} onChange={(event) => set({ supplierVatId: event.target.value })} autoComplete="off" spellCheck={false} name="supplierVatId" />
          <TextField label={t('review.currency')} value={form.currency} onChange={(event) => set({ currency: event.target.value })} error={message(errors['currency'])} hint={t('review.currency.hint')} autoComplete="off" spellCheck={false} maxLength={3} name="currency" />
          <TextField label={t('review.iban')} value={form.iban} onChange={(event) => set({ iban: event.target.value })} hint={t('series.form.iban.hint')} autoComplete="off" spellCheck={false} name="iban" />
          <TextField label={t('review.paymentReference')} value={form.paymentReference} onChange={(event) => set({ paymentReference: event.target.value })} autoComplete="off" name="paymentReference" />
          <TextField label={t('series.form.dueDays')} value={form.dueDays} onChange={(event) => set({ dueDays: event.target.value })} error={message(errors['dueDays'])} hint={t('series.form.dueDays.hint')} inputMode="numeric" autoComplete="off" name="dueDays" />
        </div>
      </fieldset>

      <fieldset className={styles['group']} disabled={disabled}>
        <legend className="visually-hidden">{t('amounts.title')}</legend>
        <AmountBlock
          lines={form.lines}
          onLines={(lines) => set({ lines })}
          override={{ open: false, net: '', tax: '', gross: '' }}
          onOverride={() => undefined}
          hideOverride
          descriptions
          owed={owed}
          derived={data.derived}
          pending={data.pending}
          accounts={data.accounts}
          accountsLoading={data.accountsLoading}
          taxCodes={data.taxCodes}
          currency={/^[A-Za-z]{3}$/u.test(form.currency.trim()) ? form.currency.trim().toUpperCase() : 'EUR'}
          disabled={disabled}
          showMissing
          errors={lineErrors}
          warnings={{}}
        />
      </fieldset>

      {standing && (
        <fieldset className={styles['group']} disabled={disabled} data-testid="standing-document">
          <legend className="h3">{t('series.form.file')}</legend>
          <Alert kind="info" live={false}>
            <span id={noteId}>{t('series.standing.note')}</span>
          </Alert>
          <p className="hint" data-testid="standing-sources">
            {t('series.standing.sources')}
          </p>
          <div className="field">
            <label htmlFor={fileId}>{fileOptional ? t('series.form.file.newLabel') : t('series.form.file.label')}</label>
            <input
              id={fileId}
              className="input"
              type="file"
              accept={ACCEPT}
              onChange={(event) => void pick(event)}
              {...(errors['file'] !== undefined || fileError !== undefined ? { 'aria-invalid': true, 'aria-describedby': `${fileId}-error` } : {})}
              data-testid="template-file"
            />
            {form.file !== null && (
              <p data-testid="template-file-name">
                {form.file.name}{' '}
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => set({ file: null })}>
                  {t('series.form.file.remove')}
                </button>
              </p>
            )}
            {(errors['file'] !== undefined || fileError !== undefined) && (
              <div className="field-error" id={`${fileId}-error`}>
                {fileError ?? message(errors['file'])}
              </div>
            )}
          </div>
          {confirmNeeded && (
            <div className="field">
              <label className="check" htmlFor={confirmId}>
                <input id={confirmId} type="checkbox" checked={confirmed} onChange={(event) => onConfirmed(event.target.checked)} {...(errors['confirmed'] !== undefined && { 'aria-invalid': true, 'aria-describedby': `${confirmId}-error` })} data-testid="standing-confirm" />
                <span>{t('series.form.confirm')}</span>
              </label>
              {errors['confirmed'] !== undefined && (
                <div className="field-error" id={`${confirmId}-error`}>
                  {message(errors['confirmed'])}
                </div>
              )}
            </div>
          )}
        </fieldset>
      )}
    </div>
  );
}

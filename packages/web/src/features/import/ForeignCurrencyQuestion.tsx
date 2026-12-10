import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import type { Draft } from './importModel';
import { useRefreshImport } from './importQueries';

/** ADR-0041, section 3: the question about foreign-currency vouchers of open years; no preselection, saved on choosing. */
export function ForeignCurrencyQuestion({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const { t } = useI18n();
  const refresh = useRefreshImport();
  const save = useCommandMutation('import_draft.set_foreign_currency', { onSuccess: () => refresh() });
  const value = draft.scope.foreignCurrencyOpenYears;
  const options = [
    { id: 'as_booked', label: t('import.scope.foreign.asBooked'), hint: t('import.scope.foreign.asBooked.hint') },
    { id: 'marie', label: t('import.scope.foreign.marie'), hint: t('import.scope.foreign.marie.hint') },
  ] as const;
  return (
    <fieldset className="stack-sm" data-testid="import-foreign-currency">
      <legend>{t('import.scope.foreign.legend')}</legend>
      <p className="hint">{t('import.scope.foreign.lead')}</p>
      {save.error !== null && <ErrorNotice error={save.error} />}
      {options.map((option) => (
        <label key={option.id} className="choice">
          <input type="radio" name="import-foreign-currency" value={option.id} checked={value === option.id} disabled={!canWrite || save.isPending} onChange={() => save.mutate({ foreignCurrencyOpenYears: option.id })} />
          <span className="stack-sm">
            <strong>{option.label}</strong>
            <span className="hint">{option.hint}</span>
          </span>
        </label>
      ))}
      <p className="hint">{t('import.scope.foreign.fees')}</p>
      {value === null && <div className="field-error">{t('import.scope.foreign.missing')}</div>}
      {save.isSuccess && <p role="status" className="hint">{t('import.scope.foreign.saved')}</p>}
    </fieldset>
  );
}

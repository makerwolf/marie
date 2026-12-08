import { useState, type FormEvent } from 'react';
import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { TextField } from '../../ui/Field';
import { list, num, type Draft } from './importModel';
import { useImportPreview, useRefreshImport } from './importQueries';
import { UnsavedGuard } from './UnsavedGuard';
import styles from './Import.module.css';

type Choice = '' | 'year' | 'none';

/** The year as typed: four digits, nothing else. */
export const parseYear = (text: string): number | undefined => (/^\d{4}$/u.test(text.trim()) ? Number(text.trim()) : undefined);

function YearCounts({ draft }: { draft: Draft }) {
  const { t, number } = useI18n();
  const ready = draft.plan.state === 'ready';
  const preview = useImportPreview(ready);
  if (!ready) return <p className="muted">{t('import.scope.counts.waiting')}</p>;
  if (preview.isError) return <ErrorNotice error={preview.error} />;
  if (preview.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const years = list(preview.data.report.planned['years']);
  return (
    <div className="table-wrap" role="region" tabIndex={0} aria-label={t('import.report.years.caption')}>
      <table>
        <caption className="visually-hidden">{t('import.report.years.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('import.report.years.year')}</th>
            <th scope="col">{t('import.report.years.mode')}</th>
            <th scope="col" className="num">
              {t('import.report.years.receipts')}
            </th>
            <th scope="col" className="num">
              {t('import.report.years.entries')}
            </th>
            <th scope="col" className="num">
              {t('import.report.years.documentsLater')}
            </th>
          </tr>
        </thead>
        <tbody>
          {years.map((year) => (
            <tr key={String(year['year'])}>
              <th scope="row">{String(year['year'])}</th>
              <td>{year['mode'] === 'closed' ? t('import.report.years.mode.closed') : t('import.report.years.mode.open')}</td>
              <td className="num">{number(num(year['receipts']) ?? 0)}</td>
              <td className="num">{number(num(year['entries']) ?? 0)}</td>
              <td className="num">{number(num(year['documentsLater']) ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** ADR-0041, section 3: the question about foreign-currency vouchers of open years; no preselection, saved on choosing. */
function ForeignCurrencyQuestion({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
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

export function ScopeStep({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const { t } = useI18n();
  const refresh = useRefreshImport();
  const scope = draft.scope;
  // No default: nothing is chosen until the draft says the person chose (`closedThroughChosen`).
  const [cutoverText, setCutoverText] = useState(isoToInput(scope.cutoverDate));
  const [choice, setChoice] = useState<Choice>(!scope.closedThroughChosen ? '' : scope.closedThroughYear === null ? 'none' : 'year');
  const initialYearText = scope.closedThroughYear === null ? '' : String(scope.closedThroughYear);
  const initialChoice: Choice = !scope.closedThroughChosen ? '' : scope.closedThroughYear === null ? 'none' : 'year';
  const [yearText, setYearText] = useState(initialYearText);
  const [assumeBaseCurrency, setAssumeBaseCurrency] = useState(scope.assumeBaseCurrency);
  const dirty = canWrite && (cutoverText !== isoToInput(scope.cutoverDate) || choice !== initialChoice || (choice === 'year' && yearText !== initialYearText) || assumeBaseCurrency !== scope.assumeBaseCurrency);
  const [showMissing, setShowMissing] = useState(false);
  const save = useCommandMutation('import_draft.set_scope', { onSuccess: () => refresh() });

  const cutover = parseDateText(cutoverText);
  const year = parseYear(yearText);
  const complete = cutover.ok && (choice === 'none' || (choice === 'year' && year !== undefined));

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowMissing(true);
    if (!cutover.ok || !complete) return;
    save.mutate({ cutoverDate: cutover.iso, closedThroughYear: choice === 'year' ? (year as number) : null, assumeBaseCurrency });
  };

  return (
    <div className="stack">
      <p className="muted">{t('import.scope.lead')}</p>
      <Alert kind="warn" title={t('import.scope.warning.title')} live={false}>
        <span>{t('import.scope.warning.body')}</span>
      </Alert>
      <form className="stack" onSubmit={submit} noValidate data-testid="import-scope-form">
        {save.error !== null && <ErrorNotice error={save.error} />}
        {save.isSuccess && <Alert kind="ok">{t('import.scope.saved')}</Alert>}
        <DateField
          label={t('import.scope.cutover')}
          text={cutoverText}
          onTextChange={setCutoverText}
          hint={t('import.scope.cutover.hint')}
          required
          readOnly={!canWrite}
          error={showMissing && !cutover.ok && cutover.code === 'empty' ? t('form.required') : undefined}
        />
        <fieldset className="stack-sm">
          <legend>{t('import.scope.closed.legend')}</legend>
          <p className="hint">{t('import.scope.closed.hint')}</p>
          <label className="choice">
            <input type="radio" name="import-closed" value="year" checked={choice === 'year'} disabled={!canWrite} onChange={() => setChoice('year')} />
            <span className="stack-sm">
              <strong>{t('import.scope.closed.year')}</strong>
              <span className="hint">{t('import.scope.closed.yearHint')}</span>
            </span>
          </label>
          {choice === 'year' && (
            <div className={styles['yearInput']}>
              <TextField
                label={t('import.scope.closed.yearField')}
                name="closedThroughYear"
                inputMode="numeric"
                maxLength={4}
                value={yearText}
                readOnly={!canWrite}
                onChange={(event) => setYearText(event.target.value)}
                error={showMissing && year === undefined ? t('import.scope.yearInvalid') : undefined}
              />
            </div>
          )}
          <label className="choice">
            <input type="radio" name="import-closed" value="none" checked={choice === 'none'} disabled={!canWrite} onChange={() => setChoice('none')} />
            <span className="stack-sm">
              <strong>{t('import.scope.closed.none')}</strong>
              <span className="hint">{t('import.scope.closed.noneHint')}</span>
            </span>
          </label>
          {showMissing && choice === '' && <div className="field-error">{t('import.scope.choose')}</div>}
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={assumeBaseCurrency} disabled={!canWrite} onChange={(event) => setAssumeBaseCurrency(event.target.checked)} />
          <span className="stack-sm">
            <span>{t('import.scope.currency')}</span>
            <span className="hint">{t('import.scope.currency.hint')}</span>
          </span>
        </label>
        {canWrite && (
          <div>
            <button type="submit" className="btn btn-primary" disabled={save.isPending}>
              {t('import.scope.save')}
            </button>
          </div>
        )}
        <UnsavedGuard dirty={dirty} />
      </form>
      {scope.foreignCurrencyNeeded && <ForeignCurrencyQuestion draft={draft} canWrite={canWrite} />}
      <section className="stack-sm" aria-labelledby="import-year-counts">
        <h3 id="import-year-counts" className="h4">
          {t('import.scope.counts.title')}
        </h3>
        <p className="muted">{t('import.scope.counts.lead')}</p>
        <YearCounts draft={draft} />
      </section>
    </div>
  );
}

import { useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { Combobox, type ComboOption } from '../../ui/Combobox';
import { Field } from '../../ui/Field';
import type { MappingState } from './importModel';
import { reasonText } from './importModel';
import { SaveBar, SavedState, type SaveMutation } from './MappingParts';
import { UnsavedGuard } from './UnsavedGuard';
import styles from './Import.module.css';

export type RowState = 'undecided' | 'decided' | 'invalid';
export type RowTarget = 'receipt' | 'not_an_expense' | 'tax_office_vat';

export interface OptionCategory {
  readonly key: string;
  readonly label: string | null;
  /** Plain-language examples of what belongs to the category; shown under the name and searched. */
  readonly examples: string | null;
  /** The tax code the chart gives the category by default; chosen with the category when it is offered and the person has not chosen a code of their own. */
  readonly defaultTaxCodeKey?: string | null;
}
export interface OptionTax {
  readonly key: string;
  readonly ratePercent: number | null;
  readonly reverseCharge: boolean;
  readonly label: string | null;
}

/** One combination as both mapping forms see it: what the server read gives, in one shape. */
export interface CombinationRow {
  /** Identity of the combination within the form. */
  readonly id: string;
  readonly title: string;
  readonly facts: readonly { readonly label: string; readonly value: string }[];
  /** The fields of the row as the set command expects them (the target, category and tax code key are put on top). */
  readonly payload: Record<string, unknown>;
  /** Only booking accounts have a target; issued invoices are always income. */
  readonly hasTarget: boolean;
  readonly target: RowTarget;
  readonly category: string | null;
  readonly taxCodeKey: string | null;
  readonly state: RowState;
  readonly problems: readonly string[];
  readonly categories: readonly OptionCategory[];
  readonly taxCodes: readonly OptionTax[];
  /** A vehicle account booked at 0 %: the screen points out that the receipt probably shows tax that is not deductible. */
  readonly vehicleZeroRate?: boolean;
}

export interface CombinationsData {
  readonly state: MappingState;
  readonly problems: readonly { code: string; count: number }[];
  readonly savedRows: number | null;
  readonly until: string;
  readonly closedThroughYear: number | null;
  readonly rows: readonly CombinationRow[];
}

interface Choice {
  readonly target: RowTarget;
  readonly category: string | null;
  readonly taxCodeKey: string | null;
}

const choiceOf = (row: CombinationRow): Choice => ({ target: row.target, category: row.category, taxCodeKey: row.taxCodeKey });

/** The tag of a row, as the person can read it. The server's state is what is saved; "changed" says the screen holds something else. */
function RowTag({ state, changed }: { state: RowState; changed: boolean }) {
  const { t } = useI18n();
  return (
    <span className={styles['tags']}>
      <span className={`${styles['tag']} ${styles[`tag-${state}`]}`} data-state={state}>
        {t(`import.mapping.row.${state}`)}
      </span>
      {changed && <span className={styles['tag']}>{t('import.mapping.row.changed')}</span>}
    </span>
  );
}

export function CombinationsForm({ kind, data, canWrite, mutation }: { kind: 'account' | 'invoice'; data: CombinationsData; canWrite: boolean; mutation: SaveMutation }) {
  const i18n = useI18n();
  const { t, number } = i18n;
  const initial: Record<string, Choice> = Object.fromEntries(data.rows.map((row) => [row.id, choiceOf(row)]));
  const [choices, setChoices] = useState<Record<string, Choice>>(initial);
  const [onlyUndecided, setOnlyUndecided] = useState(false);
  const dirty = JSON.stringify(choices) !== JSON.stringify(initial);
  const change = (id: string, patch: Partial<Choice>): void => setChoices((current) => ({ ...current, [id]: { ...(current[id] as Choice), ...patch } }));
  // The tax code follows the category's default while the field is empty or still holds the default of the category chosen before.
  const defaultTaxCodeOf = (row: CombinationRow, category: string | null): string | null => {
    const key = row.categories.find((entry) => entry.key === category)?.defaultTaxCodeKey ?? null;
    return key !== null && row.taxCodes.some((code) => code.key === key) ? key : null;
  };
  const chooseCategory = (row: CombinationRow, category: string | null): void => {
    const current = choices[row.id] as Choice;
    const previousDefault = defaultTaxCodeOf(row, current.category);
    const next = defaultTaxCodeOf(row, category);
    const follows = current.taxCodeKey === null || current.taxCodeKey === previousDefault;
    change(row.id, { category, ...(follows && next !== null && { taxCodeKey: next }) });
  };
  const undecided = data.rows.filter((row) => row.state === 'undecided').length;
  // The filter follows what is saved, not what is typed: a row does not jump away while the person is deciding it.
  const shown = onlyUndecided ? data.rows.filter((row) => row.state === 'undecided') : data.rows;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    mutation.mutate({
      version: 1,
      until: data.until,
      closedThrough: data.closedThroughYear,
      combinations: data.rows.map((row) => {
        const choice = choices[row.id] as Choice;
        const expense = !row.hasTarget || choice.target === 'receipt';
        return {
          ...row.payload,
          ...(row.hasTarget && { target: choice.target }),
          category: expense ? choice.category : null,
          taxCodeKey: expense ? choice.taxCodeKey : null,
        };
      }),
    });
  };

  const categoryOptions = (row: CombinationRow, current: string | null): ComboOption[] => {
    const options: ComboOption[] = row.categories.map((category) => ({ value: category.key, label: category.label ?? category.key, keywords: category.key, ...(category.examples !== null && { hint: category.examples }) }));
    // A saved value the check does not accept stays visible (and is flagged by the row's problems) until the person chooses another one.
    if (current !== null && !row.categories.some((category) => category.key === current)) options.unshift({ value: current, label: current, hint: t('import.mapping.notOffered') });
    return options;
  };
  const taxOptions = (row: CombinationRow, current: string | null): ComboOption[] => {
    const options: ComboOption[] = row.taxCodes.map((code) => ({
      value: code.key,
      label: `${code.label ?? code.key}${code.ratePercent === null ? '' : ` (${number(code.ratePercent)} %)`}`,
      keywords: code.key,
      ...(code.reverseCharge && { hint: t('import.mapping.reverseCharge') }),
    }));
    if (current !== null && !row.taxCodes.some((code) => code.key === current)) options.unshift({ value: current, label: current, hint: t('import.mapping.notOffered') });
    return options;
  };

  return (
    <form className={`stack ${styles['wide']}`} onSubmit={submit} noValidate data-testid={`import-${kind}-form`}>
      <SavedState state={data.state} problems={data.problems} rows={data.savedRows} />
      <div className="cluster">
        <label className="check">
          <input type="checkbox" checked={onlyUndecided} onChange={(event) => setOnlyUndecided(event.target.checked)} />
          <span>{t('import.mapping.filter.undecided', { count: undecided })}</span>
        </label>
      </div>
      {data.rows.length === 0 && <p className="muted">{t(kind === 'account' ? 'import.accounts.none' : 'import.invoices.none')}</p>}
      {data.rows.length > 0 && shown.length === 0 && <p className="muted">{t('import.mapping.filter.empty')}</p>}
      <ul className={styles['blocks']} aria-label={t(kind === 'account' ? 'import.accounts.list' : 'import.invoices.list')}>
        {shown.map((row) => {
          const choice = choices[row.id] as Choice;
          const changed = JSON.stringify(choice) !== JSON.stringify(initial[row.id]);
          const titleId = `import-${kind}-${row.id.replace(/[^A-Za-z0-9_-]/gu, '_')}`;
          const expense = !row.hasTarget || choice.target === 'receipt';
          // The examples of the chosen category stay readable under the field: the category is the main decision of the row.
          const chosenExamples = row.categories.find((category) => category.key === choice.category)?.examples ?? null;
          return (
            <li key={row.id}>
              <section className={styles['block']} aria-labelledby={titleId} data-state={row.state}>
                <div className="stack-sm">
                  <div className={styles['blockHead']}>
                    <h3 id={titleId} className="h4">
                      {row.title}
                    </h3>
                    <RowTag state={row.state} changed={changed} />
                  </div>
                  <dl className={styles['facts']}>
                    {row.facts.map((fact) => (
                      <div key={fact.label} style={{ display: 'contents' }}>
                        <dt>{fact.label}</dt>
                        <dd>{fact.value}</dd>
                      </div>
                    ))}
                  </dl>
                  {row.problems.length > 0 && (
                    <ul className={`${styles['list']} ${styles['problems']}`}>
                      {row.problems.map((code) => (
                        <li key={code}>
                          {reasonText(i18n, code)} <code className={styles['code']}>{code}</code>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className={styles['fields']} data-target={row.hasTarget ? 'yes' : 'no'}>
                  {row.hasTarget && (
                    <Field label={t('import.accounts.target')}>
                      {(aria) => (
                        <select className="select" {...aria} value={choice.target} disabled={!canWrite} onChange={(event) => change(row.id, { target: event.target.value as RowTarget })}>
                          <option value="receipt">{t('import.accounts.target.receipt')}</option>
                          <option value="not_an_expense">{t('import.accounts.target.not_an_expense')}</option>
                          <option value="tax_office_vat">{t('import.accounts.target.tax_office_vat')}</option>
                        </select>
                      )}
                    </Field>
                  )}
                  {expense && (
                    <>
                      <Combobox label={t('import.mapping.category')} options={categoryOptions(row, choice.category)} value={choice.category} onChange={(value) => chooseCategory(row, value)} disabled={!canWrite} placeholder={t('import.mapping.choose')} {...(chosenExamples !== null && { hint: chosenExamples })} />
                      <Combobox label={t('import.mapping.taxCode')} options={taxOptions(row, choice.taxCodeKey)} value={choice.taxCodeKey} onChange={(value) => change(row.id, { taxCodeKey: value })} disabled={!canWrite} placeholder={t('import.mapping.choose')} />
                    </>
                  )}
                  {expense && row.vehicleZeroRate === true && (
                    <p className="hint" data-testid="import-vehicle-zero-rate">
                      {t('import.mapping.vehicleZeroRate')}
                    </p>
                  )}
                  {!expense && <p className="hint">{t(choice.target === 'tax_office_vat' ? 'import.accounts.target.tax_office_vat.hint' : 'import.accounts.target.not_an_expense.hint')}</p>}
                </div>
              </section>
            </li>
          );
        })}
      </ul>
      <SaveBar canWrite={canWrite} dirty={dirty} mutation={mutation} />
      <UnsavedGuard dirty={dirty} />
    </form>
  );
}

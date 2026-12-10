import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { Combobox, type ComboOption } from '../../ui/Combobox';
import { Field } from '../../ui/Field';
import type { MappingState } from './importModel';
import { reasonText } from './importModel';
import { SaveBar, SavedState, type SaveMutation } from './MappingParts';
import { PositionsDialog, type PositionsIdentity } from './PositionsDialog';
import { UnsavedGuard } from './UnsavedGuard';
import styles from './Import.module.css';

export type RowState = 'undecided' | 'proposal' | 'decided' | 'invalid';
export type RowTarget = 'receipt' | 'not_an_expense' | 'tax_office_vat' | 'private' | 'income_tax' | 'expense_refund';
/** Where the value of a row came from (ADR-0038). */
export type RowOrigin = 'standard' | 'rule' | 'agent' | 'person';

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
  /** `income`: the row of a revenue voucher (an income receipt), shown apart from the others under its own heading (ADR-0045 slice 4). */
  readonly section?: 'income';
  readonly title: string;
  readonly facts: readonly { readonly label: string; readonly value: string }[];
  /** The fields of the row as the set command expects them (the target, category, tax code key and origin are put on top). */
  readonly payload: Record<string, unknown>;
  /** Only booking accounts have a target; issued invoices are always income. */
  readonly hasTarget: boolean;
  readonly target: RowTarget;
  readonly category: string | null;
  readonly taxCodeKey: string | null;
  /** Where the value came from, why, and whether a person confirmed it; a row that is not confirmed and has a value is a proposal. */
  readonly origin: RowOrigin;
  readonly reason: string | null;
  readonly confirmed: boolean;
  /** The proposal may be confirmed together with others of its kind. */
  readonly groupable: boolean;
  /** The proposal was computed by the server when it read the mapping and is not stored: it is sent back only once the person confirms or changes it. */
  readonly computed: boolean;
  readonly state: RowState;
  readonly problems: readonly string[];
  readonly categories: readonly OptionCategory[];
  readonly taxCodes: readonly OptionTax[];
  /** Only a row of a revenue voucher (`section` income): the lists the target `expense_refund` takes, expense categories and input tax codes (ADR-0045, expense refund target). */
  readonly refund?: { readonly categories: readonly OptionCategory[]; readonly taxCodes: readonly OptionTax[] };
  /** A vehicle account booked at 0 %: the screen points out that the receipt probably shows tax that is not deductible. */
  readonly vehicleZeroRate?: boolean;
  /** A vehicle combination: what the vehicles of the organization say for its dates (ADR-0038, section 8); `none` and `several` leave the tax code open. */
  readonly vehicle?: 'covered' | 'none' | 'several' | null;
  /** The single positions behind the row can be looked at (booking accounts only): the combination and how many there are. */
  readonly positionsView?: { readonly identity: PositionsIdentity; readonly count: number };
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
  readonly origin: RowOrigin;
  readonly reason: string | null;
  readonly confirmed: boolean;
}

const choiceOf = (row: CombinationRow): Choice => ({ target: row.target, category: row.category, taxCodeKey: row.taxCodeKey, origin: row.origin, reason: row.reason, confirmed: row.confirmed });

/** What a person's own input makes of a row: their decision. */
const PERSON = { origin: 'person', reason: null, confirmed: true } as const;

/** The target has a category and a tax code (a receipt, the refund of an expense); the other targets need nothing. */
const takesCategory = (choice: Choice): boolean => choice.target === 'receipt' || choice.target === 'expense_refund';

/** The lists a row offers for its chosen target: the refund of an expense takes the expense side's lists. */
const listsOf = (row: CombinationRow, choice: Choice): { readonly categories: readonly OptionCategory[]; readonly taxCodes: readonly OptionTax[] } =>
  choice.target === 'expense_refund' && row.refund !== undefined ? row.refund : row;

/** A row can be confirmed as it is: a receipt has a category and a tax code, the other targets need nothing. */
const complete = (row: CombinationRow, choice: Choice): boolean => !row.hasTarget || !takesCategory(choice) || (choice.category !== null && choice.taxCodeKey !== null);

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

interface Group {
  readonly key: string;
  readonly title: string;
  readonly rows: readonly CombinationRow[];
}

export function CombinationsForm({ kind, data, canWrite, mutation }: { kind: 'account' | 'invoice'; data: CombinationsData; canWrite: boolean; mutation: SaveMutation }) {
  const i18n = useI18n();
  const { t, number } = i18n;
  const initial: Record<string, Choice> = Object.fromEntries(data.rows.map((row) => [row.id, choiceOf(row)]));
  const [choices, setChoices] = useState<Record<string, Choice>>(initial);
  const [onlyUndecided, setOnlyUndecided] = useState(false);
  /** The row whose positions are shown in the dialog (a look only: nothing of the form changes). */
  const [lookingAt, setLookingAt] = useState<string | null>(null);
  const lookedAt = lookingAt === null ? undefined : data.rows.find((row) => row.id === lookingAt);
  const dirty = JSON.stringify(choices) !== JSON.stringify(initial);
  const formRef = useRef<HTMLFormElement>(null);
  const openCount = data.rows.filter((row) => !(choices[row.id] as Choice).confirmed).length;
  /** Shows the first row (in the order of the page) that is not confirmed in the form yet and puts the focus on its heading. */
  const jumpToOpen = (): void => {
    const heading = formRef.current?.querySelector<HTMLElement>('[data-confirmed="no"] h3');
    if (heading === null || heading === undefined) return;
    heading.tabIndex = -1;
    heading.scrollIntoView?.({ block: 'center' });
    heading.focus({ preventScroll: true });
  };
  /** The person changes a value: from now on it is theirs. */
  const change = (id: string, patch: Partial<Choice>): void => setChoices((current) => ({ ...current, [id]: { ...(current[id] as Choice), ...patch, ...PERSON } }));
  /** The person confirms what is proposed: the origin stays. */
  const confirm = (ids: readonly string[]): void =>
    setChoices((current) => {
      const next = { ...current };
      for (const id of ids) next[id] = { ...(current[id] as Choice), confirmed: true };
      return next;
    });
  // The tax code follows the category's default while the field is empty or still holds the default of the category chosen before.
  const defaultTaxCodeOf = (row: CombinationRow, choice: Choice, category: string | null): string | null => {
    const lists = listsOf(row, choice);
    const key = lists.categories.find((entry) => entry.key === category)?.defaultTaxCodeKey ?? null;
    return key !== null && lists.taxCodes.some((code) => code.key === key) ? key : null;
  };
  const chooseCategory = (row: CombinationRow, category: string | null): void => {
    const current = choices[row.id] as Choice;
    const previousDefault = defaultTaxCodeOf(row, current, current.category);
    const next = defaultTaxCodeOf(row, current, category);
    const follows = current.taxCodeKey === null || current.taxCodeKey === previousDefault;
    change(row.id, { category, ...(follows && next !== null && { taxCodeKey: next }) });
  };
  /**
   * The person chooses another target. The refund of an expense has its own lists (expense categories, input codes): a value of the other side is dropped; when the
   * expense row of the same account, tax type, tax set and rate has values and they are offered, they are taken over (the refund usually goes where the expense went).
   */
  const changeTarget = (row: CombinationRow, target: RowTarget): void => {
    const current = choices[row.id] as Choice;
    if ((current.target === 'expense_refund') === (target === 'expense_refund')) return change(row.id, { target });
    let category: string | null = null;
    let taxCodeKey: string | null = null;
    if (target === 'expense_refund' && row.refund !== undefined) {
      const sibling = choices[row.id.replace(/\|income$/u, '')];
      if (sibling !== undefined && sibling.target === 'receipt' && sibling.category !== null && sibling.taxCodeKey !== null && row.refund.categories.some((entry) => entry.key === sibling.category) && row.refund.taxCodes.some((code) => code.key === sibling.taxCodeKey)) {
        category = sibling.category;
        taxCodeKey = sibling.taxCodeKey;
      }
    }
    change(row.id, { target, category, taxCodeKey });
  };
  const open = (row: CombinationRow): boolean => row.state === 'undecided' || row.state === 'proposal';
  const undecided = data.rows.filter(open).length;
  // The filter follows what is saved, not what is typed: a row does not jump away while the person is deciding it.
  const shown = onlyUndecided ? data.rows.filter(open) : data.rows;
  const visible = shown.filter((row) => row.section !== 'income');
  const incomeRows = shown.filter((row) => row.section === 'income');

  // The proposals that may be confirmed together stand in groups (by the category or target they are proposed with), the others for themselves.
  // The sections follow what the server read, not what is typed or confirmed since: a row stays where it is while the person works.
  const labelOf = (row: CombinationRow, choice: Choice): string => {
    if (!row.hasTarget || takesCategory(choice)) {
      if (choice.category === null) return t('import.mapping.group.noCategory');
      const found = listsOf(row, choice).categories.find((category) => category.key === choice.category);
      return found?.label ?? choice.category;
    }
    return t(`import.accounts.target.${choice.target}`);
  };
  const groups: Group[] = [];
  const singles: CombinationRow[] = [];
  const rest: CombinationRow[] = [];
  for (const row of visible) {
    if (row.state !== 'proposal') rest.push(row);
    else if (!row.groupable) singles.push(row);
    else {
      const choice = initial[row.id] as Choice;
      const key = !row.hasTarget || takesCategory(choice) ? `category:${choice.category ?? ''}` : `target:${choice.target}`;
      const found = groups.find((group) => group.key === key);
      if (found === undefined) groups.push({ key, title: labelOf(row, choice), rows: [row] });
      else groups[groups.indexOf(found)] = { ...found, rows: [...found.rows, row] };
    }
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    mutation.mutate({
      version: 2,
      until: data.until,
      closedThrough: data.closedThroughYear,
      // A proposal that was only computed and is still not confirmed is not stored: it is computed again at the next read.
      combinations: data.rows
        .filter((row) => !(row.computed && !(choices[row.id] as Choice).confirmed))
        .map((row) => {
          const choice = choices[row.id] as Choice;
          const expense = !row.hasTarget || takesCategory(choice);
          return {
            ...row.payload,
            ...(row.hasTarget && { target: choice.target }),
            category: expense ? choice.category : null,
            taxCodeKey: expense ? choice.taxCodeKey : null,
            origin: choice.origin,
            reason: choice.reason,
            confirmed: choice.confirmed,
          };
        }),
    });
  };

  const categoryOptions = (row: CombinationRow, choice: Choice): ComboOption[] => {
    const current = choice.category;
    const lists = listsOf(row, choice);
    const options: ComboOption[] = lists.categories.map((category) => ({ value: category.key, label: category.label ?? category.key, keywords: category.key, ...(category.examples !== null && { hint: category.examples }) }));
    // A saved value the check does not accept stays visible (and is flagged by the row's problems) until the person chooses another one.
    if (current !== null && !lists.categories.some((category) => category.key === current)) options.unshift({ value: current, label: current, hint: t('import.mapping.notOffered') });
    return options;
  };
  const taxOptions = (row: CombinationRow, choice: Choice): ComboOption[] => {
    const current = choice.taxCodeKey;
    const lists = listsOf(row, choice);
    const options: ComboOption[] = lists.taxCodes.map((code) => ({
      value: code.key,
      label: `${code.label ?? code.key}${code.ratePercent === null ? '' : ` (${number(code.ratePercent)} %)`}`,
      keywords: code.key,
      ...(code.reverseCharge && { hint: t('import.mapping.reverseCharge') }),
    }));
    if (current !== null && !lists.taxCodes.some((code) => code.key === current)) options.unshift({ value: current, label: current, hint: t('import.mapping.notOffered') });
    return options;
  };

  /** Where the value came from, in plain words; never "correct": a proposal is the usual mapping, the person decides. */
  const originText = (row: CombinationRow, choice: Choice): string | null => {
    if (choice.origin === 'person') return null;
    const origin = t(`import.mapping.origin.${choice.origin}`);
    return choice.confirmed ? t('import.mapping.origin.confirmed', { origin }) : origin;
  };
  const reasonOf = (reason: string | null): string | null => {
    if (reason === null || reason === '') return null;
    const key = `import.mapping.proposalReason.${reason}`;
    return i18n.has(key) ? t(key) : reason;
  };

  const renderRow = (row: CombinationRow) => {
    const choice = choices[row.id] as Choice;
    const changed = JSON.stringify(choice) !== JSON.stringify(initial[row.id]);
    const titleId = `import-${kind}-${row.id.replace(/[^A-Za-z0-9_-]/gu, '_')}`;
    const expense = !row.hasTarget || takesCategory(choice);
    // The examples of the chosen category stay readable under the field: the category is the main decision of the row.
    const chosenExamples = listsOf(row, choice).categories.find((category) => category.key === choice.category)?.examples ?? null;
    const origin = originText(row, choice);
    const reason = reasonOf(choice.reason);
    const waiting = !choice.confirmed;
    return (
      <li key={row.id}>
        <section className={styles['block']} aria-labelledby={titleId} data-state={row.state} data-origin={choice.origin} data-confirmed={choice.confirmed ? 'yes' : 'no'}>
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
            {row.positionsView !== undefined && row.positionsView.count > 0 && (
              <div className="cluster">
                <button type="button" className="btn btn-sm" aria-haspopup="dialog" aria-label={t('import.positions.open.label', { title: row.title, count: row.positionsView.count })} onClick={() => setLookingAt(row.id)} data-testid="import-positions-open">
                  {t('import.positions.open', { count: row.positionsView.count })}
                </button>
              </div>
            )}
            {origin !== null && (
              <p className="hint" data-testid="import-row-origin">
                <strong>{origin}</strong>
                {reason !== null && <> – {reason}</>}
              </p>
            )}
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
                  <select className="select" {...aria} value={choice.target} disabled={!canWrite} onChange={(event) => changeTarget(row, event.target.value as RowTarget)}>
                    {row.section === 'income' ? (
                      <>
                        <option value="receipt">{t('import.accounts.target.receipt.income')}</option>
                        <option value="not_an_expense">{t('import.accounts.target.not_an_expense.income')}</option>
                        {row.refund !== undefined && <option value="expense_refund">{t('import.accounts.target.expense_refund')}</option>}
                      </>
                    ) : (
                      <>
                        <option value="receipt">{t('import.accounts.target.receipt')}</option>
                        <option value="not_an_expense">{t('import.accounts.target.not_an_expense')}</option>
                        <option value="tax_office_vat">{t('import.accounts.target.tax_office_vat')}</option>
                        <option value="private">{t('import.accounts.target.private')}</option>
                        <option value="income_tax">{t('import.accounts.target.income_tax')}</option>
                      </>
                    )}
                  </select>
                )}
              </Field>
            )}
            {expense && (
              <>
                <Combobox label={t('import.mapping.category')} options={categoryOptions(row, choice)} value={choice.category} onChange={(value) => chooseCategory(row, value)} disabled={!canWrite} placeholder={t('import.mapping.choose')} {...(chosenExamples !== null && { hint: chosenExamples })} />
                <Combobox label={t('import.mapping.taxCode')} options={taxOptions(row, choice)} value={choice.taxCodeKey} onChange={(value) => change(row.id, { taxCodeKey: value })} disabled={!canWrite} placeholder={t('import.mapping.choose')} />
              </>
            )}
            {expense && (row.vehicle === 'none' || row.vehicle === 'several') && choice.taxCodeKey === null && (
              <p className="hint" data-testid="import-vehicle-open">
                {t(`import.mapping.vehicle.${row.vehicle}`)}
              </p>
            )}
            {expense && row.vehicleZeroRate === true && (
              <p className="hint" data-testid="import-vehicle-zero-rate">
                {t('import.mapping.vehicleZeroRate')}
              </p>
            )}
            {expense && choice.target === 'expense_refund' && <p className="hint">{t('import.accounts.target.expense_refund.hint')}</p>}
            {!expense && row.section === 'income' && <p className="hint">{t('import.accounts.target.not_an_expense.income.hint')}</p>}
            {!expense && row.section !== 'income' && <p className="hint">{t(choice.target === 'tax_office_vat' ? 'import.accounts.target.tax_office_vat.hint' : choice.target === 'private' ? 'import.accounts.target.private.hint' : choice.target === 'income_tax' ? 'import.accounts.target.income_tax.hint' : 'import.accounts.target.not_an_expense.hint')}</p>}
            {canWrite && waiting && (
              <div className="cluster">
                <button type="button" className="btn btn-primary" disabled={!complete(row, choice)} aria-label={t('import.mapping.confirmRow.label', { title: row.title })} onClick={() => confirm([row.id])} data-testid="import-confirm-row">
                  {t('import.mapping.confirmRow')}
                </button>
                {!complete(row, choice) && <span className="muted">{t('import.mapping.confirmRow.incomplete')}</span>}
              </div>
            )}
          </div>
        </section>
      </li>
    );
  };

  return (
    <form ref={formRef} className={`stack ${styles['wide']}`} onSubmit={submit} noValidate data-testid={`import-${kind}-form`}>
      <SavedState state={data.state} problems={data.problems} rows={data.savedRows} />
      <div className="cluster">
        <label className="check">
          <input type="checkbox" checked={onlyUndecided} onChange={(event) => setOnlyUndecided(event.target.checked)} />
          <span>{t('import.mapping.filter.undecided', { count: undecided })}</span>
        </label>
      </div>
      {data.rows.length === 0 && <p className="muted">{t(kind === 'account' ? 'import.accounts.none' : 'import.invoices.none')}</p>}
      {data.rows.length > 0 && shown.length === 0 && <p className="muted">{t('import.mapping.filter.empty')}</p>}
      {(groups.length > 0 || singles.length > 0) && <p className="muted">{t('import.mapping.proposals.lead')}</p>}
      {canWrite && groups.length > 0 && <p className="muted">{t('import.mapping.confirmGroup.hint')}</p>}
      {groups.map((group) => {
        const headId = `import-${kind}-group-${group.key.replace(/[^A-Za-z0-9_-]/gu, '_')}`;
        const confirmable = group.rows.filter((row) => !(choices[row.id] as Choice).confirmed && complete(row, choices[row.id] as Choice));
        const unfinished = group.rows.filter((row) => !(choices[row.id] as Choice).confirmed && !complete(row, choices[row.id] as Choice)).length;
        return (
          <section key={group.key} className={`stack-sm ${styles['section']}`} aria-labelledby={headId} data-testid="import-proposal-group">
            <div className={styles['groupHead']}>
              <h3 id={headId} className="h4">
                {t('import.mapping.group.title', { title: group.title, count: group.rows.length })}
              </h3>
              {canWrite && (confirmable.length > 0 || unfinished > 0) && (
                <button type="button" className="btn btn-primary" disabled={confirmable.length === 0} aria-label={t('import.mapping.confirmGroup.label', { title: group.title, count: confirmable.length || unfinished })} onClick={() => confirm(confirmable.map((row) => row.id))} data-testid="import-confirm-group">
                  {t('import.mapping.confirmGroup', { count: confirmable.length || unfinished })}
                </button>
              )}
              {canWrite && confirmable.length === 0 && unfinished === 0 && (
                <span className="muted" role="status" data-testid="import-group-confirmed">
                  {t('import.mapping.group.confirmed')}
                </span>
              )}
            </div>
            {unfinished > 0 && <p className="muted">{t('import.mapping.group.unfinished', { count: unfinished })}</p>}
            <ul className={styles['blocks']} aria-label={t('import.mapping.group.list', { title: group.title })}>
              {group.rows.map(renderRow)}
            </ul>
          </section>
        );
      })}
      {singles.length > 0 && (
        <section className={`stack-sm ${styles['section']}`} aria-labelledby={`import-${kind}-singles`} data-testid="import-proposal-singles">
          <h3 id={`import-${kind}-singles`} className="h4">
            {t('import.mapping.singles.title', { count: singles.length })}
          </h3>
          <p className="muted">{t('import.mapping.singles.lead')}</p>
          <ul className={styles['blocks']} aria-label={t('import.mapping.singles.list')}>
            {singles.map(renderRow)}
          </ul>
        </section>
      )}
      <ul className={`${styles['blocks']}${groups.length > 0 || singles.length > 0 ? ` ${styles['section']}` : ''}`} aria-label={t(kind === 'account' ? 'import.accounts.list' : 'import.invoices.list')}>
        {rest.map(renderRow)}
      </ul>
      {incomeRows.length > 0 && (
        <section className={`stack-sm ${styles['section']}`} aria-labelledby={`import-${kind}-income`} data-testid="import-income-rows">
          <h3 id={`import-${kind}-income`} className="h4">
            {t('import.accounts.income.title')}
          </h3>
          <p className="muted">{t('import.accounts.income.lead')}</p>
          <ul className={styles['blocks']} aria-label={t('import.accounts.income.list')}>
            {incomeRows.map(renderRow)}
          </ul>
        </section>
      )}
      {lookedAt?.positionsView !== undefined && <PositionsDialog title={lookedAt.title} identity={lookedAt.positionsView.identity} onClose={() => setLookingAt(null)} />}
      <SaveBar canWrite={canWrite} dirty={dirty} mutation={mutation} openCount={openCount} onJumpOpen={jumpToOpen} />
      <UnsavedGuard dirty={dirty} />
    </form>
  );
}

import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { uploadBankStatement } from '../../api/files';
import { useI18n, type MessageKey } from '../../i18n';
import { describeError } from '../../i18n/errors';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { COLUMN_ROLES, DATE_FORMATS, DECIMALS, ENCODINGS, SEPARATORS, fitFormToPreview, mappingFormFrom, mappingProblems, toCsvMapping, type BankAccount, type ColumnRole, type MappingForm, type Preview, type Statement, type StatementWarning } from './bankModel';
import { useRefreshBank } from './bankQueries';
import styles from './Bank.module.css';

export type ImportSource = { readonly kind: 'file'; readonly file: File } | { readonly kind: 'statement'; readonly statementId: string };

type ImportResult = CommandOutput<'bank_statement.import'>;

type Step =
  | { readonly step: 'uploading'; readonly progress: number }
  | { readonly step: 'failed'; readonly error: unknown }
  | { readonly step: 'known'; readonly statement: Statement }
  | { readonly step: 'preview'; readonly statement: Statement; readonly preview: Preview; readonly seenBefore: boolean }
  | { readonly step: 'done'; readonly result: ImportResult };

/** The text of a warning of an import, in the current language; the server's own sentence for a code this app does not know. */
export function warningText(i18n: { t: (key: MessageKey) => string; has: (key: string) => key is MessageKey }, warning: StatementWarning): string {
  const key = `bank.warning.${warning.code}`;
  return i18n.has(key) ? i18n.t(key) : warning.message;
}

export function WarningList({ warnings, testId }: { warnings: readonly StatementWarning[]; testId?: string }) {
  const i18n = useI18n();
  if (warnings.length === 0) return null;
  return (
    <ul className="stack-sm" {...(testId !== undefined && { 'data-testid': testId })}>
      {warnings.map((warning) => (
        <li key={warning.code}>{warningText(i18n, warning)}</li>
      ))}
    </ul>
  );
}

function CamtPreview({ preview, currency }: { preview: Preview; currency: string }) {
  const { t, money, date } = useI18n();
  return (
    <div className="stack" data-testid="camt-preview">
      {preview.statements.map((entry, index) => (
        <section key={index} className="card stack-sm" aria-labelledby={`camt-${index}`}>
          <h3 id={`camt-${index}`} className="h3">
            {preview.statements.length > 1 ? t('bankImport.camt.statementN', { number: index + 1 }) : t('bankImport.camt.statement')}
          </h3>
          <dl className={styles['facts']}>
            <dt>{t('bankImport.camt.iban')}</dt>
            <dd className="mono">{entry.accountIban ?? '–'}</dd>
            <dt>{t('bankImport.camt.period')}</dt>
            <dd>{entry.periodFrom !== null && entry.periodTo !== null ? `${date(entry.periodFrom)} – ${date(entry.periodTo)}` : '–'}</dd>
            <dt>{t('bankImport.camt.opening')}</dt>
            <dd className="num">{entry.openingBalance === null ? '–' : money(entry.openingBalance, entry.currency ?? currency)}</dd>
            <dt>{t('bankImport.camt.closing')}</dt>
            <dd className="num">{entry.closingBalance === null ? '–' : money(entry.closingBalance, entry.currency ?? currency)}</dd>
            <dt>{t('bankImport.camt.entries')}</dt>
            <dd>{entry.entryCount}</dd>
            {entry.skippedPending > 0 && (
              <>
                <dt>{t('bankImport.camt.pending')}</dt>
                <dd>{t('bankImport.camt.pending.value', { count: entry.skippedPending })}</dd>
              </>
            )}
            {entry.coveredByFetch > 0 && (
              <>
                <dt>{t('bankImport.camt.covered')}</dt>
                <dd data-testid="preview-covered">{t('bankImport.camt.covered.value', { count: entry.coveredByFetch })}</dd>
              </>
            )}
            {entry.skippedBeforeSeam > 0 && (
              <>
                <dt>{t('bankImport.camt.beforeSeam')}</dt>
                <dd data-testid="preview-before-seam">{t('bankImport.camt.seam.value', { count: entry.skippedBeforeSeam })}</dd>
              </>
            )}
            {entry.skippedAfterSeam > 0 && (
              <>
                <dt>{t('bankImport.camt.afterSeam')}</dt>
                <dd data-testid="preview-after-seam">{t('bankImport.camt.seam.value', { count: entry.skippedAfterSeam })}</dd>
              </>
            )}
            {Object.keys(entry.unreadable).length > 0 && (
              <>
                <dt>{t('bankImport.camt.unreadable')}</dt>
                <dd>{t('bankImport.camt.unreadable.value', { count: Object.values(entry.unreadable).reduce((sum, count) => sum + count, 0) })}</dd>
              </>
            )}
            <dt>{t('bankImport.camt.check')}</dt>
            <dd>
              {entry.balanceCheck === 'ok' && t('bankImport.camt.check.ok')}
              {entry.balanceCheck === 'not_checked' && t('bankImport.camt.check.notChecked')}
              {entry.balanceCheck === 'failed' && t('bankImport.camt.check.failed', { difference: entry.balanceDifference === null ? '?' : money(entry.balanceDifference, entry.currency ?? currency) })}
            </dd>
          </dl>
          {entry.coveredByFetch > 0 && entry.coveredByFetch + entry.skippedBeforeSeam + entry.skippedAfterSeam >= entry.entryCount && (
            <p className="hint" data-testid="preview-all-covered">
              {t('bankImport.camt.allCovered')}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}

function Select<T extends string>({ label, value, options, onChange, format, id }: { label: string; value: T; options: readonly T[]; onChange: (value: T) => void; format: (value: T) => string; id: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="select" value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => (
          <option key={option} value={option}>
            {format(option)}
          </option>
        ))}
      </select>
    </div>
  );
}

function CsvPreview({ csv, form, onChange, problems }: { csv: NonNullable<Preview['csv']>; form: MappingForm; onChange: (form: MappingForm) => void; problems: readonly string[] }) {
  const { t } = useI18n();
  const headerRows = Number(form.headerRows);
  const setRole = (index: number, role: ColumnRole): void => onChange({ ...form, roles: form.roles.map((current, position) => (position === index ? role : current)) });
  return (
    <div className="stack" data-testid="csv-preview">
      <p className="muted">{t('bankImport.csv.lead')}</p>
      <div className="table-wrap" role="region" tabIndex={0} aria-label={t('bankImport.csv.table')}>
        <table className={styles['csvTable']}>
          <caption className="visually-hidden">{t('bankImport.csv.table')}</caption>
          <thead>
            <tr>
              {form.roles.map((role, index) => (
                <th key={index} scope="col">
                  <label htmlFor={`csv-role-${index}`} className={styles['columnLabel']}>
                    {t('bankImport.csv.column', { number: index + 1 })}
                  </label>
                  <select id={`csv-role-${index}`} className="select" value={role} onChange={(event) => setRole(index, event.target.value as ColumnRole)} data-testid={`csv-role-${index}`}>
                    {COLUMN_ROLES.map((option) => (
                      <option key={option} value={option}>
                        {t(`bankImport.role.${option}`)}
                      </option>
                    ))}
                  </select>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {csv.rows.map((row, rowIndex) => (
              <tr key={rowIndex} data-header={rowIndex < headerRows}>
                {form.roles.map((_role, columnIndex) => (
                  <td key={columnIndex}>
                    {columnIndex === 0 && rowIndex < headerRows && <span className="visually-hidden">{t('bankImport.csv.headerRow')} </span>}
                    {row[columnIndex] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={styles['settingsGrid']}>
        <div className="field">
          <label htmlFor="csv-header-rows">{t('bankImport.csv.headerRows')}</label>
          <input id="csv-header-rows" className="input num" inputMode="numeric" autoComplete="off" value={form.headerRows} onChange={(event) => onChange({ ...form, headerRows: event.target.value })} {...(problems.includes('headerRows') && { 'aria-invalid': true })} />
        </div>
        <Select id="csv-date-format" label={t('bankImport.csv.dateFormat')} value={form.dateFormat} options={DATE_FORMATS} onChange={(dateFormat) => onChange({ ...form, dateFormat })} format={(value) => value} />
        <Select id="csv-decimal" label={t('bankImport.csv.decimal')} value={form.decimal} options={DECIMALS} onChange={(decimal) => onChange({ ...form, decimal })} format={(value) => (value === ',' ? t('bankImport.csv.decimal.comma') : t('bankImport.csv.decimal.dot'))} />
        <Select id="csv-separator" label={t('bankImport.csv.separator')} value={form.separator} options={SEPARATORS} onChange={(separator) => onChange({ ...form, separator })} format={(value) => (value === ';' ? t('bankImport.csv.separator.semicolon') : value === ',' ? t('bankImport.csv.separator.comma') : t('bankImport.csv.separator.tab'))} />
        <Select id="csv-encoding" label={t('bankImport.csv.encoding')} value={form.encoding} options={ENCODINGS} onChange={(encoding) => onChange({ ...form, encoding })} format={(value) => value} />
      </div>
      {csv.savedMapping !== null && <p className="hint">{t('bankImport.csv.fromSaved')}</p>}
      {problems.length > 0 && (
        <Alert kind="warn" title={t('bankImport.csv.problems')}>
          <ul className="stack-sm" data-testid="csv-problems">
            {problems.map((problem) => (
              <li key={problem}>{t(`bankImport.csv.problem.${problem}` as MessageKey)}</li>
            ))}
          </ul>
        </Alert>
      )}
    </div>
  );
}

/**
 * One statement file, from the drop to the result: the upload (nothing is imported yet), the preview that shows what the file
 * holds, the import, and what it did. A file left at the preview stays in the list of statements and can be taken up again.
 */
export function StatementImport({ account, source, onClose, onShowOpen }: { account: BankAccount; source: ImportSource; onClose: () => void; onShowOpen: () => void }) {
  const i18n = useI18n();
  const { t, date, dateTime } = i18n;
  const refresh = useRefreshBank();
  const [state, setState] = useState<Step>({ step: 'uploading', progress: 0 });
  const [form, setForm] = useState<MappingForm | undefined>(undefined);
  const [rereadError, setRereadError] = useState<unknown>(undefined);
  const started = useRef(false);
  const rereads = useRef(0);

  const enterPreview = (statement: Statement, preview: Preview, seenBefore: boolean): void => {
    setForm(preview.csv === null ? undefined : mappingFormFrom(preview.csv));
    setState({ step: 'preview', statement, preview, seenBefore });
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const run = async (): Promise<void> => {
      try {
        if (source.kind === 'file') {
          const result = await uploadBankStatement(source.file, account.id, { onProgress: (progress) => setState((current) => (current.step === 'uploading' ? { step: 'uploading', progress } : current)) });
          await refresh();
          if (!result.created && result.statement.status === 'imported') setState({ step: 'known', statement: result.statement });
          else enterPreview(result.statement, result.preview, !result.created);
        } else {
          const result = await callCommand('bank_statement.preview', { id: source.statementId });
          enterPreview(result.statement, result.preview, true);
        }
      } catch (error) {
        setState({ step: 'failed', error });
      }
    };
    void run();
    // Runs once for this file: the screen mounts a new flow for the next one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const problems = form === undefined ? [] : mappingProblems(form);
  /**
   * The rows of the preview are cut by the separator and decoded by the encoding. When the person changes either, the server
   * reads the file again with the choice, so the table shows what the import will read; the roles keep their column.
   */
  const changeForm = (next: MappingForm): void => {
    const previous = form;
    setForm(next);
    if (previous === undefined || (previous.separator === next.separator && previous.encoding === next.encoding) || state.step !== 'preview') return;
    const statementId = state.statement.id;
    const ticket = ++rereads.current;
    setRereadError(undefined);
    void callCommand('bank_statement.preview', { id: statementId, separator: next.separator, encoding: next.encoding }).then(
      (result) => {
        if (ticket !== rereads.current || result.preview.csv === null) return;
        const csv = result.preview.csv;
        setState((current) => (current.step === 'preview' ? { ...current, preview: result.preview } : current));
        setForm((current) => (current === undefined ? current : fitFormToPreview(current, csv)));
      },
      (error: unknown) => {
        if (ticket === rereads.current) setRereadError(error);
      },
    );
  };
  const run = useMutation({
    mutationFn: (statementId: string) => callCommand('bank_statement.import', { id: statementId, ...(form !== undefined && { csvMapping: toCsvMapping(form) }) }),
    onSuccess: async (result) => {
      setState({ step: 'done', result });
      await refresh();
    },
  });
  const discard = useMutation({
    mutationFn: (statementId: string) => callCommand('bank_statement.discard', { id: statementId }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  const fileName = source.kind === 'file' ? source.file.name : state.step === 'preview' ? state.statement.fileName : '';
  const titleId = 'statement-import-title';
  return (
    <section className={`card stack ${styles['import']}`} aria-labelledby={titleId} data-testid="statement-import">
      <div className="cluster-between">
        <h2 id={titleId} className="h3">
          {t('bankImport.title')}
          {fileName !== '' && (
            <>
              {': '}
              <span className={styles['fileName']}>{fileName}</span>
            </>
          )}
        </h2>
        {state.step !== 'done' && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={onClose}>
            {state.step === 'preview' ? t('bankImport.later') : t('common.close')}
          </button>
        )}
      </div>

      {state.step === 'uploading' && (
        <p role="status" className="cluster">
          <progress max={1} value={state.progress} aria-label={t('bankImport.uploading')} />
          <span className="muted">{t('bankImport.uploading')}</span>
        </p>
      )}

      {state.step === 'failed' && (
        <div className="stack" data-testid="import-failed">
          <Alert kind="error" title={t('bankImport.failed')}>
            <span>{describeError(state.error, i18n).message}</span>
            {describeError(state.error, i18n).detail !== undefined && <small className="mono">{describeError(state.error, i18n).detail}</small>}
          </Alert>
          <div>
            <button type="button" className="btn" onClick={onClose}>
              {t('bankImport.otherFile')}
            </button>
          </div>
        </div>
      )}

      {state.step === 'known' && (
        <div className="stack" data-testid="import-known">
          <Alert kind="info" title={t('bankImport.known.title')}>
            <span>{t('bankImport.known.body', { date: dateTime(state.statement.createdAt) })}</span>
          </Alert>
          <div>
            <button type="button" className="btn" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      )}

      {state.step === 'preview' && (
        <div className="stack">
          {state.seenBefore && (
            <Alert kind="info" live={false}>
              <span>{t('bankImport.seenBefore')}</span>
            </Alert>
          )}
          {state.preview.csv === null ? <CamtPreview preview={state.preview} currency={account.currency} /> : form !== undefined && <CsvPreview csv={state.preview.csv} form={form} onChange={changeForm} problems={problems} />}
          {rereadError !== undefined && <ErrorNotice error={rereadError} />}
          <p className="hint">{t('bankImport.startNote', { date: date(account.startDate) })}</p>
          {account.seamDate !== null && <p className="hint">{t('bankImport.seamNote', { date: date(account.seamDate) })}</p>}
          {run.error !== null && (
            <div data-testid="import-error">
              <ErrorNotice error={run.error} />
            </div>
          )}
          {discard.error !== null && <ErrorNotice error={discard.error} />}
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={run.isPending || problems.length > 0} onClick={() => run.mutate(state.statement.id)} data-testid="import-run">
              {t('bankImport.run')}
            </button>
            <button type="button" className="btn" disabled={discard.isPending || run.isPending} onClick={() => discard.mutate(state.statement.id)}>
              {t('bankImport.discard')}
            </button>
          </div>
        </div>
      )}

      {state.step === 'done' && (
        <div className="stack" data-testid="import-result">
          {state.result.counts.added === 0 && state.result.counts.duplicates === 0 && state.result.counts.coveredByFetch > 0 ? (
            <Alert kind="info" title={t('bankImport.done.allCovered.title')}>
              <span data-testid="import-all-covered">{t('bankImport.done.allCovered.body')}</span>
            </Alert>
          ) : (
            <Alert kind="ok" title={t('bankImport.done.title')}>
              <span>{t('bankImport.done.added', { count: state.result.counts.added })}</span>
            </Alert>
          )}
          <dl className={styles['facts']}>
            <dt>{t('bankImport.count.added')}</dt>
            <dd data-testid="count-added">{state.result.counts.added}</dd>
            <dt>{t('bankImport.count.duplicates')}</dt>
            <dd data-testid="count-duplicates">{state.result.counts.duplicates}</dd>
            <dt>{t('bankImport.count.skipped')}</dt>
            <dd data-testid="count-skipped">{state.result.counts.skippedPending + state.result.counts.skippedZero}</dd>
            <dt>{t('bankImport.count.beforeStart')}</dt>
            <dd data-testid="count-before-start">{state.result.counts.beforeStartDate}</dd>
            {state.result.counts.coveredByFetch > 0 && (
              <>
                <dt>{t('bankImport.count.covered')}</dt>
                <dd data-testid="count-covered">{state.result.counts.coveredByFetch}</dd>
              </>
            )}
            {state.result.counts.skippedBeforeSeam + state.result.counts.skippedAfterSeam > 0 && (
              <>
                <dt>{t('bankImport.count.seam')}</dt>
                <dd data-testid="count-seam">{state.result.counts.skippedBeforeSeam + state.result.counts.skippedAfterSeam}</dd>
              </>
            )}
          </dl>
          {state.result.autoBooked > 0 && (
            <p role="status" data-testid="count-auto">
              {t('bankAuto.result', { count: state.result.autoBooked })}
            </p>
          )}
          {state.result.autoTransfers > 0 && (
            <p role="status" data-testid="count-auto-transfers">
              {t('bankTransfer.result', { count: state.result.autoTransfers })}
            </p>
          )}
          {state.result.autoRefused > 0 && <p className="hint">{t('bankAuto.result.refused', { count: state.result.autoRefused })}</p>}
          {state.result.counts.coveredByFetch > 0 && (
            <p className="hint" data-testid="covered-hint">
              {t('bankImport.count.covered.hint', { count: state.result.counts.coveredByFetch })}
            </p>
          )}
          {state.result.counts.skippedBeforeSeam > 0 && <p className="hint">{t('bankImport.count.seam.before', { count: state.result.counts.skippedBeforeSeam })}</p>}
          {state.result.counts.skippedAfterSeam > 0 && <p className="hint">{t('bankImport.count.seam.after', { count: state.result.counts.skippedAfterSeam })}</p>}
          {Object.keys(state.result.counts.unreadable).length > 0 && <p className="hint">{t('bankImport.count.unreadable', { count: Object.values(state.result.counts.unreadable).reduce((sum, count) => sum + count, 0) })}</p>}
          {state.result.counts.skippedPending > 0 && <p className="hint">{t('bankImport.count.skipped.pending', { count: state.result.counts.skippedPending })}</p>}
          {state.result.counts.skippedZero > 0 && <p className="hint">{t('bankImport.count.skipped.zero', { count: state.result.counts.skippedZero })}</p>}
          {state.result.csvMappingSaved && <p data-testid="mapping-saved">{t('bankImport.mappingSaved', { name: account.name })}</p>}
          {state.result.statement.warnings.some((warning) => warning.code !== 'covered_by_fetch') && (
            <Alert kind="warn" title={t('bankImport.warnings')}>
              <WarningList warnings={state.result.statement.warnings.filter((warning) => warning.code !== 'covered_by_fetch')} testId="import-warnings" />
            </Alert>
          )}
          <div className="cluster">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onShowOpen();
                onClose();
              }}
              data-testid="show-open"
            >
              {t('bankImport.showOpen')}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

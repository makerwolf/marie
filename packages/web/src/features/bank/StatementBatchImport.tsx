import { useEffect, useMemo, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { uploadBankStatement } from '../../api/files';
import { useI18n } from '../../i18n';
import { describeError } from '../../i18n/errors';
import { Alert } from '../../ui/Alert';
import { summarizePreview, isImportable, rowState, runImports, sortRows, uploaded, type BatchRow } from './batchModel';
import type { BankAccount } from './bankModel';
import { useRefreshBank } from './bankQueries';
import { WarningList } from './StatementImport';
import styles from './Bank.module.css';

type ImportResult = CommandOutput<'bank_statement.import'>;
type RowImport = { readonly ok: true; readonly result: ImportResult } | { readonly ok: false; readonly error: unknown };

type Phase =
  | { readonly phase: 'uploading'; readonly done: number }
  | { readonly phase: 'table'; readonly rows: readonly BatchRow[] }
  | { readonly phase: 'done'; readonly rows: readonly BatchRow[] };

/**
 * Several camt.053 files at once: every file is uploaded (nothing is imported yet), one table shows what the files hold, oldest
 * period first, and one button imports the ready ones in that order. A file that fails does not stop the others. Closed before
 * the import, the uploaded statements stay in the list of statements.
 */
export function StatementBatchImport({ account, files, onClose, onShowOpen }: { account: BankAccount; files: readonly File[]; onClose: () => void; onShowOpen: () => void }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const refresh = useRefreshBank();
  const [state, setState] = useState<Phase>({ phase: 'uploading', done: 0 });
  const [imports, setImports] = useState<ReadonlyMap<number, RowImport>>(new Map());
  const [running, setRunning] = useState<{ readonly current: number; readonly total: number; readonly rowId: number } | undefined>(undefined);
  const started = useRef(false);
  const cancelled = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstPhase = useRef(true);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const run = async (): Promise<void> => {
      const rows: BatchRow[] = [];
      for (const [index, file] of files.entries()) {
        if (cancelled.current) return;
        try {
          const result = await uploadBankStatement(file, account.id);
          rows.push({ id: index, fileName: file.name, upload: uploaded(result) });
        } catch (error) {
          rows.push({ id: index, fileName: file.name, upload: { kind: 'failed', error } });
        }
        if (!cancelled.current) setState({ phase: 'uploading', done: index + 1 });
      }
      if (cancelled.current) return;
      await refresh();
      setState({ phase: 'table', rows: sortRows(rows) });
    };
    void run();
    // Runs once for these files: the screen mounts a new flow for the next ones.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The focus follows the step: from the progress line to the table, from the table to the result.
  useEffect(() => {
    if (firstPhase.current) {
      firstPhase.current = false;
      return;
    }
    heading.current?.focus({ preventScroll: true });
  }, [state.phase]);

  const rows = state.phase === 'uploading' ? [] : state.rows;
  const ready = useMemo(() => rows.filter(isImportable), [rows]);

  const importAll = async (): Promise<void> => {
    if (state.phase !== 'table') return;
    const todo = rows.filter(isImportable);
    setImports(new Map());
    await runImports(
      todo,
      (row) => callCommand('bank_statement.import', { id: row.upload.kind === 'uploaded' ? row.upload.statement.id : '' }),
      {
        shouldStop: () => cancelled.current,
        onStart: (row, index) => setRunning({ current: index + 1, total: todo.length, rowId: row.id }),
        onSettled: (row, outcome) => setImports((previous) => new Map(previous).set(row.id, outcome.ok ? { ok: true, result: outcome.result } : { ok: false, error: outcome.error })),
      },
    );
    if (cancelled.current) return;
    setRunning(undefined);
    await refresh();
    setState({ phase: 'done', rows });
  };

  const period = (from: string | null, to: string | null): string => (from !== null && to !== null ? `${date(from)} – ${date(to)}` : '–');
  const stateText = (row: BatchRow): string => {
    const outcome = imports.get(row.id);
    if (running?.rowId === row.id) return t('bankBatch.state.running');
    if (outcome?.ok === true) return t('bankBatch.state.done');
    if (outcome?.ok === false) return t('bankBatch.state.importFailed', { message: describeError(outcome.error, i18n).message });
    const kind = rowState(row.upload);
    if (kind === 'failed') return t('bankBatch.state.failed', { message: row.upload.kind === 'failed' ? describeError(row.upload.error, i18n).message : '' });
    return t(`bankBatch.state.${kind}`);
  };

  const attempted = rows.filter((row) => imports.has(row.id));
  const succeeded = attempted.flatMap((row) => {
    const outcome = imports.get(row.id);
    return outcome?.ok === true ? [{ row, result: outcome.result }] : [];
  });
  const titleId = 'statement-batch-title';
  const importing = running !== undefined;

  return (
    <section className={`card stack ${styles['import']}`} aria-labelledby={titleId} data-testid="statement-batch">
      <div className="cluster-between">
        <h2 id={titleId} ref={heading} tabIndex={-1} className="h3">
          {t('bankBatch.title')}
        </h2>
        {state.phase !== 'done' && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={onClose} disabled={importing}>
            {t('common.close')}
          </button>
        )}
      </div>

      {state.phase === 'uploading' && (
        <p role="status" className="cluster" data-testid="batch-progress">
          <progress max={files.length} value={state.done} aria-label={t('bankImport.uploading')} />
          <span className="muted">{t('bankBatch.uploading', { done: state.done, total: files.length })}</span>
        </p>
      )}

      {state.phase === 'table' && (
        <div className="stack">
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('bankBatch.table')}>
            <table data-testid="batch-table">
              <caption className="visually-hidden">{t('bankBatch.table')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('bankBatch.col.file')}</th>
                  <th scope="col">{t('bankBatch.col.period')}</th>
                  <th scope="col" className="num">{t('bankBatch.col.opening')}</th>
                  <th scope="col" className="num">{t('bankBatch.col.closing')}</th>
                  <th scope="col" className="num">{t('bankBatch.col.entries')}</th>
                  <th scope="col">{t('bankBatch.col.check')}</th>
                  <th scope="col">{t('bankBatch.col.state')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const summary = row.upload.kind === 'uploaded' && row.upload.preview.csv === null ? summarizePreview(row.upload.preview) : undefined;
                  const currency = summary?.currency ?? account.currency;
                  return (
                    <tr key={row.id} data-testid="batch-row" data-state={imports.get(row.id) === undefined ? rowState(row.upload) : imports.get(row.id)?.ok === true ? 'done' : 'importFailed'}>
                      <th scope="row" className={styles['fileName']}>{row.fileName}</th>
                      <td>{summary === undefined ? '–' : period(summary.periodFrom, summary.periodTo)}</td>
                      <td className="num">{summary?.openingBalance == null ? '–' : money(summary.openingBalance, currency)}</td>
                      <td className="num">{summary?.closingBalance == null ? '–' : money(summary.closingBalance, currency)}</td>
                      <td className="num">{summary === undefined ? '–' : summary.entryCount}</td>
                      <td>{summary === undefined ? '–' : summary.balanceCheck === 'ok' ? t('bankBatch.check.ok') : summary.balanceCheck === 'failed' ? t('bankBatch.check.failed') : t('bankBatch.check.notChecked')}</td>
                      <td data-testid="batch-state">{stateText(row)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p aria-live="polite" data-testid="batch-summary">
            {importing ? t('bankBatch.running', { current: running.current, total: running.total }) : t('bankBatch.summary', { ready: ready.length })}
          </p>
          <p className="hint">{t('bankBatch.leaveHint')}</p>
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={ready.length === 0 || importing} onClick={() => void importAll()} data-testid="batch-run">
              {t('bankBatch.run', { count: ready.length })}
            </button>
          </div>
        </div>
      )}

      {state.phase === 'done' && (
        <div className="stack" aria-live="polite" data-testid="batch-result">
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('bankBatch.resultTable')}>
            <table>
              <caption className="visually-hidden">{t('bankBatch.resultTable')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('bankBatch.col.file')}</th>
                  <th scope="col" className="num">{t('bankBatch.col.added')}</th>
                  <th scope="col" className="num">{t('bankBatch.col.duplicates')}</th>
                  <th scope="col">{t('bankBatch.col.notes')}</th>
                </tr>
              </thead>
              <tbody>
                {attempted.map((row) => {
                  const outcome = imports.get(row.id);
                  return (
                    <tr key={row.id} data-testid="batch-result-row">
                      <th scope="row" className={styles['fileName']}>{row.fileName}</th>
                      <td className="num">{outcome?.ok === true ? outcome.result.counts.added : '–'}</td>
                      <td className="num">{outcome?.ok === true ? outcome.result.counts.duplicates : '–'}</td>
                      <td>{outcome?.ok === true ? <WarningList warnings={outcome.result.statement.warnings} /> : outcome === undefined ? null : describeError(outcome.error, i18n).message}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Alert kind={attempted.length === succeeded.length ? 'ok' : 'warn'} title={t('bankImport.done.title')}>
            <span data-testid="batch-total">
              {t('bankBatch.total', {
                files: succeeded.length,
                added: succeeded.reduce((sum, item) => sum + item.result.counts.added, 0),
                duplicates: succeeded.reduce((sum, item) => sum + item.result.counts.duplicates, 0),
              })}
            </span>
            {attempted.length > succeeded.length && <span data-testid="batch-failed-count"> {t('bankBatch.totalFailed', { count: attempted.length - succeeded.length })}</span>}
          </Alert>
          {succeeded.some((item) => item.result.autoTransfers > 0) && (
            <p data-testid="batch-auto-transfers">{t('bankTransfer.result', { count: succeeded.reduce((sum, item) => sum + item.result.autoTransfers, 0) })}</p>
          )}
          {rows.length > attempted.length && <p className="hint">{t('bankBatch.skipped', { count: rows.length - attempted.length })}</p>}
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

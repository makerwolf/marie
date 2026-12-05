import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import { blockersOf, domainText, num, type Blocker, type Draft, type RunStatus } from './importModel';
import { useImportPreview, useRefreshImport, useRunStatus } from './importQueries';
import { ConnectBanks } from './ConnectBanks';
import { ReportView } from './ReportView';
import { parseYear } from './ScopeStep';
import styles from './Import.module.css';

function BlockerText({ blocker }: { blocker: Blocker }) {
  const i18n = useI18n();
  const { t } = i18n;
  switch (blocker.kind) {
    case 'plan': {
      const reason = blocker.code !== null ? domainText(i18n, blocker.code) : t(`import.report.waiting.${blocker.state === 'ready' ? 'failed' : blocker.state}`);
      return <>{t('import.run.blocker.plan', { reason })}</>;
    }
    case 'mapping':
      return <>{t('import.run.blocker.mapping', { name: t(`import.run.mapping.${blocker.mapping}`), state: t(`import.run.mapping.state.${blocker.state}`) })}</>;
    case 'undecided':
      return <>{t('import.run.blocker.undecided', { count: blocker.count })}</>;
    case 'blocking':
      return <>{t('import.run.blocker.blocking')}</>;
    case 'taxYears':
      return (
        <>
          {t('import.run.blocker.taxYears', { years: blocker.years.join(', ') })}{' '}
          <Link to="/settings/import" search={{ step: 'start' }}>
            {t('import.run.blocker.taxYears.link')}
          </Link>
        </>
      );
    case 'running':
      return <>{t('import.run.blocker.running')}</>;
  }
}

/** The counts the database keeps for the newest run: numbers only, under their own names. */
function LastRun({ run }: { run: NonNullable<RunStatus['run']> }) {
  const { t, dateTime } = useI18n();
  const counts = Object.entries(run.counts).filter((entry): entry is [string, number] => num(entry[1]) !== undefined);
  return (
    <section className="stack-sm" aria-labelledby="import-last-run">
      <h3 id="import-last-run" className="h4">
        {t('import.run.last.title')}
      </h3>
      <dl className={styles['facts']}>
        <dt>{t('import.run.last.status', { status: t(`import.run.last.status.${run.status}`) })}</dt>
        <dd>{run.finishedAt === null ? dateTime(run.startedAt) : dateTime(run.finishedAt)}</dd>
      </dl>
      {counts.length > 0 && (
        <details>
          <summary>{t('import.run.last.counts')}</summary>
          <dl className={styles['facts']}>
            {counts.map(([key, value]) => (
              <div key={key} style={{ display: 'contents' }}>
                <dt className={styles['code']}>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}

function Progress({ status }: { status: RunStatus }) {
  const { t, dateTime } = useI18n();
  return (
    <section className="stack-sm" aria-labelledby="import-progress" data-testid="import-progress">
      <h3 id="import-progress" className="h4">
        {t('import.run.progress.title')}
      </h3>
      <p role="status" className="cluster">
        <span className="spinner" aria-hidden="true" />
        <span>{status.startedAt === null ? t('import.run.progress.title') : t('import.run.progress.running', { when: dateTime(status.startedAt) })}</span>
      </p>
      <h4 className="h5">{t('import.run.progress.lines')}</h4>
      {status.progress.length === 0 ? (
        <p className="muted">{t('import.run.progress.none')}</p>
      ) : (
        <pre className={styles['lines']} tabIndex={0} aria-label={t('import.run.progress.lines')}>
          {status.progress.slice(-30).join('\n')}
        </pre>
      )}
    </section>
  );
}

function Outcome({ status }: { status: RunStatus }) {
  const i18n = useI18n();
  const { t, dateTime } = i18n;
  if (status.state === 'running') return <Progress status={status} />;
  if (status.state === 'unknown_after_restart') {
    return (
      <Alert kind="warn" title={t('import.run.unknown.title')}>
        <span>{t('import.run.unknown.body')}</span>
      </Alert>
    );
  }
  if (status.state === 'failed') {
    const code = status.failure?.code ?? null;
    const own = code !== null && i18n.has(`import.run.failure.${code}`) ? t(`import.run.failure.${code}` as 'import.run.failure.runner_error') : undefined;
    return (
      <div className="stack">
        <Alert kind="error" title={t('import.run.failed.title')}>
          {own !== undefined && <span>{own}</span>}
          {own === undefined && code !== null && <span>{domainText(i18n, code)}</span>}
          <span>{t('import.run.failed.body')}</span>
          {code !== null && <small>{t('import.run.failed.code', { code })}</small>}
          {status.failure?.message != null && <small className="mono">{status.failure.message}</small>}
        </Alert>
        {status.report !== null && <ReportView report={status.report} />}
      </div>
    );
  }
  if (status.state === 'finished') {
    return (
      <div className="stack">
        <Alert kind="ok" title={t('import.run.finished.title')}>
          {status.finishedAt !== null && <span>{t('import.run.finished.when', { when: dateTime(status.finishedAt) })}</span>}
        </Alert>
        {status.report !== null ? <ReportView report={status.report} /> : null}
        <ConnectBanks />
      </div>
    );
  }
  return <p className="muted">{t('import.run.idle')}</p>;
}

export function RunStep({ draft, canWrite }: { draft: Draft; canWrite: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const refresh = useRefreshImport();
  const [pollUntil, setPollUntil] = useState(0);
  const status = useRunStatus(true, pollUntil);
  const ready = draft.plan.state === 'ready';
  const preview = useImportPreview(ready);
  const running = status.data?.state === 'running';
  const blockers = blockersOf(draft, preview.data, running);
  const closedThrough = draft.scope.closedThroughYear;
  const unsealed = preview.data?.seal === 'missing';

  const previousState = useRef<RunStatus['state'] | undefined>(undefined);
  const awaitingCompletion = useRef(false);
  useEffect(() => {
    const state = status.data?.state;
    const prev = previousState.current;
    previousState.current = state;
    const completed =
      (prev === 'running' && state !== undefined && state !== 'running') ||
      (awaitingCompletion.current && (state === 'finished' || state === 'failed'));
    if (completed) {
      awaitingCompletion.current = false;
      // An import run writes across ledger, receipts, invoices, bank, contacts, assets, openings and draft state.
      void client.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'command' && query.queryKey[1] !== 'import_draft.run_status',
      });
    }
  }, [status.data?.state, status.data?.finishedAt, client]);

  const [yearText, setYearText] = useState('');
  const [noYear, setNoYear] = useState(false);
  const [allowUnsealed, setAllowUnsealed] = useState(false);
  const start = useCommandMutation('import_draft.start_run', {
    onSuccess: async () => {
      awaitingCompletion.current = true;
      setPollUntil(Date.now() + 10_000);
      await refresh();
    },
  });

  const confirmed = closedThrough === null ? noYear : parseYear(yearText) === closedThrough;
  const canStart = canWrite && ready && blockers.length === 0 && confirmed && (!unsealed || allowUnsealed) && !start.isPending;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!canStart) return;
    start.mutate({ confirmClosedThroughYear: closedThrough, ...(unsealed && allowUnsealed && { allowUnsealed: true }) });
  };

  return (
    <div className="stack">
      <p className="muted">{t('import.run.lead')}</p>
      {status.isError && <ErrorNotice error={status.error} />}
      {status.data !== undefined && <Outcome status={status.data} />}
      {status.data?.run != null && status.data.state !== 'running' && <LastRun run={status.data.run} />}

      {!running && (
        <form className="stack" onSubmit={submit} noValidate data-testid="import-run-form">
          <section className="stack-sm" aria-labelledby="import-blockers">
            <h3 id="import-blockers" className="h4">
              {t('import.run.blockers.title')}
            </h3>
            {blockers.length === 0 ? (
              <p className="muted">{t('import.run.blockers.none')}</p>
            ) : (
              <ul className={styles['list']}>
                {blockers.map((blocker) => (
                  <li key={blocker.kind === 'mapping' ? `mapping-${blocker.mapping}` : blocker.kind}>
                    <BlockerText blocker={blocker} />
                  </li>
                ))}
              </ul>
            )}
            <p className="hint">{t('import.run.missingMapping')}</p>
          </section>

          {canWrite && ready && (
            <section className="stack" aria-labelledby="import-confirm">
              <h3 id="import-confirm" className="h4">
                {t('import.run.confirm.title')}
              </h3>
              {unsealed && (
                <label className="check">
                  <input type="checkbox" checked={allowUnsealed} onChange={(event) => setAllowUnsealed(event.target.checked)} />
                  <span>{t('import.run.unsealed.label')}</span>
                </label>
              )}
              {closedThrough === null ? (
                <label className="check">
                  <input type="checkbox" checked={noYear} onChange={(event) => setNoYear(event.target.checked)} />
                  <span>{t('import.run.confirm.noYear')}</span>
                </label>
              ) : (
                <>
                  <Alert kind="warn" live={false}>
                    <span>{t('import.run.confirm.irreversible', { year: closedThrough })}</span>
                  </Alert>
                  <div className={styles['yearInput']}>
                    <TextField
                      label={t('import.run.confirm.yearLabel')}
                      hint={t('import.run.confirm.yearHint', { year: closedThrough })}
                      name="confirmYear"
                      inputMode="numeric"
                      maxLength={4}
                      autoComplete="off"
                      value={yearText}
                      onChange={(event) => setYearText(event.target.value)}
                    />
                  </div>
                </>
              )}
              {start.error !== null && <ErrorNotice error={start.error} />}
              <div>
                <button type="submit" className="btn btn-danger" disabled={!canStart} data-testid="import-start">
                  {t('import.run.start')}
                </button>
              </div>
            </section>
          )}
        </form>
      )}
    </div>
  );
}

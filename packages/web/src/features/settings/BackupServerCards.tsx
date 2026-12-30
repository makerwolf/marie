import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors';
import { BACKUP_STATUS_KEY, backupApi, errorCodeOf, type Archive, type BackupServer, type BackupStatus, type Job } from '../../api/backup';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/translator';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { useReauthFields } from './reauth';
import { POLL_MS, RESTORE_JOB_STORAGE, RESTORE_STEPS, SETUP_RESTORE_STEPS, jobActive, readIncludeImport, restoreStepStates, sizeLabel, writeIncludeImport } from './backupModel';
import styles from './Backup.module.css';

/** The sentence of a refusal or a failed job: the page's own text for a known code, else the generic notice. */
function CodeNotice({ error }: { error: unknown }) {
  const { t, has } = useI18n();
  const code = errorCodeOf(error);
  const key = `backup.srv.error.${code ?? ''}`;
  if (code !== undefined && has(key)) {
    return (
      <Alert kind="error">
        <span>{t(key as MessageKey)}</span>
      </Alert>
    );
  }
  return <ErrorNotice error={error} />;
}

/** The result of a job that has ended, in words. */
function JobResult({ job }: { job: Job }) {
  const { t, dateTime, has } = useI18n();
  const when = dateTime(job.finishedAt ?? job.startedAt);
  if (job.status === 'done') {
    return (
      <Alert kind="ok">
        <span data-testid="backup-job-result">{t(job.kind === 'backup' ? 'backup.srv.job.backup.done' : 'backup.srv.job.restore.done', { when })}</span>
      </Alert>
    );
  }
  const code = job.error?.code ?? 'failed';
  const key = `backup.srv.job.error.${code}`;
  return (
    <Alert kind="error">
      <span data-testid="backup-job-result">{t(job.kind === 'backup' ? 'backup.srv.job.backup.failed' : 'backup.srv.job.restore.failed', { when })}</span>
      <span>{has(key) ? t(key as MessageKey) : t('backup.srv.job.error.failed', { code })}</span>
      {job.error !== null && <strong data-testid="backup-job-changed">{job.error.changed || code === 'interrupted' ? t('backup.srv.job.changed') : t('backup.srv.job.unchanged')}</strong>}
    </Alert>
  );
}

function DeleteDialog({ archive, onClose }: { archive: Archive; onClose: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const remove = (): void => {
    setPending(true);
    setError(null);
    backupApi
      .deleteArchive(archive.name)
      .then(() => {
        void client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY });
        onClose();
      })
      .catch((caught: unknown) => {
        setError(caught);
        setPending(false);
      });
  };
  return (
    <Dialog open onClose={onClose} labelledBy="backup-delete-title">
      <div className="stack" data-testid="backup-delete-dialog">
        <h2 id="backup-delete-title">{t('backup.srv.delete.title')}</h2>
        <p>{t('backup.srv.delete.body', { name: archive.name })}</p>
        {error !== null && <CodeNotice error={error} />}
        <div className="cluster">
          <button type="button" className="btn" onClick={onClose}>
            {t('backup.srv.cancel')}
          </button>
          <button type="button" className="btn btn-danger" disabled={pending} aria-busy={pending} onClick={remove} data-testid="backup-delete-confirm">
            {t('backup.srv.delete.confirm')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function RestoreDialog({ archive, onClose, onStarted }: { archive: Archive; onClose: () => void; onStarted: (job: Job) => void }) {
  const { t, dateTime } = useI18n();
  const reauth = useReauthFields();
  const [understood, setUnderstood] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (pending || !understood || !reauth.validate()) return;
    setPending(true);
    setError(null);
    backupApi
      .startRestore({ archiveName: archive.name, currentPassword: reauth.currentPassword, code: reauth.code })
      .then((job) => {
        reauth.reset();
        onStarted(job);
      })
      .catch((caught: unknown) => {
        setError(caught);
        setPending(false);
      });
  };
  return (
    <Dialog open onClose={onClose} labelledBy="backup-restore-title" wide>
      <form className="stack" onSubmit={submit} noValidate data-testid="backup-restore-dialog">
        <h2 id="backup-restore-title">{t('backup.srv.restore.title', { date: dateTime(archive.createdAt) })}</h2>
        <Alert kind="warn" title={t('backup.srv.restore.warn.title')} live={false}>
          <ul className="stack-sm">
            <li>{t('backup.srv.restore.warn.replace')}</li>
            <li>{t('backup.srv.restore.warn.lost')}</li>
            <li>{t('backup.srv.restore.warn.safety')}</li>
            <li>{t('backup.srv.restore.warn.signout')}</li>
            <li>{t('backup.srv.restore.warn.exports')}</li>
            <li>{t('backup.srv.restore.warn.restart')}</li>
          </ul>
        </Alert>
        {error !== null && <CodeNotice error={error} />}
        {reauth.fields}
        <label className="check">
          <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} data-testid="backup-restore-understood" />
          <span>{t('backup.srv.restore.understood')}</span>
        </label>
        <div className="cluster">
          <button type="button" className="btn" onClick={onClose}>
            {t('backup.srv.cancel')}
          </button>
          <button type="submit" className="btn btn-danger" disabled={!understood || pending} aria-busy={pending} data-testid="backup-restore-submit">
            {pending ? t('backup.srv.restore.starting') : t('backup.srv.restore.submit')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function ArchiveList({ archives, busy, onDelete, onRestore }: { archives: readonly Archive[]; busy: boolean; onDelete: (archive: Archive) => void; onRestore: (archive: Archive) => void }) {
  const { t, dateTime, locale } = useI18n();
  if (archives.length === 0) {
    return (
      <p className="muted" data-testid="backup-archives-empty">
        {t('backup.srv.archives.none')}
      </p>
    );
  }
  return (
    <ul className={styles['archives']} data-testid="backup-archives" aria-label={t('backup.srv.archives.label')}>
      {archives.map((archive) => (
        <li key={archive.name} className={styles['archive']} data-testid="backup-archive">
          <div className="stack-sm">
            <strong>{dateTime(archive.createdAt)}</strong>
            <span className="muted">
              {t(`backup.srv.kind.${archive.kind}`)} · {sizeLabel(archive.sizeBytes, locale)}
            </span>
            <code className={styles['archiveName']}>{archive.name}</code>
          </div>
          <div className="cluster">
            <a className="btn btn-sm" href={backupApi.downloadUrl(archive.name)} download={archive.name} data-testid="backup-download">
              {t('backup.srv.download')}
            </a>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onRestore(archive)} data-testid="backup-restore-open">
              {t('backup.srv.restore.open')}
            </button>
            <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => onDelete(archive)} data-testid="backup-delete-open">
              {t('backup.srv.delete.open')}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function UploadControl({ busy }: { busy: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [added, setAdded] = useState<string | null>(null);
  const choose = (file: File | undefined): void => {
    if (file === undefined) return;
    setPending(true);
    setError(null);
    setAdded(null);
    backupApi
      .uploadArchive(file)
      .then((archive) => {
        setAdded(archive.name);
        void client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY });
      })
      .catch((caught: unknown) => setError(caught))
      .finally(() => {
        setPending(false);
        if (input.current !== null) input.current.value = '';
      });
  };
  return (
    <div className="stack-sm">
      <label htmlFor="backup-upload-input" className="h3">
        {t('backup.srv.upload.label')}
      </label>
      <p className="muted" id="backup-upload-hint">
        {t('backup.srv.upload.hint')}
      </p>
      <input
        ref={input}
        id="backup-upload-input"
        type="file"
        accept=".enc,.tar.enc,application/octet-stream"
        disabled={busy || pending}
        aria-describedby="backup-upload-hint"
        onChange={(event) => choose(event.target.files?.[0])}
        data-testid="backup-upload"
      />
      {pending && (
        <p role="status" className="muted">
          {t('backup.srv.upload.working')}
        </p>
      )}
      {added !== null && (
        <Alert kind="ok">
          <span>{t('backup.srv.upload.done', { name: added })}</span>
        </Alert>
      )}
      {error !== null && <CodeNotice error={error} />}
    </div>
  );
}

/** The setting of the installation: does the nightly backup take the exports of the old system along? Saved at once; a failure is shown and the switch stays as it was. */
function NightlyImportSetting({ saved }: { saved: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<unknown>(null);
  const checked = pending ?? saved;
  const change = (value: boolean): void => {
    setPending(value);
    setError(null);
    backupApi
      .setNightlyIncludeImport(value)
      .then(() => client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY }))
      .catch((caught: unknown) => setError(caught))
      .finally(() => setPending(null));
  };
  return (
    <div className="stack-sm" data-testid="backup-nightly-import">
      <label className="check">
        <input
          type="checkbox"
          checked={checked}
          disabled={pending !== null}
          aria-describedby="backup-nightly-import-hint"
          onChange={(event) => change(event.target.checked)}
          data-testid="backup-nightly-import-switch"
        />
        <span>{t('backup.srv.nightly.label')}</span>
      </label>
      <small id="backup-nightly-import-hint" className="muted">
        {t('backup.srv.nightly.hint')}
      </small>
      {error !== null && <CodeNotice error={error} />}
    </div>
  );
}

/** "Backups auf dem Server": start, the running step, the list, upload, delete and the way into a restore. */
export function ServerBackupCard({ status, server, onRestoreStarted }: { status: BackupStatus; server: BackupServer; onRestoreStarted: (job: Job) => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState<Archive | null>(null);
  const [restoring, setRestoring] = useState<Archive | null>(null);
  const [includeImport, setIncludeImport] = useState(readIncludeImport);
  const importFolder = server.importFolder === true;
  const running = jobActive(server.job);
  const noKey = !status.keySet;
  const start = (): void => {
    setStarting(true);
    setStartError(null);
    backupApi
      .startBackup(importFolder ? { includeImport } : undefined)
      .then(() => client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY }))
      .catch((caught: unknown) => setStartError(caught))
      .finally(() => setStarting(false));
  };
  const job = server.job;
  return (
    <section className="card stack" aria-labelledby="backup-server-title" data-testid="backup-server-card">
      <h2 id="backup-server-title" className="h3">
        {t('backup.srv.title')}
      </h2>
      <p>{t('backup.srv.same')}</p>
      <div className="stack-sm">
        {importFolder && (
          <div className="stack-sm">
            <label className="check">
              <input
                type="checkbox"
                checked={includeImport}
                aria-describedby="backup-import-hint"
                onChange={(event) => {
                  setIncludeImport(event.target.checked);
                  writeIncludeImport(event.target.checked);
                }}
                data-testid="backup-include-import"
              />
              <span>{t('backup.srv.import.label')}</span>
            </label>
            <small id="backup-import-hint" className="muted">
              {t('backup.srv.import.hint')}
            </small>
          </div>
        )}
        <div>
          <button type="button" className="btn btn-primary" disabled={noKey || running || starting} aria-busy={running || starting} aria-describedby="backup-start-reason" onClick={start} data-testid="backup-start">
            {t('backup.srv.start')}
          </button>
        </div>
        <small id="backup-start-reason" className="muted" data-testid="backup-start-reason">
          {noKey ? t('backup.srv.start.nokey') : running ? t('backup.srv.start.running') : ''}
        </small>
        {startError !== null && <CodeNotice error={startError} />}
        <div aria-live="polite" data-testid="backup-progress">
          {running && job !== null && (
            <p role="status">
              {job.kind === 'backup' ? t('backup.srv.running.backup') : t('backup.srv.running.restore')} {job.step !== null && <strong>{t((job.kind === 'backup' ? `backup.srv.step.${job.step}` : `backup.srv.rstep.${job.step}`) as MessageKey)}</strong>}
            </p>
          )}
        </div>
        {job !== null && !running && <JobResult job={job} />}
      </div>
      {importFolder && status.isInstallationOwner && <NightlyImportSetting saved={status.nightlyIncludeImport === true} />}
      <ArchiveList archives={server.archives} busy={running} onDelete={setDeleting} onRestore={setRestoring} />
      <UploadControl busy={running} />
      {deleting !== null && <DeleteDialog archive={deleting} onClose={() => setDeleting(null)} />}
      {restoring !== null && (
        <RestoreDialog
          archive={restoring}
          onClose={() => setRestoring(null)}
          onStarted={(started) => {
            setRestoring(null);
            onRestoreStarted(started);
          }}
        />
      )}
    </section>
  );
}

/**
 * The progress of a restore. It asks its own route every 2 s; an answer that does not come (503 during the swap, the restart,
 * a dropped connection) means "not yet", never an error, and the id stays in the session storage so a reload finds it again.
 */
export function RestoreProgress({ jobId, initial, onLeave, mode = 'settings', onEnded }: { jobId: string; initial: Job | null; onLeave: () => void; mode?: 'settings' | 'setup'; onEnded?: (job: Job) => void }) {
  const { t, has } = useI18n();
  const setup = mode === 'setup';
  const steps = setup ? SETUP_RESTORE_STEPS : RESTORE_STEPS;
  const [job, setJob] = useState<Job | null>(initial);
  const [unreachable, setUnreachable] = useState(false);
  // Held in a ref: the page hands over a new function with every render, and that must not start the polling anew.
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  const ended = job !== null && (job.status === 'done' || job.status === 'failed');
  useEffect(() => {
    if (ended) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const poll = (): void => {
      backupApi
        .restoreJob(jobId, controller.signal)
        .then((next) => {
          if (stopped) return;
          setJob(next);
          setUnreachable(false);
        })
        .catch((caught: unknown) => {
          if (stopped) return;
          if (caught instanceof ApiError && caught.status === 404) {
            // The server does not know the job (the states outlive a restore): whether it worked is not known, so nothing is claimed.
            window.sessionStorage.removeItem(RESTORE_JOB_STORAGE);
            onLeaveRef.current();
            return;
          }
          setUnreachable(true);
        })
        .finally(() => {
          if (!stopped) timer = setTimeout(poll, POLL_MS);
        });
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [jobId, ended]);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  useEffect(() => {
    if (!ended || job === null) return;
    window.sessionStorage.removeItem(RESTORE_JOB_STORAGE);
    onEndedRef.current?.(job);
  }, [ended, job]);
  const states = job === null ? steps.map((step) => ({ step, state: 'open' as const })) : restoreStepStates(job, steps);
  const code = job?.error?.code ?? 'failed';
  const setupErrorKey = `setup.restore.job.error.${code}`;
  const errorKey = setup && has(setupErrorKey) ? setupErrorKey : `backup.srv.job.error.${code}`;
  return (
    <section className="card stack" aria-labelledby="backup-restore-progress-title" data-testid="backup-restore-progress">
      <h2 id="backup-restore-progress-title" className="h3">
        {t(setup ? 'setup.restore.progress.title' : 'backup.srv.progress.title')}
      </h2>
      <ol className={styles['progress']}>
        {states.map(({ step, state }) => (
          <li key={step} data-state={state} data-testid={`restore-step-${step}`}>
            <span aria-hidden="true" className={styles['mark']}>
              {state === 'done' ? '✓' : state === 'running' ? '…' : state === 'failed' ? '✕' : '○'}
            </span>
            <span>{t(`backup.srv.rstep.${step}` as MessageKey)}</span>
            <span className="visually-hidden"> – {t(`backup.srv.stepstate.${state}` as MessageKey)}</span>
          </li>
        ))}
      </ol>
      <div aria-live="polite" data-testid="backup-restore-live">
        {!ended && <p role="status">{unreachable ? t('backup.srv.progress.unreachable') : t('backup.srv.progress.running')}</p>}
        {job?.status === 'done' && (
          <Alert kind="ok">
            <span data-testid="backup-restore-done">{t(setup ? 'setup.restore.progress.done' : 'backup.srv.progress.done')}</span>
          </Alert>
        )}
        {job?.status === 'failed' && (
          <Alert kind="error">
            <span data-testid="backup-restore-failed">{has(errorKey) ? t(errorKey as MessageKey) : t('backup.srv.job.error.failed', { code })}</span>
            {job.error !== null && <strong data-testid="backup-job-changed">{job.error.changed || code === 'interrupted' ? t('backup.srv.job.changed') : t('backup.srv.job.unchanged')}</strong>}
          </Alert>
        )}
      </div>
      {job?.status === 'done' && (
        <div>
          <a className="btn btn-primary" href="/sign-in" data-testid="backup-restore-signin">
            {t('backup.srv.progress.signin')}
          </a>
        </div>
      )}
      {job?.status === 'failed' && (
        <div>
          <button type="button" className="btn" onClick={onLeave} data-testid="backup-restore-close">
            {t(setup ? 'setup.restore.progress.back' : 'backup.srv.progress.close')}
          </button>
        </div>
      )}
    </section>
  );
}

/** `true` while a job of the installation runs: the status is then asked again every 2 s. */
export function pollInterval(status: BackupStatus | undefined): number | false {
  return jobActive(status?.server?.job ?? null) ? POLL_MS : false;
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { useRef, useState, type FormEvent } from 'react';
import { BACKUP_STATUS_KEY, backupApi, type BackupStatus, type Job, type RecoverySheet } from '../../api/backup';
import { useI18n } from '../../i18n';
import { useCopy } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { useReauthFields } from './reauth';
import { StorageCard } from './StorageCard';
import { RestoreProgress, ServerBackupCard, pollInterval } from './BackupServerCards';
import { RESTORE_JOB_STORAGE, jobActive, restoreSteps, sheetAsText } from './backupModel';
import styles from './Backup.module.css';

/** The restore that runs on the server, if one does. */
const restoreOf = (status: BackupStatus | undefined): string | null => {
  const job = status?.server?.job;
  return jobActive(job) && job.kind === 'restore' ? job.id : null;
};

/** Asks before the sheet is left unkept: it cannot be shown again. */
function LeaveGuard({ active }: { active: boolean }) {
  const { t } = useI18n();
  const activeRef = useRef(active);
  activeRef.current = active;
  const blocker = useBlocker({ shouldBlockFn: () => activeRef.current, enableBeforeUnload: () => activeRef.current, withResolver: true });
  return (
    <Dialog open={blocker.status === 'blocked'} onClose={() => blocker.reset?.()} labelledBy="backup-leave-title">
      <div className="stack" data-testid="backup-leave-dialog">
        <h2 id="backup-leave-title">{t('backup.leave.title')}</h2>
        <p>{t('backup.leave.body')}</p>
        <div className="cluster">
          <button type="button" className="btn btn-primary" onClick={() => blocker.reset?.()}>
            {t('backup.leave.stay')}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => blocker.proceed?.()} data-testid="backup-leave-go">
            {t('backup.leave.go')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function Key({ value, testId }: { value: string; testId: string }) {
  return (
    <code className={styles['key']} data-testid={testId}>
      {value}
    </code>
  );
}

/** The recovery sheet. The keys live in this component's state and nowhere else; "Fertig" drops them. */
function Sheet({ sheet, onDone }: { sheet: RecoverySheet; onDone: () => void }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const [kept, setKept] = useState(false);
  const { copy, copied, failed } = useCopy();
  const current = sheet.backupKeys.find((entry) => entry.current) ?? sheet.backupKeys[0];
  const earlier = sheet.backupKeys.filter((entry) => entry !== current);
  const archive = `<${t('backup.sheet.archive')}>`;
  return (
    <div className="stack">
      <LeaveGuard active={!kept} />
      <Alert kind="ok">
        <span>{t('backup.sheet.created')}</span>
      </Alert>
      <article className={`card stack ${styles['sheet']}`} aria-labelledby="backup-sheet-title" data-testid="backup-sheet">
        <h2 id="backup-sheet-title">{t('backup.sheet.heading')}</h2>
        <dl className={styles['facts']}>
          <dt>{t('backup.sheet.date')}</dt>
          <dd data-testid="backup-sheet-date">{date(sheet.createdAt.slice(0, 10))}</dd>
          {sheet.origin !== null && (
            <>
              <dt>{t('backup.sheet.address')}</dt>
              <dd data-testid="backup-sheet-origin">{sheet.origin}</dd>
            </>
          )}
        </dl>
        <section className="stack-sm" aria-labelledby="backup-sheet-secret">
          <h3 id="backup-sheet-secret" className="h3">
            {t('backup.sheet.secretKey')}
          </h3>
          <p className="muted">{t('backup.sheet.secretKey.note')}</p>
          <Key value={sheet.secretKey} testId="backup-sheet-secret-key" />
        </section>
        {current !== undefined && (
          <section className="stack-sm" aria-labelledby="backup-sheet-current">
            <h3 id="backup-sheet-current" className="h3">
              {t('backup.sheet.backupKey')}
            </h3>
            <p className="muted">
              {t('backup.sheet.backupKey.note')} {t('backup.sheet.fingerprint', { fingerprint: current.fingerprint })}
            </p>
            <Key value={current.key} testId="backup-sheet-current-key" />
          </section>
        )}
        {earlier.length > 0 && (
          <section className="stack-sm" aria-labelledby="backup-sheet-earlier" data-testid="backup-sheet-earlier">
            <h3 id="backup-sheet-earlier" className="h3">
              {t('backup.sheet.earlier')}
            </h3>
            <p className="muted">{t('backup.sheet.earlier.note')}</p>
            {earlier.map((entry) => (
              <div key={entry.fingerprint + entry.createdAt} className="stack-sm">
                <p>{t('backup.sheet.earlierEntry', { date: date(entry.createdAt.slice(0, 10)), fingerprint: entry.fingerprint })}</p>
                <Key value={entry.key} testId="backup-sheet-earlier-key" />
              </div>
            ))}
          </section>
        )}
        <section className="stack-sm" aria-labelledby="backup-sheet-restore">
          <h3 id="backup-sheet-restore" className="h3">
            {t('backup.sheet.restore.title')}
          </h3>
          <ol className={styles['steps']}>
            {restoreSteps(t, archive).map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>
        <p>
          <strong>{t('backup.sheet.onceAgain')}</strong>
        </p>
      </article>
      <div className={`cluster ${styles['noPrint']}`}>
        <button type="button" className="btn" onClick={() => window.print()} data-testid="backup-sheet-print">
          <span>{t('backup.sheet.print')}</span>
        </button>
        <button type="button" className="btn" onClick={() => void copy(sheetAsText(sheet, i18n))} data-testid="backup-sheet-copy">
          <Icon name={copied ? 'check' : 'copy'} />
          <span>{copied ? t('action.copied') : t('backup.sheet.copy')}</span>
        </button>
      </div>
      {failed && <small className="field-error">{t('action.copyFailed')}</small>}
      <label className={`check ${styles['noPrint']}`}>
        <input type="checkbox" checked={kept} onChange={(event) => setKept(event.target.checked)} data-testid="backup-sheet-kept" />
        <span>{t('backup.sheet.confirm')}</span>
      </label>
      <div className={styles['noPrint']}>
        <button type="button" className="btn btn-primary" disabled={!kept} onClick={onDone} data-testid="backup-sheet-done">
          {t('backup.sheet.done')}
        </button>
      </div>
    </div>
  );
}

/** What a person reads before the key is made, and the confirmation that makes it. The answer goes to the parent and is never cached. */
function KeyForm({ replacing, onCreated }: { replacing: boolean; onCreated: (sheet: RecoverySheet) => void }) {
  const { t } = useI18n();
  const reauth = useReauthFields();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (pending || !reauth.validate()) return;
    setPending(true);
    setError(null);
    // No useMutation: its result would stay in the mutation cache.
    backupApi
      .createKey({ currentPassword: reauth.currentPassword, code: reauth.code })
      .then((sheet) => {
        reauth.reset();
        onCreated(sheet);
      })
      .catch((caught: unknown) => {
        setError(caught);
        setPending(false);
      });
  };
  return (
    <section className="card stack" aria-labelledby="backup-form-title" data-testid="backup-form-card">
      <h2 id="backup-form-title" className="h3">
        {replacing ? t('backup.form.title.replace') : t('backup.form.title.new')}
      </h2>
      <Alert kind="warn" title={t('backup.warn.title')} live={false}>
        <ul className="stack-sm" data-testid="backup-warning">
          <li>{t('backup.warn.once')}</li>
          <li>{t('backup.warn.contains')}</li>
          <li>{t('backup.warn.keep')}</li>
          <li>{t('backup.warn.without')}</li>
          <li>{t('backup.warn.lost')}</li>
        </ul>
      </Alert>
      <form className="stack" onSubmit={submit} noValidate data-testid="backup-form">
        {error !== null && <ErrorNotice error={error} />}
        {reauth.fields}
        <div>
          <button type="submit" className="btn btn-primary" disabled={pending} aria-busy={pending} data-testid="backup-submit">
            {pending ? t('backup.form.working') : replacing ? t('backup.form.submit.replace') : t('backup.form.submit.new')}
          </button>
        </div>
      </form>
    </section>
  );
}

function StatusCard({ status }: { status: BackupStatus }) {
  const { t, dateTime } = useI18n();
  return (
    <section className="card stack" aria-labelledby="backup-status" data-testid="backup-status">
      <h2 id="backup-status" className="h3">
        {t('backup.status.title')}
      </h2>
      <dl className={styles['facts']}>
        <dt>{t('backup.status.key')}</dt>
        <dd data-testid="backup-key-state">{status.keySet ? t('backup.status.key.set') : t('backup.status.key.none')}</dd>
        {status.keySet && status.keySetAt !== null && (
          <>
            <dt>{t('backup.status.setAt')}</dt>
            <dd data-testid="backup-key-set-at">{dateTime(status.keySetAt)}</dd>
          </>
        )}
        {status.keySet && status.keyFingerprint !== null && (
          <>
            <dt>{t('backup.status.fingerprint')}</dt>
            <dd data-testid="backup-key-fingerprint">{status.keyFingerprint}</dd>
            <dt>{t('backup.status.keyCount')}</dt>
            <dd data-testid="backup-key-count">{status.keyCount}</dd>
          </>
        )}
        <dt>{t('backup.status.last')}</dt>
        <dd data-testid="backup-last">
          {status.lastBackup === null
            ? t('backup.status.last.none')
            : t(status.lastBackup.encrypted ? 'backup.status.last.encrypted' : 'backup.status.last.plain', { when: dateTime(status.lastBackup.finishedAt) })}
        </dd>
        {status.lastRestore != null && (
          <>
            <dt>{t('backup.status.restored')}</dt>
            <dd data-testid="backup-last-restore">
              {t('backup.status.restored.value', { when: dateTime(status.lastRestore.finishedAt), archive: status.lastRestore.archiveName })}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

function HowCard({ service }: { service: boolean }) {
  const { t } = useI18n();
  return (
    <section className="card stack-sm" aria-labelledby="backup-how">
      <h2 id="backup-how" className="h3">
        {t('backup.how.title')}
      </h2>
      <p>{t(service ? 'backup.how.script.service' : 'backup.how.script')}</p>
      {!service && <p>{t('backup.how.page')}</p>}
      <p>{t('backup.how.unencrypted')}</p>
    </section>
  );
}

/** "Backup": the status of the backups for everybody, the backup key and its recovery sheet for the installation owner (ADR-0034). */
export function BackupPage() {
  const { t } = useI18n();
  const client = useQueryClient();
  // A restore in progress: its id lives in the session storage, so a reload finds it again. While it runs, only its own progress is asked for.
  const [restoreId, setRestoreId] = useState<string | null>(() => window.sessionStorage.getItem(RESTORE_JOB_STORAGE));
  const status = useQuery({ queryKey: BACKUP_STATUS_KEY, queryFn: ({ signal }) => backupApi.status(signal), staleTime: 0, refetchInterval: (query) => (restoreId !== null || restoreOf(query.state.data) !== null ? false : pollInterval(query.state.data)) });
  const [restoreJob, setRestoreJob] = useState<Job | null>(null);
  const activeRestoreId = restoreId ?? restoreOf(status.data);
  const startedRestore = (job: Job): void => {
    window.sessionStorage.setItem(RESTORE_JOB_STORAGE, job.id);
    setRestoreJob(job);
    setRestoreId(job.id);
  };
  const leaveRestore = (): void => {
    window.sessionStorage.removeItem(RESTORE_JOB_STORAGE);
    setRestoreId(null);
    setRestoreJob(null);
    void client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY });
  };
  const [sheet, setSheet] = useState<RecoverySheet | undefined>();
  const [replacing, setReplacing] = useState(false);
  const header = (
    <>
      <SettingsBreadcrumb current={t('backup.title')} />
      <PageHeader title={t('backup.title')} lead={t('backup.lead')} />
    </>
  );
  if (activeRestoreId !== null) {
    return (
      <>
        {header}
        <RestoreProgress key={activeRestoreId} jobId={activeRestoreId} initial={restoreJob?.id === activeRestoreId ? restoreJob : null} onLeave={leaveRestore} />
      </>
    );
  }
  if (sheet !== undefined) {
    return (
      <>
        {header}
        <Sheet
          sheet={sheet}
          onDone={() => {
            setSheet(undefined);
            setReplacing(false);
            void client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY });
          }}
        />
      </>
    );
  }
  return (
    <>
      {header}
      {status.isError && <ErrorNotice error={status.error} />}
      {status.data === undefined && !status.isError && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {status.data !== undefined && (
        <div className="stack-lg">
          {status.data.sheetOutdated === true && (
            <Alert kind="warn" title={t('backup.outdated.title')}>
              <span data-testid="backup-outdated">{t('backup.outdated.1')}</span>
              <span>{t('backup.outdated.2')}</span>
              <span>{t('backup.outdated.3')}</span>
            </Alert>
          )}
          <StatusCard status={status.data} />
          <HowCard service={status.data.server != null} />
          {status.data.isInstallationOwner && <StorageCard status={status.data} />}
          {status.data.isInstallationOwner && status.data.server != null && <ServerBackupCard status={status.data} server={status.data.server} onRestoreStarted={startedRestore} />}
          {!status.data.isInstallationOwner && (
            <p className="muted" data-testid="backup-not-owner">
              {t('backup.notOwner')}
            </p>
          )}
          {status.data.isInstallationOwner && (!status.data.keySet || replacing) && <KeyForm replacing={status.data.keySet} onCreated={setSheet} />}
          {status.data.isInstallationOwner && status.data.keySet && !replacing && (
            <div>
              <button type="button" className="btn" onClick={() => setReplacing(true)} data-testid="backup-replace">
                {t('backup.form.title.replace')}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

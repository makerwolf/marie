import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { setupApi, type SetupRestoreState } from '../../api/auth';
import { setupRestoreApi, errorCodeOf, type Archive, type Job } from '../../api/backup';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/translator';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Field, PasswordField, TextField } from '../../ui/Field';
import { RestoreProgress } from '../settings/BackupServerCards';
import { RESTORE_JOB_STORAGE, cleanKey, sizeLabel } from '../settings/backupModel';
import { AuthPage } from './AuthPage';

type Source = { readonly kind: 'file'; readonly file: File } | { readonly kind: 'server'; readonly name: string };
type FieldName = 'setupToken' | 'archive' | 'backupKey' | 'secretKey';
type Errors = Partial<Record<FieldName, string>>;

/** Which field a refusal belongs to; a code that belongs to none is shown as a notice. */
const FIELD_OF: Readonly<Record<string, FieldName>> = {
  invalid_setup_token: 'setupToken',
  invalid_backup_key: 'backupKey',
  invalid_secret_key: 'secretKey',
  not_a_backup: 'archive',
  upload_interrupted: 'archive',
  too_large: 'archive',
  backup_not_found: 'archive',
};

/** How often the setup status is asked while the backup service starts. */
const START_POLL_MS = 4000;

/** The block above the account form: is a backup at hand? Nothing if the server offers no restore. */
export function RestoreOffer({ restore, onOpen }: { restore: SetupRestoreState; onOpen: () => void }) {
  const { t } = useI18n();
  if (restore === 'none') return null;
  return (
    <section className="card stack-sm" aria-labelledby="setup-restore-offer" data-testid="setup-restore-offer">
      <h2 id="setup-restore-offer" className="h3">
        {t('setup.restore.offer.title')}
      </h2>
      <p>{t('setup.restore.offer.body')}</p>
      <div>
        <button type="button" className="btn" onClick={onOpen} data-testid="setup-restore-open">
          {t('setup.restore.offer.button')}
        </button>
      </div>
    </section>
  );
}

/**
 * Restore from a backup during the first-run setup. The keys of the recovery sheet live in this component's state only (never in a
 * storage) and are dropped when the restore has ended successfully. An archive that was uploaded stays known until a different file is
 * chosen, so a wrong key is corrected without a second upload.
 */
export function SetupRestore({ availability, resumeJobId, linkToken, onTokenRefused, onBack, onLeft }: { availability: SetupRestoreState; resumeJobId?: string | undefined; /** The token of the setup link: the field is not shown while there is one. */ linkToken?: string | undefined; onTokenRefused?: (() => void) | undefined; onBack: () => void; onLeft?: (() => void) | undefined }) {
  const { t, has, locale, dateTime } = useI18n();
  const [setupToken, setSetupToken] = useState(linkToken ?? '');
  const [backupKey, setBackupKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [source, setSource] = useState<Source | undefined>();
  const [uploaded, setUploaded] = useState<{ readonly file: File; readonly archive: Archive } | undefined>();
  const [serverArchives, setServerArchives] = useState<readonly Archive[] | undefined>();
  const [listing, setListing] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [notice, setNotice] = useState<unknown>(null);
  const [working, setWorking] = useState<'uploading' | 'starting' | undefined>();
  const [jobId, setJobId] = useState<string | undefined>(resumeJobId);
  const [focusTick, setFocusTick] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const noticeBox = useRef<HTMLDivElement>(null);

  // While the backup service starts, the setup status is asked again; a failed answer only means "not yet".
  const initiallyStarting = availability === 'starting';
  const status = useQuery({
    queryKey: ['setup', 'restore-availability'],
    queryFn: () => setupApi.status(),
    enabled: initiallyStarting && jobId === undefined,
    retry: false,
    refetchInterval: (query) => (query.state.data?.restore === 'starting' || query.state.data === undefined ? START_POLL_MS : false),
  });
  const current: SetupRestoreState = status.data?.restore ?? availability;

  useEffect(() => {
    if (focusTick === 0) return;
    const invalid = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    (invalid ?? noticeBox.current)?.focus();
  }, [focusTick]);

  const leaveProgress = useCallback((): void => {
    window.sessionStorage.removeItem(RESTORE_JOB_STORAGE);
    setJobId(undefined);
    // Asks the setup status again: if the installation is set up meanwhile, the route leads to the sign-in.
    onLeft?.();
  }, [onLeft]);
  const ended = useCallback((job: Job): void => {
    // The keys are not needed any more: drop them from memory as soon as the restore has worked.
    if (job.status !== 'done') return;
    setBackupKey('');
    setSecretKey('');
    setSetupToken('');
    setSource(undefined);
    setUploaded(undefined);
  }, []);

  if (jobId !== undefined) {
    return (
      <AuthPage title={t('setup.restore.progress.page')}>
        <div className="stack-lg">
          <RestoreProgress key={jobId} jobId={jobId} initial={null} onLeave={leaveProgress} mode="setup" onEnded={ended} />
        </div>
      </AuthPage>
    );
  }

  const fail = (field: FieldName | undefined, error: unknown): void => {
    const code = errorCodeOf(error);
    const key = `setup.restore.error.${code ?? ''}`;
    setErrors({});
    setNotice(null);
    if (code === 'invalid_setup_token' && linkToken !== undefined) {
      // The token of the link is not the current one: the field comes back, empty, so the person can type one.
      setSetupToken('');
      onTokenRefused?.();
    }
    if (field !== undefined && code !== undefined && has(key)) setErrors({ [field]: t(key as MessageKey) });
    else setNotice(error);
    setFocusTick((tick) => tick + 1);
  };

  const loadList = (): void => {
    setNotice(null);
    if (setupToken.trim() === '') {
      setErrors({ setupToken: t('form.required') });
      setFocusTick((tick) => tick + 1);
      return;
    }
    setErrors({});
    setListing(true);
    setupRestoreApi
      .archives(setupToken.trim())
      .then((archives) => setServerArchives(archives))
      .catch((caught: unknown) => fail(FIELD_OF[errorCodeOf(caught) ?? ''] === 'setupToken' ? 'setupToken' : undefined, caught))
      .finally(() => setListing(false));
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (working !== undefined) return;
    const required = t('form.required');
    const keyProblem = t('setup.restore.error.key_format');
    const cleanBackup = cleanKey(backupKey);
    const cleanSecret = cleanKey(secretKey);
    const next: Errors = {
      ...(setupToken.trim() === '' && { setupToken: required }),
      ...(source === undefined && { archive: t('setup.restore.error.archive_required') }),
      ...(backupKey.trim() === '' ? { backupKey: required } : cleanBackup === undefined && { backupKey: keyProblem }),
      ...(secretKey.trim() === '' ? { secretKey: required } : cleanSecret === undefined && { secretKey: keyProblem }),
    };
    setErrors(next);
    setNotice(null);
    if (Object.keys(next).length > 0 || source === undefined || cleanBackup === undefined || cleanSecret === undefined) {
      setFocusTick((tick) => tick + 1);
      return;
    }
    const token = setupToken.trim();
    void (async () => {
      let field: FieldName | undefined;
      try {
        let archiveName: string;
        if (source.kind === 'server') archiveName = source.name;
        else if (uploaded !== undefined && uploaded.file === source.file) archiveName = uploaded.archive.name;
        else {
          setWorking('uploading');
          field = 'archive';
          const archive = await setupRestoreApi.upload(source.file, token);
          setUploaded({ file: source.file, archive });
          archiveName = archive.name;
        }
        setWorking('starting');
        field = undefined;
        const job = await setupRestoreApi.start({ setupToken: token, archiveName, backupKey: cleanBackup, secretKey: cleanSecret });
        window.sessionStorage.setItem(RESTORE_JOB_STORAGE, job.id);
        setJobId(job.id);
      } catch (caught: unknown) {
        const code = errorCodeOf(caught);
        if (code === 'backup_not_found') setUploaded(undefined);
        fail(FIELD_OF[code ?? ''] ?? field, caught);
      } finally {
        setWorking(undefined);
      }
    })();
  };

  const chosenLabel =
    source === undefined
      ? undefined
      : source.kind === 'server'
        ? t('setup.restore.archive.chosenServer', { name: source.name })
        : uploaded !== undefined && uploaded.file === source.file
          ? t('setup.restore.archive.chosenUploaded', { name: source.file.name })
          : t('setup.restore.archive.chosen', { name: source.file.name });

  return (
    <AuthPage title={t('setup.restore.title')} lead={t('setup.restore.lead')}>
      <div className="stack-lg">
        {current === 'starting' && (
          <Alert kind="info" title={t('setup.restore.starting.title')}>
            <span data-testid="setup-restore-starting">{t('setup.restore.starting.body')}</span>
          </Alert>
        )}
        {current === 'none' && <Alert kind="warn">{t('setup.restore.unavailable')}</Alert>}
        {current === 'available' && (
          <form ref={form} className="stack" onSubmit={submit} noValidate data-testid="setup-restore-form">
            {window.isSecureContext === false && (
              <Alert kind="warn" live={false}>
                <span data-testid="setup-restore-insecure">{t('setup.restore.insecure')}</span>
              </Alert>
            )}
            <div ref={noticeBox} tabIndex={-1}>
              {notice !== null && <ErrorNotice error={notice} />}
            </div>
            {linkToken === undefined ? (
              <TextField label={t('setup.token.label')} hint={t('setup.token.hint')} name="setupToken" autoComplete="off" autoCapitalize="none" spellCheck={false} value={setupToken} onChange={(event) => setSetupToken(event.target.value)} error={errors.setupToken} />
            ) : (
              <p className="hint" data-testid="setup-token-from-link">{t('setup.token.fromLink')}</p>
            )}
            <Field label={t('setup.restore.archive.label')} hint={t('backup.srv.upload.hint')} error={errors.archive}>
              {(aria) => (
                <input
                  className="input"
                  type="file"
                  accept=".enc,.tar.enc,application/octet-stream"
                  {...aria}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file !== undefined) setSource({ kind: 'file', file });
                  }}
                  data-testid="setup-restore-file"
                />
              )}
            </Field>
            {chosenLabel !== undefined && (
              <p className="muted" data-testid="setup-restore-chosen">
                {chosenLabel}
              </p>
            )}
            <div className="stack-sm">
              <div>
                <button type="button" className="btn btn-quiet btn-sm" onClick={loadList} disabled={listing} aria-busy={listing} data-testid="setup-restore-list">
                  {t('setup.restore.server.open')}
                </button>
              </div>
              {listing && (
                <p role="status" className="muted">
                  {t('setup.restore.server.loading')}
                </p>
              )}
              {serverArchives !== undefined && serverArchives.length === 0 && <p className="muted">{t('setup.restore.server.none')}</p>}
              {serverArchives !== undefined && serverArchives.length > 0 && (
                <fieldset className="stack-sm" data-testid="setup-restore-archives">
                  <legend>{t('setup.restore.server.legend')}</legend>
                  {serverArchives.map((archive) => (
                    <label key={archive.name} className="choice">
                      <input type="radio" name="serverArchive" checked={source?.kind === 'server' && source.name === archive.name} onChange={() => setSource({ kind: 'server', name: archive.name })} />
                      <span>
                        <strong>{dateTime(archive.createdAt)}</strong>
                        <br />
                        <small className="muted">
                          {t(`backup.srv.kind.${archive.kind}`)} · {sizeLabel(archive.sizeBytes, locale)} · <span style={{ overflowWrap: 'anywhere' }}>{archive.name}</span>
                        </small>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
            </div>
            <PasswordField label={t('setup.restore.backupKey.label')} hint={t('setup.restore.backupKey.hint')} name="backupKey" autoComplete="off" value={backupKey} onChange={(event) => setBackupKey(event.target.value)} error={errors.backupKey} />
            <PasswordField label={t('setup.restore.secretKey.label')} hint={t('setup.restore.secretKey.hint')} name="secretKey" autoComplete="off" value={secretKey} onChange={(event) => setSecretKey(event.target.value)} error={errors.secretKey} />
            <Alert kind="info" live={false}>
              <span>{t('setup.restore.after')}</span>
            </Alert>
            <div className="cluster">
              <button type="submit" className="btn btn-primary" disabled={working !== undefined} aria-busy={working !== undefined} data-testid="setup-restore-submit">
                {working === 'uploading' ? t('setup.restore.uploading') : working === 'starting' ? t('setup.restore.starting.submit') : t('setup.restore.submit')}
              </button>
            </div>
          </form>
        )}
        <p>
          <button type="button" className="btn btn-quiet btn-sm" onClick={onBack} disabled={working !== undefined} data-testid="setup-restore-back">
            {t('setup.restore.back')}
          </button>
        </p>
      </div>
    </AuthPage>
  );
}

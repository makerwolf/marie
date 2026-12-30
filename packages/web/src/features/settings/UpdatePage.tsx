import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { errorCodeOf } from '../../api/backup';
import { UPDATE_KEY, updateApi, type UpdateOwnerView, type UpdateState } from '../../api/update';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/translator';
import { useCopy } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { useReauthFields } from './reauth';
import { HOST_COMMAND, POLL_UPDATE_MS, commandAfterFailure, needsFinish, stateFinal, stepStates, updateRunning } from './updateModel';
import styles from './Update.module.css';

/** The sentence of a refusal: the page's own text for a known code, else the generic notice. */
function CodeNotice({ error }: { error: unknown }) {
  const { t, has } = useI18n();
  const code = errorCodeOf(error);
  const key = `update.error.${code ?? ''}`;
  if (code !== undefined && has(key)) {
    return (
      <Alert kind="error">
        <span>{t(key as MessageKey)}</span>
      </Alert>
    );
  }
  return <ErrorNotice error={error} />;
}

function Command({ text, testId }: { text: string; testId: string }) {
  const { t } = useI18n();
  const { copy, copied } = useCopy();
  return (
    <div className="stack-sm">
      <code className={styles['command']} data-testid={testId}>
        {text}
      </code>
      <div>
        <button type="button" className="btn btn-sm" onClick={() => void copy(text)}>
          <Icon name={copied ? 'check' : 'copy'} />
          <span>{copied ? t('action.copied') : t('update.command.copy')}</span>
        </button>
      </div>
    </div>
  );
}

function StatusCard({ view }: { view: UpdateOwnerView }) {
  const { t, dateTime } = useI18n();
  const release = view.release;
  return (
    <section className="card stack" aria-labelledby="update-status" data-testid="update-status">
      <h2 id="update-status" className="h3">
        {t('update.status.title')}
      </h2>
      <dl className={styles['facts']}>
        <dt>{t('update.status.installed')}</dt>
        <dd data-testid="update-installed">{view.installedVersion ?? t('update.status.installed.none')}</dd>
        <dt>{t('update.status.newest')}</dt>
        <dd data-testid="update-newest">{release === null ? t('update.status.newest.none') : release.name === release.tag ? release.tag : `${release.name} (${release.tag})`}</dd>
        <dt>{t('update.status.lastCheck')}</dt>
        <dd data-testid="update-last-check">
          {!view.checkEnabled && view.lastCheck === null
            ? t('update.status.lastCheck.off')
            : view.lastCheck === null
              ? t('update.status.lastCheck.none')
              : view.lastCheck.error === null
                ? dateTime(view.lastCheck.at)
                : t('update.status.lastCheck.failed', { when: dateTime(view.lastCheck.at) })}
        </dd>
      </dl>
      {view.lastCheck?.error != null && (
        <Alert kind="warn">
          <span data-testid="update-check-error">{t(`update.checkError.${view.lastCheck.error}` as MessageKey)}</span>
        </Alert>
      )}
      <p data-testid="update-comparison">{t(`update.comparison.${view.comparison}` as MessageKey)}</p>
    </section>
  );
}

function NotesCard({ view }: { view: UpdateOwnerView }) {
  const { t } = useI18n();
  const release = view.release;
  if (release === null || (view.comparison !== 'newer' && view.comparison !== 'uncomparable')) return null;
  return (
    <section className="card stack" aria-labelledby="update-notes-title" data-testid="update-notes-card">
      <h2 id="update-notes-title" className="h3">
        {t('update.notes.title', { name: release.name })}
      </h2>
      {release.notes.trim() === '' ? (
        <p className="muted">{t('update.notes.none')}</p>
      ) : (
        <pre className={styles['notes']} data-testid="update-notes">
          {release.notes}
        </pre>
      )}
      {release.url !== null && (
        <p>
          <a href={release.url} target="_blank" rel="noopener noreferrer" data-testid="update-release-link">
            {t('update.notes.link')}
          </a>
        </p>
      )}
    </section>
  );
}

function StartDialog({ view, tag, onClose, onStarted }: { view: UpdateOwnerView; tag: string; onClose: () => void; onStarted: () => void }) {
  const { t } = useI18n();
  const reauth = useReauthFields();
  const uncomparable = view.comparison === 'uncomparable';
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (pending || (uncomparable && !confirmed) || !reauth.validate()) return;
    setPending(true);
    setError(null);
    updateApi
      .start({ tag, password: reauth.currentPassword, code: reauth.code, allowUncomparable: uncomparable })
      .then(() => {
        reauth.reset();
        onStarted();
      })
      .catch((caught: unknown) => {
        setError(caught);
        setPending(false);
      });
  };
  return (
    <Dialog open onClose={onClose} labelledBy="update-start-title" wide>
      <form className="stack" onSubmit={submit} noValidate data-testid="update-start-dialog">
        <h2 id="update-start-title">{t('update.start.title', { tag })}</h2>
        <Alert kind="warn" title={t('update.start.warn.title')} live={false}>
          <ul className="stack-sm">
            <li>{t('update.start.warn.backup')}</li>
            <li>{t('update.start.warn.restart')}</li>
            <li>{t('update.start.warn.noWayBack')}</li>
          </ul>
        </Alert>
        {uncomparable && (
          <label className="check">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} data-testid="update-uncomparable-confirm" />
            <span>{t('update.start.uncomparable')}</span>
          </label>
        )}
        {error !== null && <CodeNotice error={error} />}
        {reauth.fields}
        <div className="cluster">
          <button type="button" className="btn" onClick={onClose}>
            {t('update.cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={pending || (uncomparable && !confirmed)} aria-busy={pending} data-testid="update-start-submit">
            {pending ? t('update.start.working') : t('update.start.submit')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The way to an update: the button where the service of the host answers and can be given a request, else the command and why. */
function ActionCard({ view, onStarted }: { view: UpdateOwnerView; onStarted: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const installable = (view.comparison === 'newer' || view.comparison === 'uncomparable') && view.release !== null;
  if (!installable) return null;
  const release = view.release;
  return (
    <section className="card stack" aria-labelledby="update-action-title" data-testid="update-action">
      <h2 id="update-action-title" className="h3">
        {t('update.action.title')}
      </h2>
      {view.requestExpired && (
        <Alert kind="warn">
          <span data-testid="update-expired">{t('update.action.expired')}</span>
        </Alert>
      )}
      {view.host.available && view.folderWritable ? (
        <>
          <p>{t('update.action.lead')}</p>
          <div>
            <button type="button" className="btn btn-primary" onClick={() => setOpen(true)} data-testid="update-start">
              {t('update.action.button', { tag: release?.tag ?? '' })}
            </button>
          </div>
          {open && release !== null && <StartDialog view={view} tag={release.tag} onClose={() => setOpen(false)} onStarted={() => (setOpen(false), onStarted())} />}
        </>
      ) : (
        <div className="stack-sm" data-testid="update-no-host">
          <p>{t(view.host.available ? 'update.action.notWritable' : 'update.action.nohost')}</p>
          <Command text={HOST_COMMAND} testId="update-host-command" />
        </div>
      )}
    </section>
  );
}

function stepLabel(step: string): MessageKey {
  return `update.step.${step}` as MessageKey;
}

/** While an update runs: the steps, and the plain sentence while the server is away. */
function RunningCard({ view, away }: { view: UpdateOwnerView; away: boolean }) {
  const { t, dateTime } = useI18n();
  const state = view.state;
  const waiting = state === null || stateFinal(state) || (view.request !== null && state.id !== view.request.id);
  const tag = view.request?.tag ?? state?.tag ?? '';
  return (
    <section className="card stack" aria-labelledby="update-running-title" data-testid="update-running">
      <h2 id="update-running-title" className="h3">
        {t('update.running.title', { tag })}
      </h2>
      {waiting && <p role="status">{t('update.running.waiting')}</p>}
      <ol className={styles['steps']} aria-label={t('update.running.steps')}>
        {stepStates(waiting ? null : state).map(({ step, state: stepState }) => (
          <li key={step} className={`${styles['step']} ${stepState === 'running' ? styles['stepRunning'] : stepState === 'done' ? styles['stepDone'] : ''}`} data-testid={`update-step-${step}`} data-state={stepState}>
            <span aria-hidden="true">{stepState === 'done' ? '✓' : stepState === 'running' ? '…' : '·'}</span>
            <span>{t(stepLabel(step))}</span>
          </li>
        ))}
      </ol>
      {state !== null && !stateFinal(state) && <small className="muted">{t('update.running.since', { when: dateTime(state.startedAt) })}</small>}
      {away && (
        <p role="status" data-testid="update-restarting">
          {t('update.running.restarting')}
        </p>
      )}
    </section>
  );
}

function ResultCard({ state, sawRunning, installed }: { state: UpdateState; sawRunning: boolean; installed: string | null }) {
  const { t, dateTime, has } = useI18n();
  const when = dateTime(state.endedAt ?? state.startedAt);
  if (state.step === 'done') {
    return (
      <Alert kind="ok">
        <span data-testid="update-done">{t('update.result.done', { tag: state.tag, when })}</span>
        {sawRunning && (
          <div>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()} data-testid="update-reload">
              {t('update.result.reload')}
            </button>
          </div>
        )}
      </Alert>
    );
  }
  const code = state.error ?? 'update_failed';
  const key = `update.result.error.${code}`;
  const command = commandAfterFailure(state.error, state.tag, installed);
  return (
    <section className="card stack" data-testid="update-failed">
      <Alert kind="error">
        <span>{t('update.result.failed', { tag: state.tag, when })}</span>
        <span data-testid="update-failed-reason">{has(key) ? t(key as MessageKey) : t('update.result.error.update_failed')}</span>
      </Alert>
      <p>{t(needsFinish(state.error, state.tag, installed) ? 'update.result.command.finish' : 'update.result.command.again')}</p>
      <Command text={command} testId="update-failed-command" />
      <p className="muted">{t('update.result.log')}</p>
    </section>
  );
}

/** The switch and the button "Jetzt prüfen", and what leaves the server when it looks. */
function CheckCard({ view }: { view: UpdateOwnerView }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [pending, setPending] = useState<boolean | null>(null);
  const [checking, setChecking] = useState(false);
  const [tooSoon, setTooSoon] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const checked = pending ?? view.checkEnabled;
  const change = (value: boolean): void => {
    setPending(value);
    setError(null);
    updateApi
      .setCheckEnabled(value)
      .then(() => client.invalidateQueries({ queryKey: UPDATE_KEY }))
      .catch((caught: unknown) => setError(caught))
      .finally(() => setPending(null));
  };
  const check = (): void => {
    setChecking(true);
    setTooSoon(false);
    setError(null);
    updateApi
      .check()
      .then((answer) => {
        setTooSoon(answer.outcome === 'too_soon');
        return client.invalidateQueries({ queryKey: UPDATE_KEY });
      })
      .catch((caught: unknown) => setError(caught))
      .finally(() => setChecking(false));
  };
  return (
    <section className="card stack" aria-labelledby="update-check-title" data-testid="update-check-card">
      <h2 id="update-check-title" className="h3">
        {t('update.check.title')}
      </h2>
      <div className="stack-sm">
        <label className="check">
          <input type="checkbox" checked={checked} disabled={pending !== null} aria-describedby="update-check-hint" onChange={(event) => change(event.target.checked)} data-testid="update-check-switch" />
          <span>{t('update.check.label')}</span>
        </label>
        <small id="update-check-hint" className="muted" data-testid="update-check-hint">
          {t('update.check.hint')}
        </small>
      </div>
      <div className="cluster">
        <button type="button" className="btn" disabled={!view.checkEnabled || checking} aria-busy={checking} onClick={check} data-testid="update-check-now">
          {t('update.check.now')}
        </button>
        {tooSoon && (
          <span role="status" className="muted" data-testid="update-too-soon">
            {t('update.check.tooSoon')}
          </span>
        )}
      </div>
      {error !== null && <CodeNotice error={error} />}
    </section>
  );
}

/** "Aktualisierung": the newest release, the button that asks the host service to install it, and the progress (ADR-0064). */
export function UpdatePage() {
  const { t } = useI18n();
  const client = useQueryClient();
  const [submitted, setSubmitted] = useState(false);
  const sawRunning = useRef(false);
  const query = useQuery({
    queryKey: UPDATE_KEY,
    queryFn: ({ signal }) => updateApi.view(signal),
    staleTime: 0,
    // While an update is open the page keeps asking, also while the server restarts and the asks fail.
    refetchInterval: (q) => {
      const data = q.state.data;
      return submitted || (data?.isInstallationOwner === true && updateRunning(data)) ? POLL_UPDATE_MS : false;
    },
  });
  const data = query.data;
  const owner = data?.isInstallationOwner === true ? data : undefined;
  const running = updateRunning(owner);
  useEffect(() => {
    if (running) sawRunning.current = true;
  }, [running]);
  // Once the page has seen the request or a state, its own wait is over.
  useEffect(() => {
    if (submitted && running) setSubmitted(false);
  }, [submitted, running]);
  const away = query.isRefetchError && (running || submitted || sawRunning.current);
  return (
    <>
      <SettingsBreadcrumb current={t('update.title')} />
      <PageHeader title={t('update.title')} lead={t('update.lead')} />
      {query.isError && !away && data === undefined && <ErrorNotice error={query.error} />}
      {data === undefined && !query.isError && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {data !== undefined && !data.isInstallationOwner && (
        <p className="muted" data-testid="update-not-owner">
          {t('update.notOwner')}
        </p>
      )}
      {owner !== undefined && (
        <div className="stack-lg">
          {(running || submitted) && <RunningCard view={owner} away={away} />}
          {!running && !submitted && owner.state !== null && stateFinal(owner.state) && (sawRunning.current || owner.state.step === 'failed') && <ResultCard state={owner.state} sawRunning={sawRunning.current} installed={owner.installedVersion} />}
          <StatusCard view={owner} />
          {!running && !submitted && (
            <>
              <NotesCard view={owner} />
              <ActionCard
                view={owner}
                onStarted={() => {
                  setSubmitted(true);
                  void client.invalidateQueries({ queryKey: UPDATE_KEY });
                }}
              />
            </>
          )}
          {!running && !submitted && <CheckCard view={owner} />}
        </div>
      )}
    </>
  );
}

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { commandQuery, useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { TextField } from '../../ui/Field';
import { domainText } from './importModel';
import { useRefreshImport } from './importQueries';
import styles from './Import.module.css';

/** Where a token may be typed: over HTTPS, or on the machine itself. Anything else sends it unencrypted. */
export function tokenMayTravel(place: { readonly protocol: string; readonly hostname: string }): boolean {
  return place.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]', '::1'].includes(place.hostname);
}

/** The fixed resource names of the server's progress (`import_draft.fetch_status`) that have a readable label. */
const LABELLED = new Set([
  'contacts', 'contactAddresses', 'communicationWays', 'communicationWayKeys', 'accountingContacts', 'contactCustomFields', 'contactCustomFieldSettings',
  'parts', 'invoices', 'orders', 'creditNotes', 'vouchers', 'checkAccounts', 'checkAccountTransactions', 'privateTransactionRules', 'tags', 'tagRelations',
  'invoicePositions', 'orderPositions', 'creditNotePositions', 'voucherPositions', 'receiptGuidanceAllAccounts', 'files',
]);

function ResourceLabel({ name }: { name: string | null }) {
  const i18n = useI18n();
  const key = `import.fetch.resource.${name ?? ''}`;
  if (name === null) return <>{i18n.t('import.fetch.resource.start')}</>;
  if (LABELLED.has(name) && i18n.has(key)) return <>{i18n.t(key)}</>;
  if (name.startsWith('undocumented_')) return <>{i18n.t('import.fetch.resource.settings')}</>;
  return <code>{name}</code>;
}

type Place = { readonly protocol: string; readonly hostname: string };

function FetchState({ canWrite, where }: { canWrite: boolean; where?: Place | undefined }) {
  const i18n = useI18n();
  const { t, number, dateTime } = i18n;
  const refresh = useRefreshImport();
  const [pollUntil, setPollUntil] = useState(0);
  const [startError, setStartError] = useState<unknown>(null);
  const [token, setToken] = useState('');
  const status = useQuery({
    ...commandQuery('import_draft.fetch_status', {}, 0),
    // The job begins after the command has committed, so the first answers after a start may still say "idle".
    refetchInterval: (query) => (query.state.data?.state === 'running' || Date.now() < pollUntil ? 2000 : false),
  });
  // gcTime 0 and a reset after every use: the mutation cache must not keep the token as a variable.
  const start = useCommandMutation('import_draft.fetch_export', { gcTime: 0 });
  const cancel = useCommandMutation('import_draft.cancel_fetch', { onSettled: () => void status.refetch() });
  const state = status.data?.state ?? 'idle';
  const running = state === 'running';

  // When a fetch ends, the list of exports has a new entry.
  const previous = useRef(state);
  useEffect(() => {
    if (previous.current === 'running' && state === 'finished') void refresh();
    previous.current = state;
  }, [state, refresh]);

  const secure = tokenMayTravel(where ?? window.location);
  const busy = start.isPending || running;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const value = token.trim();
    if (value === '' || !secure || busy) return;
    // The state is emptied before anything else happens: the token lives in this variable and in the request only.
    setToken('');
    setStartError(null);
    try {
      await start.mutateAsync({ token: value });
      setPollUntil(Date.now() + 15_000);
      await status.refetch();
    } catch (error) {
      setStartError(error);
    } finally {
      start.reset();
    }
  }

  const progress = status.data?.progress ?? null;
  const startedAt = status.data?.startedAt ?? null;
  return (
    <div className="stack-sm">
      {canWrite ? (
        <form className="stack-sm" onSubmit={(event) => void submit(event)} data-testid="import-fetch-form" noValidate>
          {!secure && (
            <Alert kind="warn" live={false}>
              <span data-testid="import-fetch-insecure">{t('import.fetch.insecure')}</span>
            </Alert>
          )}
          <TextField
            label={t('import.fetch.token')}
            hint={t('import.fetch.tokenHint')}
            type="password"
            name="sevdesk-token"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="none"
            value={token}
            disabled={busy || !secure}
            onChange={(event) => setToken(event.target.value)}
          />
          <div className="cluster">
            <button type="submit" className="btn btn-primary" disabled={token.trim() === '' || busy || !secure}>
              {t('import.fetch.start')}
            </button>
          </div>
        </form>
      ) : (
        <Alert kind="info" live={false}>
          <span>{t('import.fetch.readOnly')}</span>
        </Alert>
      )}
      {startError !== null && <ErrorNotice error={startError} />}
      {cancel.error !== null && <ErrorNotice error={cancel.error} />}
      {status.isError && <ErrorNotice error={status.error} />}
      {running && (
        <div className="stack-sm" data-testid="import-fetch-progress">
          <p role="status" className="cluster">
            <span className="spinner" aria-hidden="true" />
            <span>{startedAt === null ? t('import.fetch.running') : t('import.fetch.runningSince', { when: dateTime(startedAt) })}</span>
          </p>
          {progress !== null && (
            <dl className={styles['facts']}>
              <dt>{t('import.fetch.progress.now')}</dt>
              <dd>
                <ResourceLabel name={progress.resource} />
              </dd>
              <dt>{t('import.fetch.progress.resources')}</dt>
              <dd>{t('import.fetch.progress.of', { done: number(progress.resourcesDone), total: number(progress.resourcesTotal) })}</dd>
              <dt>{t('import.fetch.progress.files')}</dt>
              <dd>{progress.filesTotal === null ? t('import.fetch.progress.filesUnknown', { done: number(progress.filesDone) }) : t('import.fetch.progress.of', { done: number(progress.filesDone), total: number(progress.filesTotal) })}</dd>
            </dl>
          )}
          {canWrite && (
            <div className="cluster">
              <button type="button" className="btn" disabled={cancel.isPending} onClick={() => cancel.mutate({})}>
                {t('import.fetch.cancel')}
              </button>
            </div>
          )}
        </div>
      )}
      {state === 'finished' && (
        <Alert kind="ok" live={false}>
          <span data-testid="import-fetch-finished">{t('import.fetch.finished', { name: status.data?.exportName ?? '' })}</span>
        </Alert>
      )}
      {state === 'failed' && (
        <Alert kind="error" live={false}>
          <span data-testid="import-fetch-failed">{t('import.fetch.failed', { reason: domainText(i18n, status.data?.failureCode ?? null) })}</span>
        </Alert>
      )}
      {state === 'cancelled' && (
        <Alert kind="info" live={false}>
          <span>{t('import.fetch.cancelled')}</span>
        </Alert>
      )}
    </div>
  );
}

/** The fetch of the export from the old system with a token (ADR-0024, step 4b). */
/** `where` is for tests: the address the page is served from (the default is the real one). */
export function FetchExport({ canWrite, where }: { canWrite: boolean; where?: Place }) {
  const { t } = useI18n();
  return (
    <section className="stack-sm" aria-labelledby="import-fetch-title" data-testid="import-fetch">
      <h3 id="import-fetch-title" className="h4">
        {t('import.fetch.title')}
      </h3>
      <p>{t('import.fetch.what')}</p>
      <ul className={styles['list']}>
        <li>{t('import.fetch.token.what')}</li>
        <li>{t('import.fetch.token.where')}</li>
        <li>{t('import.fetch.token.kept')}</li>
        <li>{t('import.fetch.long')}</li>
        <li>{t('import.fetch.after')}</li>
      </ul>
      <FetchState canWrite={canWrite} where={where} />
    </section>
  );
}

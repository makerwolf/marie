import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { hardNavigation, isSafeRedirect } from '../../lib/navigation';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { useRefreshBank } from './bankQueries';
import { ConnectedNote, FailureNotice, RenewedNote } from './BankConnection';
import { RETURN_POLL_LIMIT_MS, WAIT_POLL_LIMIT_MS, type BankConnectionInfo, type ConnectFailure } from './connectionModel';

type FlowState =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'redirect'; readonly url: string }
  | { readonly kind: 'connected'; readonly connection: BankConnectionInfo; readonly renewed: boolean }
  | { readonly kind: 'failed'; readonly failure: ConnectFailure }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'error'; readonly error: unknown };

/**
 * Finishes a connection after the bank sent the person back: asks the server (`bank_connection.continue`) and, while the
 * bank is still answering, again after the time the server names, for three minutes at most. Never two calls at once
 * (a re-render or React's strict mode must not start a second one), and nothing more once the page is left.
 *
 * `wait`: the person does not come back from the bank, they confirm there in another tab (ADR-0077, section 3). Then the
 * limit is the life of the flow, and the page asks at once when the person looks at this tab again.
 */
function useFinishConnection(bankAccountId: string, wait: boolean): FlowState {
  const refresh = useRefreshBank();
  const [state, setState] = useState<FlowState>({ kind: 'waiting' });
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const finished = useRef(false);
  const startedAt = useRef<number | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const attempt = useCallback(async (): Promise<void> => {
    if (inFlight.current || finished.current) return;
    inFlight.current = true;
    clearTimeout(timer.current);
    startedAt.current ??= Date.now();
    const first = startedAt.current;
    let next: FlowState | undefined;
    let retryMs = 0;
    try {
      const step = await callCommand('bank_connection.continue', { bankAccountId });
      if (step.status === 'waiting') {
        retryMs = Math.max(1, step.retryAfterSeconds ?? 2) * 1000;
        next = Date.now() - first + retryMs > (wait ? WAIT_POLL_LIMIT_MS : RETURN_POLL_LIMIT_MS) ? { kind: 'timeout' } : undefined;
      } else if (step.status === 'redirect' && step.redirectUrl !== null)
        next = isSafeRedirect(step.redirectUrl) ? { kind: 'redirect', url: step.redirectUrl } : { kind: 'failed', failure: { reason: 'provider_error', message: null } };
      else if (step.status === 'connected' && step.connection !== null) next = { kind: 'connected', connection: step.connection, renewed: step.renewed };
      else next = { kind: 'failed', failure: step.failure ?? { reason: 'provider_error', message: null } };
    } catch (error) {
      next = { kind: 'error', error };
    }
    inFlight.current = false;
    if (!mounted.current) return;
    if (next === undefined) {
      timer.current = setTimeout(() => void attempt(), retryMs);
      return;
    }
    finished.current = true;
    setState(next);
    if (next.kind === 'connected') await refresh();
  }, [bankAccountId, refresh, wait]);

  useEffect(() => {
    mounted.current = true;
    void attempt();
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, [attempt]);

  useEffect(() => {
    if (!wait) return;
    const look = (): void => {
      if (document.visibilityState !== 'hidden') void attempt();
    };
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [wait, attempt]);

  return state;
}

function ReturnBody({ bankAccountId, wait }: { bankAccountId: string; wait: boolean }) {
  const { t } = useI18n();
  const state = useFinishConnection(bankAccountId, wait);
  const back = (
    <p>
      <Link to="/bank" search={{ account: bankAccountId }} data-testid="return-back">
        ‹ {t('bankReturn.back')}
      </Link>
    </p>
  );
  return (
    <div className="stack" data-testid="bank-return">
      {/* The state of the connection is read out as it changes. */}
      <div role="status" aria-live="polite" className="stack-sm">
        {state.kind === 'waiting' && (
          <>
            <p data-testid="return-waiting">{t(wait ? 'bankReturn.wait' : 'bankReturn.waiting')}</p>
            <p className="hint">{t(wait ? 'bankReturn.wait.hint' : 'bankReturn.waiting.hint')}</p>
          </>
        )}
        {state.kind === 'connected' && (
          <Alert kind="ok" title={t(state.renewed ? 'bankReturn.renewed.title' : 'bankReturn.connected.title')}>
            {state.renewed ? <RenewedNote connection={state.connection} /> : <ConnectedNote connection={state.connection} />}
          </Alert>
        )}
      </div>
      {state.kind === 'redirect' && (
        <section className="stack" aria-labelledby="return-redirect">
          <h2 id="return-redirect" className="h3">
            {t('bankReturn.redirect.title')}
          </h2>
          <p>{t('bankReturn.redirect.body')}</p>
          <div className="cluster">
            <button type="button" className="btn btn-primary" onClick={() => hardNavigation.go(state.url)} data-testid="return-to-bank">
              {t('bankReturn.redirect.button')}
            </button>
          </div>
        </section>
      )}
      {state.kind === 'failed' && (
        <div className="stack" data-testid="return-failed">
          <h2 className="h3">{t('bankReturn.failed.title')}</h2>
          <FailureNotice failure={state.failure} />
        </div>
      )}
      {state.kind === 'timeout' && (
        <Alert kind="warn" title={t(wait ? 'bankReturn.wait.timeout.title' : 'bankReturn.timeout.title')}>
          <span data-testid="return-timeout">{t(wait ? 'bankReturn.wait.timeout.body' : 'bankReturn.timeout.body')}</span>
        </Alert>
      )}
      {state.kind === 'error' && <ErrorNotice error={state.error} />}
      {back}
    </div>
  );
}

/** The page the bank sends the person back to (`/bank/connection/return?account=…`), or waits on for them (`&wait=true`). */
export function BankConnectionReturn({ bankAccountId, wait = false }: { bankAccountId: string | undefined; wait?: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <PageHeader title={t('bankReturn.title')} />
      {bankAccountId === undefined ? (
        <div className="stack">
          <Alert kind="error">
            <span>{t('bankReturn.noAccount')}</span>
          </Alert>
          <p>
            <Link to="/bank">‹ {t('bankReturn.back')}</Link>
          </p>
        </div>
      ) : (
        <ReturnBody key={bankAccountId} bankAccountId={bankAccountId} wait={wait} />
      )}
    </>
  );
}

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError } from '../../api/errors';
import { commandQuery, useSession } from '../../api/hooks';
import { pendingApi, pendingListQuery, type PendingActionView } from '../../api/pending';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import styles from './Approvals.module.css';
import { agentReason, commandTitle, resultLink } from './model';
import { PreviewView } from './PreviewView';

export type ApprovalsTab = 'pending' | 'history';
export const APPROVALS_TABS: readonly ApprovalsTab[] = ['pending', 'history'];
const HISTORY_PAGE = 25;

/** Names of the agents by grant, so a request says who asked ("Claude Code"), not an id. Missing names fall back to a generic word. */
function useAgentNames(): (grantId: string | null) => string {
  const { t } = useI18n();
  const grants = useQuery(commandQuery('agent.list_grants', { includeRevoked: true }, 60_000));
  const names = new Map(grants.data?.grants.map((grant) => [grant.id, grant.clientName]));
  return (grantId) => (grantId === null ? t('approvals.agent.unknown') : (names.get(grantId) ?? t('approvals.agent.unknown')));
}

/** Why the agent asks, in its own words and marked as such: MARIE does not check them, unlike the preview below. */
function ReasonView({ command, input }: { command: string; input: unknown }) {
  const { t } = useI18n();
  const reason = agentReason(command, input);
  if (reason === undefined) return null;
  return (
    <section className={styles['reason']} aria-label={t('approvals.reason.title')}>
      <h3 className={styles['subhead']}>{t('approvals.reason.title')}</h3>
      {reason.text === undefined ? (
        <p className="muted">{t('approvals.reason.none')}</p>
      ) : (
        <>
          <p className={styles['reasonText']}>{reason.text}</p>
          <p className="muted">{t(`approvals.reason.use.${reason.command}`)}</p>
        </>
      )}
    </section>
  );
}

function InputDisclosure({ input }: { input: unknown }) {
  const { t } = useI18n();
  return (
    <details className={styles['input']}>
      <summary>{t('approvals.input.summary')}</summary>
      <pre className="mono">{JSON.stringify(input, null, 2)}</pre>
    </details>
  );
}

interface Outcome {
  readonly verb: 'approve' | 'decline';
  readonly action: PendingActionView;
  readonly output: unknown;
}

function OutcomeNotice({ outcome, onDismiss }: { outcome: Outcome; onDismiss: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const title = commandTitle(i18n, outcome.action.command);
  const link = outcome.verb === 'approve' ? resultLink(outcome.action.command, outcome.output) : undefined;
  return (
    <Alert kind="ok">
      <span>{t(outcome.verb === 'approve' ? 'approvals.result.approved' : 'approvals.result.declined', { title })}</span>
      <span className="cluster">
        {link?.kind === 'entry' && (
          <Link to="/journal/$entryId" params={{ entryId: link.id }}>
            {t('approvals.result.entry')}
          </Link>
        )}
        {link?.kind === 'vat' && <Link to="/vat">{t('approvals.result.vat')}</Link>}
        <button type="button" className="btn btn-quiet btn-sm" onClick={onDismiss}>
          {t('approvals.result.dismiss')}
        </button>
      </span>
    </Alert>
  );
}

function PendingCard({
  action,
  agentName,
  userName,
  busy,
  error,
  onDecide,
}: {
  action: PendingActionView;
  agentName: string;
  userName: string;
  busy: boolean;
  error: unknown;
  onDecide: (action: PendingActionView, verb: 'approve' | 'decline') => void;
}) {
  const i18n = useI18n();
  const { t, dateTime } = i18n;
  const title = commandTitle(i18n, action.command);
  const headingId = `pending-${action.id}`;
  const stillPending = error instanceof ApiError && error.status !== 409 && error.status !== 404;
  return (
    <li className={styles['card']} data-pending-id={action.id} tabIndex={0} aria-labelledby={headingId} aria-busy={busy}>
      <header className={styles['head']}>
        <h2 id={headingId} className={styles['title']}>
          {title}
        </h2>
        <p className={styles['meta']}>
          <span>
            {t('approvals.agent')}: <strong>{agentName}</strong>
          </span>
          <span>{t('approvals.onBehalf', { name: userName })}</span>
          <span>{t('approvals.requestedAt', { time: dateTime(action.requestedAt) })}</span>
        </p>
      </header>
      <ReasonView command={action.command} input={action.input} />
      <PreviewView command={action.command} input={action.input} preview={action.preview} open />
      <InputDisclosure input={action.input} />
      {error !== undefined && (
        <div className="stack-sm" data-testid="approval-error">
          <ErrorNotice error={error} />
          {stillPending && <p className="muted">{t('approvals.stillPending')}</p>}
        </div>
      )}
      <div className={styles['actions']}>
        <button type="button" className="btn btn-primary" disabled={busy} aria-keyshortcuts="a" aria-label={t('approvals.approve.label', { title })} onClick={() => onDecide(action, 'approve')}>
          <Icon name="check" />
          <span aria-hidden="true">{busy ? t('approvals.working') : t('approvals.approve')}</span>
        </button>
        <button type="button" className="btn" disabled={busy} aria-keyshortcuts="d" aria-label={t('approvals.decline.label', { title })} onClick={() => onDecide(action, 'decline')}>
          <span aria-hidden="true">{t('approvals.decline')}</span>
        </button>
      </div>
    </li>
  );
}

function PendingList() {
  const { t } = useI18n();
  const session = useSession();
  const client = useQueryClient();
  const query = useQuery(pendingListQuery);
  const agentName = useAgentNames();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<ReadonlyMap<string, unknown>>(new Map());
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [alreadyDecided, setAlreadyDecided] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const focusIndex = useRef<number | undefined>(undefined);
  const items = query.data?.pendingActions ?? [];

  // After a decision the card is gone: keep the keyboard where the person was (the next card, or the heading when none is left).
  useEffect(() => {
    const index = focusIndex.current;
    if (index === undefined) return;
    focusIndex.current = undefined;
    const cards = list.current?.querySelectorAll<HTMLElement>('[data-pending-id]');
    const target = cards === undefined || cards.length === 0 ? document.querySelector<HTMLElement>('h1') : cards[Math.min(index, cards.length - 1)];
    target?.focus({ preventScroll: false });
  }, [items.map((item) => item.id).join(',')]);

  const decide = useCallback(
    async (action: PendingActionView, verb: 'approve' | 'decline') => {
      setBusy((previous) => new Set(previous).add(action.id));
      setErrors((previous) => {
        const next = new Map(previous);
        next.delete(action.id);
        return next;
      });
      setAlreadyDecided(false);
      try {
        const output = verb === 'approve' ? await pendingApi.approve(action.id) : await pendingApi.decline(action.id);
        focusIndex.current = items.findIndex((item) => item.id === action.id);
        setOutcome({ verb, action, output });
        // What an approval changed shows up everywhere: journal, VAT, receipts.
        await client.invalidateQueries({ queryKey: ['pending-actions'] });
        if (verb === 'approve') await client.invalidateQueries({ queryKey: ['command'] });
      } catch (error) {
        if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
          setAlreadyDecided(true);
          await client.invalidateQueries({ queryKey: ['pending-actions'] });
        } else {
          // A refusal by a business rule (or any failure) leaves the action pending: it stays in the list with the reason.
          setErrors((previous) => new Map(previous).set(action.id, error));
        }
      } finally {
        setBusy((previous) => {
          const next = new Set(previous);
          next.delete(action.id);
          return next;
        });
      }
    },
    [client, items],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return;
    // Who works in an opened file does not decide the request with a letter.
    if (target.closest('[data-file-viewer]') !== null) return;
    const card = target.closest<HTMLElement>('[data-pending-id]');
    if (card === null) return;
    const key = event.key.toLowerCase();
    if (key === 'a' || key === 'd') {
      const action = items.find((item) => item.id === card.dataset['pendingId']);
      if (action !== undefined && !busy.has(action.id)) {
        event.preventDefault();
        void decide(action, key === 'a' ? 'approve' : 'decline');
      }
      return;
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && target === card) {
      const cards = [...(list.current?.querySelectorAll<HTMLElement>('[data-pending-id]') ?? [])];
      const next = cards[cards.indexOf(card) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next !== undefined) {
        event.preventDefault();
        next.focus();
      }
    }
  };

  if (query.isError && query.data === undefined) return <ErrorNotice error={query.error} />;
  if (query.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  return (
    <div className="stack">
      {outcome !== undefined && <OutcomeNotice outcome={outcome} onDismiss={() => setOutcome(undefined)} />}
      {alreadyDecided && <Alert kind="info">{t('approvals.alreadyDecided')}</Alert>}
      {items.length === 0 ? (
        <section className="card stack" aria-labelledby="approvals-empty">
          <h2 id="approvals-empty" className="h3">
            {t('approvals.empty.title')}
          </h2>
          <p>{t('approvals.empty.text')}</p>
          <p>
            <Link to="/agents" className="btn">
              {t('approvals.agentsLink')}
            </Link>
          </p>
        </section>
      ) : (
        <>
          <p className="muted">{t('approvals.keys')}</p>
          <ul ref={list} className={styles['list']} aria-label={t('approvals.list.pending')} onKeyDown={onKeyDown}>
            {items.map((action) => (
              <PendingCard
                key={action.id}
                action={action}
                agentName={agentName(action.requestedBy.grantId)}
                userName={session.user.displayName}
                busy={busy.has(action.id)}
                error={errors.get(action.id)}
                onDecide={(item, verb) => void decide(item, verb)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function History() {
  const i18n = useI18n();
  const { t, dateTime } = i18n;
  const session = useSession();
  const agentName = useAgentNames();
  const query = useInfiniteQuery({
    queryKey: ['pending-actions', 'history'] as const,
    queryFn: ({ pageParam, signal }) => pendingApi.list('decided', { limit: HISTORY_PAGE, ...(pageParam !== undefined && { before: pageParam }), signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
    staleTime: 10_000,
  });
  if (query.isError && query.data === undefined) return <ErrorNotice error={query.error} />;
  if (query.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const rows = query.data.pages.flatMap((page) => page.pendingActions);
  return (
    <div className="stack">
      <p className="muted">{t('approvals.history.lead')}</p>
      {rows.length === 0 ? (
        <p>{t('approvals.history.empty')}</p>
      ) : (
        <div className="table-wrap" role="region" tabIndex={0} aria-label={t('approvals.history.caption')}>
          <table>
            <caption className="visually-hidden">{t('approvals.history.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('approvals.col.decided')}</th>
                <th scope="col">{t('approvals.col.what')}</th>
                <th scope="col">{t('approvals.col.agent')}</th>
                <th scope="col">{t('approvals.col.decision')}</th>
                <th scope="col">{t('approvals.col.by')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((action) => {
                const title = commandTitle(i18n, action.command);
                const approved = action.status === 'approved';
                return (
                  <tr key={action.id} data-history-id={action.id}>
                    <td>{action.decidedAt === null ? '–' : dateTime(action.decidedAt)}</td>
                    <th scope="row">
                      <details className={styles['rowDetails']}>
                        <summary aria-label={t('approvals.history.detailsLabel', { title })}>{title}</summary>
                        <div className="stack-sm">
                          <p className="muted">{t('approvals.requestedOn', { time: dateTime(action.requestedAt) })}</p>
                          <ReasonView command={action.command} input={action.input} />
                          <PreviewView command={action.command} input={action.input} preview={action.preview} />
                          <InputDisclosure input={action.input} />
                        </div>
                      </details>
                    </th>
                    <td>{agentName(action.requestedBy.grantId)}</td>
                    <td>
                      <span className={`status ${approved ? 'status-posted' : 'status-r-rejected'}`}>{t(approved ? 'approvals.decision.approved' : 'approvals.decision.rejected')}</span>
                    </td>
                    <td>{action.decidedByUserId === session.user.id ? t('approvals.by.you') : t('approvals.by.other')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {query.hasNextPage && (
        <div>
          <button type="button" className="btn" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {query.isFetchingNextPage ? t('common.loading') : t('approvals.history.more')}
          </button>
        </div>
      )}
      {query.isError && <ErrorNotice error={query.error} />}
    </div>
  );
}

export function ApprovalsPage({ tab }: { tab: ApprovalsTab }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const pending = useQuery(pendingListQuery);
  const count = pending.data?.pendingActions.length;

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const index = APPROVALS_TABS.indexOf((event.target as HTMLElement).id.replace('approvals-tab-', '') as ApprovalsTab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? APPROVALS_TABS.length - 1 : (Math.max(index, 0) + delta + APPROVALS_TABS.length) % APPROVALS_TABS.length;
    const value = APPROVALS_TABS[next] as ApprovalsTab;
    void navigate({ to: '/approvals', search: value === 'pending' ? {} : { tab: value } }).then(() => document.getElementById(`approvals-tab-${value}`)?.focus());
  };

  return (
    <>
      <PageHeader title={t('nav.approvals')} lead={t('approvals.lead')} />
      <div className="stack">
        <div role="tablist" aria-label={t('approvals.tabs')} className={styles['tabs']} onKeyDown={onTabKey}>
          {APPROVALS_TABS.map((value) => (
            <Link
              key={value}
              id={`approvals-tab-${value}`}
              role="tab"
              aria-selected={value === tab}
              aria-controls="approvals-panel"
              tabIndex={value === tab ? 0 : -1}
              to="/approvals"
              search={value === 'pending' ? {} : { tab: value }}
              className={styles['tab']}
              data-active={value === tab}
            >
              {value === 'pending' && count !== undefined && count > 0 ? t('approvals.tab.pendingCount', { count }) : t(`approvals.tab.${value}`)}
            </Link>
          ))}
        </div>
        <div id="approvals-panel" role="tabpanel" aria-labelledby={`approvals-tab-${tab}`}>
          {tab === 'pending' ? <PendingList /> : <History />}
        </div>
      </div>
    </>
  );
}

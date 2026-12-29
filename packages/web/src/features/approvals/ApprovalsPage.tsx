import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError } from '../../api/errors';
import { commandQuery, useSession } from '../../api/hooks';
import { pendingApi, pendingListQuery, pendingSearchQuery, type PendingActionView, type PendingSearch } from '../../api/pending';
import { useI18n } from '../../i18n';
import { useFocusAfterRender } from '../../lib/useFocusAfterRender';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { FilteredEmpty, ListToolbar } from '../filters';
import { SEARCH_MAX } from '../receipts/receiptModel';
import styles from './Approvals.module.css';
import { DeclineForm } from './DeclineForm';
import { agentReason, commandTitle, resultLink, searchTitles } from './model';
import { PreviewView } from './PreviewView';

export type ApprovalsTab = 'pending' | 'history';
export const APPROVALS_TABS: readonly ApprovalsTab[] = ['pending', 'history'];
const HISTORY_PAGE = 25;

/** The program that asked ("Claude Code"), else the name of its grant, not an id. Missing names fall back to a generic word. */
function useAgentNames(): (requestedBy: PendingActionView['requestedBy']) => string {
  const { t } = useI18n();
  const grants = useQuery(commandQuery('agent.list_grants', { includeRevoked: true }, 60_000));
  const names = new Map(grants.data?.grants.map((grant) => [grant.id, grant.clientName]));
  return ({ grantId, program }) => program ?? (grantId === null ? undefined : names.get(grantId)) ?? t('approvals.agent.unknown');
}

/** Why the agent asks, in its own words and marked as such: MARIE does not check them, unlike the preview below. */
function ReasonView({ action }: { action: PendingActionView }) {
  const { t } = useI18n();
  if (action.origin === 'draft') {
    return (
      <section className={styles['reason']}>
        <p className={styles['reasonNone']}>{t('approvals.draft.unasked')}</p>
      </section>
    );
  }
  const reason = agentReason(action.command, action.input, action.reason);
  return (
    <section className={styles['reason']} aria-label={t('approvals.reason.title')}>
      {reason.text === undefined ? (
        <p className={styles['reasonNone']}>{t('approvals.reason.none')}</p>
      ) : (
        <>
          <h3 className={styles['subhead']}>{t('approvals.reason.title')}</h3>
          <p className={styles['reasonText']}>{reason.text}</p>
          <p className="muted">{t(`approvals.reason.use.${reason.use}`)}</p>
        </>
      )}
    </section>
  );
}

function titleOf(i18n: ReturnType<typeof useI18n>, action: PendingActionView): string {
  return action.origin === 'draft' ? i18n.t('approvals.draft.title') : commandTitle(i18n, action.command);
}

/** What the person wrote when declining. */
function DeclineNoteView({ note, own }: { note: string; own: boolean }) {
  const { t } = useI18n();
  const title = t(own ? 'approvals.decline.note.own' : 'approvals.decline.note.other');
  return (
    <section className={styles['reason']} aria-label={title}>
      <h3 className={styles['subhead']}>{title}</h3>
      <p className={styles['reasonText']}>{note}</p>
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
  const title = titleOf(i18n, outcome.action);
  const declined = outcome.action.discardsDraft ? 'approvals.result.declinedDraft' : 'approvals.result.declined';
  const link = outcome.verb === 'approve' ? resultLink(outcome.action.command, outcome.output) : undefined;
  return (
    <Alert kind="ok">
      <span>{t(outcome.verb === 'approve' ? 'approvals.result.approved' : declined, { title })}</span>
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
  declining,
  onApprove,
  onOpenDecline,
  onCloseDecline,
  onDecline,
}: {
  action: PendingActionView;
  agentName: string;
  userName: string;
  busy: boolean;
  error: unknown;
  /** The form for declining is open in place of the buttons. */
  declining: boolean;
  onApprove: () => void;
  onOpenDecline: () => void;
  onCloseDecline: () => void;
  onDecline: (note: string | undefined) => void;
}) {
  const i18n = useI18n();
  const { t, dateTime } = i18n;
  const title = titleOf(i18n, action);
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
          <span>
            {t('approvals.model')}: {typeof action.requestedBy.model === 'string' ? <strong>{action.requestedBy.model}</strong> : t('approvals.model.none')}
          </span>
          <span>{t('approvals.onBehalf', { name: userName })}</span>
          <span>{t(action.origin === 'draft' ? 'approvals.preparedAt' : 'approvals.requestedAt', { time: dateTime(action.requestedAt) })}</span>
        </p>
      </header>
      <ReasonView action={action} />
      <PreviewView command={action.command} input={action.input} preview={action.preview} open />
      {action.origin !== 'draft' && <InputDisclosure input={action.input} />}
      {error !== undefined && (
        <div className="stack-sm" data-testid="approval-error">
          <ErrorNotice error={error} />
          {stillPending && <p className="muted">{t('approvals.stillPending')}</p>}
        </div>
      )}
      {declining ? (
        <DeclineForm id={action.id} title={title} discardsDraft={action.discardsDraft} busy={busy} onDecline={onDecline} onCancel={onCloseDecline} />
      ) : (
        <div className={styles['actions']}>
          <button type="button" className="btn btn-primary" disabled={busy} aria-keyshortcuts="a" aria-label={t('approvals.approve.label', { title })} onClick={onApprove}>
            <Icon name="check" />
            <span aria-hidden="true">{busy ? t('approvals.working') : t('approvals.approve')}</span>
          </button>
          <button type="button" className="btn" disabled={busy} aria-keyshortcuts="d" aria-label={t('approvals.decline.label', { title })} onClick={onOpenDecline}>
            <span aria-hidden="true">{t('approvals.decline')}</span>
          </button>
        </div>
      )}
    </li>
  );
}

/** The search of both tabs; undefined while nothing is searched. */
interface SearchProps {
  readonly search: PendingSearch | undefined;
  readonly onClearSearch: () => void;
}

function PendingList({ search, onClearSearch }: SearchProps) {
  const { t } = useI18n();
  const session = useSession();
  const client = useQueryClient();
  const all = useQuery({ ...pendingListQuery, enabled: search === undefined });
  // While a search is typed the cards stay until the next answer is there.
  const hits = useQuery({ ...pendingSearchQuery(search ?? { text: '', titles: {} }), enabled: search !== undefined, placeholderData: (previous) => previous ?? all.data });
  const query = search === undefined ? all : hits;
  const agentName = useAgentNames();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<ReadonlyMap<string, unknown>>(new Map());
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [alreadyDecided, setAlreadyDecided] = useState(false);
  /** The cards whose form for declining is open. */
  const [declining, setDeclining] = useState<ReadonlySet<string>>(new Set());
  const focusAfterRender = useFocusAfterRender();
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

  const cardOf = useCallback((id: string) => [...(list.current?.querySelectorAll<HTMLElement>('[data-pending-id]') ?? [])].find((card) => card.dataset['pendingId'] === id), []);
  const noteOf = useCallback((id: string) => cardOf(id)?.querySelector<HTMLElement>('[data-decline-note]'), [cardOf]);
  const setFormOpen = useCallback((id: string, open: boolean) => {
    setDeclining((previous) => {
      const next = new Set(previous);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const openDecline = useCallback(
    (id: string) => {
      setFormOpen(id, true);
      focusAfterRender(() => noteOf(id)?.focus());
    },
    [focusAfterRender, noteOf, setFormOpen],
  );
  const closeDecline = useCallback(
    (id: string) => {
      setFormOpen(id, false);
      focusAfterRender(() => cardOf(id)?.focus());
    },
    [cardOf, focusAfterRender, setFormOpen],
  );

  const decide = useCallback(
    async (action: PendingActionView, verb: 'approve' | 'decline', note?: string) => {
      setBusy((previous) => new Set(previous).add(action.id));
      setErrors((previous) => {
        const next = new Map(previous);
        next.delete(action.id);
        return next;
      });
      setAlreadyDecided(false);
      try {
        const output = verb === 'approve' ? await pendingApi.approve(action) : await pendingApi.decline(action, note);
        focusIndex.current = items.findIndex((item) => item.id === action.id);
        setOutcome({ verb, action, output });
        setFormOpen(action.id, false);
        // What a decision changed shows up everywhere: journal, VAT, receipts. Declining can discard a draft.
        await client.invalidateQueries({ queryKey: ['pending-actions'] });
        await client.invalidateQueries({ queryKey: ['command'] });
      } catch (error) {
        if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
          setAlreadyDecided(true);
          await client.invalidateQueries({ queryKey: ['pending-actions'] });
        } else {
          // A refusal by a business rule (or any failure) leaves the action pending: it stays in the list with the reason.
          setErrors((previous) => new Map(previous).set(action.id, error));
          // The button that was pressed was disabled meanwhile and lost the focus: back to the text, unless the person went elsewhere.
          if (verb === 'decline') {
            focusAfterRender(() => {
              if (document.activeElement === document.body) noteOf(action.id)?.focus();
            });
          }
        }
      } finally {
        setBusy((previous) => {
          const next = new Set(previous);
          next.delete(action.id);
          return next;
        });
      }
    },
    [client, items, focusAfterRender, noteOf, setFormOpen],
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
        // Who has begun to decline does not approve with a letter; D leads back to the text.
        if (key === 'd') openDecline(action.id);
        else if (!declining.has(action.id)) void decide(action, 'approve');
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
      {items.length === 0 && search !== undefined ? (
        <FilteredEmpty message={t('approvals.search.empty.pending')} clearLabel={t('filters.search.clear')} onClear={onClearSearch} />
      ) : items.length === 0 ? (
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
                agentName={agentName(action.requestedBy)}
                userName={session.user.displayName}
                busy={busy.has(action.id)}
                error={errors.get(action.id)}
                declining={declining.has(action.id)}
                onApprove={() => void decide(action, 'approve')}
                onOpenDecline={() => openDecline(action.id)}
                onCloseDecline={() => closeDecline(action.id)}
                onDecline={(note) => void decide(action, 'decline', note)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function History({ search, onClearSearch }: SearchProps) {
  const i18n = useI18n();
  const { t, dateTime } = i18n;
  const session = useSession();
  const agentName = useAgentNames();
  const query = useInfiniteQuery({
    queryKey: ['pending-actions', 'history', search ?? null] as const,
    queryFn: ({ pageParam, signal }) => {
      const options = { limit: HISTORY_PAGE, ...(pageParam !== undefined && { before: pageParam }), signal };
      return search === undefined ? pendingApi.list('decided', options) : pendingApi.search('decided', search, options);
    },
    placeholderData: keepPreviousData,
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
      {rows.length === 0 && search !== undefined ? (
        <FilteredEmpty message={t('approvals.search.empty.history')} clearLabel={t('filters.search.clear')} onClear={onClearSearch} />
      ) : rows.length === 0 ? (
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
                const title = titleOf(i18n, action);
                const approved = action.status === 'approved';
                return (
                  <tr key={action.id} data-history-id={action.id}>
                    <td>{action.decidedAt === null ? '–' : dateTime(action.decidedAt)}</td>
                    <th scope="row">
                      <details className={styles['rowDetails']}>
                        <summary aria-label={t('approvals.history.detailsLabel', { title })}>{title}</summary>
                        <div className="stack-sm">
                          <p className="muted">{t(action.origin === 'draft' ? 'approvals.preparedOn' : 'approvals.requestedOn', { time: dateTime(action.requestedAt) })}</p>
                          <ReasonView action={action} />
                          {action.status === 'rejected' && typeof action.declineNote === 'string' && action.declineNote !== '' && (
                            <DeclineNoteView note={action.declineNote} own={action.decidedByUserId === session.user.id} />
                          )}
                          <PreviewView command={action.command} input={action.input} preview={action.preview} />
                          {action.origin !== 'draft' && <InputDisclosure input={action.input} />}
                        </div>
                      </details>
                    </th>
                    <td>
                      {agentName(action.requestedBy)}
                      {typeof action.requestedBy.model === 'string' && <div className="muted">{action.requestedBy.model}</div>}
                    </td>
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

const SEARCH_ID = 'approvals-search';

const addressOf = (tab: ApprovalsTab, typed: string): { tab?: 'history'; q?: string } => ({ ...(tab === 'history' && { tab }), ...(typed.trim() !== '' && { q: typed.trim() }) });

export function ApprovalsPage({ tab, search }: { tab: ApprovalsTab; search: string }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  // The search text stands in the address (`q`), written a short pause after the typing; the lists search what the address holds.
  const [typed, setTyped] = useState(search);
  const written = useRef(search);
  useEffect(() => {
    // The address changed from outside (back, a link): the field follows.
    if (search === written.current) return;
    written.current = search;
    setTyped(search);
  }, [search]);
  useEffect(() => {
    const next = typed.trim();
    if (next === written.current.trim()) return;
    const timer = setTimeout(() => {
      written.current = next;
      void navigate({ to: '/approvals', search: addressOf(tab, next), replace: true, resetScroll: false });
    }, 250);
    return () => clearTimeout(timer);
  }, [typed, tab, navigate]);
  const text = search.trim();
  const searched = useMemo<PendingSearch | undefined>(() => (text === '' ? undefined : { text, titles: searchTitles({ t, locale }) }), [text, t, locale]);
  const clear = (): void => {
    setTyped('');
    document.getElementById(SEARCH_ID)?.focus();
  };
  const pending = useQuery(pendingListQuery);
  const count = pending.data?.pendingActions.length;

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const index = APPROVALS_TABS.indexOf((event.target as HTMLElement).id.replace('approvals-tab-', '') as ApprovalsTab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? APPROVALS_TABS.length - 1 : (Math.max(index, 0) + delta + APPROVALS_TABS.length) % APPROVALS_TABS.length;
    const value = APPROVALS_TABS[next] as ApprovalsTab;
    void navigate({ to: '/approvals', search: addressOf(value, typed) }).then(() => document.getElementById(`approvals-tab-${value}`)?.focus());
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
              search={addressOf(value, typed)}
              className={styles['tab']}
              data-active={value === tab}
            >
              {value === 'pending' && count !== undefined && count > 0 ? t('approvals.tab.pendingCount', { count }) : t(`approvals.tab.${value}`)}
            </Link>
          ))}
        </div>
        <ListToolbar search={{ id: SEARCH_ID, label: t('approvals.search'), placeholder: t('approvals.search.placeholder'), value: typed, onChange: (next) => setTyped(next.slice(0, SEARCH_MAX)) }} />
        <div id="approvals-panel" role="tabpanel" aria-labelledby={`approvals-tab-${tab}`}>
          {tab === 'pending' ? <PendingList search={searched} onClearSearch={clear} /> : <History search={searched} onClearSearch={clear} />}
        </div>
      </div>
    </>
  );
}

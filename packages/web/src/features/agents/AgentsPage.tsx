import { describeRisk, describeScope, type RiskKey } from '@marie/shared-ui/browser';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { COMMAND_META } from '../../api/generated';
import { commandQuery } from '../../api/hooks';
import { agentConnectionQuery } from '../../api/pending';
import { useI18n } from '../../i18n';
import { useCopy } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { ActivitySubjectLink } from './ActivitySubject';
import styles from './Agents.module.css';

export type Grant = CommandOutput<'agent.list_grants'>['grants'][number];
type ActivityEntry = CommandOutput<'agent.list_activity'>['entries'][number];

const ACTIVITY_PAGE = 25;
const RISK_ORDER: readonly RiskKey[] = ['read', 'draft', 'book', 'irreversible'];
/** The port Claude Code listens on for the sign-in (the line printed for people uses it, see docs/spikes/0022). */
export const CALLBACK_PORT = 43111;

export type GrantState = 'active' | 'revoked' | 'expired';

export function grantState(grant: Pick<Grant, 'revokedAt' | 'expiresAt'>, now: Date): GrantState {
  if (grant.revokedAt !== null) return 'revoked';
  if (grant.expiresAt !== null && new Date(grant.expiresAt) <= now) return 'expired';
  return 'active';
}

/** The exact line for Claude Code: the public address of this server's MCP endpoint and the client id of the server. */
export function connectCommand(connection: { readonly mcpUrl: string; readonly clientId: string }): string {
  return `claude mcp add --transport http --client-id ${connection.clientId} --callback-port ${CALLBACK_PORT} marie ${connection.mcpUrl}`;
}

/** Commands of the registry behind a scope, with their risk, as the consent page lists them. */
export function commandsOfScope(scope: string): { name: string; risk: RiskKey }[] {
  return Object.entries(COMMAND_META)
    .filter(([, meta]) => meta.scope === scope)
    .map(([name, meta]) => ({ name, risk: meta.risk as RiskKey }));
}

/** The level most of a scope's commands have (ties go to the lower one): the same word the consent page uses. */
function majorityRisk(commands: readonly { risk: RiskKey }[]): RiskKey {
  let best: RiskKey = 'read';
  let bestCount = -1;
  for (const key of RISK_ORDER) {
    const count = commands.filter((command) => command.risk === key).length;
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

function highestRisk(commands: readonly { risk: RiskKey }[]): RiskKey {
  return RISK_ORDER[Math.max(0, ...commands.map((command) => RISK_ORDER.indexOf(command.risk)))] ?? 'read';
}

type ScopeGroup = 'change' | 'prepare' | 'view';
/** What can change the books first: the list is read to see how far an agent may go. */
const SCOPE_GROUPS: readonly ScopeGroup[] = ['change', 'prepare', 'view'];

/** By the strongest command behind the scope. A scope without commands (of an earlier version) allows nothing and stands with the harmless ones. */
export function scopeGroup(scope: string): ScopeGroup {
  const risk = highestRisk(commandsOfScope(scope));
  return risk === 'read' ? 'view' : risk === 'draft' ? 'prepare' : 'change';
}

/** One permission: a line with its name; the explanation folds out, and in it the commands. */
function ScopeRow({ scope, autoApprove }: { scope: string; autoApprove: readonly string[] }) {
  const { t, locale } = useI18n();
  const words = describeScope(scope, locale);
  const commands = commandsOfScope(scope);
  const risk = describeRisk(majorityRisk(commands), locale);
  const waits = commands.filter((command) => command.risk === 'irreversible' || (command.risk === 'book' && !autoApprove.includes(command.name))).length;
  return (
    <li>
      <details className={styles['scope']} data-scope={scope}>
        <summary>
          <Icon name="chevronRight" size={18} />
          <span className={styles['scopeTitle']}>{words.title}</span>
          {scopeGroup(scope) === 'change' && <span className={styles['scopeWaits']}>{t('agents.scopes.waits', { waits, count: commands.length })}</span>}
        </summary>
        <div className={styles['scopeBody']}>
          <p>{words.text}</p>
          {commands.length > 0 && (
            <details className={styles['scopeCommands']}>
              <summary>{t('agents.commands.show', { count: commands.length })}</summary>
              <p className="muted">
                {t('agents.commands.mostly', { risk: `${risk.title}, ${risk.text}` })}
                {waits > 0 && ` ${t('agents.commands.waits', { count: waits })}`}
              </p>
              <ul className={styles['commands']}>
                {commands.map((command) => (
                  <li key={command.name}>
                    <code>{command.name}</code> <span className="muted">({describeRisk(command.risk, locale).title})</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </details>
    </li>
  );
}

export function ScopeList({ scopes, autoApprove }: { scopes: readonly string[]; autoApprove: readonly string[] }) {
  const { t } = useI18n();
  const id = useId();
  return SCOPE_GROUPS.map((group) => {
    const members = scopes.filter((scope) => scopeGroup(scope) === group);
    if (members.length === 0) return null;
    return (
      <div key={group} className={styles['scopeGroup']}>
        <h4 id={`${id}-${group}`} className={styles['groupTitle']}>
          {t(`agents.scopes.${group}`)}
        </h4>
        <p className={styles['groupText']}>{t(group === 'change' && autoApprove.length > 0 ? 'agents.scopes.change.except' : `agents.scopes.${group}.text`)}</p>
        <ul className={styles['scopes']} aria-labelledby={`${id}-${group}`}>
          {members.map((scope) => (
            <ScopeRow key={scope} scope={scope} autoApprove={autoApprove} />
          ))}
        </ul>
      </div>
    );
  });
}

function ActivityList({ grant }: { grant: Grant }) {
  const { t, dateTime } = useI18n();
  const query = useInfiniteQuery({
    queryKey: ['command', 'agent.list_activity', grant.id] as const,
    queryFn: ({ pageParam }) => callCommand('agent.list_activity', { grantId: grant.id, limit: ACTIVITY_PAGE, ...(pageParam !== undefined && { beforeSeq: pageParam }) }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.nextBeforeSeq ?? undefined,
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
  const rows: ActivityEntry[] = query.data.pages.flatMap((page) => page.entries);
  return (
    <div className="stack-sm">
      <p className="muted">{t('agents.activity.lead')}</p>
      {rows.length === 0 ? (
        <p>{t('agents.activity.empty')}</p>
      ) : (
        <div className="table-wrap" role="region" tabIndex={0} aria-label={t('agents.activity.caption', { name: grant.clientName })}>
          <table>
            <caption className="visually-hidden">{t('agents.activity.caption', { name: grant.clientName })}</caption>
            <thead>
              <tr>
                <th scope="col">{t('agents.activity.col.time')}</th>
                <th scope="col">{t('agents.activity.col.what')}</th>
                <th scope="col">{t('agents.activity.col.how')}</th>
                <th scope="col">{t('agents.activity.col.target')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((entry) => (
                <tr key={entry.seq} data-activity-seq={entry.seq}>
                  <td>{dateTime(entry.occurredAt)}</td>
                  <td>
                    <code>{entry.command}</code>
                  </td>
                  <td>{entry.confirmedByUserId === null ? t('agents.activity.direct') : t('agents.activity.approved')}</td>
                  <td>
                    <ActivitySubjectLink subject={entry.subject} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {query.hasNextPage && (
        <div>
          <button type="button" className="btn btn-sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {query.isFetchingNextPage ? t('common.loading') : t('agents.activity.more')}
          </button>
        </div>
      )}
    </div>
  );
}

/** One line per agent; everything about it folds out below, so that the list stays readable with several agents. */
function GrantCard({ grant, onRevoke }: { grant: Grant; onRevoke: (grant: Grant) => void }) {
  const { t, date, dateTime } = useI18n();
  const [open, setOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const state = grantState(grant, new Date());
  const headingId = useId();
  const detailsId = useId();
  const activityId = useId();
  return (
    <li className={styles['card']} data-grant-id={grant.id} aria-labelledby={headingId}>
      <header className={styles['head']}>
        <h2 id={headingId} className={styles['name']}>
          <button type="button" className={styles['toggle']} aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((now) => !now)}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} />
            <span>{grant.clientName}</span>
          </button>
        </h2>
        <span className={styles['lastUsed']} data-testid="last-used">
          {grant.lastUsedAt === null ? t('agents.grant.neverUsed') : t('agents.grant.lastUsed', { time: dateTime(grant.lastUsedAt) })}
        </span>
        <span className={`status ${state === 'active' ? 'status-posted' : 'status-r-rejected'}`}>{t(`agents.state.${state}`)}</span>
      </header>
      <div id={detailsId} hidden={!open}>
        {open && (
          <div className={styles['details']}>
            <ul className={styles['factList']} aria-label={t('agents.grant.facts', { name: grant.clientName })}>
              <li>{t('agents.grant.created', { date: date(grant.createdAt.slice(0, 10)) })}</li>
              <li>
                {grant.revokedAt !== null
                  ? t('agents.grant.revokedAt', { date: date(grant.revokedAt.slice(0, 10)) })
                  : grant.expiresAt === null
                    ? t('agents.grant.noExpiry')
                    : t('agents.grant.expires', { date: date(grant.expiresAt.slice(0, 10)) })}
              </li>
              {grant.grantedByName !== null && <li>{t('agents.grant.by', { name: grant.grantedByName })}</li>}
            </ul>
            {/* Above the permissions: ending an access must not need a scroll past all of them. */}
            <div className={styles['actions']}>
              <button type="button" className="btn btn-sm" aria-expanded={activityOpen} aria-controls={activityId} onClick={() => setActivityOpen((now) => !now)}>
                {activityOpen ? t('agents.activity.hide') : t('agents.activity.show')}
              </button>
              {state === 'active' && (
                <button type="button" className="btn btn-sm btn-danger" aria-label={t('agents.revoke.label', { name: grant.clientName })} onClick={() => onRevoke(grant)}>
                  <span aria-hidden="true">{t('agents.revoke')}</span>
                </button>
              )}
            </div>
            <div id={activityId} hidden={!activityOpen}>
              {activityOpen && <ActivityList grant={grant} />}
            </div>
            <section aria-label={t('agents.scopes')} className={styles['permissions']}>
              <h3 className={styles['subhead']}>{t('agents.scopes')}</h3>
              {grant.autoApprove.length > 0 && <p>{t('agents.grant.autoApprove', { commands: grant.autoApprove.join(', ') })}</p>}
              <ScopeList scopes={grant.scopes} autoApprove={grant.autoApprove} />
            </section>
          </div>
        )}
      </div>
    </li>
  );
}

function RevokeDialog({ grant, onClose, onDone }: { grant: Grant | undefined; onClose: () => void; onDone: (grant: Grant) => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const titleId = useId();
  const mutation = useMutation({
    mutationFn: (target: Grant) => callCommand('agent.revoke_grant', { id: target.id }),
    onSuccess: async (_result, target) => {
      await client.invalidateQueries({ queryKey: ['command', 'agent.list_grants'] });
      onDone(target);
    },
  });
  const close = (): void => {
    mutation.reset();
    onClose();
  };
  return (
    <Dialog
      open={grant !== undefined}
      onClose={close}
      labelledBy={titleId}
      footer={
        <div className="cluster">
          <button type="button" className="btn btn-danger" disabled={mutation.isPending} onClick={() => grant !== undefined && mutation.mutate(grant)}>
            {t('agents.revoke.confirm')}
          </button>
          <button type="button" className="btn" onClick={close}>
            {t('agents.revoke.cancel')}
          </button>
        </div>
      }
    >
      {grant !== undefined && (
        <div className="stack">
          <h2 id={titleId}>{t('agents.revoke.title', { name: grant.clientName })}</h2>
          <p>{t('agents.revoke.body')}</p>
          {mutation.isError && <ErrorNotice error={mutation.error} />}
        </div>
      )}
    </Dialog>
  );
}

function ConnectHelp() {
  const { t } = useI18n();
  const connection = useQuery(agentConnectionQuery);
  const { copy, copied, failed } = useCopy();
  const lineId = useId();
  return (
    <section className="card stack" aria-labelledby="agents-connect-title">
      <h2 id="agents-connect-title" className="h3">
        {t('agents.connect.title')}
      </h2>
      <p>{t('agents.connect.lead')}</p>
      {connection.data === undefined ? (
        <p className="muted" role={connection.isError ? 'alert' : 'status'}>
          {connection.isError ? t('agents.connect.unavailable') : t('common.loading')}
        </p>
      ) : (
        <>
          <div className={styles['command']}>
            <label htmlFor={lineId} className="visually-hidden">
              {t('agents.connect.command')}
            </label>
            <textarea id={lineId} className={`input mono ${styles['line']}`} readOnly rows={3} value={connectCommand(connection.data)} onFocus={(event) => event.currentTarget.select()} />
            <button type="button" className="btn" onClick={() => void copy(connectCommand(connection.data))}>
              <Icon name={copied ? 'check' : 'copy'} />
              <span>{copied ? t('agents.connect.copied') : t('agents.connect.copy')}</span>
            </button>
          </div>
          {failed && <small className="field-error">{t('action.copyFailed')}</small>}
          <dl className={styles['facts']}>
            <div>
              <dt>{t('agents.connect.url')}</dt>
              <dd className="mono">{connection.data.mcpUrl}</dd>
            </div>
            <div>
              <dt>{t('agents.connect.clientId')}</dt>
              <dd className="mono">{connection.data.clientId}</dd>
            </div>
          </dl>
          <p className="muted">{t('agents.connect.note')}</p>
        </>
      )}
    </section>
  );
}

export function AgentsPage() {
  const { t } = useI18n();
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [revoking, setRevoking] = useState<Grant | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  const grants = useQuery(commandQuery('agent.list_grants', { includeRevoked }, 10_000));
  const list = grants.data?.grants ?? [];
  return (
    <>
      <PageHeader title={t('agents.title')} lead={t('agents.lead')} />
      <div className="stack">
        {done !== undefined && <Alert kind="ok">{t('agents.revoke.done', { name: done })}</Alert>}
        {grants.isError && grants.data === undefined ? (
          <ErrorNotice error={grants.error} />
        ) : grants.data === undefined ? (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        ) : (
          <>
            <label className="check">
              <input type="checkbox" checked={includeRevoked} onChange={(event) => setIncludeRevoked(event.target.checked)} />
              <span>{t('agents.showRevoked')}</span>
            </label>
            {list.length === 0 ? (
              <section className="card stack" aria-labelledby="agents-empty">
                <h2 id="agents-empty" className="h3">
                  {t('agents.empty.title')}
                </h2>
                <p>{t('agents.empty.text')}</p>
              </section>
            ) : (
              <ul className={styles['list']} aria-label={t('agents.list.caption')}>
                {list.map((grant) => (
                  <GrantCard key={grant.id} grant={grant} onRevoke={setRevoking} />
                ))}
              </ul>
            )}
          </>
        )}
        <ConnectHelp />
      </div>
      <RevokeDialog
        grant={revoking}
        onClose={() => setRevoking(undefined)}
        onDone={(grant) => {
          setRevoking(undefined);
          setDone(grant.clientName);
        }}
      />
    </>
  );
}

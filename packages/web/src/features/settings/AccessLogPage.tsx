import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { callCommand, type CommandInput, type CommandOutput } from '../../api/client';
import { useCan, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { grantState } from '../agents/AgentsPage';
import { FilteredEmpty, ListToolbar, emptyListFilters, instantRangeOf, periodIsSet, periodRange, type ListFilterBarOptions, type ListFilters } from '../filters';
import { todayIso } from '../../i18n/format';
import { useActorLabel } from '../invoices/reopen';
import { ACCESS_LOG_FILTER_OPTIONS } from './accessLogModel';
import { MoreButton } from '../../ui/MoreButton';

type Entry = CommandOutput<'file_access.list'>['entries'][number];
type Kind = NonNullable<CommandInput<'file_access.list'>['kind']>;
const KINDS: readonly Kind[] = ['view', 'download', 'agent', 'export', 'send', 'import_context'];

interface Filters {
  subject: '' | 'document' | 'receipt' | 'receipt_series' | 'bank_statement' | 'archived_invoice';
  kind: '' | Kind;
  actor: '' | 'me';
  /** The id of an agent grant, or '' for all. */
  grant: string;
}
const NO_FILTERS: Filters = { subject: '', kind: '', actor: '', grant: '' };

/**
 * "Zugriffsprotokoll": every read of the content of a stored file (an issued invoice or a receipt), newest first, with who,
 * what, how (viewed in the app, downloaded, exported, fetched by an agent) and by which channel. Filters (invoice or receipt,
 * kind, person, period) are the server's; the list is paged. Reading the log is not itself logged and the log cannot be turned
 * off by any setting.
 */
export function AccessLogPage({ period = emptyListFilters(), onPeriod = () => undefined }: { period?: ListFilters; onPeriod?: (next: ListFilters) => void } = {}) {
  const { t, dateTime } = useI18n();
  const barOptions: ListFilterBarOptions = { ...ACCESS_LOG_FILTER_OPTIONS, dateLabel: t('accessLog.filter.dateLabel') };
  // The period is in the address and applies at once; the other filters wait for "Filter anwenden". The time of day counts here:
  // the days become the start of the from-day and the start of the day after the to-day, in the browser's time zone.
  const instants = instantRangeOf(periodRange(period.period, todayIso()));
  const canRead = useCan('file_access:read');
  const session = useSession();
  const who = useActorLabel();
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  // The agents to pick from: only for people who may read the grants; revoked ones stay, as their reads stay in the log.
  const canGrants = useCan('agents:read');
  const grants = useCommandQuery('agent.list_grants', { includeRevoked: true }, { enabled: canRead && canGrants, staleTime: 60_000 });
  const list = useInfiniteQuery({
    queryKey: ['command', 'file_access.list', 'log', filters, instants],
    enabled: canRead,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callCommand(
        'file_access.list',
        {
          limit: 50,
          ...(pageParam !== undefined && { beforeId: pageParam }),
          ...(filters.subject !== '' && { subject: filters.subject }),
          ...(filters.kind !== '' && { kind: filters.kind }),
          ...(filters.actor === 'me' && { actorId: session.user.id }),
          ...(filters.grant !== '' && { grantId: filters.grant }),
          ...instants,
        },
        { signal },
      ),
    getNextPageParam: (last) => last.nextBeforeId ?? undefined,
    staleTime: 0,
  });
  const entries: Entry[] = list.data?.pages.flatMap((page) => page.entries) ?? [];

  const what = (entry: Entry): string => {
    if (entry.kind === 'import_context') return t('accessLog.what.importContext');
    if (entry.archivedInvoiceId !== null) {
      return entry.documentNumber === null ? t('accessLog.what.archivedInvoiceNoNumber') : t('accessLog.what.archivedInvoice', { number: entry.documentNumber });
    }
    if (entry.documentId !== null) {
      return entry.documentRevision === null ? t('accessLog.what.documentNoRevision', { number: entry.documentNumber ?? '' }) : t('accessLog.what.document', { number: entry.documentNumber ?? '', revision: entry.documentRevision });
    }
    if (entry.bankStatementId !== null) {
      return entry.bankStatementLabel === null ? t('accessLog.what.bankStatementUnnamed') : t('accessLog.what.bankStatement', { label: entry.bankStatementLabel });
    }
    if (entry.receiptSeriesId !== null) {
      return entry.receiptLabel === null ? t('accessLog.what.seriesUnnamed') : t('accessLog.what.series', { label: entry.receiptLabel });
    }
    return entry.receiptLabel === null ? t('accessLog.what.receiptUnnamed') : t('accessLog.what.receipt', { label: entry.receiptLabel });
  };

  return (
    <>
      <SettingsBreadcrumb current={t('accessLog.title')} />
      <PageHeader title={t('accessLog.title')} lead={t('accessLog.lead')} />
      {!canRead ? (
        <Alert kind="info" live={false}>
          <span>{t('accessLog.noScope')}</span>
        </Alert>
      ) : (
        <div className="stack">
          <ListToolbar filters={{ value: period, onChange: onPeriod, options: barOptions }} />
          <form
            className="card stack"
            aria-label={t('accessLog.filters')}
            onSubmit={(event) => {
              event.preventDefault();
              setFilters(draft);
            }}
            data-testid="access-filters"
          >
            <div className="cluster">
              <div className="field">
                <label htmlFor="al-subject">{t('accessLog.filter.subject')}</label>
                <select id="al-subject" className="select" value={draft.subject} onChange={(event) => setDraft({ ...draft, subject: event.target.value as Filters['subject'] })}>
                  <option value="">{t('accessLog.filter.subject.all')}</option>
                  <option value="document">{t('accessLog.filter.subject.document')}</option>
                  <option value="archived_invoice">{t('accessLog.filter.subject.archivedInvoice')}</option>
                  <option value="receipt">{t('accessLog.filter.subject.receipt')}</option>
                  <option value="receipt_series">{t('accessLog.filter.subject.receiptSeries')}</option>
                  <option value="bank_statement">{t('accessLog.filter.subject.bankStatement')}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="al-kind">{t('accessLog.filter.kind')}</label>
                <select id="al-kind" className="select" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as Filters['kind'] })}>
                  <option value="">{t('accessLog.filter.kind.all')}</option>
                  {KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(`protocol.access.${kind}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="al-actor">{t('accessLog.filter.actor')}</label>
                <select id="al-actor" className="select" value={draft.actor} onChange={(event) => setDraft({ ...draft, actor: event.target.value as Filters['actor'] })}>
                  <option value="">{t('accessLog.filter.actor.all')}</option>
                  <option value="me">{t('accessLog.filter.actor.me', { name: session.user.displayName })}</option>
                </select>
              </div>
              {canGrants && (
                <div className="field">
                  <label htmlFor="al-grant">{t('accessLog.filter.grant')}</label>
                  <select id="al-grant" className="select" value={draft.grant} onChange={(event) => setDraft({ ...draft, grant: event.target.value })}>
                    <option value="">{t('accessLog.filter.grant.all')}</option>
                    {grants.data?.grants.map((grant) => {
                      const state = grantState(grant, new Date());
                      return (
                        <option key={grant.id} value={grant.id}>
                          {state === 'active' ? grant.clientName : `${grant.clientName} (${t(`agents.state.${state}`)})`}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>
            <div className="cluster">
              <button type="submit" className="btn btn-primary" data-testid="access-apply">
                {t('accessLog.filter.apply')}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setDraft(NO_FILTERS);
                  setFilters(NO_FILTERS);
                  onPeriod(emptyListFilters());
                }}
              >
                {t('accessLog.filter.reset')}
              </button>
            </div>
          </form>
          {list.isError && <ErrorNotice error={list.error} />}
          {list.data === undefined && !list.isError ? (
            <p role="status" className="muted">
              {t('common.loading')}
            </p>
          ) : entries.length === 0 && periodIsSet(period) ? (
            <FilteredEmpty onClear={() => onPeriod(emptyListFilters())} />
          ) : entries.length === 0 ? (
            <p className="muted" data-testid="access-empty">
              {t('accessLog.empty')}
            </p>
          ) : (
            <div className="table-wrap" role="region" tabIndex={0} aria-label={t('accessLog.title')}>
              <table data-testid="access-table">
                <caption className="visually-hidden">{t('accessLog.title')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('accessLog.col.when')}</th>
                    <th scope="col">{t('accessLog.col.who')}</th>
                    <th scope="col">{t('accessLog.col.what')}</th>
                    <th scope="col">{t('accessLog.col.kind')}</th>
                    <th scope="col">{t('accessLog.col.channel')}</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={entry.id} data-kind={entry.kind} data-subject={entry.archivedInvoiceId !== null ? 'archived_invoice' : entry.documentId !== null ? 'document' : entry.receiptSeriesId !== null ? 'receipt_series' : entry.bankStatementId !== null ? 'bank_statement' : 'receipt'}>
                      <td>{dateTime(entry.occurredAt)}</td>
                      <td>{who({ type: entry.actorType, id: entry.actorId, name: entry.actorName })}</td>
                      <td>
                        {entry.receiptSeriesId !== null ? (
                          <Link to="/receipts/series/$seriesId" params={{ seriesId: entry.receiptSeriesId }}>
                            {what(entry)}
                          </Link>
                        ) : entry.archivedInvoiceId !== null ? (
                          <Link to="/invoices/archive/$archivedId" params={{ archivedId: entry.archivedInvoiceId }}>
                            {what(entry)}
                          </Link>
                        ) : (
                          what(entry)
                        )}
                      </td>
                      <td>{t(`protocol.access.${entry.kind}`)}</td>
                      <td>{t(`accessLog.channel.${entry.channel}`)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted" role="status">
            {t('accessLog.count', { count: entries.length })}
          </p>
          {list.hasNextPage && (
            <div>
              <MoreButton query={list} label={t('accessLog.more')} data-testid="access-more" />
            </div>
          )}
        </div>
      )}
    </>
  );
}

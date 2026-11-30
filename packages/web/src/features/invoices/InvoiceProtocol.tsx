import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { useActorLabel } from './reopen';

interface Line {
  readonly key: string;
  readonly at: string;
  readonly kind: 'change' | 'access';
  readonly text: string;
  readonly detail: string | undefined;
  readonly who: string;
}

/**
 * "Protokoll" of one invoice: the audited events (created, edited while reopened, issued, reopened, issued again or restored,
 * payments, cancelled) merged with the file access log (viewed, downloaded, exported, fetched by an agent) of the same
 * document, newest first. Both are written by the server whatever the policy is; this only shows them.
 */
export function InvoiceProtocol({ invoiceId }: { invoiceId: string }) {
  const { t, dateTime } = useI18n();
  const who = useActorLabel();
  const titleId = useId();
  const canReadAccess = useCan('file_access:read');
  const [limit, setLimit] = useState(50);
  const history = useQuery(commandQuery('invoice.history', { id: invoiceId, limit }, 0));
  const access = useQuery({ ...commandQuery('file_access.list', { documentId: invoiceId, limit }, 0), enabled: canReadAccess });

  const lines: Line[] = [];
  for (const event of history.data?.events ?? []) {
    const key = event.command;
    const known = ['invoice.draft.create', 'invoice.draft.update', 'invoice.draft.discard', 'invoice.issue', 'invoice.import_issued', 'invoice.reopen', 'invoice.reopen.cancel', 'invoice.record_payment', 'invoice.record_refund', 'invoice.cancel'];
    const revision = event.revision ?? 0;
    const text =
      key === 'invoice.issue' && revision > 1
        ? t('protocol.event.invoice.issue.again', { revision })
        : known.includes(key)
          ? t(`protocol.event.${key}` as 'protocol.event.invoice.issue', { revision })
          : t('protocol.event.other', { command: key });
    const details = [
      event.reason === null ? undefined : t('protocol.detail.reason', { reason: event.reason }),
      event.policy === null ? undefined : t('protocol.detail.policy', { policy: t(`policy.${event.policy as 'strict'}.name`) }),
      event.confirmedByUserId === null ? undefined : t('protocol.detail.confirmed'),
    ].filter((part): part is string => part !== undefined);
    lines.push({ key: `e${event.seq}`, at: event.occurredAt, kind: 'change', text, detail: details.length === 0 ? undefined : details.join(' · '), who: who(event.actor) });
  }
  for (const entry of access.data?.entries ?? []) {
    const file = entry.documentRevision === null ? t('protocol.access.fileUnknown') : t('protocol.access.file', { revision: entry.documentRevision });
    lines.push({
      key: `a${entry.id}`,
      at: entry.occurredAt,
      kind: 'access',
      text: t('protocol.access.line', { file, how: t(`protocol.access.${entry.kind}`) }),
      detail: undefined,
      who: who({ type: entry.actorType, id: entry.actorId, name: entry.actorName }),
    });
  }
  lines.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const more = history.data?.nextBeforeSeq != null || access.data?.nextBeforeId != null;
  const error = history.error ?? access.error;

  return (
    <section className="card stack" aria-labelledby={titleId} data-testid="protocol">
      <div className="stack-sm">
        <h2 id={titleId} className="h3">
          {t('protocol.title')}
        </h2>
        <p className="muted">{t('protocol.lead')}</p>
      </div>
      {error !== null && <ErrorNotice error={error} />}
      {history.data === undefined && error === null ? (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      ) : lines.length === 0 ? (
        <p className="muted">{t('protocol.empty')}</p>
      ) : (
        <div className="table-wrap" role="region" tabIndex={0} aria-label={t('protocol.title')}>
          <table>
            <thead>
              <tr>
                <th scope="col">{t('protocol.col.when')}</th>
                <th scope="col">{t('protocol.col.what')}</th>
                <th scope="col">{t('protocol.col.who')}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.key} data-kind={line.kind}>
                  <td>{dateTime(line.at)}</td>
                  <td>
                    <span className="visually-hidden">{t(line.kind === 'change' ? 'protocol.kind.change' : 'protocol.kind.access')}: </span>
                    {line.text}
                    {line.detail !== undefined && <div className="muted">{line.detail}</div>}
                  </td>
                  <td>{line.who}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more && (
        <div>
          <button type="button" className="btn" onClick={() => setLimit((value) => value + 50)}>
            {t('protocol.more')}
          </button>
        </div>
      )}
    </section>
  );
}

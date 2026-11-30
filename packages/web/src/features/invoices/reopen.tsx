import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';

export type Detail = CommandOutput<'invoice.get'>;
export type Revision = Detail['revisions'][number];
export type Policy = Detail['policy'];

/** Who did it, in words: "Sie" for the signed-in person, the name an agent connected under, otherwise "eine andere Person". */
export function useActorLabel(): (actor: { type: string; id: string; name?: string | null }) => string {
  const { t } = useI18n();
  const session = useSession();
  return (actor) => {
    if (actor.type === 'user') return actor.id === session.user.id ? t('actor.you') : (actor.name ?? t('actor.user'));
    if (actor.type === 'agent') return actor.name === undefined || actor.name === null ? t('actor.agentUnnamed') : t('actor.agent', { name: actor.name });
    return t('actor.system');
  };
}

export function useHowLeft(): (kind: string | null) => string {
  const { t } = useI18n();
  return (kind) => (kind === 'download' || kind === 'export' || kind === 'send' || kind === 'agent' ? t(`reopen.how.${kind}`) : t('reopen.how.unknown'));
}

export const currentRevision = (detail: Detail): Revision | undefined => detail.revisions.find((revision) => revision.isCurrent);

/** The server's reason code for "not possible", in plain words. */
export function useReopenWhy(): (detail: Detail) => string {
  const { t, dateTime } = useI18n();
  const how = useHowLeft();
  return (detail) => {
    const code = detail.reopen.reasonCode;
    if (code === 'left_marie') {
      const left = currentRevision(detail)?.leftMarie;
      return t('reopen.no.left_marie', { when: left?.at == null ? '' : dateTime(left.at), how: how(left?.kind ?? null) });
    }
    const known = ['policy_strict', 'has_payments', 'cancelled', 'is_cancellation', 'already_reopened', 'not_issued', 'not_invoice', 'imported', 'settled'];
    return known.includes(code) ? t(`reopen.no.${code}` as 'reopen.no.cancelled') : t('reopen.no.other');
  };
}

/**
 * The one calm sentence next to a download button: whether downloading ends the possibility to reopen (policy until_released,
 * the current revision has not left MARIE yet and could be reopened now) or makes it conditional (with_warning). The server's
 * `policy`, `reopen` and `revisions` decide; nothing is worked out here beyond reading them.
 */
export function useDownloadHint(): (detail: Detail | undefined) => string | undefined {
  const { t } = useI18n();
  return (detail) => {
    if (detail === undefined || !detail.reopen.allowed) return undefined;
    if (currentRevision(detail)?.leftMarie.left !== false) return undefined;
    if (detail.policy === 'until_released') return t('reopen.hint.download');
    if (detail.policy === 'with_warning') return t('reopen.hint.downloadWarn');
    return undefined;
  };
}

export async function refreshInvoice(client: ReturnType<typeof useQueryClient>): Promise<void> {
  for (const key of ['invoice.get', 'invoice.list', 'invoice.history', 'file_access.list', 'invoice.validate']) await client.invalidateQueries({ queryKey: ['command', key] });
}

// --- the action on the issued invoice ----------------------------------------------------------------------------

/** "Wieder öffnen": enabled when the server allows it, otherwise disabled with the reason beside it. */
export function ReopenAction({ detail, doc }: { detail: Detail; doc: Detail['document'] }) {
  const { t } = useI18n();
  const canIssue = useCan('invoices:issue');
  const why = useReopenWhy();
  const [open, setOpen] = useState(false);
  const reasonId = useId();
  if (!canIssue) return null;
  const allowed = detail.reopen.allowed;
  return (
    <>
      <button type="button" className="btn" disabled={!allowed} aria-describedby={allowed ? undefined : reasonId} onClick={() => setOpen(true)} data-testid="reopen-invoice">
        {t('reopen.button')}
      </button>
      {!allowed && (
        <span id={reasonId} className="visually-hidden" data-testid="reopen-why-sr">
          {why(detail)}
        </span>
      )}
      {open && <ReopenDialog detail={detail} doc={doc} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The reason a reopening is not possible, shown in the page itself (not only a tooltip), where the invoice says what it is. */
export function ReopenWhy({ detail }: { detail: Detail }) {
  const why = useReopenWhy();
  const canIssue = useCan('invoices:issue');
  if (!canIssue || detail.reopen.allowed) return null;
  // A cancelled invoice, a cancellation document and an invoice that is already open say so elsewhere.
  // An invoice from another system says so in the banner at the top of the page.
  if (['cancelled', 'is_cancellation', 'already_reopened', 'not_issued', 'not_invoice', 'imported', 'settled'].includes(detail.reopen.reasonCode)) return null;
  return (
    <p className="muted" data-testid="reopen-why">
      {why(detail)}
    </p>
  );
}

function ReopenDialog({ detail, doc, onClose }: { detail: Detail; doc: Detail['document']; onClose: () => void }) {
  const { t, dateTime } = useI18n();
  const client = useQueryClient();
  const titleId = useId();
  const how = useHowLeft();
  const [reason, setReason] = useState('');
  const revision = currentRevision(detail);
  const required = detail.reopen.requiresReason;
  const warning = detail.reopen.warning;
  const { locale } = useI18n();
  const left = revision?.leftMarie;
  const reopen = useMutation({
    mutationFn: () => callCommand('invoice.reopen', { id: doc.id, ...(reason.trim() !== '' && { reason: reason.trim() }) }),
    onSuccess: async () => {
      await refreshInvoice(client);
      onClose();
    },
  });
  const number = doc.number ?? '';
  const current = revision?.revision ?? doc.revision;
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      footer={
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={reopen.isPending || (required && reason.trim() === '')} onClick={() => reopen.mutate()} data-testid="confirm-reopen">
            {t('reopen.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('reopen.title', { number })}</h2>
        {warning !== null && (
          <Alert kind="warn" live={false} title={t('reopen.warn.title')}>
            <div className="stack-sm" data-testid="reopen-warning">
              <span>{warning[locale] ?? warning['en'] ?? Object.values(warning)[0]}</span>
              {left?.at != null && <span>{t('reopen.warn.left', { when: dateTime(left.at), how: how(left.kind) })}</span>}
              <span>{t('reopen.warn.duty')}</span>
            </div>
          </Alert>
        )}
        <section aria-labelledby={`${titleId}-what`} className="stack-sm">
          <h3 id={`${titleId}-what`} className="h4">
            {t('reopen.what.title')}
          </h3>
          <ul>
            <li>{t('reopen.what.same', { number })}</li>
            <li>{t('reopen.what.kept', { revision: current })}</li>
            <li>{t('reopen.what.logged')}</li>
            <li>{t('reopen.what.then', { next: current + 1, revision: current })}</li>
          </ul>
        </section>
        <p className="muted" data-testid="reopen-policy">
          {t('reopen.policy', { policy: t(`policy.${detail.policy}.name`) })} ·{' '}
          <Link to="/settings/company" onClick={onClose}>
            {t('reopen.policy.change')}
          </Link>
        </p>
        <div className="field">
          <label htmlFor={`${titleId}-reason`}>{required ? t('reopen.reason.required') : t('reopen.reason.optional')}</label>
          <textarea id={`${titleId}-reason`} className="input" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} aria-required={required} />
        </div>
        {reopen.error !== null && <ErrorNotice error={reopen.error} />}
      </div>
    </Dialog>
  );
}

// --- the reopened invoice in the editor ----------------------------------------------------------------------------

/** The banner on a reopened invoice, with the way back: restoring the revision it was reopened from. */
export function ReopenBanner({ detail, doc, disabled }: { detail: Detail; doc: Detail['document']; disabled?: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const canIssue = useCan('invoices:issue');
  const [confirming, setConfirming] = useState(false);
  const titleId = useId();
  const episode = detail.reopenEpisode;
  const revision = episode?.revision ?? doc.revision;
  const restore = useMutation({
    mutationFn: () => callCommand('invoice.reopen.cancel', { id: doc.id }),
    onSuccess: async () => {
      await refreshInvoice(client);
      setConfirming(false);
    },
  });
  return (
    <>
      <Alert kind="warn" live={false} title={t('reopen.banner.title', { revision, number: doc.number ?? '' })}>
        <div className="stack-sm" data-testid="reopen-banner">
          <span>{t('reopen.banner.body', { next: revision + 1 })}</span>
          {episode?.leftMarie.left === true && <span>{t('reopen.banner.replaces')}</span>}
          {canIssue && (
            <div>
              <button type="button" className="btn" disabled={disabled === true} onClick={() => setConfirming(true)} data-testid="restore-revision">
                {t('reopen.restore', { revision })}
              </button>
            </div>
          )}
        </div>
      </Alert>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        labelledBy={titleId}
        footer={
          <div className="cluster">
            <button type="button" className="btn btn-danger" disabled={restore.isPending} onClick={() => restore.mutate()} data-testid="confirm-restore">
              {t('reopen.restore.confirm')}
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </button>
          </div>
        }
      >
        <div className="stack">
          <h2 id={titleId}>{t('reopen.restore.title', { revision })}</h2>
          <p>{t('reopen.restore.body')}</p>
          {restore.error !== null && <ErrorNotice error={restore.error} />}
        </div>
      </Dialog>
    </>
  );
}

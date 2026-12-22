import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useCommandMutation, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { periodName, periodParams } from '../vat/vatModel';
import { EntryLines } from './JournalDetail';
import { periodRefOf } from './lock';
import { documentNames, isSettlement, useEntryDocuments } from './SettlementParts';
import { hiddenAreas, mirroredEntry, reasonRoom, reversalDescription, severalThings, vatPeriodsOf, type Blocker, type ReversePreview } from './reverseModel';
import styles from './Journal.module.css';

/** Everything a reversal can change elsewhere asks again afterwards: the entry, receipts, invoices, the bank, assets, VAT, the overview, private. */
const AFFECTED = ['journal.', 'receipt.', 'invoice.', 'bank_', 'asset.', 'vat_return.', 'overview.', 'private.', 'opening.', 'tax_account.'];

export function useRefreshAfterReversal(): () => Promise<void> {
  const client = useQueryClient();
  return () => client.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'command' && typeof query.queryKey[1] === 'string' && AFFECTED.some((prefix) => (query.queryKey[1] as string).startsWith(prefix)) });
}

function EntryLink({ id, label }: { id: string; label: string }) {
  return (
    <Link to="/journal/$entryId" params={{ entryId: id }}>
      {label}
    </Link>
  );
}

function BlockerItem({ blocker }: { blocker: Blocker }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  switch (blocker.code) {
    case 'not_posted':
      return <p>{t('reverse.blocker.not_posted')}</p>;
    case 'reversal_not_reversible':
      return (
        <p>
          {t('reverse.blocker.reversal_not_reversible')}{' '}
          {blocker.reversesEntryId !== null && <EntryLink id={blocker.reversesEntryId} label={t('reverse.blocker.reversal_not_reversible.open')} />}
        </p>
      );
    case 'already_reversed':
      return (
        <p>
          {t('reverse.blocker.already_reversed')}{' '}
          {blocker.reversedByEntryId !== null && <EntryLink id={blocker.reversedByEntryId} label={t('reverse.blocker.already_reversed.open')} />}
        </p>
      );
    case 'period_closed':
      return <p>{t(blocker.imported === true ? 'reverse.blocker.period_closed.imported' : 'reverse.blocker.period_closed', { year: String(blocker.year ?? '') })}</p>;
    case 'period_filed': {
      if (blocker.periodKind === null || blocker.periodFrom === null || blocker.periodTo === null) return <p>{t('error.domain.period_filed')}</p>;
      const ref = periodRefOf({ period: { kind: blocker.periodKind, from: blocker.periodFrom, to: blocker.periodTo } });
      const name = periodName(i18n, ref, blocker.periodFrom);
      return (
        <p>
          {t(blocker.origin === 'external' ? 'reverse.blocker.period_filed.external' : 'reverse.blocker.period_filed', {
            period: name,
            from: date(blocker.periodFrom),
            to: date(blocker.periodTo),
            submittedOn: blocker.submittedOn === null ? '–' : date(blocker.submittedOn),
          })}{' '}
          <Link to="/vat/$kind/$year/$number" params={periodParams(ref)}>
            {t('lock.openPeriod', { period: name })}
          </Link>
        </p>
      );
    }
    case 'asset_has_depreciation':
      return (
        <div className="stack-sm">
          <p>{t('reverse.blocker.asset_has_depreciation', { designation: blocker.designation ?? '' })}</p>
          <ul className={styles['ways']}>
            {blocker.depreciationEntryIds.map((entryId, index) => (
              <li key={entryId}>
                <EntryLink id={entryId} label={t('reverse.blocker.depreciationEntry', { number: index + 1 })} />
              </li>
            ))}
          </ul>
        </div>
      );
    case 'asset_disposed':
      return (
        <p>
          {t('reverse.blocker.asset_disposed', { designation: blocker.designation ?? '' })}{' '}
          {blocker.assetId !== null && (
            <Link to="/assets/$assetId" params={{ assetId: blocker.assetId }}>
              {t('reverse.own.asset.open')}
            </Link>
          )}
        </p>
      );
    case 'overrefund':
    case 'settled_by_final_invoice':
    case 'refund_of_cancelled_invoice':
    case 'advance_credit_held':
    case 'owed_tax_in_use':
      return (
        <p>
          {t(`reverse.blocker.${blocker.code}`)}{' '}
          {blocker.documentId !== null && (
            <Link to="/invoices/$invoiceId" params={{ invoiceId: blocker.documentId }}>
              {t('reverse.effect.invoice.open')}
            </Link>
          )}
        </p>
      );
  }
}

/** Where the person goes instead of reversing: a disposal and a taking over are undone on the asset, an opening balance is set again. */
function OwnRoute({ route }: { route: NonNullable<ReversePreview['ownRoute']> }) {
  const { t } = useI18n();
  return (
    <section className="stack-sm" data-testid="reverse-own-route" aria-labelledby="reverse-own-title">
      <h3 id="reverse-own-title" className="h3">
        {t('reverse.own.title')}
      </h3>
      {route.route === 'opening' ? (
        <p>
          {t('reverse.own.opening')}{' '}
          <Link to="/settings/opening-balances">{t('opening.open')}</Link>
        </p>
      ) : (
        <p>
          {t(route.route === 'asset_undo_disposal' ? 'reverse.own.asset_undo_disposal' : 'reverse.own.asset_remove_taken_over', { action: t(route.route === 'asset_undo_disposal' ? 'asset.undo.button' : 'asset.removeTakenOver.button') })}{' '}
          {route.assetId !== null && (
            <Link to="/assets/$assetId" params={{ assetId: route.assetId }}>
              {t('reverse.own.asset.open')}
            </Link>
          )}
        </p>
      )}
    </section>
  );
}

/** A settlement is reversed whole: all its parts together, and the bank transaction is open again. */
function SettlementNotice({ entryId }: { entryId: string }) {
  const i18n = useI18n();
  const documents = useEntryDocuments(entryId);
  if (!isSettlement(documents.data)) return null;
  const names = documentNames(i18n, documents.data);
  return (
    <Alert kind="info" live={false}>
      <span data-testid="reverse-settlement">
        <strong>{i18n.t('settle.doc.title')}.</strong> {i18n.t('settle.reverse.note')}
        {names.length > 0 && ` ${i18n.t('settle.reverse.parts', { parts: names.join(', ') })}`}
        {(documents.data.bankTransactions ?? []).length > 0 && ` ${i18n.t('settle.reverse.bank')}`}
      </span>
    </Alert>
  );
}

function Effects({ preview }: { preview: ReversePreview }) {
  const { t, money, date } = useI18n();
  const { effects } = preview;
  const hidden = hiddenAreas(effects);
  const items: ReactNode[] = [];
  for (const receipt of effects.receipts ?? []) {
    items.push(
      <li key={`r-${receipt.id}`} data-testid="effect-receipt">
        {t('reverse.effect.receipt', { label: receipt.label ?? t('receipts.unnamed') })}{' '}
        <Link to="/receipts/$receiptId" params={{ receiptId: receipt.id }}>
          {t('reverse.effect.receipt.open')}
        </Link>
      </li>,
    );
  }
  for (const asset of effects.assets) {
    items.push(
      <li key={`a-${asset.id}`} data-testid="effect-asset">
        {t('reverse.effect.asset', { designation: asset.designation })}{' '}
        <Link to="/assets/$assetId" params={{ assetId: asset.id }}>
          {t('reverse.effect.asset.open')}
        </Link>
      </li>,
    );
  }
  for (const [index, payment] of (effects.payments ?? []).entries()) {
    const number = payment.documentNumber ?? '–';
    items.push(
      <li key={`p-${payment.documentId}-${index}`} data-testid="effect-payment" className="stack-sm">
        <span>
          {t(payment.kind === 'refund' ? 'reverse.effect.refund' : 'reverse.effect.payment', { amount: money(payment.amount, preview.entry.lines[0]?.currency ?? 'EUR'), number })}
          {payment.invoiceStatusAfter !== null && ` ${t('reverse.effect.invoiceAfter', { status: t(`invoices.state.${payment.invoiceStatusAfter}`) })}`}{' '}
          <Link to="/invoices/$invoiceId" params={{ invoiceId: payment.documentId }}>
            {t('reverse.effect.invoice.open')}
          </Link>
        </span>
        {payment.kind === 'payment' && <span className="hint">{t('reverse.effect.paymentRefundHint')}</span>}
      </li>,
    );
  }
  for (const transaction of effects.bankTransactions ?? []) {
    items.push(
      <li key={`b-${transaction.id}`} data-testid="effect-bank">
        {t('reverse.effect.bank', { date: date(transaction.bookingDate), amount: money(transaction.amount, transaction.currency) })}{' '}
        <Link to="/bank" search={{ account: transaction.bankAccountId, tx: transaction.id }}>
          {t('reverse.effect.bank.open')}
        </Link>
      </li>,
    );
  }
  if (effects.depreciation !== null) {
    items.push(
      <li key="dep" data-testid="effect-depreciation" className="stack-sm">
        <span>
          {t('reverse.effect.depreciation', { year: String(effects.depreciation.year), designation: effects.depreciation.designation })}{' '}
          <Link to="/assets/$assetId" params={{ assetId: effects.depreciation.assetId }}>
            {t('reverse.effect.asset.open')}
          </Link>
        </span>
        {effects.depreciation.laterYearStands && <Alert kind="warn">{t('reverse.effect.depreciation.later', { year: String(effects.depreciation.year) })}</Alert>}
      </li>,
    );
  }
  return (
    <section className="stack-sm" aria-labelledby="reverse-effects-title" data-testid="reverse-effects">
      <h3 id="reverse-effects-title" className="h3">
        {t('reverse.effects.title')}
      </h3>
      {items.length === 0 ? <p>{t('reverse.effects.none')}</p> : <ul className="stack-sm">{items}</ul>}
      {severalThings(effects) && <p>{t('reverse.effects.together')}</p>}
      {hidden.length > 0 && <p className="hint">{t('reverse.effect.hidden', { area: hidden.map((area) => t(`reverse.area.${area}`)).join(', ') })}</p>}
    </section>
  );
}

/**
 * Reversing a posted entry. The dialog asks the server what would happen (`journal.reverse_preview`) and says it in sentences: the
 * counter-entry, what follows for receipts, invoices, the bank and assets, what stops it. The server stays the one that decides:
 * a refusal at the click (someone else was faster) shows its message and the preview is asked for again.
 */
export function ReverseDialog({ entryId, onClose }: { entryId: string; onClose: (reversalId?: string) => void }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const titleId = useId();
  const formId = useId();
  const reasonId = useId();
  const client = useQueryClient();
  const refresh = useRefreshAfterReversal();
  const [reason, setReason] = useState('');
  const [submitted, setSubmitted] = useState<ReversePreview | undefined>(undefined);
  const profiles = useCommandQuery('tax_profile.list', {}, { staleTime: 5 * 60_000 });
  const reverse = useCommandMutation('journal.reverse', {
    onSuccess: refresh,
    onError: () => client.invalidateQueries({ queryKey: ['command', 'journal.reverse_preview'] }),
  });
  const result = reverse.data;
  const previewQuery = useCommandQuery('journal.reverse_preview', { id: entryId }, { enabled: result === undefined, staleTime: 0 });
  const preview = previewQuery.data;

  const prefixed = preview === undefined ? '' : preview.entry.description.trim() === '' ? t('reverse.description.empty') : t('reverse.description', { description: preview.entry.description });
  const room = reasonRoom(prefixed);
  const blocked = preview !== undefined && (preview.blockers.length > 0 || preview.ownRoute !== null);
  const canConfirm = preview !== undefined && !blocked && result === undefined;
  // The preview arrives after the dialog opened (focus sat on "Abbrechen"): the reason field is where a person goes on, unless they already moved.
  const reasonField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!canConfirm) return;
    const active = document.activeElement;
    if (active === null || active === document.body || active.tagName === 'DIALOG' || (active as HTMLElement).dataset['testid'] === 'close-reverse') reasonField.current?.focus({ preventScroll: true });
  }, [canConfirm]);
  const periods = preview === undefined ? [] : vatPeriodsOf(preview.entry, profiles.data?.periods ?? []);

  const submit = (): void => {
    if (!canConfirm) return;
    setSubmitted(preview);
    reverse.mutate({ id: entryId, description: reversalDescription(prefixed, reason) });
  };

  return (
    <Dialog
      open
      onClose={() => onClose(result?.id)}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          {canConfirm && (
            <button type="submit" form={formId} className="btn btn-primary" disabled={reverse.isPending} data-testid="confirm-reverse">
              {reverse.isPending ? t('reverse.working') : t('reverse.confirm')}
            </button>
          )}
          <button type="button" className="btn" onClick={() => onClose(result?.id)} disabled={reverse.isPending} data-testid="close-reverse">
            {result === undefined ? t('common.cancel') : t('common.close')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('reverse.title')}</h2>
        {result !== undefined ? (
          <div className="stack" data-testid="reverse-result">
            <Alert kind="ok" title={t('reverse.done.title')} />
            <p>{t('reverse.done.lead')}</p>
            <ul className="stack-sm">
              <li>
                <EntryLink id={result.id} label={t('reverse.done.open')} />
              </li>
              {(submitted?.effects.receipts ?? []).map((receipt) => (
                <li key={receipt.id}>
                  <Link to="/receipts/$receiptId" params={{ receiptId: receipt.id }}>
                    {t('reverse.effect.receipt.open')}
                  </Link>
                  {receipt.label !== null && ` (${receipt.label})`}
                </li>
              ))}
              {(submitted?.effects.bankTransactions ?? []).map((transaction) => (
                <li key={transaction.id}>
                  <Link to="/bank" search={{ account: transaction.bankAccountId, tx: transaction.id }}>
                    {t('reverse.effect.bank.open')}
                  </Link>
                </li>
              ))}
              {[...new Set((submitted?.effects.payments ?? []).map((payment) => payment.documentId))].map((documentId) => (
                <li key={documentId}>
                  <Link to="/invoices/$invoiceId" params={{ invoiceId: documentId }}>
                    {t('reverse.effect.invoice.open')}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : previewQuery.isError ? (
          <ErrorNotice error={previewQuery.error} />
        ) : preview === undefined ? (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        ) : (
          <form
            id={formId}
            className="stack"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {preview.ownRoute !== null ? (
              <OwnRoute route={preview.ownRoute} />
            ) : preview.blockers.length > 0 ? (
              <section className="stack-sm" data-testid="reverse-blockers" aria-label={t('reverse.blocked')}>
                <Alert kind="warn" title={t('reverse.blocked')}>
                  <div className="stack-sm">
                    {preview.blockers.map((blocker, index) => (
                      <div key={`${blocker.code}-${index}`} data-testid={`blocker-${blocker.code}`}>
                        <BlockerItem blocker={blocker} />
                      </div>
                    ))}
                  </div>
                </Alert>
              </section>
            ) : (
              <>
                <p>{t('reverse.lead')}</p>
                <section className="stack-sm" aria-labelledby="reverse-counter-title" data-testid="reverse-counter">
                  <h3 id="reverse-counter-title" className="h3">
                    {t('reverse.counter.title')}
                  </h3>
                  <p>{t('reverse.counter.date', { date: date(preview.entryDate, 'long') })}</p>
                  <EntryLines entry={mirroredEntry(preview)} />
                  <p data-testid="reverse-vat">
                    {periods.length === 0 ? t('reverse.vat.none') : t('reverse.vat.periods', { periods: periods.map((period) => periodName(i18n, period, period.from)).join(', ') })}
                  </p>
                </section>
                <SettlementNotice entryId={entryId} />
                <Effects preview={preview} />
                {preview.notes.map((note) => (
                  <Alert key={note} kind="info" live={false}>
                    {t(`reverse.note.${note}`)}
                  </Alert>
                ))}
                <div className="field">
                  <label htmlFor={reasonId}>{t('reverse.reason')}</label>
                  <input
                    ref={reasonField}
                    id={reasonId}
                    className="input"
                    autoComplete="off"
                    value={reason}
                    maxLength={room}
                    disabled={room === 0}
                    onChange={(event) => setReason(event.target.value)}
                    aria-describedby={`${reasonId}-hint`}
                  />
                  <div id={`${reasonId}-hint`} className="hint">
                    {t('reverse.reason.hint', { left: room - reason.length })}
                  </div>
                </div>
              </>
            )}
            {reverse.isError && <ErrorNotice error={reverse.error} />}
          </form>
        )}
      </div>
    </Dialog>
  );
}


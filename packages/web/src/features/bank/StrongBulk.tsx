import { Link } from '@tanstack/react-router';
import { useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { describeError } from '../../i18n/errors';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { useFocusAfterRender } from '../../lib/useFocusAfterRender';
import { useRefreshBank } from './bankQueries';
import { DraftKeptError, bookProposals, buttonKindOf, chargesOfRow, errorOf, type ProposalOutcome, type StrongRow } from './listProposals';
import { ChargesLine } from './Matching';
import { SignedAmount } from './parts';
import { StrongCard, useReasonLines } from './StrongCard';
import { useWhat, type useBookOne } from './StrongProposals';
import styles from './Bank.module.css';

/** How many matches the block above the list shows; the dialog shows all. */
const QUICK = 3;

/** The link to what a row proposes: the document, every document of a collective payment, or the entry. */
function QuickDocument({ row }: { row: StrongRow }) {
  const { t, date } = useI18n();
  const what = useWhat();
  const reasons = useReasonLines();
  const reason = reasons(row)[0];
  return (
    <>
      <p className="cluster">
        <span className={styles['kind']}>{what(row).kind}</span>
        {row.kind === 'document' && (
          <>
            <strong>{row.suggestion.number ?? t('bankSuggest.noNumber')}</strong>
            {row.suggestion.name !== null && <span>{row.suggestion.name}</span>}
            {row.suggestion.date !== null && <span className="muted">{date(row.suggestion.date)}</span>}
          </>
        )}
        {row.kind === 'settlement' &&
          row.settlement.documents.map((document) => (
            <span key={`${document.kind}-${document.id}`}>
              {document.kind === 'invoice' ? (
                <Link to="/invoices/$invoiceId" params={{ invoiceId: document.id }}>
                  {document.number ?? t('bankSuggest.noNumber')}
                </Link>
              ) : (
                <Link to="/receipts/$receiptId" params={{ receiptId: document.id }}>
                  {document.number ?? t('bankSuggest.noNumber')}
                </Link>
              )}
              {document.name !== null && <span> {document.name}</span>}
              {document.date !== null && <span className="muted"> {date(document.date)}</span>}
            </span>
          ))}
        {row.kind === 'entry' && (
          <>
            <strong>{what(row).label}</strong>
            {row.entry.documents[0]?.name !== null && row.entry.documents[0]?.name !== undefined && <span>{row.entry.documents[0].name}</span>}
            <span className="muted">{date(row.entry.entryDate)}</span>
          </>
        )}
      </p>
      {reason !== undefined && <p className="muted">{reason}</p>}
      {row.kind === 'document' && (
        <p>
          {row.suggestion.kind === 'invoice' ? (
            <Link to="/invoices/$invoiceId" params={{ invoiceId: row.suggestion.id }}>
              {t('bankStrong.open.invoice')}
            </Link>
          ) : (
            <Link to="/receipts/$receiptId" params={{ receiptId: row.suggestion.id }}>
              {t('bankStrong.open.receipt')}
            </Link>
          )}
        </p>
      )}
      {row.kind === 'entry' && (
        <p>
          <Link to="/journal/$entryId" params={{ entryId: row.entry.entryId }}>
            {t('bankEntry.open')}
          </Link>
        </p>
      )}
    </>
  );
}

/**
 * Above the list: the very likely matches themselves (the first three) with their one-click booking, and the dialog that shows every one
 * of them whole and books the chosen ones one after the other (ADR-0020 "As built (2026-12-24)"). `bookOne` is the one of the list's rows,
 * so that one booking runs at a time and a refusal shows at both places.
 */
export function StrongBulk({ rows, canBook, bookOne, wide }: { rows: readonly StrongRow[]; canBook: (row: StrongRow) => boolean; bookOne: ReturnType<typeof useBookOne>; wide: boolean }) {
  const i18n = useI18n();
  const { t, date, money } = i18n;
  const what = useWhat();
  const refresh = useRefreshBank();
  const titleId = useId();
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [phase, setPhase] = useState<'choose' | 'running' | 'done'>('choose');
  const [outcomes, setOutcomes] = useState<readonly ProposalOutcome[]>([]);
  const [shown, setShown] = useState<readonly StrongRow[]>([]);
  // What the last quick booking of the block did; it outlives the row, and the block when it was the last one.
  const [said, setSaid] = useState<{ readonly transactionId: string; readonly text: string; readonly onlyWhenGone: boolean } | undefined>(undefined);
  const status = useRef<HTMLParagraphElement>(null);
  const focusAfter = useFocusAfterRender();
  const message = said !== undefined && !(said.onlyWhenGone && rows.some((row) => row.transactionId === said.transactionId)) ? said.text : undefined;
  if (rows.length === 0 && phase !== 'done' && message === undefined) return null;

  const allowed = rows.filter(canBook);
  const start = (): void => {
    setShown(allowed);
    setChosen(new Set(allowed.map((row) => row.transactionId)));
    setOutcomes([]);
    setSaid(undefined);
    setPhase('choose');
    setOpen(true);
  };
  const close = (): void => {
    if (phase === 'running') return;
    setOpen(false);
    if (phase === 'done') void refresh();
  };
  const run = async (): Promise<void> => {
    setPhase('running');
    setOutcomes([]);
    // Chosen ones only, in the order of the list.
    const picked = shown.filter((row) => chosen.has(row.transactionId));
    await bookProposals(picked, undefined, (outcome) => setOutcomes((previous) => [...previous, outcome]));
    setPhase('done');
    await refresh();
  };
  const rowOf = (transactionId: string): StrongRow | undefined => shown.find((row) => row.transactionId === transactionId);
  const labelOf = (row: StrongRow): string => `${row.counterpartyName ?? t('bankTx.noCounterparty')}, ${date(row.bookingDate)}`;

  const say = (row: StrongRow, text: string, onlyWhenGone: boolean): void => {
    setSaid({ transactionId: row.transactionId, text, onlyWhenGone });
    focusAfter(() => status.current?.focus());
  };
  const bookQuick = (row: StrongRow): void => {
    setSaid(undefined);
    bookOne.mutation.mutate(row, {
      onSuccess: () => say(row, t(buttonKindOf(row) === 'link' ? 'bankStrongList.result.linked' : 'bankStrongList.result.booked', { label: labelOf(row) }), false),
      // A refusal stands at the row. When a draft was made, the row leaves the open ones and takes the refusal with it: say it here then.
      onError: (error) => {
        if (error instanceof DraftKeptError) say(row, t('bankStrongList.result.draftKept', { label: labelOf(row), reason: describeError(errorOf(error), i18n).message }), true);
      },
    });
  };

  return (
    <div className="stack-sm" data-testid="bank-strong-bulk">
      {rows.length > 0 && (
        <section className={styles['strongBlock']} aria-labelledby={headingId} data-testid="bank-strong-block">
          <div className={styles['strongHead']}>
            <h2 id={headingId} className="h3">
              {t('bankStrongList.bulk.count', { count: rows.length })}
            </h2>
            {allowed.length > 0 && (
              <button type="button" className="btn" onClick={start} data-testid="bank-strong-bulk-open">
                {t(rows.length === 1 ? 'bankStrongList.bulk.openOne' : 'bankStrongList.bulk.open')}
              </button>
            )}
          </div>
          <ul className={styles['quickRows']} aria-label={t('bankStrongList.dialog.list')}>
            {rows.slice(0, QUICK).map((row) => {
              const failure = bookOne.failures.get(row.transactionId);
              const charges = chargesOfRow(row);
              const action = buttonKindOf(row) === 'link' ? t('bankStrongList.link') : t('bankStrongList.assign');
              const summary = what(row);
              return (
                <li key={row.transactionId} className={styles['quickRow']} data-testid="bank-strong-quick">
                  <div className={styles['quickPart']}>
                    <p className="cluster">
                      <span className="num">{date(row.bookingDate)}</span>
                      <Link to="/bank" search={(previous) => ({ ...previous, tx: row.transactionId })} {...(wide ? { resetScroll: false } : {})}>
                        <strong>{row.counterpartyName ?? t('bankTx.noCounterparty')}</strong>
                      </Link>
                      <SignedAmount transaction={{ amount: row.openAmount, currency: row.currency }} />
                    </p>
                    {row.remittance !== null && <p className={`muted ${styles['clamp']}`}>{row.remittance}</p>}
                    {charges !== undefined && (
                      <p>
                        <ChargesLine charges={charges} currency={row.currency} credit={row.openAmount > 0} />
                      </p>
                    )}
                  </div>
                  <div className={styles['quickPart']}>
                    <QuickDocument row={row} />
                  </div>
                  <div className={`${styles['quickPart']} ${styles['quickAction']}`}>
                    {canBook(row) && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={bookOne.mutation.isPending}
                        aria-label={t('bankStrongList.assign.label', { action, kind: summary.kind, label: summary.label })}
                        onClick={() => bookQuick(row)}
                        data-testid="bank-strong-quick-assign"
                      >
                        {bookOne.pendingId === row.transactionId ? t('common.loading') : action}
                      </button>
                    )}
                    {failure !== undefined && (
                      <div className="stack-sm" data-testid="bank-strong-quick-failed">
                        {failure.draftKept && <p>{t('bankStrongList.draftKept')}</p>}
                        <ErrorNotice error={failure.error} />
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {rows.length > QUICK && <p className="muted">{t('bankStrongList.more', { count: rows.length - QUICK })}</p>}
          {allowed.length > 0 && <p className="hint">{t('bankStrongList.quick.hint')}</p>}
        </section>
      )}
      {message !== undefined && (
        <p ref={status} role="status" tabIndex={-1} data-testid="bank-strong-said">
          {message}
        </p>
      )}
      <Dialog
        open={open}
        onClose={close}
        labelledBy={titleId}
        wide="table"
        backdropCloses={phase !== 'running'}
        footer={
          <div className="cluster">
            {phase !== 'done' && (
              <button type="button" className="btn btn-primary" disabled={phase === 'running' || chosen.size === 0} onClick={() => void run()} data-testid="bank-strong-bulk-run">
                {phase === 'running' ? t('bankStrongList.bulk.running', { done: outcomes.length, count: chosen.size }) : t('bankStrongList.bulk.run', { count: chosen.size })}
              </button>
            )}
            <button type="button" className="btn" disabled={phase === 'running'} onClick={close}>
              {phase === 'done' ? t('common.close') : t('common.cancel')}
            </button>
          </div>
        }
      >
        <div className="stack" data-testid="bank-strong-dialog">
          <h2 id={titleId} className="h3">
            {t('bankStrongList.dialog.title')}
          </h2>
          {phase !== 'done' && (
            <>
              <p>{t('bankStrongList.dialog.lead')}</p>
              <ul className={styles['matchCards']} aria-label={t('bankStrongList.dialog.list')}>
                {shown.map((row) => {
                  const id = `${titleId}-${row.transactionId}`;
                  return (
                    <li key={row.transactionId} className={styles['matchCard']} data-testid="bank-strong-card">
                      <label className={styles['matchHead']} htmlFor={id}>
                        <input
                          id={id}
                          type="checkbox"
                          disabled={phase === 'running'}
                          checked={chosen.has(row.transactionId)}
                          onChange={(event) =>
                            setChosen((previous) => {
                              const next = new Set(previous);
                              if (event.target.checked) next.add(row.transactionId);
                              else next.delete(row.transactionId);
                              return next;
                            })
                          }
                        />
                        <span className="num">{date(row.bookingDate)}</span>
                        <strong>{row.counterpartyName ?? t('bankTx.noCounterparty')}</strong>
                        <span className="num">{money(row.openAmount, row.currency)}</span>
                      </label>
                      <StrongCard row={row} />
                    </li>
                  );
                })}
              </ul>
              <p className="hint">{t('bankStrongList.bulk.hint')}</p>
            </>
          )}
          {outcomes.length > 0 && (
            <div role="status" className="stack-sm" data-testid="bank-strong-results">
              <h3 className="h3">{t('bankStrongList.results')}</h3>
              <ul>
                {outcomes.map((outcome) => {
                  const row = rowOf(outcome.transactionId);
                  const label = row === undefined ? '' : labelOf(row);
                  return (
                    <li key={outcome.transactionId} data-status={outcome.status}>
                      {outcome.status === 'booked'
                        ? t('bankStrongList.result.booked', { label })
                        : t(outcome.draftKept ? 'bankStrongList.result.draftKept' : 'bankStrongList.result.refused', { label, reason: describeError(outcome.error, i18n).message })}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}

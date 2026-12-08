import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { describeDomainCode } from '../../i18n/errors';
import { ErrorNotice } from '../../ui/Alert';
import { useRefreshBank } from './bankQueries';
import styles from './Bank.module.css';

export type SeriesProposalRow = CommandOutput<'bank_transaction.series_proposals'>['proposals'][number];
type SeriesProposal = NonNullable<CommandOutput<'bank_transaction.suggest'>['seriesProposal']>;
type BookResults = CommandOutput<'bank_transaction.book_series_proposals'>['results'];

/** Confirming needs the books, the receipts and the bank: the same three as matching a receipt, so a person without them sees the list only. */
function useCanBookSeries(): boolean {
  const bank = useCan('bank:write');
  const ledger = useCan('ledger:write');
  const receipts = useCan('receipts:write');
  return bank && ledger && receipts;
}

/** What a proposal says in words: its state and, for a different amount, by how much. */
function ProposalText({ proposal }: { proposal: SeriesProposal }) {
  const { t, money } = useI18n();
  return (
    <>
      <span data-testid="series-proposal-state" data-state={proposal.state}>
        {t(`bankSeries.state.${proposal.state}`)}
      </span>
      {proposal.difference !== null && (
        <span data-testid="series-proposal-difference">
          {t(proposal.difference > 0 ? 'bankSeries.difference.more' : 'bankSeries.difference.less', { amount: money(Math.abs(proposal.difference), proposal.currency), gross: money(proposal.receiptGross, proposal.currency) })}
        </span>
      )}
    </>
  );
}

function ProposalLinks({ proposal }: { proposal: Pick<SeriesProposal, 'receiptId' | 'seriesId'> }) {
  const { t } = useI18n();
  return (
    <span className="cluster">
      <Link to="/receipts/$receiptId" params={{ receiptId: proposal.receiptId }}>
        {t('bankSeries.receipt')}
      </Link>
      <Link to="/receipts/series/$seriesId" params={{ seriesId: proposal.seriesId }}>
        {t('bankSeries.series')}
      </Link>
    </span>
  );
}

/** One result of a confirmation in plain words: booked, or why not. The sentences of the server's codes come from the same table as every other refusal. */
export function resultText(i18n: Translator, result: BookResults[number], label: { name: string; date: string }): string {
  if (result.status === 'booked') return i18n.t('bankSeries.result.booked', label);
  return i18n.t('bankSeries.result.refused', { ...label, reason: describeDomainCode(result.code, result.message, i18n) });
}

/**
 * The open proposals for the receipts of recurring series (ADR-0044, slice 2) on the bank page: each payment with its receipt, series, period and
 * state; "Buchen" per row and "Alle passenden buchen" for the ones whose amount matches. A different amount and a receipt that waits for its file are shown,
 * never booked here. Nothing is booked by itself, and the books get a draft only.
 */
export function SeriesProposalsBlock({ bankAccountId }: { bankAccountId: string }) {
  const i18n = useI18n();
  const { t, date, money } = i18n;
  const canBook = useCanBookSeries();
  const refresh = useRefreshBank();
  const query = useQuery(commandQuery('bank_transaction.series_proposals', { bankAccountId }, 10_000));
  const rows = query.data?.proposals ?? [];
  const [outcome, setOutcome] = useState<{ results: BookResults; labels: ReadonlyMap<string, { name: string; date: string }> } | undefined>(undefined);
  const book = useMutation({
    mutationFn: (ids: string[]) => callCommand('bank_transaction.book_series_proposals', { ids }),
    onSuccess: async (result, ids) => {
      const labels = new Map<string, { name: string; date: string }>();
      for (const id of ids) {
        const row = rows.find((candidate) => candidate.transactionId === id);
        if (row !== undefined) labels.set(id, { name: row.counterpartyName ?? row.seriesName, date: date(row.bookingDate) });
      }
      setOutcome({ results: result.results, labels });
      await refresh();
    },
  });
  const exact = rows.filter((row) => row.state === 'exact');
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (rows.length === 0 && outcome === undefined) return null;

  return (
    <section className="stack-sm" aria-labelledby="bank-series-heading" data-testid="bank-series">
      {rows.length > 0 && (
        <>
          <h2 id="bank-series-heading" className="h3">
            {t('bankSeries.heading', { count: rows.length })}
          </h2>
          <p className="hint">{t('bankSeries.lead')}</p>
          {book.error !== null && <ErrorNotice error={book.error} />}
          <ul className={styles['suggestions']} aria-label={t('bankSeries.list')}>
            {rows.map((row) => (
              <li key={row.transactionId} className={styles['suggestion']} data-testid="bank-series-proposal" data-state={row.state}>
                <div className="stack-sm">
                  <p>
                    <span className="num">{date(row.bookingDate)}</span> · <strong>{row.counterpartyName ?? row.seriesName}</strong> · <span className="num">{money(Math.abs(row.openAmount), row.currency)}</span>
                  </p>
                  <p className="muted">
                    {row.seriesName} · {t('bankSeries.period', { date: date(row.period) })}
                  </p>
                  <p>
                    <ProposalText proposal={row} />
                  </p>
                  <ProposalLinks proposal={row} />
                </div>
                {row.state === 'exact' && canBook && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={book.isPending}
                    aria-label={t('bankSeries.book.label', { series: row.seriesName, date: date(row.period) })}
                    onClick={() => book.mutate([row.transactionId])}
                    data-testid="bank-series-book"
                  >
                    {t('bankSeries.book')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canBook && exact.length > 0 && (
            <div className="stack-sm">
              <button type="button" className="btn" disabled={book.isPending} onClick={() => book.mutate(exact.map((row) => row.transactionId))} data-testid="bank-series-book-all">
                {t('bankSeries.bookAll', { count: exact.length })}
              </button>
              <p className="hint">{t('bankSeries.bookAll.hint')}</p>
            </div>
          )}
          {!canBook && <p className="hint">{t('bankSeries.noRights')}</p>}
        </>
      )}
      {outcome !== undefined && (
        <div role="status" className="stack-sm" data-testid="bank-series-results">
          <h3 className="h3">{t('bankSeries.results')}</h3>
          <ul>
            {outcome.results.map((result) => (
              <li key={result.transactionId} data-status={result.status}>
                {resultText(i18n, result, outcome.labels.get(result.transactionId) ?? { name: '', date: '' })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** The proposal of a receipt of a series on the detail of one transaction (the `seriesProposal` of `bank_transaction.suggest`): the same words, a button for an exact one. */
export function SeriesProposalDetail({ transactionId, onBooked }: { transactionId: string; onBooked: (result: Extract<BookResults[number], { status: 'booked' }>) => void }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const canBook = useCanBookSeries();
  // The same query as the suggestions, so there is one request.
  const query = useQuery({ ...commandQuery('bank_transaction.suggest', { id: transactionId, limit: 8 }, 0), refetchOnMount: 'always' });
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const book = useMutation({
    mutationFn: () => callCommand('bank_transaction.book_series_proposals', { ids: [transactionId] }),
    onSuccess: (result) => {
      const first = result.results[0];
      if (first?.status === 'booked') {
        setRefusal(undefined);
        onBooked(first);
      } else if (first !== undefined) setRefusal(describeDomainCode(first.code, first.message, i18n));
    },
  });
  const proposal = query.data?.seriesProposal ?? null;
  if (proposal === null) return null;
  return (
    <section className="stack-sm" aria-labelledby="bank-series-detail-heading" data-testid="bank-series-detail" data-state={proposal.state}>
      <h3 id="bank-series-detail-heading" className="h3">
        {t('bankSeries.detail.title')}
      </h3>
      <p>{t('bankSeries.detail.lead', { series: proposal.seriesName, period: date(proposal.period) })}</p>
      <p>
        <ProposalText proposal={proposal} />
      </p>
      <ProposalLinks proposal={proposal} />
      {book.error !== null && <ErrorNotice error={book.error} />}
      {refusal !== undefined && (
        <p role="alert" className="field-error" data-testid="bank-series-detail-refused">
          {refusal}
        </p>
      )}
      {proposal.state === 'exact' && canBook && (
        <div>
          <button type="button" className="btn btn-primary" disabled={book.isPending} onClick={() => book.mutate()} data-testid="bank-series-detail-book">
            {t('bankSeries.book')}
          </button>
        </div>
      )}
      {proposal.state === 'exact' && !canBook && <p className="hint">{t('bankSeries.noRights')}</p>}
    </section>
  );
}

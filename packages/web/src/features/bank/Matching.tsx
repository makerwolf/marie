import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { reasonsOf, type Reason, type Suggestion, type Transaction } from './bankModel';
import styles from './Bank.module.css';

export type MatchResult = CommandOutput<'bank_transaction.match'>;
export type MatchTarget = { readonly invoiceId: string } | { readonly receiptId: string };

/** One reason of a suggestion in words. The names come from third parties and are put into the sentence as plain text. */
export function reasonText(i18n: Translator, reason: Reason, currency: string): string {
  const { t, money } = i18n;
  switch (reason.code) {
    case 'number_in_remittance':
      return t('bankSuggest.reason.number', { number: reason.number });
    case 'amount_equal':
      return t('bankSuggest.reason.amountEqual', { amount: money(reason.amount, currency) });
    case 'amount_differs':
      return t('bankSuggest.reason.amountDiffers', { open: money(reason.open, currency), remaining: money(reason.remaining, currency) });
    case 'iban_known':
      return reason.source === 'receipt_hint' ? t('bankSuggest.reason.ibanReceipt', { iban: reason.iban }) : t('bankSuggest.reason.ibanEarlier', { iban: reason.iban });
    case 'name_close':
      return t(`bankSuggest.reason.name.${reason.how}`, { transactionName: reason.transactionName, candidateName: reason.candidateName });
    case 'date_distance':
      return t('bankSuggest.reason.date', { days: Math.abs(reason.days) });
  }
}

/** Matching a document to the transaction: a draft entry is made, nothing is posted. */
export function useMatch(transaction: Transaction, onMatched: (result: MatchResult) => void) {
  return useMutation({
    mutationFn: (target: MatchTarget) => callCommand('bank_transaction.match', { id: transaction.id, target }),
    onSuccess: onMatched,
  });
}

/** What the person may do with a document of this kind: matching an invoice needs the books, a receipt the receipts. */
export function useMatchRights(): { canWrite: boolean; invoice: boolean; receipt: boolean } {
  const bank = useCan('bank:write');
  const ledger = useCan('ledger:write');
  const receipts = useCan('receipts:write');
  return { canWrite: bank, invoice: bank && ledger, receipt: bank && receipts };
}

const targetOf = (kind: 'invoice' | 'receipt', id: string): MatchTarget => (kind === 'invoice' ? { invoiceId: id } : { receiptId: id });

/** The candidates of `bank_transaction.suggest`, each with the reasons in words and a button that makes the draft. */
export function Suggestions({ transaction, onMatched }: { transaction: Transaction; onMatched: (result: MatchResult) => void }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const rights = useMatchRights();
  const query = useQuery({ ...commandQuery('bank_transaction.suggest', { id: transaction.id, limit: 8 }, 0), refetchOnMount: 'always' });
  const match = useMatch(transaction, onMatched);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.isPending) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const suggestions: readonly Suggestion[] = query.data.suggestions;
  if (suggestions.length === 0) {
    return (
      <p className="muted" data-testid="no-suggestions">
        {t('bankSuggest.none')}
      </p>
    );
  }
  return (
    <div className="stack">
      {match.error !== null && <ErrorNotice error={match.error} />}
      <ul className={styles['suggestions']} aria-label={t('bankSuggest.list')} data-testid="suggestions">
        {suggestions.map((suggestion) => {
          const allowed = suggestion.kind === 'invoice' ? rights.invoice : rights.receipt;
          const label = suggestion.number ?? suggestion.name ?? '';
          return (
            <li key={`${suggestion.kind}-${suggestion.id}`} className={styles['suggestion']} data-testid="suggestion" data-step={suggestion.step}>
              <div className="stack-sm">
                <p className="cluster">
                  <span className={styles['kind']}>{t(`bankSuggest.kind.${suggestion.kind}`)}</span>
                  <strong>{suggestion.number ?? t('bankSuggest.noNumber')}</strong>
                  {suggestion.name !== null && <span>{suggestion.name}</span>}
                </p>
                <p className="muted">
                  {t('bankSuggest.open', { amount: money(suggestion.openAmount, transaction.currency) })}
                  {suggestion.date !== null && ` · ${date(suggestion.date)}`}
                </p>
                <ul className={styles['reasons']} aria-label={t('bankSuggest.reasons')}>
                  {reasonsOf(suggestion).map((reason, index) => (
                    <li key={`${reason.code}-${index}`}>{reasonText(i18n, reason, transaction.currency)}</li>
                  ))}
                </ul>
              </div>
              <div>
                <button
                  type="button"
                  className={`btn btn-sm ${suggestion.step <= 1 ? 'btn-primary' : ''}`}
                  disabled={!allowed || match.isPending}
                  aria-label={t('bankSuggest.assign.label', { kind: t(`bankSuggest.kind.${suggestion.kind}`), name: label })}
                  onClick={() => {
                    setChosen(suggestion.id);
                    match.mutate(targetOf(suggestion.kind, suggestion.id));
                  }}
                  data-testid="assign"
                >
                  {match.isPending && chosen === suggestion.id ? t('common.loading') : t('bankSuggest.assign')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {!rights.invoice && !rights.receipt && <p className="hint">{t('bankSuggest.noRights')}</p>}
    </div>
  );
}

/** A search for any open invoice or ready receipt, for the ones no suggestion names. */
export function FindDocument({ transaction, onMatched }: { transaction: Transaction; onMatched: (result: MatchResult) => void }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const rights = useMatchRights();
  const [text, setText] = useState('');
  const credit = transaction.amount > 0;
  const issued = useQuery({ ...commandQuery('invoice.list', { status: 'issued', type: 'invoice', limit: 100 }, 10_000), enabled: credit });
  const partly = useQuery({ ...commandQuery('invoice.list', { status: 'partly_paid', type: 'invoice', limit: 100 }, 10_000), enabled: credit });
  const receipts = useQuery(commandQuery('receipt.list', { status: 'ready', limit: 100, order: 'newest' }, 10_000));
  const match = useMatch(transaction, onMatched);

  const hits = useMemo(() => {
    const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const words = fold(text).split(/\s+/u).filter(Boolean);
    const rows = [
      ...[...(issued.data?.documents ?? []), ...(partly.data?.documents ?? [])]
        .filter((document) => document.openAmount > 0)
        .map((document) => ({ kind: 'invoice' as const, id: document.id, number: document.number, name: document.contactName, date: document.issueDate, amount: document.openAmount, currency: document.currency })),
      ...(receipts.data?.receipts ?? []).map((receipt) => ({ kind: 'receipt' as const, id: receipt.id, number: receipt.documentNumber, name: receipt.supplierName, date: receipt.issueDate, amount: receipt.grossTotal, currency: receipt.currency ?? transaction.currency })),
    ];
    return rows.filter((row) => words.every((word) => fold(`${row.number ?? ''} ${row.name ?? ''}`).includes(word)));
  }, [text, issued.data, partly.data, receipts.data, transaction.currency]);
  const error = issued.error ?? partly.error ?? receipts.error;
  const shown = hits.slice(0, 10);

  return (
    <section className="stack" aria-labelledby="find-document-title">
      <h3 id="find-document-title" className="h3">
        {t('bankFind.title')}
      </h3>
      <div className="field">
        <label htmlFor="bank-find">{t('bankFind.label')}</label>
        <input id="bank-find" className="input" type="search" autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} placeholder={t('bankFind.placeholder')} />
        <div className="hint">{credit ? t('bankFind.hint.credit') : t('bankFind.hint.debit')}</div>
      </div>
      {error !== null && <ErrorNotice error={error} />}
      {match.error !== null && <ErrorNotice error={match.error} />}
      {(issued.isPending && credit) || receipts.isPending ? (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      ) : shown.length === 0 ? (
        <p className="muted" data-testid="find-none">
          {t('bankFind.none')}
        </p>
      ) : (
        <>
          <ul className={styles['suggestions']} aria-label={t('bankFind.results')} data-testid="find-results">
            {shown.map((row) => {
              const allowed = row.kind === 'invoice' ? rights.invoice : rights.receipt;
              return (
                <li key={`${row.kind}-${row.id}`} className={styles['suggestion']}>
                  <div className="stack-sm">
                    <p className="cluster">
                      <span className={styles['kind']}>{t(`bankSuggest.kind.${row.kind}`)}</span>
                      <strong>{row.number ?? t('bankSuggest.noNumber')}</strong>
                      {row.name !== null && row.name !== '' && <span>{row.name}</span>}
                    </p>
                    <p className="muted">
                      {row.amount !== null && t('bankSuggest.open', { amount: money(row.amount, row.currency) })}
                      {row.date !== null && ` · ${date(row.date)}`}
                    </p>
                  </div>
                  <div>
                    <button type="button" className="btn btn-sm" disabled={!allowed || match.isPending} aria-label={t('bankSuggest.assign.label', { kind: t(`bankSuggest.kind.${row.kind}`), name: row.number ?? row.name ?? '' })} onClick={() => match.mutate(targetOf(row.kind, row.id))}>
                      {t('bankSuggest.assign')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {hits.length > shown.length && <p className="hint">{t('bankFind.more', { count: hits.length - shown.length })}</p>}
        </>
      )}
      {!rights.canWrite && (
        <Alert kind="info" live={false}>
          <span>{t('bankSuggest.noRights')}</span>
        </Alert>
      )}
    </section>
  );
}

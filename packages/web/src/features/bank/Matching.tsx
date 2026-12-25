import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { reasonsOf, type Reason, type Suggestion, type Transaction } from './bankModel';
import { useStrongView, useSuggestQuery } from './strongView';
import styles from './Bank.module.css';

export type MatchResult = CommandOutput<'bank_transaction.match'>;
type Charges = { readonly charges?: { readonly amount: number } };
export type MatchTarget = ({ readonly invoiceId: string; readonly amount?: number } & Charges) | ({ readonly receiptId: string } & Charges) | { readonly entryId: string };

/** One reason of a suggestion in words. The names come from third parties and are put into the sentence as plain text. */
export function reasonText(i18n: Translator, reason: Reason, currency: string): string {
  const { t, money, date, number } = i18n;
  switch (reason.code) {
    case 'number_in_remittance':
      return t('bankSuggest.reason.number', { number: reason.number });
    case 'amount_equal':
      return t('bankSuggest.reason.amountEqual', { amount: money(reason.amount, currency) });
    case 'amount_equal_with_charges':
      // A debit is the document plus the charges, a credit the document less them: the figures say which.
      return t(Math.abs(reason.remaining) >= Math.abs(reason.amount) ? 'bankSuggest.reason.withCharges' : 'bankSuggest.reason.lessCharges', {
        amount: money(Math.abs(reason.amount), currency),
        charges: money(reason.charges, currency),
        remaining: money(Math.abs(reason.remaining), currency),
      });
    case 'foreign_amount_in_remittance': {
      // `amount` is in the currency of the document, `converted` in that of the movement.
      const amount = money(reason.amount, reason.currency);
      if (reason.rate === undefined || reason.converted === undefined) return t('bankSuggest.reason.foreignAmount', { amount });
      return t('bankSuggest.reason.foreignAmountRate', { amount, rate: number(Number(reason.rate), { maximumFractionDigits: 8 }), converted: money(reason.converted, currency) });
    }
    case 'amount_differs':
      return t('bankSuggest.reason.amountDiffers', { open: money(reason.open, currency), remaining: money(reason.remaining, currency) });
    case 'amount_near':
      return t(reason.difference > 0 ? 'bankSuggest.reason.nearMore' : 'bankSuggest.reason.nearLess', { amount: money(Math.abs(reason.difference), currency) });
    case 'iban_known':
      return reason.source === 'receipt_hint' ? t('bankSuggest.reason.ibanReceipt', { iban: reason.iban }) : t('bankSuggest.reason.ibanEarlier', { iban: reason.iban });
    case 'name_close':
      return t(`bankSuggest.reason.name.${reason.how}`, { transactionName: reason.transactionName, candidateName: reason.candidateName });
    case 'date_distance':
      return t(reason.basis === 'service' ? 'bankSuggest.reason.dateService' : 'bankSuggest.reason.date', { days: Math.abs(reason.days) });
    case 'date_in_remittance':
      return t('bankSuggest.reason.dateInText', { date: date(reason.date) });
  }
}

/** Matching a document to the transaction: a draft entry is made, nothing is posted. */
export function useMatch(transaction: Transaction, onMatched: (result: MatchResult) => void) {
  return useMutation({
    mutationFn: (target: MatchTarget) => callCommand('bank_transaction.match', { id: transaction.id, target }),
    onSuccess: onMatched,
  });
}

/**
 * The part amount of a payment to an invoice: empty means the default of the server (the smaller of what is left of the
 * transaction and what is open on the invoice). A typed amount is read by `parseMoneyText` and must be above 0 and at most
 * what is left of the transaction. `amount` is undefined while the field is empty or wrong; `problem` is the text for a wrong one.
 */
export function readPartAmount(text: string, transaction: Transaction, i18n: Translator): { amount: number | undefined; problem: string | undefined } {
  if (text.trim() === '') return { amount: undefined, problem: undefined };
  const parsed = parseMoneyText(text);
  if (!parsed.ok) return { amount: undefined, problem: parsed.code === 'ambiguous' ? i18n.t('invoice.line.price.ambiguous') : i18n.t('invoice.line.price.invalid') };
  if (parsed.minor <= 0) return { amount: undefined, problem: i18n.t('bankPart.positive') };
  const left = Math.abs(transaction.openAmount);
  if (parsed.minor > left) return { amount: undefined, problem: i18n.t('bankPart.tooHigh', { max: i18n.money(left, transaction.currency) }) };
  return { amount: parsed.minor, problem: undefined };
}

/** The field for a part payment. Only money received for an invoice has one; a receipt is booked whole. */
export function PartAmountField({ text, onChange, transaction }: { text: string; onChange: (text: string) => void; transaction: Transaction }) {
  const i18n = useI18n();
  const { problem } = readPartAmount(text, transaction, i18n);
  if (transaction.amount <= 0) return null;
  return (
    <div className="field">
      <label htmlFor="bank-part-amount">{i18n.t('bankPart.label')}</label>
      <input id="bank-part-amount" className="input" inputMode="decimal" autoComplete="off" value={text} onChange={(event) => onChange(event.target.value)} placeholder={minorToInput(Math.abs(transaction.openAmount), i18n.locale)} aria-invalid={problem === undefined ? undefined : true} aria-describedby="bank-part-amount-hint" style={{ maxWidth: '12rem' }} />
      <div id="bank-part-amount-hint" className="hint">
        {i18n.t('bankPart.hint')}
      </div>
      {problem !== undefined && <div className="field-error">{problem}</div>}
    </div>
  );
}

/**
 * A typed part amount against what is open on one invoice (the figure the row shows; the server refuses it too, as `overpayment`).
 * Only for an invoice in the currency of the transaction; the text is empty when the amount fits or none is typed.
 */
export function partAgainstOpen(amount: number | undefined, open: number, currency: string, transaction: Transaction, i18n: Translator): string | undefined {
  if (amount === undefined || currency !== transaction.currency || amount <= open) return undefined;
  return i18n.t('bankPart.moreThanOpen', { open: i18n.money(open, currency) });
}

/**
 * What an assign button sends: an invoice gets the part amount if one is typed, else the bank's charges of the suggestion; a receipt is
 * booked whole, with the charges.
 */
export function targetWith(kind: 'invoice' | 'receipt', id: string, amount: number | undefined, charges?: number): MatchTarget {
  const extra = charges === undefined ? {} : { charges: { amount: charges } };
  if (kind === 'receipt') return { receiptId: id, ...extra };
  return amount === undefined ? { invoiceId: id, ...extra } : { invoiceId: id, amount };
}

/** What the person may do with a document of this kind: matching an invoice needs the books, a receipt the receipts. */
export function useMatchRights(): { canWrite: boolean; invoice: boolean; receipt: boolean; entry: boolean } {
  const bank = useCan('bank:write');
  const ledger = useCan('ledger:write');
  const receipts = useCan('receipts:write');
  return { canWrite: bank, invoice: bank && ledger, receipt: bank && receipts, entry: bank && ledger };
}

/** The charges a confirmed suggestion books beside its document: those it names, for a person who may write the books. */
export const chargesOfSuggestion = (suggestion: Pick<Suggestion, 'charges'>, rights: { readonly entry: boolean }): number | undefined =>
  rights.entry && typeof suggestion.charges === 'number' ? suggestion.charges : undefined;

/** "dazu 2,30 € Spesen der Bank", beside the amount of a document that a movement pays with the bank's charges. */
export function ChargesLine({ charges, currency, credit }: { charges: number; currency: string; credit: boolean }) {
  const { t, money } = useI18n();
  return (
    <span className="muted" data-testid="charges-line">
      {t(credit ? 'bankSuggest.charges.credit' : 'bankSuggest.charges', { amount: money(charges, currency) })}
    </span>
  );
}

/** The candidates of `bank_transaction.suggest`, each with the reasons in words and a button that makes the draft. */
export function Suggestions({ transaction, onMatched, partText = '' }: { transaction: Transaction; onMatched: (result: MatchResult) => void; partText?: string }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const rights = useMatchRights();
  const part = readPartAmount(partText, transaction, i18n);
  const query = useSuggestQuery(transaction.id);
  const view = useStrongView(transaction);
  const match = useMatch(transaction, onMatched);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (query.isPending || !view.ready) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  // A card at the top of the panel (StrongMatch.tsx, StrongSettlement.tsx) is not repeated here; strongView.ts decides what stands where.
  // With a card the buttons here step back; without it they carry the accent colour themselves.
  const { hasStrong } = view;
  const suggestions: readonly Suggestion[] = view.suggestions;
  if (suggestions.length === 0) {
    return (
      <p className="muted" data-testid="no-suggestions">
        {hasStrong ? t('bankSuggest.noMore') : t('bankSuggest.none')}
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
          const openProblem = suggestion.kind === 'invoice' ? partAgainstOpen(part.amount, suggestion.openAmount, suggestion.currency, transaction, i18n) : undefined;
          // A typed part amount of an invoice goes as it is: the charges are part of no such amount.
          const charges = suggestion.kind === 'invoice' && part.amount !== undefined ? undefined : chargesOfSuggestion(suggestion, rights);
          return (
            <li key={`${suggestion.kind}-${suggestion.id}`} className={styles['suggestion']} data-testid="suggestion" data-step={suggestion.step}>
              <div className="stack-sm">
                <p className="cluster">
                  <span className={styles['kind']}>{t(`bankSuggest.kind.${suggestion.kind}`)}</span>
                  {suggestion.receiptDirection === 'income' && (
                    <span className={styles['incomeMark']} data-testid="income-mark">
                      {t('bankSuggest.income')}
                    </span>
                  )}
                  <strong>{suggestion.number ?? t('bankSuggest.noNumber')}</strong>
                  {suggestion.name !== null && <span>{suggestion.name}</span>}
                </p>
                <p className="muted">
                  {t('bankSuggest.open', { amount: money(suggestion.openAmount, suggestion.currency) })}
                  {suggestion.date !== null && ` · ${date(suggestion.date)}`}
                  {charges !== undefined && (
                    <>
                      {' · '}
                      <ChargesLine charges={charges} currency={transaction.currency} credit={transaction.amount > 0} />
                    </>
                  )}
                </p>
                {openProblem !== undefined && (
                  <p className="field-error" data-testid="suggestion-part-too-high">
                    {openProblem}
                  </p>
                )}
                {suggestion.currency !== transaction.currency && (
                  <p className="hint" data-testid="suggestion-foreign">
                    {t(charges === undefined ? 'bankSuggest.foreign' : transaction.amount > 0 ? 'bankSuggest.foreign.charges.credit' : 'bankSuggest.foreign.charges', { currency: suggestion.currency, base: transaction.currency })}
                  </p>
                )}
                <ul className={styles['reasons']} aria-label={t('bankSuggest.reasons')}>
                  {reasonsOf(suggestion).map((reason, index) => (
                    <li key={`${reason.code}-${index}`}>{reasonText(i18n, reason, transaction.currency)}</li>
                  ))}
                </ul>
              </div>
              <div>
                {/* A receipt a few cents off is not matched as it stands: the difference is entered on the receipt first. */}
                {suggestion.kind === 'receipt' && suggestion.step === 6 ? (
                  <Link to="/receipts/$receiptId" params={{ receiptId: suggestion.id }} search={{ paid: Math.abs(transaction.openAmount) }} className="btn btn-sm" data-testid="enter-difference">
                    {t('bankSuggest.difference.link')}
                  </Link>
                ) : (
                <button
                  type="button"
                  className={`btn btn-sm ${hasStrong ? '' : 'btn-primary'}`}
                  disabled={!allowed || match.isPending || (suggestion.kind === 'invoice' && part.problem !== undefined) || openProblem !== undefined}
                  aria-label={t('bankSuggest.assign.label', { kind: t(`bankSuggest.kind.${suggestion.kind}`), name: label })}
                  onClick={() => {
                    setChosen(suggestion.id);
                    match.mutate(targetWith(suggestion.kind, suggestion.id, part.amount, charges));
                  }}
                  data-testid="assign"
                >
                  {match.isPending && chosen === suggestion.id ? t('common.loading') : t('bankSuggest.assign')}
                </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {!rights.invoice && !rights.receipt && <p className="hint">{t('bankSuggest.noRights')}</p>}
    </div>
  );
}

/** A receipt that is money received (an income receipt, ADR-0045, or a supplier's credit note) belongs to a credit; any other receipt to a debit. */
function isMoneyIn(receipt: { readonly direction: 'expense' | 'income'; readonly kind: string }): boolean {
  return receipt.direction === 'income' || receipt.kind === 'credit_note';
}

/** A search for any open invoice or ready receipt, for the ones no suggestion names. */
export function FindDocument({ transaction, onMatched, partText = '' }: { transaction: Transaction; onMatched: (result: MatchResult) => void; partText?: string }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const rights = useMatchRights();
  const part = readPartAmount(partText, transaction, i18n);
  const [text, setText] = useState('');
  const credit = transaction.amount > 0;
  const issued = useQuery({ ...commandQuery('invoice.list', { status: 'issued', type: 'invoice', limit: 100 }, 10_000), enabled: credit });
  const partly = useQuery({ ...commandQuery('invoice.list', { status: 'partly_paid', type: 'invoice', limit: 100 }, 10_000), enabled: credit });
  const receipts = useQuery(commandQuery('receipt.list', { status: 'ready', bookingDraft: false, limit: 100, order: 'newest' }, 10_000));
  const match = useMatch(transaction, onMatched);

  const hits = useMemo(() => {
    const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const words = fold(text).split(/\s+/u).filter(Boolean);
    const rows = [
      ...[...(issued.data?.documents ?? []), ...(partly.data?.documents ?? [])]
        .filter((document) => document.openAmount > 0)
        .map((document) => ({ kind: 'invoice' as const, id: document.id, number: document.number, name: document.contactName, date: document.issueDate, amount: document.openAmount, currency: document.currency })),
      ...(receipts.data?.receipts ?? [])
        .filter((receipt) => isMoneyIn(receipt) === credit)
        .map((receipt) => ({ kind: 'receipt' as const, id: receipt.id, number: receipt.documentNumber, name: receipt.supplierName, date: receipt.issueDate, amount: receipt.paidTotal ?? receipt.grossTotal, currency: receipt.currency ?? transaction.currency, income: receipt.direction === 'income' })),
    ];
    return rows.filter((row) => words.every((word) => fold(`${row.number ?? ''} ${row.name ?? ''}`).includes(word)));
  }, [text, issued.data, partly.data, receipts.data, transaction.currency, credit]);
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
              const openProblem = row.kind === 'invoice' && row.amount !== null ? partAgainstOpen(part.amount, row.amount, row.currency, transaction, i18n) : undefined;
              return (
                <li key={`${row.kind}-${row.id}`} className={styles['suggestion']}>
                  <div className="stack-sm">
                    <p className="cluster">
                      <span className={styles['kind']}>{t(`bankSuggest.kind.${row.kind}`)}</span>
                      {row.kind === 'receipt' && row.income && (
                        <span className={styles['incomeMark']} data-testid="income-mark">
                          {t('bankSuggest.income')}
                        </span>
                      )}
                      <strong>{row.number ?? t('bankSuggest.noNumber')}</strong>
                      {row.name !== null && row.name !== '' && <span>{row.name}</span>}
                    </p>
                    <p className="muted">
                      {row.amount !== null && t('bankSuggest.open', { amount: money(row.amount, row.currency) })}
                      {row.date !== null && ` · ${date(row.date)}`}
                    </p>
                    {openProblem !== undefined && <p className="field-error">{openProblem}</p>}
                    {row.kind === 'receipt' && row.currency !== transaction.currency && (
                      <p className="hint" data-testid="find-foreign">
                        {t('bankSuggest.foreign', { currency: row.currency, base: transaction.currency })}
                      </p>
                    )}
                  </div>
                  <div>
                    <button type="button" className="btn btn-sm" disabled={!allowed || match.isPending || (row.kind === 'invoice' && part.problem !== undefined) || openProblem !== undefined} aria-label={t('bankSuggest.assign.label', { kind: t(`bankSuggest.kind.${row.kind}`), name: row.number ?? row.name ?? '' })} onClick={() => match.mutate(targetWith(row.kind, row.id, part.amount))}>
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

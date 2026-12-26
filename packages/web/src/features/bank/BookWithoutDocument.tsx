import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { AmountBlock } from '../receipts/AmountBlock';
import { useOwedContext } from '../receipts/useOwedContext';
import { emptyLine, toDeriveInput, type LineForm } from '../receipts/reviewForm';
import { useDebounced } from '../receipts/useDebounced';
import type { TaxCodeInfo } from '../receipts/taxCodes';
import { counterpartyOf, type BankAccount, type Transaction } from './bankModel';
import { TaxOfficeParts } from './TaxOfficeParts';
import type { TaxPart } from './taxPartsModel';
import styles from './Bank.module.css';

export type BookResult = CommandOutput<'bank_transaction.book'>;
export type Kind = 'category' | 'private' | 'transfer' | 'tax_office';
type TransferTarget = 'transaction' | 'account' | 'cash';

const KIND_LABEL = { category: 'bankBook.kind.category', private: 'bankBook.kind.private', transfer: 'bankBook.kind.transfer', tax_office: 'bankBook.kind.tax_office' } as const;
const KIND_HINT = { category: 'bankBook.kind.category.hint', private: 'bankBook.kind.private.hint', transfer: 'bankBook.kind.transfer.hint', tax_office: 'bankBook.kind.tax_office.hint' } as const;

/**
 * What is booked in the category way: the lines the server calculated, for an amount that must equal what is still open. `back`: the
 * money comes back, so a credit goes to an expense category and a debit to an income category.
 */
function CategoryLines({ transaction, back, onBack, lines, onLines, derived, pending }: { transaction: Transaction; back: boolean; onBack: (back: boolean) => void; lines: readonly LineForm[]; onLines: (lines: readonly LineForm[]) => void; derived: CommandOutput<'receipt.derive_amounts'> | undefined; pending: boolean }) {
  const i18n = useI18n();
  const { t } = i18n;
  const credit = transaction.amount > 0;
  const income = credit !== back;
  const wanted = Math.abs(transaction.openAmount);
  const on = transaction.bookingDate;
  const accountsQuery = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const accounts = useMemo(
    () =>
      (accountsQuery.data?.accounts ?? [])
        .filter((account) => account.kind === (income ? 'income' : 'expense'))
        .map((account) => ({ id: account.id, key: account.key, name: account.name, defaultTaxCode: account.defaultTaxCode })),
    [accountsQuery.data, income],
  );
  const codesQuery = useQuery({ ...commandQuery('tax_code.list', { on }, 10 * 60_000), placeholderData: keepPreviousData });
  const taxCodes: readonly TaxCodeInfo[] = (codesQuery.data?.codes ?? []).filter((code) => code.direction === 'both' || code.direction === (income ? 'output' : 'input'));
  const owed = useOwedContext();

  const sum = derived?.sums?.gross;
  return (
    <div className="stack">
      <fieldset>
        <legend>{t('bankBook.back')}</legend>
        <div className="stack-sm">
          {[false, true].map((value) => (
            <label key={String(value)} className="choice">
              <input type="radio" name="bank-book-back" checked={back === value} onChange={() => onBack(value)} />
              <span className="stack-sm">
                <strong>{t(value ? (credit ? 'bankBook.back.expense' : 'bankBook.back.income') : credit ? 'bankBook.back.no.income' : 'bankBook.back.no.expense')}</strong>
                {value && <span className="hint">{t(credit ? 'bankBook.back.expense.hint' : 'bankBook.back.income.hint')}</span>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <AmountBlock
        lines={lines}
        onLines={onLines}
        derived={derived}
        pending={pending}
        accounts={accounts}
        accountsLoading={accountsQuery.isPending}
        taxCodes={taxCodes}
        currency={transaction.currency}
        owed={owed}
        disabled={false}
        showMissing={false}
        errors={{}}
        warnings={{}}
      />
      {sum !== undefined && !pending && sum !== wanted && (
        <Alert kind="warn" live={false}>
          <span data-testid="sum-differs">{t('bankBook.sumDiffers', { sum: i18n.money(sum, transaction.currency), wanted: i18n.money(wanted, transaction.currency) })}</span>
        </Alert>
      )}
    </div>
  );
}

/** The lines as the commands take them (negative for money that comes back), or undefined while a line is unfinished or the sum is not what is open. */
export function categoryBooking(derived: CommandOutput<'receipt.derive_amounts'> | undefined, lines: readonly LineForm[], wanted: number, back = false): { accountId: string; taxCodeKey: string; net: number; tax: number }[] | undefined {
  if (derived === undefined || derived.sums === null || derived.sums.gross !== wanted) return undefined;
  const result: { accountId: string; taxCodeKey: string; net: number; tax: number }[] = [];
  for (const [index, line] of lines.entries()) {
    const calculated = derived.lines[index];
    if (calculated === undefined || calculated.blank) continue;
    if (!calculated.complete || calculated.net === null || calculated.tax === null || line.accountId === null || line.taxCodeKey === null) return undefined;
    result.push({ accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: back ? -calculated.net : calculated.net, tax: back && calculated.tax !== 0 ? -calculated.tax : calculated.tax });
  }
  return result.length === 0 ? undefined : result;
}

/**
 * "Ohne Beleg buchen": a movement with no document. A category with a tax code (bank fees are the main use), a private
 * withdrawal or deposit, or a transfer to another bank account or to the cash. The result is a draft that is shown for posting.
 */
export function BookWithoutDocument({
  transaction,
  bankAccounts,
  open,
  onOpenChange,
  kind,
  onKindChange,
  onBooked,
}: {
  transaction: Transaction;
  bankAccounts: readonly BankAccount[];
  /** Whether the form is open and which kind is chosen: the panel holds both, its quick buttons set them. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: Kind;
  onKindChange: (kind: Kind) => void;
  onBooked: (result: BookResult) => void;
}) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const [description, setDescription] = useState('');
  const wanted = Math.abs(transaction.openAmount);
  const [lines, setLines] = useState<readonly LineForm[]>(() => [emptyLine({ amount: i18n.amount(wanted, transaction.currency), mode: 'gross' })]);
  const [back, setBack] = useState(false);
  const chooseBack = (next: boolean): void => {
    setBack(next);
    // the categories and the tax codes are those of the other side now
    setLines((current) => current.map((line) => ({ ...line, accountId: null, taxCodeKey: null })));
  };
  const [target, setTarget] = useState<TransferTarget>('transaction');
  const [otherTransactionId, setOtherTransactionId] = useState<string | undefined>(undefined);
  const [otherAccountId, setOtherAccountId] = useState('');
  const [taxParts, setTaxParts] = useState<ReadonlyArray<{ part: TaxPart; amount: number }> | undefined>(undefined);

  const otherAccounts = bankAccounts.filter((account) => account.id !== transaction.bankAccountId && account.active);
  const candidates = useQuery({
    ...commandQuery('bank_transaction.list', { state: 'open', limit: 100, order: 'newest' }, 0),
    enabled: open && kind === 'transfer' && target === 'transaction' && otherAccounts.length > 0,
  });
  const matching = (candidates.data?.transactions ?? []).filter((other) => other.bankAccountId !== transaction.bankAccountId && other.amount === -transaction.amount && other.openAmount === other.amount);

  // The server's calculation of the lines (net, tax and gross of each), asked after a short pause in typing.
  const on = transaction.bookingDate;
  const deriveText = JSON.stringify(toDeriveInput({ header: undefined as never, lines, document: null, difference: null }, on, transaction.currency));
  const debounced = useDebounced(deriveText, 300);
  const derived = useQuery({
    queryKey: ['command', 'receipt.derive_amounts', debounced],
    queryFn: ({ signal }) => callCommand('receipt.derive_amounts', JSON.parse(debounced) as Parameters<typeof callCommand<'receipt.derive_amounts'>>[1], { signal }),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    enabled: open && kind === 'category',
  });
  const calculating = debounced !== deriveText || derived.isFetching;
  const categoryLines = kind === 'category' && !calculating ? categoryBooking(derived.data, lines, wanted, back) : undefined;

  const transferTo = target === 'cash' ? ('cash' as const) : target === 'account' ? (otherAccountId === '' ? undefined : { bankAccountId: otherAccountId }) : otherTransactionId === undefined ? undefined : { transactionId: otherTransactionId };
  const ready = kind === 'private' || (kind === 'tax_office' && taxParts !== undefined) || (kind === 'category' && categoryLines !== undefined) || (kind === 'transfer' && transferTo !== undefined);

  const book = useMutation({
    mutationFn: () => {
      const text = description.trim();
      const extra = text === '' ? {} : { description: text };
      if (kind === 'private') return callCommand('bank_transaction.book', { id: transaction.id, booking: { kind: 'private', ...extra } });
      if (kind === 'tax_office' && taxParts !== undefined) return callCommand('bank_transaction.book', { id: transaction.id, booking: { kind: 'tax_office', parts: taxParts.map(({ part, amount }) => ({ part, amount })), ...extra } });
      if (kind === 'transfer' && transferTo !== undefined) return callCommand('bank_transaction.book', { id: transaction.id, booking: { kind: 'transfer', to: transferTo, ...extra } });
      return callCommand('bank_transaction.book', { id: transaction.id, booking: { kind: 'category', lines: categoryLines ?? [], ...extra } });
    },
    onSuccess: (result) => {
      onOpenChange(false);
      onBooked(result);
    },
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (ready) book.mutate();
  };

  return (
    <section className={`stack ${styles['bookWithout']}`} aria-labelledby="book-without-title">
      <div className="cluster-between">
        <h3 id="book-without-title" className="h3">
          {t('bankBook.title')}
        </h3>
        <button type="button" className="btn btn-sm" aria-expanded={open} aria-controls="book-without-form" onClick={() => onOpenChange(!open)} data-testid="book-without-toggle">
          {open ? t('bankBook.hide') : t('bankBook.show')}
        </button>
      </div>
      {!open && <p className="muted">{t('bankBook.lead')}</p>}
      {open && (
        <form id="book-without-form" className="stack" onSubmit={submit} noValidate data-testid="book-without-form">
          <fieldset>
            <legend>{t('bankBook.kind')}</legend>
            <div className="stack-sm">
              {(['category', 'private', 'transfer', 'tax_office'] as const).map((value) => (
                <label key={value} className="choice">
                  <input type="radio" name="bank-book-kind" value={value} checked={kind === value} onChange={() => onKindChange(value)} />
                  <span className="stack-sm">
                    <strong>{t(KIND_LABEL[value])}</strong>
                    <span className="hint">{t(KIND_HINT[value])}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {kind === 'category' && <CategoryLines transaction={transaction} back={back} onBack={chooseBack} lines={lines} onLines={setLines} derived={derived.data} pending={calculating} />}

          {kind === 'tax_office' && <TaxOfficeParts transaction={transaction} onParts={setTaxParts} />}

          {kind === 'transfer' && (
            <fieldset>
              <legend>{t('bankBook.transfer.to')}</legend>
              <div className="stack-sm">
                <label className="choice">
                  <input type="radio" name="bank-book-target" checked={target === 'transaction'} onChange={() => setTarget('transaction')} disabled={otherAccounts.length === 0} />
                  <span className="stack-sm">
                    <strong>{t('bankBook.transfer.transaction')}</strong>
                    <span className="hint">{otherAccounts.length === 0 ? t('bankBook.transfer.noOtherAccount') : t('bankBook.transfer.transaction.hint')}</span>
                  </span>
                </label>
                {target === 'transaction' && otherAccounts.length > 0 && (
                  <div className={styles['indent']}>
                    {candidates.isPending && (
                      <p role="status" className="muted">
                        {t('common.loading')}
                      </p>
                    )}
                    {candidates.isError && <ErrorNotice error={candidates.error} />}
                    {candidates.data !== undefined && matching.length === 0 && <p className="muted">{t('bankBook.transfer.noMatch')}</p>}
                    {matching.length > 0 && (
                      <ul className="stack-sm" aria-label={t('bankBook.transfer.candidates')}>
                        {matching.map((other) => (
                          <li key={other.id}>
                            <label className="choice">
                              <input type="radio" name="bank-book-other" checked={otherTransactionId === other.id} onChange={() => setOtherTransactionId(other.id)} />
                              <span className="stack-sm">
                                <strong>{bankAccounts.find((account) => account.id === other.bankAccountId)?.name ?? ''}</strong>
                                <span>
                                  {date(other.bookingDate)} · {counterpartyOf(other) ?? t('bankTx.noCounterparty')} · {i18n.money(other.amount, other.currency)}
                                </span>
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                <label className="choice">
                  <input type="radio" name="bank-book-target" checked={target === 'account'} onChange={() => setTarget('account')} disabled={otherAccounts.length === 0} />
                  <span className="stack-sm">
                    <strong>{t('bankBook.transfer.account')}</strong>
                    <span className="hint">{t('bankBook.transfer.account.hint')}</span>
                  </span>
                </label>
                {target === 'account' && otherAccounts.length > 0 && (
                  <div className={`field ${styles['indent']}`}>
                    <label htmlFor="bank-book-account">{t('bankBook.transfer.accountLabel')}</label>
                    <select id="bank-book-account" className="select" value={otherAccountId} onChange={(event) => setOtherAccountId(event.target.value)}>
                      <option value="">{t('bankBook.transfer.accountPlaceholder')}</option>
                      {otherAccounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <label className="choice">
                  <input type="radio" name="bank-book-target" checked={target === 'cash'} onChange={() => setTarget('cash')} />
                  <span className="stack-sm">
                    <strong>{t('bankBook.transfer.cash')}</strong>
                    <span className="hint">{t('bankBook.transfer.cash.hint')}</span>
                  </span>
                </label>
              </div>
            </fieldset>
          )}

          <div className="field">
            <label htmlFor="bank-book-description">{t('bankBook.description')}</label>
            <input id="bank-book-description" className="input" autoComplete="off" value={description} onChange={(event) => setDescription(event.target.value)} />
            <div className="hint">{t('bankBook.description.hint')}</div>
          </div>

          {book.error !== null && <ErrorNotice error={book.error} />}
          <p className="hint">{t('bankBook.draftNote')}</p>
          <div className="cluster">
            <button type="submit" className="btn btn-primary" disabled={!ready || book.isPending} data-testid="book-submit">
              {t('bankBook.submit')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/translator';
import type { BankAccount, Reason } from '../bank/bankModel';
import { BookMovementSearch } from './BookMovementSearch';
import { MovementOption } from './MovementOption';
import { accountHint, choiceOf, chargesFit, chargesToSend, effectiveChoice, movementTakes, type Movement, type Offer, type Selected, type SuggestAnswer } from './bookPaymentModel';
import { paidOf } from './paymentDifferenceModel';
import type { ReceiptDetail } from './receiptModel';
import styles from './Book.module.css';

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

export interface BookPaymentData {
  /** The person may match to a movement (bank:read, bank:write, receipts:write): movements are offered. */
  readonly movements: boolean;
  /** ... and settle several documents at once (also ledger:write). */
  readonly collective: boolean;
  /** ... and book the bank's charges beside the receipt (the same right: ledger:write). */
  readonly charges: boolean;
  readonly answer: SuggestAnswer | undefined;
  /** Every bank account, for the names; the active ones are the ones to choose. */
  readonly allAccounts: readonly BankAccount[];
  readonly accounts: readonly BankAccount[];
  /** The answers the form waits for are on their way. */
  readonly loading: boolean;
  /** One of them failed: the form works without. */
  readonly failed: boolean;
}

/** The queries behind the payment question: the real bank accounts and the movements that may have paid the receipt. Asked only while `active`. */
export function useBookPaymentData(receipt: ReceiptDetail, active: boolean): BookPaymentData {
  const read = useCan('bank:read');
  const write = useCan('bank:write');
  const receipts = useCan('receipts:write');
  const ledger = useCan('ledger:write');
  const movements = read && write && receipts;
  const accountsQuery = useQuery({ ...commandQuery('bank_account.list', {}, 10_000), enabled: read && active });
  const suggestQuery = useQuery({
    ...commandQuery('bank_transaction.suggest_for_receipt', { receiptId: receipt.id, limit: 8 }, 0),
    refetchOnMount: 'always',
    enabled: movements && active,
  });
  // An answer fetched before the question became active again is old: a draft made or discarded meanwhile changes which movements are open.
  // It is not shown and nothing is chosen from it: the default would move under the person's hands once the new answer arrives.
  const activeSince = useRef(0);
  const wasActive = useRef(false);
  if (active && !wasActive.current) activeSince.current = Date.now();
  wasActive.current = active;
  const outdated = movements && active && suggestQuery.data !== undefined && suggestQuery.dataUpdatedAt < activeSince.current && !suggestQuery.isError && suggestQuery.fetchStatus !== 'paused';
  const allAccounts = accountsQuery.data?.bankAccounts ?? [];
  const answer = movements && !outdated ? suggestQuery.data : undefined;
  return {
    movements,
    collective: movements && ledger,
    charges: movements && ledger,
    answer: answer === undefined ? undefined : { ...answer, collective: movements && ledger ? answer.collective : [] },
    allAccounts,
    accounts: allAccounts.filter((account) => account.active),
    loading: active && ((read && accountsQuery.isPending) || (movements && suggestQuery.isPending) || outdated),
    failed: accountsQuery.isError || (movements && suggestQuery.isError),
  };
}

export interface PaymentChoice {
  readonly value: string;
  readonly selected: Selected;
  /** The search is open: its field and results show, also while one of its results is chosen (that result's radio is the checked one of the group). */
  readonly searching: boolean;
  readonly picked: Movement | undefined;
  /** The person has chosen (or searched) themself: the choice is not the default of the rules. */
  readonly byPerson: boolean;
  /** The checkbox "Spesen der Bank mitbuchen" as the person set it for the chosen movement; undefined: the default. */
  readonly withCharges: boolean | undefined;
  readonly setWithCharges: (checked: boolean) => void;
  readonly choose: (value: string, picked?: Movement) => void;
  readonly reset: () => void;
}

/** The choice of the person, or the default while there is none; it never overrides what the person chose. */
export function usePaymentChoice(data: BookPaymentData, tillReceipt: boolean): PaymentChoice {
  const [userChoice, setUserChoice] = useState<string | undefined>(undefined);
  const [picked, setPicked] = useState<Movement | undefined>(undefined);
  const [withCharges, setWithCharges] = useState<boolean | undefined>(undefined);
  const offer: Offer = { answer: data.answer, accounts: data.accounts, picked };
  const { value, selected } = effectiveChoice(userChoice, offer, tillReceipt);
  return {
    value,
    selected,
    searching: selected.kind === 'search' || (picked !== undefined && selected.kind === 'movement' && selected.movement.id === picked.id),
    picked,
    byPerson: userChoice !== undefined,
    withCharges,
    setWithCharges,
    choose: (next, pick) => {
      setWithCharges(undefined);
      setUserChoice(next);
      setPicked(pick);
    },
    reset: () => {
      setWithCharges(undefined);
      setUserChoice(undefined);
      setPicked(undefined);
    },
  };
}

/** A rest up to this many minor units is small enough to be offered as a payment difference (the step 6 of the suggestions). */
const SMALL_REST = 10;

const reasonsOf = (reasons: readonly unknown[]): readonly Reason[] => reasons as readonly Reason[];

/**
 * How was the receipt paid? One radio group with two labelled parts: the bank movements that fit (a very likely one first and chosen),
 * with a search for another one; and the ways without a movement (every real bank account, the till, private). Nothing is booked by
 * choosing; the dialog makes a draft.
 */
export function BookPayment({
  receipt,
  income,
  foreign,
  data,
  choice,
  paymentIso,
  w,
  onTakeDifference,
  focusSearch = false,
}: {
  /** The search field takes the focus when it appears (the person came back through "Kontobewegung suchen"). */
  focusSearch?: boolean;
  /** "Differenz übernehmen": what is open of a movement as what was paid. Absent: the receipt takes no difference. */
  onTakeDifference?: ((paid: number) => void) | undefined;
  receipt: ReceiptDetail;
  income: boolean;
  foreign: boolean;
  data: BookPaymentData;
  choice: PaymentChoice;
  paymentIso: string | undefined;
  w: Translate;
}) {
  const { t, money, date } = useI18n();
  const movementsId = useId();
  const noneId = useId();
  const names = new Map(data.allAccounts.map((account) => [account.id, account.name]));
  const answer = data.answer;
  const credit = income || receipt.kind === 'credit_note';
  const offered = (answer?.suggestions.length ?? 0) + (answer?.collective.length ?? 0) > 0;
  const hasMovements = data.movements;
  const selected = choice.selected;
  const covered = selected.kind === 'account' && selected.bankAccountId !== undefined ? answer?.accounts.find((entry) => entry.bankAccountId === selected.bankAccountId) : undefined;
  const hint = covered === undefined ? undefined : accountHint(covered.lastBookingDate, paymentIso);
  const maybe = offered && selected.kind === 'account';
  // What a chosen movement keeps open after the receipt is booked on it (a receipt in the base currency is booked with what it says was paid).
  const paid = paidOf(receipt);
  const charged = selected.kind === 'movement' && data.charges ? (selected.movement.charges ?? null) : null;
  const charges = selected.kind === 'movement' ? chargesToSend(selected.movement, receipt, foreign, data.charges, choice.withCharges) : undefined;
  // What the movement is left with for the receipt, the bank's charges taken off.
  const forReceipt = selected.kind === 'movement' ? Math.abs(selected.movement.openAmount) - (charges ?? 0) : 0;
  const rest = !foreign && !credit && paid !== null && selected.kind === 'movement' ? forReceipt - paid : 0;
  const nearSelected = selected.kind === 'movement' && answer?.suggestions.some((entry) => entry.step === 6 && entry.transaction.id === selected.movement.id) === true;
  // The dialog opens before the movements are known and puts the keyboard on the first option there is ("search another movement").
  // When the choice then moves to an option that arrived later, the keyboard follows it: the focus ring and the chosen option are
  // one place, and Tab goes on from there. A click or an arrow key leaves the focus on the chosen option, so nothing moves then.
  const group = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement) || active.type !== 'radio' || active.checked || group.current?.contains(active) !== true) return;
    group.current.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus();
  }, [choice.value]);
  const radios = (value: string, label: string, hintText: string) => (
    <label key={value} className="choice">
      <input type="radio" name="paymentAccount" value={value} checked={choice.value === value} onChange={() => choice.choose(value)} />
      <span className="stack-sm">
        <strong>{label}</strong>
        <span className="hint">{hintText}</span>
      </span>
    </label>
  );
  return (
    <fieldset ref={group} data-testid="book-payment">
      <legend>{w('book.account')}</legend>
      <div className="stack-sm">
        {data.loading && (
          <p role="status" className="muted" data-testid="book-payment-loading">
            {t('bookPay.loading')}
          </p>
        )}
        {data.failed && !data.loading && (
          <p role="status" className="hint" data-testid="book-payment-failed">
            {t('bookPay.failed')}
          </p>
        )}
        {hasMovements && (
          <div role="group" aria-labelledby={movementsId} className={styles['part']}>
            <h3 id={movementsId} className={styles['partTitle']}>
              {t(offered ? 'bookPay.movements.title' : 'bookPay.movements.title.none')}
            </h3>
            {answer !== undefined && !offered && (
              <p className="hint" data-testid="book-no-movement">
                {t('bookPay.movements.empty')}
              </p>
            )}
            {answer?.collective.map((entry) => (
              <MovementOption
                key={`col-${entry.transaction.id}`}
                movement={entry.transaction}
                accountName={names.get(entry.transaction.bankAccountId)}
                checked={choice.value === choiceOf.collective(entry.transaction.id)}
                value={choiceOf.collective(entry.transaction.id)}
                onChoose={() => choice.choose(choiceOf.collective(entry.transaction.id))}
                strong={entry.strong}
                reasons={reasonsOf(entry.reasons)}
                title={t('bookPay.collective')}
              >
                <span className="stack-sm">
                  <span className="hint">{t('bookPay.collective.lead', { count: entry.documents.length })}</span>
                  <ul className={styles['list']} aria-label={t('bookPay.collective.list')}>
                    {entry.documents.map((document) => (
                      <li key={`${document.kind}-${document.id}`}>
                        {t(`bankSuggest.kind.${document.kind}`)} {document.number ?? t('settle.prop.noNumber')}
                        {document.name !== null && ` · ${document.name}`} · {money(document.openAmount, entry.transaction.currency)}
                      </li>
                    ))}
                  </ul>
                  {entry.ambiguous && <span className="hint">{t('bookPay.collective.ambiguous')}</span>}
                </span>
              </MovementOption>
            ))}
            {answer?.suggestions.map((suggestion) => (
              <MovementOption
                key={`mov-${suggestion.transaction.id}`}
                movement={suggestion.transaction}
                accountName={names.get(suggestion.transaction.bankAccountId)}
                checked={choice.value === choiceOf.movement(suggestion.transaction.id) && choice.picked === undefined}
                value={choiceOf.movement(suggestion.transaction.id)}
                onChoose={() => choice.choose(choiceOf.movement(suggestion.transaction.id))}
                strong={suggestion.strong}
                reasons={reasonsOf(suggestion.reasons)}
                tooSmallFor={movementTakes(suggestion.transaction, receipt, foreign, data.charges) ? undefined : paidOf(receipt)}
              />
            )).flatMap((option, index) => {
              const suggestion = answer.suggestions[index];
              if (suggestion?.step !== 6 || onTakeDifference === undefined) return [option];
              return [
                option,
                <div key={`diff-${suggestion.transaction.id}`}>
                  <button type="button" className="btn btn-sm" onClick={() => onTakeDifference(Math.abs(suggestion.transaction.openAmount))} data-testid="book-take-difference">
                    {t('payDiff.take')}
                  </button>
                </div>,
              ];
            })}
            <label className="choice">
              <input type="radio" name="paymentAccount" value={choiceOf.search} checked={selected.kind === 'search'} onChange={() => choice.choose(choiceOf.search)} />
              <span className="stack-sm">
                <strong>{t('bookPay.search')}</strong>
                <span className="hint">{w('bookPay.search.option.hint')}</span>
              </span>
            </label>
            {choice.searching && (
              <div className={styles['search']}>
                <BookMovementSearch
                  credit={credit}
                  receipt={receipt}
                  foreign={foreign}
                  mayCharge={data.charges}
                  focusField={focusSearch}
                  accounts={data.accounts}
                  chosenId={choice.picked?.id}
                  onPick={(movement) => choice.choose(choiceOf.movement(movement.id), movement)}
                  w={w}
                />
              </div>
            )}
          </div>
        )}
        {selected.kind === 'movement' && charged !== null && (
          <div className="stack-sm" data-testid="book-charges">
            <label className="choice">
              <input type="checkbox" checked={charges !== undefined} disabled={!chargesFit(selected.movement, receipt, foreign)} onChange={(event) => choice.setWithCharges(event.target.checked)} />
              <span className="stack-sm">
                <strong>{t('bookPay.charges', { amount: money(charged, selected.movement.currency) })}</strong>
                <span className="hint">{t(chargesFit(selected.movement, receipt, foreign) ? 'bookPay.charges.hint' : 'bookPay.charges.tooHigh')}</span>
              </span>
            </label>
          </div>
        )}
        {rest > 0 && selected.kind === 'movement' && (
          <div className="stack-sm" data-testid="book-rest">
            <p className="hint">{t('bookPay.rest', { amount: money(rest, selected.movement.currency) })}</p>
            {rest <= SMALL_REST && onTakeDifference !== undefined && !nearSelected && (
              <div>
                <button type="button" className="btn btn-sm" onClick={() => onTakeDifference(forReceipt)} data-testid="book-take-difference">
                  {t('payDiff.take')}
                </button>
              </div>
            )}
          </div>
        )}
        <div role="group" aria-labelledby={hasMovements ? noneId : undefined} className={styles['part']}>
          {hasMovements && (
            <h3 id={noneId} className={styles['partTitle']}>
              {t('bookPay.none.title')}
            </h3>
          )}
          {data.accounts.length === 0
            ? radios('bank', w('book.account.bank'), w('book.account.bank.hint'))
            : data.accounts.map((account) => radios(choiceOf.account(account.id), account.name, account.iban ?? w('book.account.bank.hint')))}
          {radios('cash', w('book.account.cash'), w('book.account.cash.hint'))}
          {radios('private', w('book.account.private'), w('book.account.private.hint'))}
        </div>
        {maybe && (
          <p className="hint" data-testid="book-maybe-movement">
            {w('bookPay.maybe')}
          </p>
        )}
        {hint === 'imported_through' && covered?.lastBookingDate != null && (
          <p className="hint" data-testid="book-account-hint">
            {t('bookPay.hint.through', { date: date(covered.lastBookingDate) })}
          </p>
        )}
        {hint === 'not_imported' && (
          <p className="hint" data-testid="book-account-hint">
            {t('bookPay.hint.notYet')}
          </p>
        )}
        {answer?.cut === true && <p className="hint">{t('bookPay.cut')}</p>}
        {foreign && !data.movements && selected.kind === 'account' && selected.account === 'bank' && (
          <p className="hint" data-testid="book-fx-bank-hint">
            {w('book.fx.bankHint')} <Link to="/bank">{t('book.fx.bankLink')}</Link>
          </p>
        )}
      </div>
    </fieldset>
  );
}

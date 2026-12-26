import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/translator';
import { parseMoneyText } from '../../lib/moneyInput';
import { isoToInput, parseDateText, type DateParse } from '../../lib/dateInput';
import { todayIso } from '../../i18n/format';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { EntryLines, sourceKeyOf } from '../journal/EntryLines';
import { EntryPayment, leavesRest } from '../journal/EntryPayment';
import { useEntryDocuments } from '../journal/SettlementParts';
import { OpenInquiryHint } from '../inquiries/OpenInquiryHint';
import { useRefreshBank } from '../bank/bankQueries';
import { settleRequestParts } from '../bank/settleModel';
import { VatRateLine, PaidSuggestion } from './BookFxRates';
import { BookPayment, useBookPaymentData, usePaymentChoice } from './BookPayment';
import { choiceOf, chargesToSend, preselectedMovement } from './bookPaymentModel';
import { FxBlock } from './FxBlock';
import { parseRateText } from './fxModel';
import { BOOKING_TEXT_MAX, bookingTextToSend, defaultBookingText } from './bookTextModel';
import { differenceAllowed } from './paymentDifferenceModel';
import { privateShareFieldOf } from './reviewForm';
import type { ReceiptDetail } from './receiptModel';
import { keepNote } from '../notes/noteCache';

type Entry = CommandOutput<'journal.get'>;
type EntryFacts = Omit<Entry, 'note' | 'noteVersion'>;
type Warning = CommandOutput<'receipt.book'>['warnings'][number];

/**
 * The booking of a receipt, in three steps that never hide what they do:
 *  1. when and from where it was paid (and the supply date, which picks the tax rate);
 *  2. the DRAFT the server made, with its lines and its warnings, shown BEFORE anything is posted: post it, or discard it;
 *  3. the posted entry, with its number, and the way on to the next receipt.
 * A draft is not a booking: until it is posted the receipt only has a draft, which can be discarded. If posting fails the
 * draft stays and the dialog says exactly that.
 *
 * Fewer clicks (ADR-0020 "As built (2026-12-20, fewer clicks)"): when the payment is clear as the dialog opens (one movement chosen
 * beforehand by the rules, the form valid without input) the dialog makes the draft by itself and opens at the preview, with the
 * payment named and a button "Zahlung ändern". A draft made that way is discarded when the dialog closes without posting; a draft
 * from before, or one the person made with "Vorschau", is kept as always. "Buchen und weiter" posts and goes on to the next receipt.
 */
export function BookDialog({
  open,
  onClose,
  receipt,
  existingDraft,
  onNext,
  nextAvailable,
  onRefused,
  autoDraft = true,
  onTakeDifference,
}: {
  /** "Differenz übernehmen": the dialog closes and the review opens the payment difference with this amount as what was paid. */
  onTakeDifference?: (paid: number) => void;
  /** The booking refused a field of the receipt (the private share of a line, by the code of the refusal): the review shows the sentence at the field. */
  onRefused?: (field: string, code: string) => void;
  /** The draft is made by itself when the rules choose one movement beforehand (default). False: the dialog opens at the form ("Andere Zahlung"). */
  autoDraft?: boolean;
  open: boolean;
  onClose: () => void;
  receipt: ReceiptDetail;
  /** The receipt has a draft entry from an earlier attempt: start at the preview. */
  existingDraft: string | undefined;
  /** On to the next receipt, or to the list when there is none; `booked` is the entry "Buchen und weiter" just posted (the next page names it). */
  onNext: (booked?: { id: string; sequenceNo: number | null }) => void;
  nextAvailable: boolean;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const client = useQueryClient();
  const titleId = useId();
  const [step, setStep] = useState<'form' | 'preview' | 'done'>('form');
  const [entry, setEntry] = useState<Entry | undefined>(undefined);
  const [loadError, setLoadError] = useState<unknown>(undefined);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [warnings, setWarnings] = useState<readonly Warning[]>([]);
  // The draft on show was made by the dialog itself (the payment was clear), not by the person's click on "Vorschau".
  const [selfMade, setSelfMade] = useState(false);
  const selfMadeId = useRef<string | undefined>(undefined);
  const autoTried = useRef(false);
  const autoRunning = useRef(false);
  const autoCancelled = useRef(false);
  const today = todayIso();
  const baseCurrency = useSession().organization.baseCurrency;
  // An income receipt is money received (ADR-0045): the words of the form and of the steps speak of receiving, not of paying.
  const income = receipt.direction === 'income';
  const w = (key: MessageKey, values?: Record<string, string | number>): string => {
    const own = `${key}.income`;
    return income && i18n.has(own) ? t(own, values) : t(key, values);
  };
  // A receipt in another currency than the books: the person says what was paid in the base currency; the server converts the VAT base.
  const foreign = receipt.currency !== null && receipt.currency !== baseCurrency;
  const [paidText, setPaidText] = useState('');
  const [rateText, setRateText] = useState('');
  const [rateOpen, setRateOpen] = useState(false);
  const [triedForm, setTriedForm] = useState(false);
  // The booking text: what the person typed, or nothing while the field shows the default (it follows the receipt).
  const [bookText, setBookText] = useState<string | undefined>(undefined);
  const defaultText = defaultBookingText(receipt);
  const bookTextId = useId();

  // Payment date. Decision: the day printed on a till receipt (it was paid at the till, on that day) and on a document marked as
  // already paid; otherwise today (the person books it when he pays or has paid it, and corrects the day if it was another).
  const paidOnDocument = receipt.kind === 'till_receipt' || receipt.paymentHints.alreadyPaid === true;
  const [paymentText, setPaymentText] = useState(isoToInput(paidOnDocument && receipt.issueDate !== null ? receipt.issueDate : today));
  // Back from the preview through "Kontobewegung suchen": the search field takes the focus.
  const [focusSearch, setFocusSearch] = useState(false);
  const [supplyText, setSupplyText] = useState(isoToInput(receipt.serviceDateTo ?? receipt.issueDate ?? today));
  // How it was paid (ADR-0020 "booking from the receipt"): the real bank accounts, the movements that fit, the search for another.
  const paymentData = useBookPaymentData(receipt, open && step === 'form');
  const choice = usePaymentChoice(paymentData, receipt.kind === 'till_receipt');
  const selected = choice.selected;
  const viaMovement = selected.kind === 'movement' || selected.kind === 'collective';
  const movementDate = selected.kind === 'movement' ? selected.movement.bookingDate : selected.kind === 'collective' ? selected.entry.transaction.bookingDate : undefined;
  const typedPayment = parseDateText(paymentText);
  const payment: DateParse = movementDate !== undefined ? { ok: true, iso: movementDate } : typedPayment;
  const supply = parseDateText(supplyText);
  const paid = parseMoneyText(paidText);
  const paidProblem = !foreign || viaMovement ? undefined : paid.ok ? (paid.minor <= 0 ? 'positive' : undefined) : paid.code === 'empty' ? 'required' : paid.code === 'ambiguous' ? 'ambiguous' : 'invalid';
  const rate = parseRateText(rateText);
  const rateProblem = rateText.trim() === '' || rate.ok ? undefined : rate.code === 'zero' ? 'zero' : 'invalid';
  // The day the server takes the rate of (the same rule as `receipt.book`): the supply date, the payment date when the supply lies after it.
  // Income under cash-basis VAT (the tax profile of the payment day): the day the money was received (ADR-0045 section 6).
  const profiles = useCommandQuery('tax_profile.list', {}, { staleTime: 5 * 60_000, enabled: income && foreign });
  const profileOnPayment = !payment.ok ? undefined : profiles.data?.periods.find((period) => period.validFrom <= payment.iso && (period.validTo === null || payment.iso < period.validTo));
  const rateOnReceipt = income && profileOnPayment?.vatBasis === 'cash';
  const supplyDay = supply.ok ? supply.iso : (receipt.serviceDateTo ?? receipt.issueDate ?? undefined);
  const vatRateDay = !payment.ok ? undefined : !rateOnReceipt && supplyDay !== undefined && supplyDay <= payment.iso ? supplyDay : payment.iso;
  const openRateField = useCallback(() => setRateOpen(true), []);
  // A receipt dated before what the country module knows is booked with the rate of the payment day (rateByPaymentDate): no supply date then.
  const knowledge = useCommandQuery('tax_code.list', { on: today }, { staleTime: 10 * 60_000 });
  const knownFrom = knowledge.data?.knownFrom;
  const ownDate = receipt.serviceDateTo ?? receipt.issueDate;
  const byPaymentDate = knownFrom !== undefined && ownDate !== null && ownDate < knownFrom;
  const paymentUnknown = byPaymentDate && payment.ok && payment.iso < knownFrom;
  const formValid = payment.ok && !paymentUnknown && selected.kind !== 'search' && (!foreign || (paidProblem === undefined && rateProblem === undefined));
  const resetChoice = useRef(choice.reset);
  resetChoice.current = choice.reset;

  // Where the dialog starts is decided when it opens, not when the receipt changes under it (booking and posting change it).
  const draftAtOpen = useRef(existingDraft);
  draftAtOpen.current = existingDraft;
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const draft = draftAtOpen.current;
    setStep(draft === undefined ? 'form' : 'preview');
    setWarnings([]);
    setTriedForm(false);
    setBookText(undefined);
    setLoadError(undefined);
    setFocusSearch(false);
    setSelfMade(false);
    selfMadeId.current = undefined;
    autoTried.current = false;
    autoRunning.current = false;
    autoCancelled.current = false;
    resetChoice.current();
    if (draft !== undefined) {
      setEntry(undefined);
      callCommand('journal.get', { id: draft }).then(
        (loaded) => {
          if (!cancelled) setEntry(loaded);
        },
        (error: unknown) => {
          if (!cancelled) setLoadError(error);
        },
      );
    } else {
      setEntry(undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [open, loadAttempt]);

  const previousReceiptId = useRef(receipt.id);
  useEffect(() => {
    if (previousReceiptId.current === receipt.id) return;
    previousReceiptId.current = receipt.id;
    const draft = draftAtOpen.current;
    setStep(draft === undefined ? 'form' : 'preview');
    setEntry(undefined);
    setLoadError(undefined);
    setWarnings([]);
    setPaidText('');
    setRateText('');
    setRateOpen(false);
    setTriedForm(false);
    setBookText(undefined);
    setFocusSearch(false);
    setSelfMade(false);
    selfMadeId.current = undefined;
    autoTried.current = false;
    autoRunning.current = false;
    autoCancelled.current = false;
    resetChoice.current();
    setPaymentText(isoToInput(paidOnDocument && receipt.issueDate !== null ? receipt.issueDate : today));
    setSupplyText(isoToInput(receipt.serviceDateTo ?? receipt.issueDate ?? today));
  }, [receipt.id, paidOnDocument, receipt.issueDate, receipt.serviceDateTo, today]);

  const refreshBank = useRefreshBank();
  const refresh = async (): Promise<void> => {
    await refreshBank();
    await client.invalidateQueries({ queryKey: ['command', 'receipt.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
    await client.invalidateQueries({ queryKey: ['command', 'journal.list'] });
    await client.invalidateQueries({ queryKey: ['command', 'journal.get'] });
  };

  const textToSend = bookingTextToSend(bookText, defaultText);
  // The bank's charges of the chosen movement, when the person books them with the receipt.
  const charges = selected.kind === 'movement' ? chargesToSend(selected.movement, receipt, foreign, paymentData.charges, choice.withCharges) : undefined;
  const book = useMutation({
    mutationFn: async (): Promise<{ entry: EntryFacts; warnings: readonly Warning[] }> => {
      if (selected.kind === 'movement') {
        const result = await callCommand('bank_transaction.match', {
          id: selected.movement.id,
          target: { receiptId: receipt.id, ...(byPaymentDate ? { rateByPaymentDate: true as const } : supply.ok && { supplyDate: supply.iso }), ...(foreign && rate.ok && { vatRate: rate.rate }), ...(textToSend !== undefined && { description: textToSend }), ...(charges !== undefined && { charges: { amount: charges } }) },
        });
        return { entry: result.entry, warnings: result.warnings };
      }
      if (selected.kind === 'collective') {
        const result = await callCommand('bank_transaction.settle', { id: selected.entry.transaction.id, parts: settleRequestParts(selected.entry).map((part) => (byPaymentDate && 'receiptId' in part && part.receiptId === receipt.id ? { ...part, rateByPaymentDate: true as const } : part)) });
        return { entry: result.entry, warnings: result.warnings };
      }
      const result = await callCommand('receipt.book', {
        id: receipt.id,
        paymentDate: payment.ok ? payment.iso : today,
        paymentAccount: selected.kind === 'account' ? selected.account : 'bank',
        ...(selected.kind === 'account' && selected.bankAccountId !== undefined && { bankAccountId: selected.bankAccountId }),
        ...(byPaymentDate ? { rateByPaymentDate: true as const } : supply.ok && { supplyDate: supply.iso }),
        ...(foreign && paid.ok && { baseAmount: paid.minor }),
        ...(foreign && rate.ok && { vatRate: rate.rate }),
        ...(textToSend !== undefined && { description: textToSend }),
      });
      return { entry: result.entry, warnings: result.warnings };
    },
    onError: (error) => {
      // A draft the dialog tried to make by itself failed: the form is the way on (it shows the refusal).
      if (autoRunning.current) {
        autoRunning.current = false;
        setStep('form');
      }
      // No stored or fetched rate for the supply day: the field for the rate is the way on.
      if (error instanceof ApiError && error.code === 'fx_rate_missing') setRateOpen(true);
      const shareField = error instanceof ApiError ? privateShareFieldOf(error) : undefined;
      if (shareField !== undefined && error instanceof ApiError) onRefused?.(shareField, error.code ?? '');
    },
    onSuccess: async (result) => {
      const own = autoRunning.current;
      autoRunning.current = false;
      if (own && autoCancelled.current) {
        // The dialog was closed while the draft was made: nobody has seen it, so it is not left behind.
        await callCommand('journal.draft.discard', { id: result.entry.id }).catch(() => undefined);
        await refresh();
        return;
      }
      if (own) selfMadeId.current = result.entry.id;
      setSelfMade(own);
      setEntry(keepNote(client, 'journal.get', result.entry.id, result.entry));
      setWarnings(result.warnings);
      setStep('preview');
      await refresh();
    },
  });

  const post = useMutation({
    mutationFn: ({ id }: { id: string; andNext: boolean }) => callCommand('journal.post', { id }),
    onSuccess: async (posted, { andNext }) => {
      selfMadeId.current = undefined;
      setSelfMade(false);
      setEntry(keepNote(client, 'journal.get', posted.id, posted));
      setStep('done');
      if (andNext) {
        onNext({ id: posted.id, sequenceNo: posted.sequenceNo ?? null });
      }
      await refresh();
    },
  });

  const discard = useMutation({
    mutationFn: ({ id }: { id: string; search: boolean }) => callCommand('journal.draft.discard', { id }),
    onSuccess: async (_, { search }) => {
      selfMadeId.current = undefined;
      setSelfMade(false);
      setEntry(undefined);
      if (search) {
        choice.choose(choiceOf.search);
        setFocusSearch(true);
      }
      setStep('form');
      await refresh();
    },
  });

  // The payment is clear when the dialog opens: one movement chosen beforehand by the rules (not by the person), the receipt fits it and the
  // form needs no input. The draft is made at once and the dialog opens at the preview. Once per opening: after "Zahlung ändern" it stays a form.
  const knowledgeLoading = knowledge.isLoading || profiles.isLoading;
  const autoReady = open && step === 'form' && existingDraft === undefined && !paymentData.loading && !knowledgeLoading && !choice.byPerson && autoDraft && preselectedMovement(paymentData, receipt, foreign, receipt.kind === 'till_receipt', paymentData.charges) !== undefined && formValid;
  useEffect(() => {
    if (!autoReady || autoTried.current || book.isPending) return;
    autoTried.current = true;
    autoRunning.current = true;
    autoCancelled.current = false;
    setStep('preview');
    book.mutate();
  }, [autoReady, book]);

  // Closing: a draft the dialog made by itself is discarded (the person has not decided anything); every other draft stays.
  const close = (): void => {
    if (autoRunning.current) autoCancelled.current = true;
    const own = selfMadeId.current;
    if (own !== undefined && step === 'preview' && !post.isPending) {
      selfMadeId.current = undefined;
      setSelfMade(false);
      void callCommand('journal.draft.discard', { id: own }).then(refresh, () => undefined);
    }
    onClose();
  };

  const takeDifference =
    onTakeDifference !== undefined && differenceAllowed(receipt, baseCurrency)
      ? (paid: number): void => {
          close();
          onTakeDifference(paid);
        }
      : undefined;

  // Leaving for the draft in the journal keeps it, whoever made it.
  const keepAndClose = (): void => {
    selfMadeId.current = undefined;
    setSelfMade(false);
    onClose();
  };

  // Ctrl/Cmd+Enter does the main thing of the step: make the draft, post it, go on to the next receipt.
  const postEntry = (entryId: string, andNext: boolean): void => post.mutate({ id: entryId, andNext });
  const primaryKey = useRef<() => void>(() => undefined);
  primaryKey.current = () => {
    if (step === 'form') {
      (document.getElementById('book-form') as HTMLFormElement | null)?.requestSubmit();
    } else if (step === 'preview' && entry !== undefined && !post.isPending && !discard.isPending) postEntry(entry.id, nextAvailable);
    else if (step === 'done' && nextAvailable) onNext();
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
        event.preventDefault();
        primaryKey.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // `n`: on to the next receipt, once this one is booked.
  useEffect(() => {
    if (!open || step !== 'done' || !nextAvailable) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'n' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        onNext();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, step, nextAvailable, onNext]);

  const submitForm = (event: React.FormEvent): void => {
    event.preventDefault();
    setTriedForm(true);
    if (formValid) book.mutate();
  };

  const warningText = (warning: Warning): string => {
    const key = `book.warning.${warning.code}`;
    if (!i18n.has(key)) return warning.message;
    // The tax of the document in the base currency against the tax of the conversion (the lines of the entry carry what was booked).
    const booked = (entry?.lines ?? []).reduce((total, line) => total + Math.abs(line.tax?.amount ?? 0), 0);
    return t(key, { line: warning.lineIndex + 1, stated: i18n.money(receipt.statedTaxBase ?? 0, baseCurrency), booked: i18n.money(booked, baseCurrency) });
  };

  const draftId = entry?.id;
  // What the entry does with the bank account, for the preview and the last step (`EntryPayment` asks the same query).
  const entryDocuments = useEntryDocuments(open ? entry?.id : undefined);
  const linkedToBank = (entryDocuments.data?.bankTransactions?.length ?? 0) > 0;
  // "The payment is clear" only once it is known that nothing of the movement stays open.
  const clearPayment = selfMade && !entryDocuments.isPending && !leavesRest(entryDocuments.data);
  const busy = post.isPending || discard.isPending;
  const footer =
    step === 'form' ? (
      <div className="cluster">
        <button type="submit" form="book-form" className="btn btn-primary" disabled={book.isPending || !payment.ok || paymentData.loading || selected.kind === 'search' || paymentUnknown}>
          {t('book.toPreview')}
        </button>
        <button type="button" className="btn" onClick={close}>
          {t('common.cancel')}
        </button>
      </div>
    ) : step === 'preview' && entry !== undefined ? (
      <div className="cluster">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => postEntry(entry.id, nextAvailable)} data-testid="post-entry">
          {nextAvailable ? t('book.postAndNext') : t('book.post')}
        </button>
        {nextAvailable && (
          <button type="button" className="btn" disabled={busy} onClick={() => postEntry(entry.id, false)} data-testid="post-only">
            {t('book.postOnly')}
          </button>
        )}
        {!selfMade && (
          <button type="button" className="btn" disabled={busy} onClick={() => discard.mutate({ id: entry.id, search: false })}>
            {t('book.discard')}
          </button>
        )}
        <button type="button" className="btn btn-quiet" onClick={close}>
          {selfMade ? t('common.cancel') : t('book.later')}
        </button>
      </div>
    ) : step === 'preview' && entry === undefined && loadError !== undefined ? (
      <div className="cluster">
        <button type="button" className="btn btn-primary" onClick={() => setLoadAttempt((value) => value + 1)}>
          {t('book.draftLoadFailed.retry')}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    ) : step === 'done' && draftId !== undefined ? (
      <div className="cluster">
        {nextAvailable ? (
          <button type="button" className="btn btn-primary" onClick={() => onNext()} data-testid="next-receipt">
            {t('book.next')} <kbd>n</kbd>
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => onNext()} data-testid="to-receipts">
            {t('book.toReceipts')}
          </button>
        )}
        <Link to="/journal/$entryId" params={{ entryId: draftId }} className="btn" onClick={onClose}>
          {t('book.toEntry')}
        </Link>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    ) : undefined;

  return (
    <Dialog open={open} onClose={close} labelledBy={titleId} wide={step === 'form' ? true : 'entry'} footer={footer}>
      <div className="stack">
        <h2 id={titleId}>{step === 'form' ? w('book.title') : step === 'preview' ? t('book.preview.title') : w('book.done.title')}</h2>

        {step === 'form' && (
          <form id="book-form" className="stack" onSubmit={submitForm} noValidate>
            {book.error !== null && <ErrorNotice error={book.error} />}
            <OpenInquiryHint subject={{ kind: 'receipt', id: receipt.id }} />
            <BookPayment focusSearch={focusSearch} onTakeDifference={takeDifference} receipt={receipt} income={income} foreign={foreign} data={paymentData} choice={choice} paymentIso={payment.ok ? payment.iso : undefined} w={w} />
            {movementDate !== undefined ? (
              <div className="field" data-testid="book-movement-date">
                <p>
                  <strong>{w('book.paymentDate')}:</strong> {i18n.date(movementDate)}
                </p>
                <div className="hint">{w('bookPay.date.fixed')}</div>
              </div>
            ) : (
              <DateField label={w('book.paymentDate')} text={paymentText} onTextChange={setPaymentText} hint={w('book.paymentDate.hint')} required error={!payment.ok && payment.code === 'empty' ? t('form.required') : undefined} />
            )}
            {byPaymentDate && knownFrom !== undefined ? (
              <Alert kind="info" live={false}>
                <span data-testid="book-rate-by-payment">{t('book.rateByPayment', { date: i18n.date(knownFrom) })}</span>
              </Alert>
            ) : (
              selected.kind !== 'collective' && <DateField label={w('book.supplyDate')} text={supplyText} onTextChange={setSupplyText} hint={w('book.supplyDate.hint')} />
            )}
            {paymentUnknown && payment.ok && knownFrom !== undefined && (
              <Alert kind="warn">
                <span data-testid="book-payment-unknown">{t('book.paymentBeforeKnown', { date: i18n.date(payment.iso), from: i18n.date(knownFrom) })}</span>
              </Alert>
            )}
            {foreign && receipt.currency !== null && (
              <div className="stack" data-testid="book-foreign">
                <Alert kind="info" live={false} title={t('book.fx.title', { currency: receipt.currency })}>
                  <span>{w('book.fx.explain', { base: baseCurrency, currency: receipt.currency })}</span>
                </Alert>
                {income && (
                  <p className="hint" data-testid="book-fx-rate-day">
                    {t(rateOnReceipt ? 'book.fx.rateDay.received' : 'book.fx.rateDay.supply')}
                  </p>
                )}
                <VatRateLine receipt={receipt} baseCurrency={baseCurrency} day={vatRateDay} manualRate={rate.ok ? rate.rate : undefined} onMissing={openRateField} />
                {selected.kind === 'movement' ? (
                  <p data-testid="book-fx-from-movement">
                    {w(charges === undefined ? 'bookPay.fx.amount' : 'bookPay.fx.amount.charges', {
                      amount: i18n.money(Math.abs(selected.movement.openAmount) + (selected.movement.openAmount > 0 ? (charges ?? 0) : -(charges ?? 0)), selected.movement.currency),
                      charges: i18n.money(charges ?? 0, selected.movement.currency),
                    })}
                  </p>
                ) : (
                <div className="field">
                  <label htmlFor="book-paid-base">{w('book.fx.paid', { base: baseCurrency })}</label>
                  <input
                    id="book-paid-base"
                    className="input"
                    inputMode="decimal"
                    autoComplete="off"
                    value={paidText}
                    onChange={(event) => setPaidText(event.target.value)}
                    aria-required="true"
                    aria-invalid={triedForm && paidProblem !== undefined ? true : undefined}
                    aria-describedby="book-paid-base-hint"
                    style={{ maxWidth: '12rem' }}
                  />
                  <div id="book-paid-base-hint" className="hint">
                    {w('book.fx.paid.hint', { base: baseCurrency })}
                  </div>
                  <PaidSuggestion receipt={receipt} baseCurrency={baseCurrency} day={payment.ok ? payment.iso : undefined} onTake={setPaidText} />
                  {(triedForm || paidProblem === 'ambiguous' || paidProblem === 'invalid') && paidProblem !== undefined && <div className="field-error">{w(`book.fx.paid.error.${paidProblem}`)}</div>}
                </div>
                )}
                <details
                  open={rateOpen}
                  onToggle={(event) => setRateOpen(event.currentTarget.open)}
                >
                  <summary>{t('book.fx.rate.summary')}</summary>
                  <div className="field">
                    <label htmlFor="book-vat-rate">{t('book.fx.rate', { base: baseCurrency, currency: receipt.currency })}</label>
                    <input
                      id="book-vat-rate"
                      className="input"
                      inputMode="decimal"
                      autoComplete="off"
                      value={rateText}
                      onChange={(event) => setRateText(event.target.value)}
                      aria-invalid={rateProblem === undefined ? undefined : true}
                      aria-describedby="book-vat-rate-hint"
                      style={{ maxWidth: '12rem' }}
                    />
                    <div id="book-vat-rate-hint" className="hint">
                      {w('book.fx.rate.hint', { base: baseCurrency, currency: receipt.currency })}
                    </div>
                    {rateProblem !== undefined && <div className="field-error">{t(`book.fx.rate.error.${rateProblem}`)}</div>}
                  </div>
                </details>
              </div>
            )}
            {selected.kind === 'collective' ? (
              <p className="hint" data-testid="book-text-collective">
                {t('book.text.collective')}
              </p>
            ) : (
              <div className="field">
                <label htmlFor={bookTextId}>{t('book.text')}</label>
                <input id={bookTextId} className="input" value={bookText ?? defaultText} maxLength={BOOKING_TEXT_MAX} autoComplete="off" onChange={(event) => setBookText(event.target.value)} aria-describedby={`${bookTextId}-hint`} />
                <div id={`${bookTextId}-hint`} className="hint">
                  {t('book.text.hint')}
                </div>
              </div>
            )}
            <p className="hint">{w('book.draftNote')}</p>
          </form>
        )}

        {step === 'preview' && entry !== undefined && (
          <div className="stack">
            <Alert kind="info" live={false}>
              <span>{clearPayment ? w('book.autoLead') : w('book.preview.lead')}</span>
            </Alert>
            <p>
              <strong>{entry.description}</strong> · {i18n.date(entry.entryDate)} · {t(sourceKeyOf(entry.sourceType, linkedToBank))}
            </p>
            <EntryPayment
              entry={entry}
              onLeave={keepAndClose}
              busy={busy}
              onSearch={paymentData.movements ? () => discard.mutate({ id: entry.id, search: true }) : undefined}
            />
            {selfMade && (
              <div>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => discard.mutate({ id: entry.id, search: false })} data-testid="change-payment">
                  {t('book.changePayment')}
                </button>
              </div>
            )}
            {warnings.length > 0 && (
              <Alert kind="warn" title={t('book.warnings.title')}>
                <ul className="stack-sm" data-testid="book-warnings">
                  {warnings.map((warning, position) => (
                    <li key={`${warning.code}-${position}`}>{warningText(warning)}</li>
                  ))}
                </ul>
              </Alert>
            )}
            {foreign && <FxBlock receipt={receipt} baseCurrency={baseCurrency} />}
            <PrivateShareSummary entry={entry} />
            <EntryLines entry={entry} />
            {post.error !== null && (
              <div className="stack-sm">
                <Alert kind="error" title={t('book.postFailed.title')}>
                  <span>{t('book.postFailed.body')}</span>
                </Alert>
                <ErrorNotice error={post.error} />
                <p>
                  <Link to="/journal/$entryId" params={{ entryId: entry.id }} onClick={keepAndClose}>
                    {t('book.draftLink')}
                  </Link>
                </p>
              </div>
            )}
            {discard.error !== null && <ErrorNotice error={discard.error} />}
          </div>
        )}
        {step === 'preview' && entry === undefined && loadError !== undefined && (
          <div className="stack-sm">
            <Alert kind="error" title={t('book.draftLoadFailed.title')}>
              <span>{t('book.draftLoadFailed.body')}</span>
            </Alert>
            <ErrorNotice error={loadError} />
          </div>
        )}
        {step === 'preview' && entry === undefined && loadError === undefined && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}

        {step === 'done' && entry !== undefined && (
          <div className="stack">
            <Alert kind="ok" title={t('book.done.lead', { number: entry.sequenceNo ?? 0 })}>
              <span>{entry.description}</span>
            </Alert>
            <EntryPayment entry={entry} onLeave={onClose} />
            <PrivateShareSummary entry={entry} />
            <EntryLines entry={entry} />
            {!nextAvailable && <p className="muted">{t('book.noNext')}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** The private part of the receipt's lines, in one sentence above the table (ADR-0051): the rows with the purpose private_share. */
function PrivateShareSummary({ entry }: { entry: Entry }) {
  const { t, money } = useI18n();
  const parts = entry.lines.filter((line) => line.purpose === 'private_share');
  if (parts.length === 0) return null;
  const currency = parts[0]?.currency ?? '';
  const total = parts.reduce((sum, line) => sum + line.amount, 0);
  return (
    <Alert kind="info" live={false} title={t('book.privateShare.title', { amount: money(total, currency) })}>
      <span data-testid="book-private-share">{t('book.privateShare.body')}</span>
    </Alert>
  );
}

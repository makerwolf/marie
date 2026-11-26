import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { callCommand, type CommandOutput } from '../../api/client';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { todayIso } from '../../i18n/format';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { EntryLines } from '../journal/JournalDetail';
import type { ReceiptDetail } from './receiptModel';

type Entry = CommandOutput<'journal.get'>;
type PaymentAccount = 'bank' | 'cash' | 'private';
type Warning = CommandOutput<'receipt.book'>['warnings'][number];

/**
 * The booking of a receipt, in three steps that never hide what they do:
 *  1. when and from where it was paid (and the supply date, which picks the tax rate);
 *  2. the DRAFT the server made, with its lines and its warnings, shown BEFORE anything is posted: post it, or discard it;
 *  3. the posted entry, with its number, and the way on to the next receipt.
 * A draft is not a booking: until it is posted the receipt only has a draft, which can be discarded. If posting fails the
 * draft stays and the dialog says exactly that.
 */
export function BookDialog({
  open,
  onClose,
  receipt,
  existingDraft,
  onNext,
  nextAvailable,
}: {
  open: boolean;
  onClose: () => void;
  receipt: ReceiptDetail;
  /** The receipt has a draft entry from an earlier attempt: start at the preview. */
  existingDraft: string | undefined;
  onNext: () => void;
  nextAvailable: boolean;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const client = useQueryClient();
  const titleId = useId();
  const [step, setStep] = useState<'form' | 'preview' | 'done'>('form');
  const [entry, setEntry] = useState<Entry | undefined>(undefined);
  const [warnings, setWarnings] = useState<readonly Warning[]>([]);
  const today = todayIso();

  // Payment date. Decision: the day printed on a till receipt (it was paid at the till, on that day) and on a document marked as
  // already paid; otherwise today (the person books it when he pays or has paid it, and corrects the day if it was another).
  const paidOnDocument = receipt.kind === 'till_receipt' || receipt.paymentHints.alreadyPaid === true;
  const [paymentText, setPaymentText] = useState(isoToInput(paidOnDocument && receipt.issueDate !== null ? receipt.issueDate : today));
  const [account, setAccount] = useState<PaymentAccount>('bank');
  const [supplyText, setSupplyText] = useState(isoToInput(receipt.serviceDateTo ?? receipt.issueDate ?? today));
  const payment = parseDateText(paymentText);
  const supply = parseDateText(supplyText);

  // Where the dialog starts is decided when it opens, not when the receipt changes under it (booking and posting change it).
  const draftAtOpen = useRef(existingDraft);
  draftAtOpen.current = existingDraft;
  useEffect(() => {
    if (!open) return;
    const draft = draftAtOpen.current;
    setStep(draft === undefined ? 'form' : 'preview');
    setWarnings([]);
    if (draft !== undefined) void callCommand('journal.get', { id: draft }).then(setEntry);
    else setEntry(undefined);
  }, [open]);

  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'receipt.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
    await client.invalidateQueries({ queryKey: ['command', 'journal.list'] });
    await client.invalidateQueries({ queryKey: ['command', 'journal.get'] });
  };

  const book = useMutation({
    mutationFn: () =>
      callCommand('receipt.book', {
        id: receipt.id,
        paymentDate: payment.ok ? payment.iso : today,
        paymentAccount: account,
        ...(supply.ok && { supplyDate: supply.iso }),
      }),
    onSuccess: async (result) => {
      setEntry(result.entry);
      setWarnings(result.warnings);
      setStep('preview');
      await refresh();
    },
  });

  const post = useMutation({
    mutationFn: (entryId: string) => callCommand('journal.post', { id: entryId }),
    onSuccess: async (posted) => {
      setEntry(posted);
      setStep('done');
      await refresh();
    },
  });

  const discard = useMutation({
    mutationFn: (entryId: string) => callCommand('journal.draft.discard', { id: entryId }),
    onSuccess: async () => {
      setEntry(undefined);
      setStep('form');
      await refresh();
    },
  });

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
    if (payment.ok) book.mutate();
  };

  const warningText = (warning: Warning): string => {
    const key = `book.warning.${warning.code}`;
    return i18n.has(key) ? t(key, { line: warning.lineIndex + 1 }) : warning.message;
  };

  const draftId = entry?.id;
  const busy = post.isPending || discard.isPending;
  const footer =
    step === 'form' ? (
      <div className="cluster">
        <button type="submit" form="book-form" className="btn btn-primary" disabled={book.isPending || !payment.ok}>
          {t('book.toPreview')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    ) : step === 'preview' && entry !== undefined ? (
      <div className="cluster">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => post.mutate(entry.id)} data-testid="post-entry">
          {t('book.post')}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => discard.mutate(entry.id)}>
          {t('book.discard')}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          {t('book.later')}
        </button>
      </div>
    ) : step === 'done' && draftId !== undefined ? (
      <div className="cluster">
        {nextAvailable && (
          <button type="button" className="btn btn-primary" onClick={onNext} data-testid="next-receipt">
            {t('book.next')} <kbd>n</kbd>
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
    <Dialog open={open} onClose={onClose} labelledBy={titleId} wide footer={footer}>
      <div className="stack">
        <h2 id={titleId}>{step === 'form' ? t('book.title') : step === 'preview' ? t('book.preview.title') : t('book.done.title')}</h2>

        {step === 'form' && (
          <form id="book-form" className="stack" onSubmit={submitForm} noValidate>
            {book.error !== null && <ErrorNotice error={book.error} />}
            <DateField label={t('book.paymentDate')} text={paymentText} onTextChange={setPaymentText} hint={t('book.paymentDate.hint')} required error={!payment.ok && payment.code === 'empty' ? t('form.required') : undefined} />
            <fieldset>
              <legend>{t('book.account')}</legend>
              <div className="stack-sm">
                {(['bank', 'cash', 'private'] as const).map((value) => (
                  <label key={value} className="choice">
                    <input type="radio" name="paymentAccount" value={value} checked={account === value} onChange={() => setAccount(value)} />
                    <span className="stack-sm">
                      <strong>{t(`book.account.${value}`)}</strong>
                      <span className="hint">{t(`book.account.${value}.hint`)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <DateField label={t('book.supplyDate')} text={supplyText} onTextChange={setSupplyText} hint={t('book.supplyDate.hint')} />
            <p className="hint">{t('book.draftNote')}</p>
          </form>
        )}

        {step === 'preview' && entry !== undefined && (
          <div className="stack">
            <Alert kind="info" live={false}>
              <span>{t('book.preview.lead')}</span>
            </Alert>
            {warnings.length > 0 && (
              <Alert kind="warn" title={t('book.warnings.title')}>
                <ul className="stack-sm" data-testid="book-warnings">
                  {warnings.map((warning, position) => (
                    <li key={`${warning.code}-${position}`}>{warningText(warning)}</li>
                  ))}
                </ul>
              </Alert>
            )}
            <p>
              <strong>{entry.description}</strong> · {i18n.date(entry.entryDate)} · {t(`journal.source.${entry.sourceType}`)}
            </p>
            <EntryLines entry={entry} />
            {post.error !== null && (
              <div className="stack-sm">
                <Alert kind="error" title={t('book.postFailed.title')}>
                  <span>{t('book.postFailed.body')}</span>
                </Alert>
                <ErrorNotice error={post.error} />
                <p>
                  <Link to="/journal/$entryId" params={{ entryId: entry.id }} onClick={onClose}>
                    {t('book.draftLink')}
                  </Link>
                </p>
              </div>
            )}
            {discard.error !== null && <ErrorNotice error={discard.error} />}
          </div>
        )}
        {step === 'preview' && entry === undefined && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}

        {step === 'done' && entry !== undefined && (
          <div className="stack">
            <Alert kind="ok" title={t('book.done.lead', { number: entry.sequenceNo ?? 0 })}>
              <span>{entry.description}</span>
            </Alert>
            <EntryLines entry={entry} />
            {!nextAvailable && <p className="muted">{t('book.noNext')}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

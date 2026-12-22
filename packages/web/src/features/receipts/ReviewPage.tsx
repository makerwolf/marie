import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import { PageHeader } from '../../ui/PageHeader';
import { AssignSeries } from './AssignSeries';
import { BookDialog } from './BookDialog';
import { ExtractionNote } from './ExtractionNote';
import { historyAgreementOf } from './extractionModel';
import { bookingEntryOf } from './taxCodes';
import { useLineProposals } from './useLineProposals';
import { FxBlock } from './FxBlock';
import { AutoBookedNotice } from '../bank/AutoBookedNotice';
import { DuplicateNotice } from './DuplicateNotice';
import { JustBookedNotice, useRememberJustBooked } from './JustBookedNotice';
import { SeveralDocumentsNotice } from './SeveralDocumentsNotice';
import { ImportedNote } from './ImportedNote';
import { frozenReason, type ReceiptDetail } from './receiptModel';
import styles from './Review.module.css';
import { SeriesNote } from './SeriesParts';
import { ReviewFields, type ReviewApi } from './ReviewFields';
import { EntryLockNote } from '../journal/lock';
import { SettlementNote } from '../journal/SettlementParts';
import { ReceiptDocumentPane } from './ReceiptDocumentPane';
import { showsUnreadPages, UnreadPagesNote } from './UnreadPagesNote';

/** The receipt to look at after this one: the oldest that still needs data or a look (what is half done first), else the oldest in the inbox. */
/**
 * The receipt after this one: the lists of receipts that need work, oldest first (review, then inbox), read as one row; the one after the
 * current receipt in that row, else (the current one is not in it any more, or is the last) the first other one. Going on from the next
 * one therefore moves forward and does not jump back to the oldest.
 */
async function findNext(currentId: string): Promise<string | null> {
  const row: string[] = [];
  for (const status of ['needs_review', 'inbox'] as const) {
    const { receipts } = await callCommand('receipt.list', { status, limit: NEXT_WINDOW, order: 'oldest' });
    row.push(...receipts.map((receipt) => receipt.id));
  }
  const at = row.indexOf(currentId);
  const after = at === -1 ? undefined : row.slice(at + 1).find((id) => id !== currentId);
  return after ?? row.find((id) => id !== currentId) ?? null;
}

/** How many receipts of each list the next one is looked for in (a receipt further down than this starts again at the oldest). */
const NEXT_WINDOW = 200;

const EXTRACTION_POLL_MS = 3000;

/** The text the server stores on the empty receipt of a series that a captured receipt replaced (`receipt_series.assign_receipt`); the page shows its own sentence for it. */
const REPLACED_BY_DOCUMENT_REASON = 'replaced by an uploaded document';

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

export function ReceiptStatus({ status }: { status: ReceiptDetail['status'] }) {
  const { t } = useI18n();
  return <span className={`status status-r-${status}`}>{t(`receipts.status.${status}`)}</span>;
}

type ReceiptEntry = ReceiptDetail['entries'][number];

/** The entries of a receipt; an original that a later entry reversed is marked with the date of that reversal. */
function EntryList({ entries, testId = 'receipt-entries' }: { entries: readonly ReceiptEntry[]; testId?: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  if (entries.length === 0) return null;
  return (
    <ul className="stack-sm" data-testid={testId}>
      {entries.map((entry) => {
        const reversedBy = entries.find((other) => other.reversesEntryId === entry.id && other.status === 'posted');
        return (
          <li key={entry.id}>
            <Link to="/journal/$entryId" params={{ entryId: entry.id }}>
              {entry.sequenceNo === null ? t('journal.detail.draft') : t('journal.detail.numbered', { number: entry.sequenceNo })} · {i18n.date(entry.entryDate)}
              {entry.reversesEntryId !== null ? ` · ${t('journal.status.reversal')}` : ''}
            </Link>
            {reversedBy !== undefined && <span data-testid="entry-reversed"> · {t('review.entry.reversed', { date: i18n.date(reversedBy.entryDate) })}</span>}
            <EntryLockNote entryId={entry.id} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The review: the document on the left, fitted to the height of its pane; the fields on the right. On a phone the two are tabs.
 * Reading the document never leaves a copy behind and is in the access log; unsaved changes are never dropped silently.
 */
export function ReviewPage({ receiptId, paid }: { receiptId: string; paid?: number | undefined }) {
  const i18n = useI18n();
  const { t } = i18n;
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('receipts:write');
  const canFiles = useCan('files:read');
  const canSetUpExtraction = useCan('extraction_settings:write');
  const session = useSession();
  // While a job reads the document (ADR-0030) the page asks again every few seconds, until the job is over.
  const receipt = useQuery({
    ...commandQuery('receipt.get', { id: receiptId }, 0),
    refetchOnMount: 'always',
    refetchInterval: (query) => (query.state.data?.extractionState?.jobRunning === true ? EXTRACTION_POLL_MS : false),
  });
  const next = useQuery({ queryKey: ['command', 'receipt.list', 'next', receiptId], queryFn: () => findNext(receiptId), staleTime: 0 });
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const api = useRef<ReviewApi | undefined>(undefined);
  const [pane, setPane] = useState<'document' | 'fields'>('fields');
  const [bookOpen, setBookOpen] = useState(false);
  // What the booking refused about a field of the form (the private share of a line, ADR-0051), by the code of the refusal: shown in words at that field.
  const [bookRefusals, setBookRefusals] = useState<Record<string, string>>({});

  // Reading again without a model: the rules read a PDF, and a photo or scan when the server recognises text (the setting says so).
  const firstMime = receipt.data?.files[0]?.mimeType;
  const isPicture = firstMime === 'image/jpeg' || firstMime === 'image/png';
  const recognition = useCommandQuery('extraction_settings.get', {}, { enabled: canWrite && isPicture && (receipt.data?.status === 'needs_review' || receipt.data?.status === 'inbox'), staleTime: 60_000 });
  const rulesCanRead = firstMime === 'application/pdf' || (isPicture && recognition.data?.textRecognition === true);

  // Only leaving the page asks: a change of the address on the same page (`?paid=` taken away) keeps the form.
  const blocker = useBlocker({ shouldBlockFn: ({ current, next: target }) => dirtyRef.current && current.pathname !== target.pathname, enableBeforeUnload: () => dirtyRef.current, withResolver: true });

  // The form is made from the receipt once. A run that arrives later (a job ended) puts new values into the receipt: the form is made
  // again, unless the person has typed meanwhile (their text is not dropped; the marks then stay away from the fields they changed).
  const runKey = receipt.data === undefined ? undefined : (receipt.data.extraction?.createdAt ?? 'none');
  // A run that was not applied (the receipt was changed meanwhile) or failed brought no values: the form stays as it is, with its "Gespeichert." and its focus.
  const run = receipt.data?.extraction;
  const runBroughtValues = run != null && (run.method === 'structured' || run.outcome === 'applied');
  const [formRun, setFormRun] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (runKey !== undefined && (formRun === undefined || (!dirty && runBroughtValues))) setFormRun(runKey);
  }, [runKey, formRun, dirty, runBroughtValues]);
  const jobRunning = receipt.data?.extractionState?.jobRunning === true;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !jobRunning) void client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
    wasRunning.current = jobRunning;
  }, [jobRunning, client]);

  const setApi = useCallback((value: ReviewApi) => {
    api.current = value;
  }, []);
  const [bookAutoDraft, setBookAutoDraft] = useState(true);
  const openBook = useCallback((options?: { readonly autoDraft: boolean }) => {
    setBookRefusals({});
    setBookAutoDraft(options?.autoDraft ?? true);
    setBookOpen(true);
  }, []);
  const bookRefused = useCallback((field: string, code: string) => setBookRefusals({ [field]: code }), []);
  const rememberJustBooked = useRememberJustBooked();
  const goNext = useCallback(
    (booked?: { id: string; sequenceNo: number | null }) => {
      setBookOpen(false);
      const target = next.data ?? null;
      if (booked !== undefined) rememberJustBooked(booked, target ?? 'list', receipt.data?.supplierName || receipt.data?.files[0]?.originalName || null);
      if (target !== null) void navigate({ to: '/receipts/$receiptId', params: { receiptId: target } });
      else void navigate({ to: '/receipts', search: { status: 'needs_review' } });
    },
    [navigate, next.data, rememberJustBooked, receipt.data],
  );
  const paidTaken = useCallback(() => void navigate({ to: '/receipts/$receiptId', params: { receiptId }, search: {}, replace: true }), [navigate, receiptId]);
  const takeDifference = useCallback((amount: number) => void api.current?.takeDifference(amount), []);
  // Another receipt is another page: no dialog of the one before stays open over it.
  useEffect(() => setBookOpen(false), [receiptId]);

  // Keys of the review: Ctrl/Cmd+S saves, Ctrl/Cmd+Enter does the next step (ready, then book), `n` goes to the next receipt.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void api.current?.save();
      } else if (modifier && event.key === 'Enter' && document.querySelector('dialog[open]') === null) {
        event.preventDefault();
        if (api.current?.canBook === true) api.current.book();
        else if (api.current?.canMarkReady === true) api.current.readyAndBook();
      } else if (event.key === 'n' && !modifier && !event.altKey && !isTyping(event.target) && document.querySelector('dialog[open]') === null && next.data !== null && next.data !== undefined && !dirtyRef.current) {
        event.preventDefault();
        goNext();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [goNext, next.data]);

  const reopen = useMutation({
    mutationFn: () => callCommand('receipt.reopen', { id: receiptId }),
    onSuccess: async (updated) => {
      client.setQueryData(['command', 'receipt.get', { id: receiptId }], updated);
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
    },
  });

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const target = event.key === 'ArrowLeft' ? 'document' : 'fields';
      setPane(target);
      document.getElementById(`review-tab-${target}`)?.focus();
    }
  };

  if (receipt.isError) {
    return (
      <div className="stack">
        <PageHeader title={t('review.title')} />
        <ErrorNotice error={receipt.error} />
        <p>
          <Link to="/receipts" search={{ status: 'inbox' }}>
            {t('review.back')}
          </Link>
        </p>
      </div>
    );
  }
  if (receipt.data === undefined) {
    return (
      <>
        <PageHeader title={t('review.title')} />
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </>
    );
  }

  const data = receipt.data;
  const file = data.files[0];
  // Older answers and test doubles may lack the field.
  const mergedInto = data.mergedInto ?? null;
  // Older answers and test doubles may lack the field.
  const series = data.series ?? null;
  const frozen = frozenReason(data);
  const bookingEntry = bookingEntryOf(data.entries);
  const draftEntry = data.entries.find((entry) => entry.status === 'draft' && entry.id === data.journalEntryId);
  // The booking of a receipt that is not booked now but was: the posted reversal still carries the receipt, and the page says when.
  const reversal = frozen === undefined ? data.entries.find((entry) => entry.reversesEntryId !== null && entry.status === 'posted') : undefined;
  const title = data.supplierName !== null && data.supplierName !== '' ? data.supplierName : (file?.originalName ?? t('receipts.unnamed'));
  const tab = data.status === 'booked' || data.status === 'imported' ? 'booked' : data.status === 'rejected' ? 'rejected' : data.status === 'ready' ? 'ready' : data.status === 'needs_review' ? 'needs_review' : 'inbox';

  return (
    <div className={styles['review']} data-review>
      <header className={styles['bar']}>
        <JustBookedNotice on={data.id} />
        <div className={styles['barText']}>
          <Link to="/receipts" search={{ status: tab }} className={styles['back']}>
            ‹ {t('review.back')}
          </Link>
          <PageHeader title={title} titleSuffix={t('review.title')} compact />
          <p className={styles['barMeta']}>
            <ReceiptStatus status={data.status} /> <span className="muted">{file?.originalName}</span>
            {bookingEntry !== null && (
              <span className="muted" data-testid="payment-date">
                {' · '}
                {t(bookingEntry.status === 'draft' ? 'review.paymentDate.provisional' : 'review.paymentDate')}: {i18n.date(bookingEntry.entryDate)}
              </span>
            )}
            <ImportedNote receipt={data} />
          </p>
        </div>
        <div className="cluster">
          {next.data !== null && next.data !== undefined && (
            <button type="button" className="btn btn-sm" onClick={() => goNext()} disabled={dirty} title={dirty ? t('review.next.dirty') : undefined} data-testid="next">
              {t('review.next')} <kbd>n</kbd>
            </button>
          )}
        </div>
      </header>

      <div role="tablist" aria-label={t('review.panes')} className={styles['tabs']} onKeyDown={onTabKey}>
        {(['document', 'fields'] as const).map((value) => (
          <button key={value} id={`review-tab-${value}`} type="button" role="tab" aria-selected={pane === value} aria-controls={`review-pane-${value}`} tabIndex={pane === value ? 0 : -1} className={styles['tab']} data-active={pane === value} onClick={() => setPane(value)}>
            {t(`review.pane.${value}`)}
          </button>
        ))}
      </div>

      <section id="review-pane-document" role="tabpanel" aria-labelledby="review-tab-document" className={styles['paneDocument']} data-active={pane === 'document'} aria-label={t('review.pane.document')}>
        <ReceiptDocumentPane receipt={data} canWrite={canWrite} canFiles={canFiles} unsaved={dirty} />
      </section>

      <section id="review-pane-fields" role="tabpanel" aria-labelledby="review-tab-fields" className={styles['paneFields']} data-active={pane === 'fields'} aria-label={t('review.pane.fields')}>
        <div className="stack">
          {series !== null && <SeriesNote series={series} />}
          {series === null && canWrite && data.direction === 'expense' && data.status !== 'rejected' && (
            <div className="cluster">
              <Link to="/receipts/series/new" search={{ fromReceipt: data.id }} className="btn btn-sm" data-testid="make-recurring">
                {t('series.fromReceipt')}
              </Link>
              {file !== undefined && frozen === undefined && data.status !== 'duplicate' && <AssignSeries receiptId={data.id} />}
            </div>
          )}
          <SeveralDocumentsNotice receipt={data} canWrite={canWrite} />
          <DuplicateNotice receipt={data} />
          <AutoBookedNotice kind="receipt" id={data.id} />
          {reversal !== undefined && (
            <Alert kind="info" title={t('review.reversed.title')}>
              <span data-testid="receipt-reversed">
                {t('review.reversed.body', { date: i18n.date(reversal.entryDate) })}{' '}
                <Link to="/journal/$entryId" params={{ entryId: reversal.id }}>
                  {t('review.reversed.link')}
                </Link>
              </span>
              {/* its own test id: "receipt-entries" stands for the list of a frozen receipt */}
              <EntryList entries={data.entries} testId="receipt-reversed-entries" />
            </Alert>
          )}
          {frozen !== undefined && (
            <Alert kind="info" title={t(`review.frozen.${frozen}.title`)}>
              <span>{t(`review.frozen.${frozen}.body`)}</span>
              <EntryList entries={data.entries} />
              <SettlementNote entryId={data.journalEntryId} self={{ receiptId: data.id }} />
              {frozen === 'draft' && draftEntry !== undefined && canWrite && (
                <p>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => openBook()} data-testid="open-draft">
                    {t('review.frozen.draft.action')}
                  </button>
                </p>
              )}
            </Alert>
          )}
          {data.fx !== null && <FxBlock receipt={data} baseCurrency={session.organization.baseCurrency} />}
          {data.status === 'rejected' && mergedInto !== null && (
            <Alert kind="info" title={t('rfiles.merged.title')}>
              <span data-testid="merged-note">{t('rfiles.merged.body')}</span>
              <p>
                <Link to="/receipts/$receiptId" params={{ receiptId: mergedInto }} data-testid="merged-link">
                  {t('rfiles.merged.link')}
                </Link>
              </p>
            </Alert>
          )}
          {data.status === 'rejected' && mergedInto === null && (
            <Alert kind="warn" title={t('review.rejected.title')}>
              <span>{data.rejectedReason === REPLACED_BY_DOCUMENT_REASON ? t('review.rejected.replaced') : data.rejectedReason}</span>
              {canWrite && (
                <p>
                  <button type="button" className="btn btn-sm" disabled={reopen.isPending} onClick={() => reopen.mutate()} data-testid="reopen">
                    {t('review.reopen')}
                  </button>
                </p>
              )}
              {reopen.error !== null && <ErrorNotice error={reopen.error} />}
            </Alert>
          )}
          {!canWrite && (
            <Alert kind="info" live={false}>
              <span>{t('review.readonly')}</span>
            </Alert>
          )}
          <UnreadPagesNote receipt={data} canWrite={canWrite} rulesCanRead={rulesCanRead} unsaved={dirty} />
          <NoteWithHistory receipt={data} state={data.extractionState} status={data.status} mimeType={file?.mimeType} canWrite={canWrite} canSetUp={canSetUpExtraction} unsaved={dirty} rulesCanRead={rulesCanRead} againElsewhere={showsUnreadPages(data)} />
          <ReviewFields key={`${data.id}:${data.direction}:${data.series?.id ?? "none"}:${formRun ?? runKey}`} receipt={data} locked={!canWrite} onDirtyChange={setDirty} onApi={setApi} onBook={openBook} externalErrors={bookRefusals} paidFromAddress={paid} onPaidTaken={paidTaken} />
          <InquiryPanel subject={{ kind: 'receipt', id: data.id }} />
        </div>
      </section>

      <BookDialog key={data.id} onTakeDifference={takeDifference} autoDraft={bookAutoDraft} onRefused={bookRefused} open={bookOpen} onClose={() => setBookOpen(false)} receipt={data} existingDraft={draftEntry?.id} onNext={goNext} nextAvailable={next.data !== null && next.data !== undefined} />

      <Dialog open={blocker.status === 'blocked'} onClose={() => blocker.reset?.()} labelledBy="leave-title">
        <div className="stack">
          <h2 id="leave-title">{t('review.leave.title')}</h2>
          <p>{t('review.leave.body')}</p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                if (await api.current?.save()) blocker.proceed?.();
                else blocker.reset?.();
              }}
            >
              {t('review.leave.save')}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => blocker.proceed?.()}>
              {t('review.leave.discard')}
            </button>
            <button type="button" className="btn" onClick={() => blocker.reset?.()}>
              {t('review.leave.stay')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

/**
 * The note of the run, counting the marks the fields draw: a category proposed from the content that the supplier history proposes too carries the quiet history
 * mark instead and is not counted (ADR-0057 section 6). Asks the same question as the fields (one request).
 */
export function NoteWithHistory({ receipt, ...rest }: { receipt: ReceiptDetail } & Omit<ComponentProps<typeof ExtractionNote>, 'extraction' | 'receiptId' | 'historyAgrees' | 'inSeries' | 'extractionHint'>) {
  const run = receipt.extraction;
  const proposals = useLineProposals(receipt.id, receipt.series === null && run !== null && run.method !== 'structured' && run.fields.some((field) => field.name === 'lineCategories'));
  const agrees = useMemo(() => historyAgreementOf(receipt.lines, proposals.data), [receipt.lines, proposals.data]);
  return <ExtractionNote extraction={run} receiptId={receipt.id} historyAgrees={agrees} inSeries={receipt.series !== null && receipt.series !== undefined} extractionHint={receipt.extractionHint} {...rest} />;
}

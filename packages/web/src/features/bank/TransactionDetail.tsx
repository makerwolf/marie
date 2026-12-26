import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { EntryLines } from '../journal/EntryLines';
import { SettlementHint } from '../journal/SettlementParts';
import { useFocusAfterRender } from '../../lib/useFocusAfterRender';
import { BookWithoutDocument, type BookResult, type Kind } from './BookWithoutDocument';
import { CustomerCredit } from './CustomerCredit';
import { ExistingEntries, FindEntry } from './ExistingEntries';
import { AutomaticMark } from './AutoBook';
import { counterpartyOf, type BankAccount, type Transaction, type TransactionLink } from './bankModel';
import { useRefreshBank } from './bankQueries';
import { FindDocument, PartAmountField, Suggestions, type MatchResult } from './Matching';
import { MoreWays } from './MoreWays';
import type { TransferOutcome } from './OwnTransfers';
import { QuickActions, type FormKind, type PrivateOutcome } from './QuickActions';
import { BankText, BatchDetails, SignedAmount, StateBadge } from './parts';
import { SeriesProposalDetail } from './SeriesProposals';
import { StrongEntry } from './StrongEntry';
import { StrongMatch } from './StrongMatch';
import { StrongSettlement } from './StrongSettlement';
import { SettleSection, type SettleResult } from './SettleEditor';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import { keepNote, keepTransactionNote } from '../notes/noteCache';
import { NoteJump } from '../notes/NoteJump';
import { RecordNote } from '../notes/RecordNote';
import styles from './Bank.module.css';

/** The draft an entry is while it is not posted: its lines as the receipts show a booking preview, and the two ways on. */
function DraftEntry({ entryId, focusPost, refusal, onChanged }: { entryId: string; focusPost: boolean; /** Why posting was refused when the draft was made with one click. */ refusal: unknown; onChanged: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const canPost = useCan('ledger:post');
  const canDiscard = useCan('ledger:write');
  const refresh = useRefreshBank();
  const entry = useQuery(commandQuery('journal.get', { id: entryId }, 0));
  const postButton = useRef<HTMLButtonElement>(null);
  const post = useMutation({
    mutationFn: () => callCommand('journal.post', { id: entryId }),
    onSuccess: async () => {
      // First the keyboard, then the lists: the refresh waits for every list of the page, and the button that was pressed leaves before that.
      onChanged();
      await refresh();
    },
  });
  const discard = useMutation({
    mutationFn: () => callCommand('journal.draft.discard', { id: entryId }),
    onSuccess: async () => {
      // First the keyboard, then the lists: the refresh waits for every list of the page, and the button that was pressed leaves before that.
      onChanged();
      await refresh();
    },
  });
  useEffect(() => {
    if (focusPost && entry.data !== undefined) postButton.current?.focus();
  }, [focusPost, entry.data]);

  if (entry.isError) return <ErrorNotice error={entry.error} />;
  if (entry.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const busy = post.isPending || discard.isPending;
  const postError = post.error ?? refusal ?? null;
  return (
    <div className={`stack ${styles['draft']}`} data-testid="draft-entry">
      <Alert kind="info" live={false}>
        <span>{t('bankDraft.lead')}</span>
      </Alert>
      <p>
        <strong>{entry.data.description}</strong> · {i18n.date(entry.data.entryDate)} · {t(`journal.source.${entry.data.sourceType}`)}
      </p>
      <EntryLines entry={entry.data} />
      {postError !== null && (
        <div className="stack-sm">
          <Alert kind="error" title={t('book.postFailed.title')}>
            <span>{t('book.postFailed.body')}</span>
          </Alert>
          <ErrorNotice error={postError} />
        </div>
      )}
      {discard.error !== null && <ErrorNotice error={discard.error} />}
      <div className="cluster">
        {canPost && (
          <button ref={postButton} type="button" className="btn btn-primary" disabled={busy} onClick={() => post.mutate()} data-testid="post-entry">
            {t('bankDraft.post')}
          </button>
        )}
        {canDiscard && (
          <button type="button" className="btn" disabled={busy} onClick={() => discard.mutate()} data-testid="discard-entry">
            {t('bankDraft.discard')}
          </button>
        )}
        <Link to="/journal/$entryId" params={{ entryId }} className="btn btn-quiet">
          {t('bankDraft.open')}
        </Link>
      </div>
    </div>
  );
}

function UnmatchDialog({ transactionId, link, onClose }: { transactionId: string; link: TransactionLink | undefined; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const refresh = useRefreshBank();
  const unmatch = useMutation({
    mutationFn: (entryId: string) => callCommand('bank_transaction.unmatch', { id: transactionId, entryId }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const close = (): void => {
    unmatch.reset();
    onClose();
  };
  return (
    <Dialog open={link !== undefined} onClose={close} labelledBy={titleId}>
      {link !== undefined && (
        <div className="stack" data-testid="unmatch-dialog">
          <h2 id={titleId}>{t('bankUnmatch.title')}</h2>
          <p>{t('bankUnmatch.does')}</p>
          <p>{t('bankUnmatch.doesNot')}</p>
          <p className="hint">
            {link.entryStatus === 'draft' ? t('bankUnmatch.hint.draft') : t('bankUnmatch.hint.posted')}
            {link.entryStatus === 'posted' && (
              <>
                {' '}
                <Link to="/journal/$entryId" params={{ entryId: link.entryId }} data-testid="unmatch-entry-link">
                  {t('bankUnmatch.hint.posted.open')}
                </Link>
              </>
            )}
          </p>
          {unmatch.error !== null && <ErrorNotice error={unmatch.error} />}
          <div className="cluster">
            <button type="button" className="btn btn-danger" disabled={unmatch.isPending} onClick={() => unmatch.mutate(link.entryId)} data-testid="unmatch-confirm">
              {t('bankUnmatch.confirm')}
            </button>
            <button type="button" className="btn" onClick={close}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function IgnoreDialog({ transactionId, open, onClose }: { transactionId: string; open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const refresh = useRefreshBank();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const ignore = useMutation({
    mutationFn: () => callCommand('bank_transaction.ignore', { id: transactionId, reason: reason.trim() }),
    onSuccess: async () => {
      await refresh();
      setReason('');
      onClose();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (reason.trim() === '') {
      setMissing(true);
      return;
    }
    ignore.mutate();
  };
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId}>
      {open && (
        <form className="stack" onSubmit={submit} noValidate data-testid="ignore-dialog">
          <h2 id={titleId}>{t('bankIgnore.title')}</h2>
          <p>{t('bankIgnore.body')}</p>
          <div className="field">
            <label htmlFor="ignore-reason">{t('bankIgnore.reason')}</label>
            <input id="ignore-reason" className="input" autoComplete="off" value={reason} onChange={(event) => setReason(event.target.value)} {...(missing && reason.trim() === '' && { 'aria-invalid': true })} />
            {missing && reason.trim() === '' && <div className="field-error">{t('form.required')}</div>}
            <div className="hint">{t('bankIgnore.reason.hint')}</div>
          </div>
          {ignore.error !== null && <ErrorNotice error={ignore.error} />}
          <div className="cluster">
            <button type="submit" className="btn btn-primary" disabled={ignore.isPending} data-testid="ignore-confirm">
              {t('bankIgnore.confirm')}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Fact({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd {...(testId !== undefined && { 'data-testid': testId })}>{children}</dd>
    </>
  );
}

/**
 * One transaction: what the bank said (as plain text, whatever it contains), what it is linked to, and what can be done with
 * it: suggestions and a search for a document, booking without a document, setting aside, taking a link away.
 */
export function TransactionDetail({ transactionId, bankAccounts, onClose, showHeader = true, noteTarget }: { transactionId: string; bankAccounts: readonly BankAccount[]; onClose: () => void; showHeader?: boolean; /** The id of the note block, where the sign of the note stands outside (on a phone, beside the page title). */ noteTarget?: string }) {
  const i18n = useI18n();
  const { t, date, dateTime, money } = i18n;
  const client = useQueryClient();
  const refresh = useRefreshBank();
  const canWrite = useCan('bank:write');
  const query = useQuery({ ...commandQuery('bank_transaction.get', { id: transactionId }, 0), refetchOnMount: 'always' });
  const [justCreated, setJustCreated] = useState<{
    entryId: string;
    warnings: readonly { code: string; lineIndex: number; message: string }[];
    linked: { status: string; sequenceNo: number | null } | undefined;
    /** Booked and posted with one click. */
    posted?: { sequenceNo: number | null };
    /** Booked with one click, but posting was refused. */
    refusal?: unknown;
  } | undefined>(undefined);
  const [bookOpen, setBookOpen] = useState(false);
  const [bookKind, setBookKind] = useState<Kind>('category');
  const focusAfterRender = useFocusAfterRender();
  const panel = useRef<HTMLDivElement>(null);
  const [unmatching, setUnmatching] = useState<TransactionLink | undefined>(undefined);
  const [ignoring, setIgnoring] = useState(false);
  const [partText, setPartText] = useState('');
  const [partOpen, setPartOpen] = useState(false);
  const headingId = useId();
  const noteId = noteTarget ?? `${headingId}-note`;
  const dataHeading = useRef<HTMLHeadingElement>(null);
  const linksHeading = useRef<HTMLHeadingElement>(null);

  const unignore = useMutation({
    mutationFn: () => callCommand('bank_transaction.unignore', { id: transactionId }),
    onSuccess: refresh,
  });

  // An entry linked that is posted already has no draft block to take the keyboard: it goes to the heading of the linked bookings.
  useEffect(() => {
    if (justCreated?.linked?.status === 'posted' || justCreated?.posted !== undefined) linksHeading.current?.focus({ preventScroll: true });
  }, [justCreated]);

  useEffect(() => {
    setJustCreated(undefined);
    // another transaction: the part payment is closed again and nothing typed stays
    setPartOpen(false);
    setPartText('');
    setBookOpen(false);
    setBookKind('category');
  }, [transactionId]);

  if (query.isError) {
    return (
      <div className="stack">
        <ErrorNotice error={query.error} />
        <div>
          <button type="button" className="btn" onClick={onClose}>
            {t('bankTx.close')}
          </button>
        </div>
      </div>
    );
  }
  if (query.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const transaction: Transaction = query.data.transaction;
  const name = counterpartyOf(transaction);
  const account = bankAccounts.find((candidate) => candidate.id === transaction.bankAccountId);
  const counting = transaction.links.filter((link) => link.entryStatus !== 'reversed');
  const canMatch = canWrite && transaction.state === 'open' && transaction.openAmount !== 0;
  const canIgnore = canWrite && (transaction.state === 'open' || transaction.state === 'before_start') && counting.length === 0;

  const onCreated = async (result: MatchResult | BookResult | SettleResult, linked = false, refusal?: unknown): Promise<void> => {
    // The draft is known now: show it, and put the keyboard on "Buchen".
    keepTransactionNote(client, transactionId, result.transaction);
    keepNote(client, 'journal.get', result.entry.id, result.entry);
    setJustCreated({ entryId: result.entry.id, warnings: result.warnings, linked: linked ? { status: result.entry.status, sequenceNo: result.entry.sequenceNo ?? null } : undefined, ...(refusal !== undefined && { refusal }) });
    await refresh();
  };

  const onPrivate = async (outcome: PrivateOutcome): Promise<void> => {
    if ('refusal' in outcome) {
      await onCreated(outcome.made, false, outcome.refusal);
      return;
    }
    keepNote(client, 'journal.get', outcome.posted.id, outcome.posted);
    // The lists first: the answer of the booking still says "draft", the refreshed one is the posted state.
    await refresh();
    setJustCreated({ entryId: outcome.posted.id, warnings: outcome.made.warnings, linked: undefined, posted: { sequenceNo: outcome.posted.sequenceNo ?? null } });
  };

  const onTransfer = async (outcome: TransferOutcome): Promise<void> => {
    await refresh();
    const linked = { status: outcome.posted ? 'posted' : 'draft', sequenceNo: outcome.sequenceNo };
    const made = { entryId: outcome.entryId, warnings: [] };
    setJustCreated(outcome.posted && !outcome.linkedOnly ? { ...made, linked: undefined, posted: { sequenceNo: outcome.sequenceNo } } : { ...made, linked });
  };

  /** A quick button: the form opens with its kind, and the keyboard goes to the chosen kind. */
  const openForm = (kind: FormKind): void => {
    setBookKind(kind);
    setBookOpen(true);
    focusAfterRender(() => {
      const chosen = panel.current?.querySelector<HTMLInputElement>('input[name="bank-book-kind"]:checked');
      chosen?.focus({ preventScroll: true });
      chosen?.closest('section')?.scrollIntoView?.({ block: 'start' });
    });
  };

  // The blocks carry keys, so that the panel can reorder them (an open transaction puts the inquiry after the ways to book) without
  // mounting one of them again.
  const blocks: ReactNode[] = [];
  if (showHeader) {
    blocks.push(
      <Fragment key="header">
      <header className="cluster-between">
        <div className="cluster">
          <h2 id={headingId} className="h3">
            {name ?? t('bankTx.noCounterparty')}
          </h2>
          <NoteJump text={transaction.note?.text} target={noteId} />
        </div>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onClose}>
          {t('bankTx.close')}
        </button>
      </header>
      </Fragment>,
    );
  }
  if (canMatch) blocks.push(<QuickActions key={`quick-${transaction.id}`} transaction={transaction} onPrivate={onPrivate} onTransfer={onTransfer} onForm={openForm} />);
  // The card of an entry booked already, else the card of a collective payment, else the card of a single match (strongView.ts decides which;
  // all render nothing otherwise).
  if (canMatch) {
    blocks.push(
      <StrongEntry key="strong-entry" transaction={transaction} onLinked={(result) => void onCreated(result, true)} />,
      <StrongSettlement key="strong-settlement" transaction={transaction} onSettled={(result) => void onCreated(result)} />,
      <StrongMatch key="strong" transaction={transaction} onMatched={(result) => void onCreated(result)} />,
    );
  }
  blocks.push(
    <Fragment key="data">
      <section className="stack" aria-labelledby={`${headingId}-data`}>
        <div className="cluster-between">
          <h3 id={`${headingId}-data`} ref={dataHeading} tabIndex={-1} className="h3">
            {t('bankTx.data')}
          </h3>
          <StateBadge state={transaction.state} />
        </div>
        <dl className={styles['facts']}>
          <Fact label={t('bankTx.remittance')} testId="tx-remittance">
            <BankText text={transaction.remittance} />
          </Fact>
          <Fact label={t('bankTx.amount')} testId="tx-amount">
            <SignedAmount transaction={transaction} />
          </Fact>
          {transaction.matchedAmount !== 0 && (
            <>
              <Fact label={t('bankTx.matched')}>{money(transaction.matchedAmount, transaction.currency)}</Fact>
              <Fact label={t('bankTx.openAmount')}>{money(transaction.openAmount, transaction.currency)}</Fact>
            </>
          )}
          <Fact label={t('bankTx.bookingDate')}>{date(transaction.bookingDate)}</Fact>
          <Fact label={t('bankTx.counterparty')}>
            <span className={styles['plain']}>{transaction.counterpartyName ?? '–'}</span>
          </Fact>
        </dl>
        <details key={transaction.id} className={styles['partDetails']} data-testid="tx-all-data">
          <summary>{t('bankTx.allData')}</summary>
          <dl className={styles['facts']}>
            <Fact label={t('bankTx.valueDate')}>{transaction.valueDate === null ? '–' : date(transaction.valueDate)}</Fact>
            <Fact label={t('bankTx.iban')}>
              <span className={`mono ${styles['plain']}`}>{transaction.counterpartyIban ?? '–'}</span>
            </Fact>
            {transaction.endToEndId !== null && (
              <Fact label={t('bankTx.endToEnd')}>
                <span className={`mono ${styles['plain']}`}>{transaction.endToEndId}</span>
              </Fact>
            )}
            {transaction.bankReference !== null && (
              <Fact label={t('bankTx.reference')}>
                <span className={`mono ${styles['plain']}`}>{transaction.bankReference}</span>
              </Fact>
            )}
            {account !== undefined && <Fact label={t('bankTx.account')}>{account.name}</Fact>}
          </dl>
        </details>
        <BatchDetails transaction={transaction} />
      </section>
    </Fragment>,
  );
  if (transaction.state === 'ignored') {
    blocks.push(
      <Fragment key="ignored">
      <Alert kind="info" title={t('bankTx.ignored.title')}>
        <span data-testid="ignored-reason">{transaction.ignoredReason}</span>
        {transaction.ignoredAt !== null && <small>{dateTime(transaction.ignoredAt)}</small>}
        {canWrite && (
          <p>
            <button type="button" className="btn btn-sm" disabled={unignore.isPending} onClick={() => unignore.mutate()} data-testid="unignore">
              {t('bankTx.unignore')}
            </button>
          </p>
        )}
        {unignore.error !== null && <ErrorNotice error={unignore.error} />}
      </Alert>
      </Fragment>,
    );
  }
  if (transaction.state === 'before_start') {
    blocks.push(
      <Fragment key="before-start">
      <Alert kind="info" live={false}>
        <span>{t('bankTx.beforeStart', { date: account === undefined ? '' : date(account.startDate) })}</span>
      </Alert>
      </Fragment>,
    );
  }
  // An open transaction without a link has nothing to say here; the way to link comes below.
  if (!(canMatch && transaction.links.length === 0)) {
    blocks.push(
      <Fragment key="links">
      <section className="stack" aria-labelledby={`${headingId}-links`}>
        <h3 id={`${headingId}-links`} ref={linksHeading} tabIndex={-1} className="h3">
          {t('bankTx.links')}
        </h3>
        {justCreated?.linked !== undefined && (
          <Alert kind="ok" title={t('bankTx.linked.title')}>
            <span data-testid="linked-message">
              {justCreated.linked.status === 'posted' ? t('bankTx.linked.posted', { number: justCreated.linked.sequenceNo ?? '' }) : t('bankTx.linked.draft')}
            </span>
          </Alert>
        )}
        {justCreated !== undefined && justCreated.linked === undefined && (
          <Alert kind="ok" title={justCreated.posted === undefined ? t('bankTx.created.title') : t('bankTx.booked.title')}>
            <span data-testid="created-message">{justCreated.posted === undefined ? t('bankTx.created.body') : t('bankTx.booked.body', { number: justCreated.posted.sequenceNo ?? '' })}</span>
            {justCreated.warnings.length > 0 && (
              <ul className="stack-sm" data-testid="book-warnings">
                {justCreated.warnings.map((warning, index) => {
                  const key = `book.warning.${warning.code}`;
                  return <li key={`${warning.code}-${index}`}>{i18n.has(key) ? t(key, { line: warning.lineIndex + 1 }) : warning.message}</li>;
                })}
              </ul>
            )}
          </Alert>
        )}
        {transaction.links.length === 0 ? (
          <p className="muted">{t('bankTx.links.none')}</p>
        ) : (
          <ul className={styles['links']} aria-label={t('bankTx.links')} data-testid="tx-links">
            {transaction.links.map((link) => {
              // Older answers and test doubles may lack the list; a link then shows its one document as before.
              const documents = link.documents ?? [];
              return (
              <li key={link.entryId} className={styles['link']} data-status={link.entryStatus} data-testid="tx-link">
                <div className="cluster-between">
                  <p className="cluster">
                    <Link to="/journal/$entryId" params={{ entryId: link.entryId }}>
                      {t('bankTx.link.entry')}
                    </Link>
                    <span className={`status ${link.entryStatus === 'posted' ? 'status-posted' : link.entryStatus === 'draft' ? 'status-r-ready' : 'status-reversal'}`}>{t(`bankTx.link.status.${link.entryStatus}`)}</span>
                    <span className="num">{money(link.amount, transaction.currency)}</span>
                    {link.automatic && <AutomaticMark />}
                  </p>
                  {canWrite && (
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => setUnmatching(link)} aria-label={t('bankTx.unmatch.label', { entry: t('bankTx.link.entry') })} data-testid="unmatch">
                      {t('bankTx.unmatch')}
                    </button>
                  )}
                </div>
                {link.automatic && (
                  <p className="hint" data-testid="tx-link-automatic">
                    {t('bankAuto.detail')}{' '}
                    {link.entryStatus === 'posted' && (
                      <Link to="/journal/$entryId" params={{ entryId: link.entryId }}>
                        {t('bankAuto.detail.reverse')}
                      </Link>
                    )}
                  </p>
                )}
                {documents.length > 1 ? (
                  <div className="stack-sm" data-testid="tx-link-documents">
                    <p>
                      <strong>{t('settle.doc.title')}.</strong> {t('settle.doc.tx')}
                    </p>
                    <ul className="stack-sm" aria-label={t('settle.doc.listLabel')}>
                      {documents.map((document) => (
                        <li key={`${document.kind}-${document.id}`} data-testid="tx-link-document">
                          {document.kind === 'invoice' ? (
                            <Link to="/invoices/$invoiceId" params={{ invoiceId: document.id }}>
                              {t('bankTx.link.invoice', { number: document.number ?? '' })}
                            </Link>
                          ) : (
                            <Link to="/receipts/$receiptId" params={{ receiptId: document.id }}>
                              {document.documentNumber === null ? t('settle.doc.receiptNoNumber') : t('settle.doc.receipt', { number: document.documentNumber })}
                              {document.supplierName !== null && ` · ${document.supplierName}`}
                            </Link>
                          )}
                        </li>
                      ))}
                    </ul>
                    {link.entryStatus === 'reversed' && <p className="muted">{t('bankTx.link.reversedNote')}</p>}
                  </div>
                ) : (
                  <p>
                    {link.invoice !== null ? (
                      <Link to="/invoices/$invoiceId" params={{ invoiceId: link.invoice.id }}>
                        {t('bankTx.link.invoice', { number: link.invoice.number ?? '' })}
                      </Link>
                    ) : link.receiptId !== null ? (
                      <Link to="/receipts/$receiptId" params={{ receiptId: link.receiptId }}>
                        {t('bankTx.link.receipt')}
                      </Link>
                    ) : (
                      <span className="muted">{t('bankTx.link.none')}</span>
                    )}
                    {link.entryStatus === 'reversed' && <span className="muted"> · {t('bankTx.link.reversedNote')}</span>}
                  </p>
                )}
                {documents.length <= 1 && link.entryStatus !== 'reversed' && <SettlementHint entryId={link.entryId} />}
                {link.entryStatus === 'draft' && <DraftEntry entryId={link.entryId} focusPost={justCreated?.entryId === link.entryId} refusal={justCreated?.entryId === link.entryId ? justCreated.refusal : undefined} onChanged={() => {
                  // The button that was pressed is gone: the keyboard goes to the top of the transaction, where the new state is.
                  setJustCreated(undefined);
                  dataHeading.current?.focus({ preventScroll: true });
                }} />}
              </li>
              );
            })}
          </ul>
        )}
      </section>
      </Fragment>,
    );
  }
  // The note and the inquiries belong together. Both carry keys: they move between the two orders without being mounted again.
  const note = (
    <div key="note" id={noteId} className={styles['noteBlock']}>
      <RecordNote kind="bank_transaction" id={transaction.id} note={transaction.note ?? null} noteVersion={transaction.noteVersion ?? 0} />
    </div>
  );
  const inquiry = <InquiryPanel key="inquiry" subject={{ kind: 'bank_transaction', id: transaction.id }} />;
  if (!canMatch) blocks.push(note, inquiry);
  if (canMatch) {
    blocks.push(
      <SeriesProposalDetail key="series" transactionId={transaction.id} onBooked={(booked) => void onCreated({ transaction: booked.transaction, entry: booked.entry, warnings: [] })} />,
      <ExistingEntries key="existing-entries" transaction={transaction} onLinked={(result) => void onCreated(result, true)} />,
      <section key="suggest" className="stack" aria-labelledby={`${headingId}-suggest`}>
        <div className="cluster-between">
          <h3 id={`${headingId}-suggest`} className="h3">
            {t('bankSuggest.title')}
          </h3>
          {transaction.matchedAmount !== 0 && <p className="muted">{t('bankSuggest.remaining', { amount: money(transaction.openAmount, transaction.currency) })}</p>}
        </div>
        <Suggestions transaction={transaction} onMatched={(result) => void onCreated(result)} partText={partText} />
      </section>,
    );
    blocks.push(
      <FindDocument key="find" transaction={transaction} onMatched={(result) => void onCreated(result)} partText={partText} />,
      <BookWithoutDocument
        key={transaction.id}
        transaction={transaction}
        bankAccounts={bankAccounts}
        open={bookOpen}
        onOpenChange={setBookOpen}
        kind={bookKind}
        onKindChange={setBookKind}
        onBooked={(result) => void onCreated(result)}
      />,
    );
  }
  // Setting aside is one of the rare ways of an open movement; a movement that cannot be matched has it on its own.
  const ignoreSection = canIgnore ? (
    <section key="ignore" className="stack-sm" aria-labelledby={`${headingId}-ignore`}>
      <h3 id={`${headingId}-ignore`} className="h3">
        {t('bankIgnore.heading')}
      </h3>
      <p className="muted">{t('bankIgnore.lead')}</p>
      <div>
        <button type="button" className="btn" onClick={() => setIgnoring(true)} data-testid="ignore">
          {t('bankIgnore.button')}
        </button>
      </div>
    </section>
  ) : null;
  if (canMatch) {
    blocks.push(
      <MoreWays
        key={`more-${transaction.id}`}
        transaction={transaction}
        onClose={() => {
          // What is typed for a part payment would still apply while hidden: it goes with the group.
          setPartOpen(false);
          setPartText('');
        }}
      >
        {/* A part payment is rare and applies to money received only: the field is closed, and what was typed goes when it closes. */}
        {transaction.amount > 0 && (
          <details
            key="part"
            className={styles['partDetails']}
            open={partOpen}
            onToggle={(event) => {
              const isOpen = event.currentTarget.open;
              setPartOpen(isOpen);
              if (!isOpen) setPartText('');
            }}
            data-testid="bank-part-details"
          >
            <summary>{t('bankPart.summary')}</summary>
            <PartAmountField text={partText} onChange={setPartText} transaction={transaction} />
          </details>
        )}
        <FindEntry key={`find-entry-${transaction.id}`} transaction={transaction} onLinked={(result) => void onCreated(result, true)} />
        <SettleSection key={`settle-${transaction.id}`} transaction={transaction} onSettled={(result) => void onCreated(result)} />
        <CustomerCredit key={`credit-${transaction.id}`} transaction={transaction} />
        {ignoreSection}
      </MoreWays>,
      note,
      inquiry,
    );
  } else if (ignoreSection !== null) {
    blocks.push(ignoreSection);
  }

  return (
    <div ref={panel} className="stack-lg" data-testid="transaction-detail" data-state={transaction.state}>
      {blocks}

      <UnmatchDialog transactionId={transaction.id} link={unmatching} onClose={() => setUnmatching(undefined)} />
      <IgnoreDialog transactionId={transaction.id} open={ignoring} onClose={() => setIgnoring(false)} />
    </div>
  );
}

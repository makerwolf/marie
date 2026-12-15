import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { fetchFileBytes } from '../../api/files';
import { callCommand, type CommandOutput } from '../../api/client';
import { ApiError } from '../../api/errors';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { downloadBlob } from '../../lib/hooks';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { addressLines } from '../contacts/model';
import { FromEstimate } from '../estimates/FromEstimate';
import { EntryLines } from '../journal/JournalDetail';
import { periodName, periodParams } from '../vat/vatModel';
import { periodRefOf, useSubmittedFilings } from '../journal/lock';
import { SettlementNote } from '../journal/SettlementParts';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { DiscountTotalsRows } from './DocumentDiscount';
import { InvoiceProtocol } from './InvoiceProtocol';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import { type Doc } from './model';
import { useLayoutChoices } from '../layouts/LayoutChoice';
import { Deliveries } from '../mail/Deliveries';
import { SendAction } from '../mail/SendDialog';
import { LineText } from './LineText';
import { ReopenAction, ReopenWhy, useDownloadHint, type Detail } from './reopen';
import { RevisionHistory } from './RevisionHistory';
import { useIssuedPdfShown } from './useIssuedPdfShown';
import styles from './Invoices.module.css';

type Entry = CommandOutput<'journal.get'>;

function StatusWord({ doc }: { doc: Doc }) {
  const { t } = useI18n();
  const key = doc.type === 'cancellation' ? 'invoices.type.cancellation' : `invoices.state.${doc.status}`;
  const klass = doc.status === 'paid' || doc.status === 'settled' ? 'status-posted' : doc.status === 'cancelled' ? 'status-r-rejected' : doc.status === 'partly_paid' ? 'status-v-prepared' : 'status-draft';
  return (
    <>
      <span className={`status ${klass}`}>{t(key as 'invoices.state.paid')}</span>
      {doc.overdue && <span className="status status-r-rejected"> {t('invoices.state.overdue')}</span>}
    </>
  );
}

// --- payment -----------------------------------------------------------------------------------------------------

/** One dialog for both directions: money received (`payment`) and money paid back (`refund`, ADR-0021). The refund texts live under `refund.*`, the rest is shared. */
function PaymentDialog({ doc, onClose, mode = 'payment' }: { doc: Doc; onClose: () => void; mode?: 'payment' | 'refund' }) {
  const i18n = useI18n();
  const { locale, date } = i18n;
  const refund = mode === 'refund';
  const t = (key: string, values?: Record<string, string | number>): string => i18n.t((refund && i18n.has(`refund.${key}`) ? `refund.${key}` : `payment.${key}`) as 'payment.title', values);
  const tAny = i18n.t;
  const client = useQueryClient();
  const titleId = useId();
  const [step, setStep] = useState<'form' | 'preview' | 'done'>('form');
  const [dateText, setDateText] = useState(isoToInput(todayIso()));
  const [amountText, setAmountText] = useState(minorToInput(refund ? doc.paidAmount : doc.openAmount, locale));
  const [account, setAccount] = useState<'bank' | 'cash'>('bank');
  const [entry, setEntry] = useState<Entry | undefined>(undefined);
  const [warnings, setWarnings] = useState<CommandOutput<'invoice.record_payment'>['warnings']>([]);
  const when = parseDateText(dateText);
  const amount = parseMoneyText(amountText);
  const filings = useSubmittedFilings();

  const refresh = async (): Promise<void> => {
    for (const key of ['invoice.get', 'invoice.list', 'journal.list', 'journal.get', 'vat_return']) await client.invalidateQueries({ queryKey: ['command', key] });
    await client.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'command' && String(query.queryKey[1]).startsWith('vat_return') });
  };
  const record = useMutation({
    mutationFn: async () => {
      const day = when.ok ? when.iso : todayIso();
      const minor = amount.ok ? amount.minor : 0;
      const result = refund
        ? await callCommand('invoice.record_refund', { id: doc.id, refundDate: day, amount: minor, account })
        : await callCommand('invoice.record_payment', { id: doc.id, paymentDate: day, amount: minor, account });
      const drafted = await callCommand('journal.get', { id: result.entry.id });
      return { result, drafted };
    },
    onSuccess: async ({ result, drafted }) => {
      setEntry(drafted);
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

  const error = record.error ?? post.error;
  const periodLock = error instanceof ApiError && error.code === 'period_filed' && when.ok ? filings.data?.filings.find((filing) => filing.period.from <= when.iso && when.iso <= filing.period.to) : undefined;
  const busy = record.isPending || post.isPending || discard.isPending;
  const amountError = amount.ok ? undefined : amount.code === 'empty' ? tAny('form.required') : amount.code === 'ambiguous' ? tAny('invoice.line.price.ambiguous') : tAny('invoice.line.price.invalid');

  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        step === 'form' ? (
          <div className="cluster">
            <button type="submit" form="payment-form" className="btn btn-primary" disabled={busy || !when.ok || !amount.ok}>
              {t('toPreview')}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              {tAny('common.cancel')}
            </button>
          </div>
        ) : step === 'preview' && entry !== undefined ? (
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => post.mutate(entry.id)} data-testid="post-payment">
              {t('post')}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => discard.mutate(entry.id)}>
              {t('discard')}
            </button>
            <button type="button" className="btn btn-quiet" onClick={onClose}>
              {tAny('book.later')}
            </button>
          </div>
        ) : (
          <div className="cluster">
            {entry !== undefined && (
              <Link to="/journal/$entryId" params={{ entryId: entry.id }} className="btn" onClick={onClose}>
                {tAny('book.toEntry')}
              </Link>
            )}
            <button type="button" className="btn btn-primary" onClick={onClose}>
              {tAny('common.close')}
            </button>
          </div>
        )
      }
    >
      <div className="stack">
        <h2 id={titleId}>{step === 'form' ? t('title') : step === 'preview' ? t('preview.title') : t('done.title')}</h2>
        {step === 'form' && (
          <form
            id="payment-form"
            className="stack"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (when.ok && amount.ok) record.mutate();
            }}
          >
            {record.error !== null && (
              <div className="stack-sm">
                <ErrorNotice error={record.error} />
                {periodLock !== undefined && (
                  <p data-testid="payment-period-link">
                    <Link to="/vat/$kind/$year/$number" params={periodParams(periodRefOf(periodLock))} onClick={onClose}>
                      {tAny('lock.openPeriod', { period: periodName(i18n, periodRefOf(periodLock), periodLock.period.from) })}
                    </Link>
                  </p>
                )}
              </div>
            )}
            <DateField label={t('date')} text={dateText} onTextChange={setDateText} required />
            <div className="field">
              <label htmlFor="payment-amount">{t('amount')}</label>
              <input id="payment-amount" className="input" inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} aria-invalid={amountError === undefined ? undefined : true} style={{ maxWidth: '12rem' }} />
              <div className="hint">{t('amount.hint', { open: i18n.money(refund ? doc.paidAmount : doc.openAmount, doc.currency) })}</div>
              {amountError !== undefined && <div className="field-error">{amountError}</div>}
            </div>
            <fieldset>
              <legend>{tAny('book.account')}</legend>
              <div className="stack-sm">
                {(['bank', 'cash'] as const).map((value) => (
                  <label key={value} className="choice">
                    <input type="radio" name="payment-account" checked={account === value} onChange={() => setAccount(value)} />
                    <span>{tAny(`book.account.${value}` as 'book.account.bank')}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="hint">{t('draftNote')}</p>
          </form>
        )}
        {step === 'preview' && entry !== undefined && (
          <div className="stack">
            <Alert kind="info" live={false}>
              <span>{t('preview.lead')}</span>
            </Alert>
            {warnings.length > 0 && (
              <Alert kind="warn" title={tAny('book.warnings.title')}>
                <ul className="stack-sm" data-testid="payment-warnings">
                  {warnings.map((warning, position) => (
                    <li key={`${warning.code}-${position}`}>{i18n.has(`book.warning.${warning.code}`) ? tAny(`book.warning.${warning.code}` as 'book.warnings.title', { line: warning.lineIndex + 1 }) : warning.message}</li>
                  ))}
                </ul>
              </Alert>
            )}
            <p>
              <strong>{entry.description}</strong> · {date(entry.entryDate)}
            </p>
            <EntryLines entry={entry} />
            {post.error !== null && (
              <div className="stack-sm">
                <Alert kind="error" title={tAny('book.postFailed.title')}>
                  <span>{t('postFailed.body')}</span>
                </Alert>
                <ErrorNotice error={post.error} />
                {periodLock !== undefined && (
                  <p data-testid="payment-period-link">
                    <Link to="/vat/$kind/$year/$number" params={periodParams(periodRefOf(periodLock))} onClick={onClose}>
                      {tAny('lock.openPeriod', { period: periodName(i18n, periodRefOf(periodLock), periodLock.period.from) })}
                    </Link>
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        {step === 'done' && entry !== undefined && (
          <div className="stack">
            <Alert kind="ok" live={false}>
              <span>{t('done.body')}</span>
            </Alert>
            <EntryLines entry={entry} />
          </div>
        )}
      </div>
    </Dialog>
  );
}

// --- cancellation ------------------------------------------------------------------------------------------------

function CancelDialog({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const titleId = useId();
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const cancel = useMutation({
    mutationFn: () => callCommand('invoice.cancel', { id: doc.id, ...(reason.trim() !== '' && { reason: reason.trim() }), acknowledgedWarnings: acknowledged }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: ['command', 'invoice.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'invoice.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'number_sequence.list'] });
      onClose();
      await navigate({ to: '/invoices/$invoiceId', params: { invoiceId: result.cancellation.id } });
    },
  });
  const error = cancel.error;
  const needsAck = error instanceof ApiError && error.code === 'warnings_not_acknowledged';
  const ids = needsAck ? [...new Set(error.message.match(/[\w.:-]+@[\w.[\]:-]+/gu) ?? [])] : [];
  const hasPayments = error instanceof ApiError && error.code === 'has_payments';
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          {needsAck && ids.length > 0 ? (
            <button type="button" className="btn btn-danger" disabled={cancel.isPending} onClick={() => { setAcknowledged(ids); window.setTimeout(() => cancel.mutate(), 0); }}>
              {t('cancel.acknowledgeAndCancel')}
            </button>
          ) : (
            <button type="button" className="btn btn-danger" disabled={cancel.isPending} onClick={() => cancel.mutate()} data-testid="confirm-cancel">
              {t('cancel.confirm')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('cancel.title', { number: doc.number ?? '' })}</h2>
        <Alert kind="warn" live={false} title={t('cancel.what.title')}>
          <span>{t('cancel.what.body')}</span>
        </Alert>
        <label className="field" htmlFor="cancel-reason">
          {t('cancel.reason')}
        </label>
        <textarea id="cancel-reason" className="input" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
        {hasPayments && (
          <Alert kind="error" title={t('cancel.payments.title')}>
            <span data-testid="cancel-has-payments">{t('cancel.payments.body')}</span>
          </Alert>
        )}
        {error !== null && <ErrorNotice error={error} />}
      </div>
    </Dialog>
  );
}

// --- the issued invoice ------------------------------------------------------------------------------------------

/** What the note on a document issued in another system says: an invoice, a cancelled invoice, or a cancellation document, with or without the original PDF. */
function importedBodyKey(doc: Doc): 'invoice.imported.body' | 'invoice.imported.bodyNoPdf' | 'invoice.imported.bodyCancelled' | 'invoice.imported.bodyCancellation' | 'invoice.imported.bodyCancellationNoPdf' {
  if (doc.type === 'cancellation') return doc.pdfFileId === null ? 'invoice.imported.bodyCancellationNoPdf' : 'invoice.imported.bodyCancellation';
  if (doc.status === 'cancelled') return 'invoice.imported.bodyCancelled';
  return doc.pdfFileId === null ? 'invoice.imported.bodyNoPdf' : 'invoice.imported.body';
}

export function IssuedInvoice({ doc, detail }: { doc: Doc; detail: Detail }) {
  const i18n = useI18n();
  const { t, money, date, dateTime, percentBp } = i18n;
  const canPay = useCan('ledger:write');
  const canIssue = useCan('invoices:issue');
  const canWrite = useCan('invoices:write');
  const navigate = useNavigate();
  const [paying, setPaying] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const contact = useQuery({ ...commandQuery('contact.get', { id: doc.contactId ?? '' }, 30_000), enabled: doc.contactId !== null });
  // issued in another system: the PDF is the original, MARIE did not render it and prints no new version of it
  const imported = doc.origin === 'import';
  const [downloading, setDownloading] = useState(false);
  const [pdfShown, setPdfShown] = useIssuedPdfShown();
  const pdfRegionId = useId();
  const [downloadFailed, setDownloadFailed] = useState<unknown>(undefined);
  const layouts = useLayoutChoices();
  // The copy keeps the layout of its source while that layout still exists (ADR-0050 slice 5); without an own layout nothing is sent. A source drawn
  // with what is the standard today is not pinned: its copy follows the standard, as a new draft does.
  const sourceLayout = doc.layoutRef ?? doc.effectiveLayout?.ref ?? null;
  const keepLayout = layouts.hasOwn && layouts.exists(sourceLayout) && sourceLayout !== layouts.standardRef ? sourceLayout : null;
  const copy = useMutation({
    mutationFn: () =>
      callCommand('invoice.draft.create', {
        contactId: doc.contactId ?? '',
        ...(keepLayout !== null && { layoutRef: keepLayout }),
        language: doc.language,
        priceMode: doc.priceMode,
        ...(doc.discount !== null && { discount: doc.discount }),
        ...(doc.headerText !== null && { headerText: doc.headerText }),
        ...(doc.footerText !== null && { footerText: doc.footerText }),
        ...(doc.paymentTerms !== null && { paymentTerms: doc.paymentTerms }),
        lines: doc.lines.map((line) => ({
          name: line.name,
          ...(line.description !== null && { description: line.description }),
          quantity: line.quantity,
          unit: line.unit,
          unitPrice: line.unitPrice,
          ...(line.discountBp !== null && { discountBp: line.discountBp }),
          ...(line.discountAmount !== null && { discountAmount: line.discountAmount }),
          accountId: line.accountId,
          taxCodeKey: line.taxCodeKey,
        })),
      }),
    onSuccess: (created) => navigate({ to: '/invoices/$invoiceId', params: { invoiceId: created.id } }),
  });
  const isCancellation = doc.type === 'cancellation';
  const open = doc.status === 'issued' || doc.status === 'partly_paid';
  // An advance invoice that a final invoice settles takes no payment, refund, cancellation or reopening (the server refuses them): they are not offered, and one sentence says why.
  const settled = doc.status === 'settled';
  // A final invoice, or an ordinary invoice that deducts advance invoices in parts (ADR-0047): the block of deductions and the amount still due.
  const deducting = doc.kind === 'final' || doc.deductions.length > 0;
  const downloadHint = useDownloadHint()(detail);
  const fileName = `${doc.number ?? 'rechnung'}.pdf`;
  const download = async (): Promise<void> => {
    if (doc.pdfFileId === null) return;
    setDownloading(true);
    setDownloadFailed(undefined);
    try {
      // The explicit download: the server records it as a download, which is what makes the invoice "released" (ADR-0019).
      const { bytes } = await fetchFileBytes(doc.pdfFileId, undefined, { download: true });
      downloadBlob(fileName, new Blob([bytes], { type: 'application/pdf' }));
    } catch (error) {
      setDownloadFailed(error);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <PageHeader
        title={doc.number ?? t('invoice.view.title')}
        lead={
          <>
            <StatusWord doc={doc} />
            {doc.kind === 'advance' && (
              <span className="status status-draft" data-testid="advance-tag">
                {' '}
                {t('invoice.kind.advance')}
              </span>
            )}
            {doc.kind === 'final' && (
              <span className="status status-draft" data-testid="final-tag">
                {' '}
                {t('invoice.kind.final')}
              </span>
            )}
            <FromEstimate doc={doc} />
          </>
        }
        actions={
          <>
            {open && !isCancellation && canPay && (
              <button type="button" className="btn btn-primary" onClick={() => setPaying(true)} data-testid="record-payment">
                {t('payment.button')}
              </button>
            )}
            {(doc.status === 'partly_paid' || doc.status === 'paid') && !isCancellation && canPay && doc.paidAmount > 0 && (
              <button type="button" className="btn" onClick={() => setRefunding(true)} data-testid="record-refund">
                {t('refund.button')}
              </button>
            )}
            {doc.pdfFileId !== null && <SendAction id={doc.id} number={doc.number} kind={isCancellation ? 'cancellation' : 'invoice'} />}
            {!isCancellation && !imported && doc.status !== 'cancelled' && !settled && <ReopenAction detail={detail} doc={doc} />}
            {!isCancellation && doc.status !== 'cancelled' && !settled && canIssue && doc.contactId !== null && (
              <button type="button" className="btn" onClick={() => setCancelling(true)} data-testid="cancel-invoice">
                {t('cancel.button')}
              </button>
            )}
            {!isCancellation && canWrite && doc.contactId !== null && (
              <button type="button" className="btn" disabled={copy.isPending} onClick={() => copy.mutate()} data-testid="copy-invoice">
                {t('invoice.copy')}
              </button>
            )}
            <Link to="/invoices" className="btn btn-sm">
              {t('invoice.back')}
            </Link>
          </>
        }
      />
      {copy.error !== null && <ErrorNotice error={copy.error} />}
      <div className={styles['issued']} data-pdf={pdfShown ? 'shown' : 'hidden'}>
        <div className="stack-lg">
          {imported && (
            <Alert kind="info" live={false} title={t('invoice.imported.title')}>
              <div className="stack-sm" data-testid="imported-note">
                <span>{t(importedBodyKey(doc))}</span>
                {doc.kind === 'advance' && doc.origin === 'import' && <span data-testid="imported-advance">{t('invoice.imported.advance')}</span>}
                {doc.contactId === null && doc.status !== 'cancelled' && !isCancellation && <span data-testid="imported-no-contact">{t('invoice.imported.noContact')}</span>}
              </div>
            </Alert>
          )}
          {settled && (
            <Alert kind="info" live={false} title={t('invoice.settled.title')}>
              <div className="stack-sm" data-testid="settled-note">
                <span>{doc.settledBy?.number == null ? t('invoice.settled.bodyNoNumber') : t('invoice.settled.body', { number: doc.settledBy.number })}</span>
                {doc.settledBy !== null && (
                  <span>
                    <Link to="/invoices/$invoiceId" params={{ invoiceId: doc.settledBy.id }} data-testid="settled-by-link">
                      {t('invoice.settled.open', { number: doc.settledBy.number ?? '' })}
                    </Link>
                  </span>
                )}
              </div>
            </Alert>
          )}
          {doc.status === 'cancelled' && (
            <Alert kind="warn" live={false} title={t('invoice.cancelled.title')}>
              <span>{t('invoice.cancelled.body')}</span>
            </Alert>
          )}
          {isCancellation && (
            <Alert kind="info" live={false} title={t('invoice.cancellation.title')}>
              <span>{t(imported ? 'invoice.imported.cancellationLinks' : 'invoice.cancellation.body')}</span>
            </Alert>
          )}
          <section className="card stack" aria-labelledby="invoice-facts">
            <h2 id="invoice-facts" className="h3">
              {t('invoice.view.facts')}
            </h2>
            <dl className={styles['facts']}>
              <div>
                <dt>{t('invoice.customer')}</dt>
                <dd>
                  {doc.contactId === null ? (
                    <span>{doc.contactSnapshot?.name ?? doc.contactName}</span>
                  ) : (
                    <Link to="/contacts/$contactId" params={{ contactId: doc.contactId }}>
                      {doc.contactSnapshot?.name ?? doc.contactName}
                    </Link>
                  )}
                  {doc.contactSnapshot !== null && addressLines(doc.contactSnapshot).map((line) => <div key={line}>{line}</div>)}
                  {doc.contactSnapshot?.vatId != null && <div className="mono">{doc.contactSnapshot.vatId}</div>}
                  {imported && doc.buyerAddress !== null && (
                    <div data-testid="buyer-address" style={{ whiteSpace: 'pre-line' }}>
                      <span className="muted">{t('invoice.imported.address')}</span>
                      {'\n'}
                      {doc.buyerAddress}
                    </div>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t('invoice.issueDate')}</dt>
                <dd>{date(doc.issueDate, 'long')}</dd>
              </div>
              {doc.kind === 'advance' && doc.expectedSupply !== null ? (
                <div data-testid="expected-supply">
                  <dt>{t('invoice.view.supplyExpected')}</dt>
                  <dd>{doc.expectedSupply === 'none_agreed' ? t('invoice.view.supplyNone') : doc.serviceFrom === doc.serviceTo ? date(doc.serviceFrom) : `${date(doc.serviceFrom)} – ${date(doc.serviceTo)}`}</dd>
                </div>
              ) : (
                <div>
                  <dt>{t('invoice.view.service')}</dt>
                  <dd>{doc.serviceFrom === doc.serviceTo ? date(doc.serviceFrom) : `${date(doc.serviceFrom)} – ${date(doc.serviceTo)}`}</dd>
                </div>
              )}
              <div>
                <dt>{t('invoice.dueDate')}</dt>
                <dd>{doc.dueDate === null ? '–' : date(doc.dueDate)}</dd>
              </div>
              <div>
                <dt>{t('invoice.language')}</dt>
                <dd>{t(doc.language === 'en' ? 'invoice.language.en' : 'invoice.language.de')}</dd>
              </div>
              {doc.issuedAt !== null && (
                <div>
                  <dt>{t('invoice.view.issuedAt')}</dt>
                  <dd>{dateTime(doc.issuedAt)}</dd>
                </div>
              )}
              {doc.links.filter((link) => link.relation !== 'converted_to').map((link) => {
                const otherId = link.fromDocumentId === doc.id ? link.toDocumentId : link.fromDocumentId;
                const otherNumber = link.fromDocumentId === doc.id ? link.toNumber : link.fromNumber;
                return (
                  <div key={`${link.fromDocumentId}-${link.toDocumentId}`} data-testid="invoice-link">
                    <dt>{t(link.fromDocumentId === doc.id ? 'invoice.link.cancels' : 'invoice.link.cancelledBy')}</dt>
                    <dd>
                      <Link to="/invoices/$invoiceId" params={{ invoiceId: otherId }}>
                        {otherNumber ?? otherId}
                      </Link>
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="muted">{t('invoice.view.frozen')}</p>
            <ReopenWhy detail={detail} />
          </section>

          <section className="card stack" aria-labelledby="invoice-lines-title">
            <h2 id="invoice-lines-title" className="h3">
              {t('invoice.lines')}
            </h2>
            <div className="table-wrap" role="region" tabIndex={0} aria-label={t('invoice.lines')}>
              <table data-testid="issued-lines">
                <thead>
                  <tr>
                    <th scope="col">{t('invoice.view.pos')}</th>
                    <th scope="col">{t('invoice.line.name')}</th>
                    <th scope="col" className="num">{t('invoice.line.quantity')}</th>
                    <th scope="col" className="num">{t('invoices.col.net')}</th>
                    <th scope="col" className="num">{t('invoice.totals.tax')}</th>
                    <th scope="col" className="num">{t('invoices.col.gross')}</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.lines.map((line) => (
                    <tr key={line.position}>
                      <td>{line.position}</td>
                      <th scope="row">
                        <LineText name={line.name} description={line.description} />
                      </th>
                      <td className="num">{line.quantity} {t(`invoice.unit.${line.unit}`)}</td>
                      <td className="num">{money(line.net, doc.currency)}</td>
                      <td className="num">{money(line.tax, doc.currency)} ({percentBp(line.rateBp)})</td>
                      <td className="num">{money(line.gross, doc.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className={styles['totals']}>
              <DiscountTotalsRows doc={doc} />
              {doc.totals.byRate.map((rate) => (
                <div key={rate.taxCodeKey}>
                  <dt>{t('invoice.totals.rateOnly', { rate: percentBp(rate.rateBp) })}</dt>
                  <dd>{t('invoice.totals.rateValue', { net: money(rate.net, doc.currency), tax: money(rate.tax, doc.currency) })}</dd>
                </div>
              ))}
              <div className={styles['grand']}>
                <dt>{t('invoice.totals.gross')}</dt>
                <dd className="num" data-testid="issued-gross">{money(doc.totals.gross, doc.currency)}</dd>
              </div>
              {deducting && doc.status !== 'cancelled' && (
                <>
                  <div>
                    <dt>{t('invoice.view.deducted')}</dt>
                    <dd className="num" data-testid="issued-deducted">{money(doc.deductedAmount, doc.currency)}</dd>
                  </div>
                  <div>
                    <dt>{t('invoice.view.amountDue')}</dt>
                    <dd className="num" data-testid="issued-amount-due">{money(doc.amountDue, doc.currency)}</dd>
                  </div>
                </>
              )}
              {!isCancellation && (
                <>
                  <div>
                    <dt>{t('invoice.view.paid')}</dt>
                    <dd className="num" data-testid="issued-paid">{money(doc.paidAmount, doc.currency)}</dd>
                  </div>
                  <div>
                    <dt>{t('invoices.col.open')}</dt>
                    <dd className="num" data-testid="issued-open">{money(doc.openAmount, doc.currency)}</dd>
                  </div>
                </>
              )}
            </dl>
            {deducting && (
              <section className="stack-sm" aria-labelledby="deductions-title" data-testid="deductions">
                <h3 id="deductions-title" className="h3">
                  {t('invoice.view.deductions')}
                </h3>
                {doc.deductions.length === 0 ? (
                  <p className="muted">{t('invoice.view.advancesNone')}</p>
                ) : (
                  <dl className={`${styles['totals']} ${styles['deductRows']}`}>
                    {doc.deductions.map((row) => (
                      <div key={`${row.advanceInvoiceId}-${row.rateBp}`} data-testid="deduction-row">
                        <dt>
                          {t('invoice.kind.advance')}{' '}
                          <Link to="/invoices/$invoiceId" params={{ invoiceId: row.advanceInvoiceId }}>
                            {row.advanceNumber ?? row.advanceInvoiceId}
                          </Link>{' '}
                          {t('invoice.view.deductions.row', { date: date(row.advanceIssueDate), rate: percentBp(row.rateBp) })}
                        </dt>
                        <dd>{t('invoice.final.deduct.rowValue', { net: money(row.net, doc.currency), tax: money(row.tax, doc.currency) })}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {doc.status === 'paid' && doc.payments.length === 0 && doc.amountDue === 0 && <p>{t('invoice.view.coveredByAdvance')}</p>}
              </section>
            )}
            {doc.kind === 'advance' && doc.deductedBy.length > 0 && (
              <section className="stack-sm" aria-labelledby="deducted-by-title" data-testid="deducted-by">
                <h3 id="deducted-by-title" className="h3">
                  {t('invoice.view.deductedBy')}
                </h3>
                <dl className={`${styles['totals']} ${styles['deductRows']}`}>
                  {doc.deductedBy.map((entry) => (
                    <div key={entry.documentId} data-testid="deducted-by-row">
                      <dt>
                        <Link to="/invoices/$invoiceId" params={{ invoiceId: entry.documentId }}>
                          {t('invoice.view.deductedBy.invoice', { number: entry.number ?? entry.documentId })}
                        </Link>
                      </dt>
                      <dd className="num">{money(entry.gross, doc.currency)}</dd>
                    </div>
                  ))}
                  {doc.creditLeft !== null && (
                    <div className={styles['grand']}>
                      <dt>{t('invoice.view.creditLeft')}</dt>
                      <dd className="num" data-testid="credit-left">{money(doc.creditLeft.gross, doc.currency)}</dd>
                    </div>
                  )}
                </dl>
                <p className="hint">{t('invoice.view.creditLeft.hint')}</p>
              </section>
            )}
            {doc.kind === 'advance' && doc.deductedBy.length === 0 && doc.creditLeft !== null && doc.creditLeft.gross > 0 && (
              <p className="muted" data-testid="credit-left-only">
                {t('invoice.view.creditLeft.only', { amount: money(doc.creditLeft.gross, doc.currency) })}
              </p>
            )}
            {(doc.legalNotes ?? []).length > 0 && (
              <div className="stack-sm">
                {(doc.legalNotes ?? []).map((note) => (
                  <p key={note.key} lang={doc.language === 'en' ? 'en' : 'de-AT'}>
                    {note.texts[doc.language] ?? Object.values(note.texts)[0]}
                    {note.wordingNeedsReview && <span className="muted"> ({t('invoice.notes.review')})</span>}
                  </p>
                ))}
              </div>
            )}
          </section>

          {!isCancellation && (
            <section className="card stack" aria-labelledby="payments-title">
              <h2 id="payments-title" className="h3">
                {t('payment.list.title')}
              </h2>
              {doc.payments.length === 0 ? (
                <p className="muted">{t('payment.list.none')}</p>
              ) : (
                <div className="table-wrap" role="region" tabIndex={0} aria-label={t('payment.list.title')}>
                  <table data-testid="payments">
                    <thead>
                      <tr>
                        <th scope="col">{t('payment.date')}</th>
                        <th scope="col" className="num">{t('payment.amount')}</th>
                        <th scope="col">{t('book.account')}</th>
                        <th scope="col">{t('invoices.col.status')}</th>
                        <th scope="col">{t('payment.entry')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {doc.payments.map((payment) => (
                        <tr key={payment.id} data-payment-state={payment.state}>
                          <td>{date(payment.paymentDate)}</td>
                          <td className="num">{money(payment.amount, doc.currency)}</td>
                          <td>{t(`book.account.${payment.role}`)}</td>
                          <td>{t(`payment.state.${payment.state}`)}</td>
                          <td>
                            <Link to="/journal/$entryId" params={{ entryId: payment.journalEntryId }}>
                              {t('payment.entry.open')}
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {doc.payments.filter((payment) => payment.state !== 'reversed').slice(0, 20).map((payment) => (
                <SettlementNote key={payment.id} entryId={payment.journalEntryId} self={{ invoiceId: doc.id }} />
              ))}
            </section>
          )}
          <Deliveries deliveries={detail.deliveries} showRevision />
          {contact.isError && <ErrorNotice error={contact.error} />}
        </div>

        <div className={styles['issuedPdf']} data-pdf={pdfShown ? 'shown' : 'hidden'}>
          {doc.pdfFileId === null ? (
            <p className="muted">{t('invoice.view.noPdf')}</p>
          ) : (
            <div className="stack-sm" style={pdfShown ? { height: '100%' } : undefined}>
              <div className={pdfShown ? 'cluster' : 'stack-sm'}>
                <button type="button" className="btn" disabled={downloading} onClick={() => void download()} data-testid="download-pdf">
                  <Icon name="download" />
                  <span>{t('invoice.view.download')}</span>
                </button>
                <button type="button" className="btn" aria-expanded={pdfShown} aria-controls={pdfRegionId} onClick={() => setPdfShown(!pdfShown)} data-testid="toggle-pdf">
                  {pdfShown ? t('invoice.preview.hide') : t('invoice.preview.show')}
                </button>
                <span className="muted">{imported ? t('invoice.imported.noXml') : doc.embeddedXml ? t('invoice.view.xml') : (doc.xmlSkippedReason ?? t('invoice.view.noXml'))}</span>
              </div>
              {downloadHint !== undefined && (
                <p className="muted" data-testid="download-hint">
                  {downloadHint}
                </p>
              )}
              {downloadFailed !== undefined && <ErrorNotice error={downloadFailed} />}
              <div id={pdfRegionId} style={{ flex: 1, minHeight: 0 }}>
                {pdfShown && <DocumentViewer fileId={doc.pdfFileId} mimeType="application/pdf" fileName={fileName} />}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="stack-lg" style={{ marginTop: 'var(--space-5)' }}>
        <InquiryPanel subject={{ kind: 'invoice', id: doc.id }} />
        {!imported && <RevisionHistory detail={detail} />}
        <InvoiceProtocol invoiceId={doc.id} />
      </div>
      {paying && <PaymentDialog doc={doc} onClose={() => setPaying(false)} />}
      {refunding && <PaymentDialog doc={doc} mode="refund" onClose={() => setRefunding(false)} />}
      {cancelling && <CancelDialog doc={doc} onClose={() => setCancelling(false)} />}
    </>
  );
}

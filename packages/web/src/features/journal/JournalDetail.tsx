import { Link } from '@tanstack/react-router';
import { useId, useRef, useState } from 'react';
import { useCan } from '../../api/hooks';
import { usePaletteItems } from '../../app/palette';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import { NoteJump } from '../notes/NoteJump';
import { ReceiptNotes, useReceiptNotes } from '../notes/ReceiptNotes';
import { RecordNote } from '../notes/RecordNote';
import { EntryLines, invoicesOf, receiptsOf, sourceKeyOf } from './EntryLines';
import { EntryPaymentFacts } from './EntryPayment';
import styles from './Journal.module.css';
import { EntryLock } from './lock';
import { ReverseDialog } from './ReverseDialog';
import { SettlementBlock, useEntryDocuments } from './SettlementParts';
import { StatusBadge, useAccounts, useEntry, type Entry } from './shared';

/** For support: the keys and ids that screens do not show. Closed by default. */
function TechnicalDetails({ entry }: { entry: Entry }) {
  const { t } = useI18n();
  const accounts = useAccounts();
  const byId = new Map(accounts.data?.accounts.map((account) => [account.id, account]));
  return (
    <details className={styles['technical']}>
      <summary>{t('journal.technical')}</summary>
      <dl className={styles['facts']}>
        <dt>{t('journal.technical.entry')}</dt>
        <dd className="mono">{entry.id}</dd>
        {entry.lines.map((line, index) => (
          <div key={`${line.accountId}-${index}`} className={styles['technicalLine']}>
            <dt>{t('journal.technical.line', { number: index + 1 })}</dt>
            <dd className="mono">
              {byId.get(line.accountId)?.key ?? line.accountId}
              {line.tax !== undefined && ` · ${line.tax.code}`}
              {line.receiptId !== undefined && ` · ${line.receiptId}`}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function JournalDetail({ entryId }: { entryId: string }) {
  const { t, date, dateTime } = useI18n();
  const entry = useEntry(entryId);
  const canPost = useCan('ledger:post');
  const [reversing, setReversing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const reversedBy = useRef<HTMLAnchorElement>(null);
  const notesId = useId();
  const carriedReceipts = entry.data === undefined ? [] : receiptsOf(entry.data);
  const receiptNotes = useReceiptNotes(carriedReceipts);
  // The payment of an invoice of a closed year carries no invoice id on its lines; only the server knows the archived invoice (ADR-0067).
  const documents = useEntryDocuments(entryId).data;
  const archived = documents?.archivedInvoices ?? [];
  const linked = (documents?.bankTransactions?.length ?? 0) > 0;
  // Only a posted entry that is no reversal and has not been reversed offers the action.
  const canReverse = canPost && entry.data !== undefined && entry.data.status === 'posted' && entry.data.reversesEntryId === null && entry.data.reversedByEntryId === null;
  usePaletteItems(
    'journal-reverse',
    canReverse ? [{ id: 'action:journal.reverse', group: 'action', label: t('reverse.palette'), keywords: 'Storno stornieren reverse journal.reverse', run: () => setReversing(true) }] : [],
  );

  if (entry.isError) {
    return (
      <>
        <PageHeader title={t('journal.detail.title')} />
        <div className="stack">
          <ErrorNotice error={entry.error} />
          <p>
            <Link to="/journal">{t('journal.back')}</Link>
          </p>
        </div>
      </>
    );
  }
  if (entry.data === undefined) {
    return (
      <>
        <PageHeader title={t('journal.detail.title')} />
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </>
    );
  }
  const data = entry.data;
  const title = data.sequenceNo === null ? t('journal.detail.draft') : t('journal.detail.numbered', { number: data.sequenceNo });
  return (
    <>
      <PageHeader title={title} lead={data.description === '' ? t('journal.noDescription') : data.description} mark={<NoteJump text={data.note?.text ?? receiptNotes[0]?.text} target={notesId} />} actions={
          <>
            {canReverse && (
              <button ref={button} type="button" className="btn btn-sm" onClick={() => setReversing(true)} data-testid="reverse-open">
                {t('reverse.button')}
              </button>
            )}
            <Link to="/journal" className="btn btn-sm">
              {t('journal.back')}
            </Link>
          </>
        }
      />
      <dl className={styles['facts']}>
        <dt>{t('journal.col.date')}</dt>
        <dd>{date(data.entryDate, 'long')}</dd>
        <dt>{t('journal.col.status')}</dt>
        <dd>
          <StatusBadge entry={data} />
        </dd>
        <dt>{t('journal.fact.source')}</dt>
        <dd>
          {t(sourceKeyOf(data.sourceType, linked))}
          {receiptsOf(data).length === 1 && (
            <>
              {' · '}
              <Link to="/receipts/$receiptId" params={{ receiptId: receiptsOf(data)[0] as string }}>
                {t('journal.receipt.open')}
              </Link>
            </>
          )}
        </dd>
        {invoicesOf(data).length > 0 && (
          <>
            <dt>{t('journal.invoice.label')}</dt>
            <dd>
              {invoicesOf(data).map((invoiceId) => (
                <Link key={invoiceId} to="/invoices/$invoiceId" params={{ invoiceId }} data-testid="entry-invoice-link">
                  {t('journal.invoice.open')}
                </Link>
              ))}
            </dd>
          </>
        )}
        {archived.length > 0 && (
          <>
            <dt>{t('journal.archivedInvoice.label')}</dt>
            <dd>
              {archived.map((invoice) => (
                <div key={invoice.id}>
                  <Link to="/invoices/archive/$archivedId" params={{ archivedId: invoice.id }} data-testid="entry-archive-link">
                    {invoice.number ?? t('archive.noNumber')}
                  </Link>
                  {invoice.customerName !== null && ` · ${invoice.customerName}`}
                </div>
              ))}
            </dd>
          </>
        )}
        <EntryPaymentFacts entry={data} />
        {data.postedAt !== null && (
          <>
            <dt>{t('journal.fact.postedAt')}</dt>
            <dd>{dateTime(data.postedAt)}</dd>
          </>
        )}
        {data.reversesEntryId !== null && (
          <>
            <dt>{t('journal.fact.reverses')}</dt>
            <dd>
              <Link to="/journal/$entryId" params={{ entryId: data.reversesEntryId }}>
                {t('journal.fact.reverses.open')}
              </Link>
            </dd>
          </>
        )}
        {data.reversedByEntryId !== null && (
          <>
            <dt>{t('journal.fact.reversedBy')}</dt>
            <dd>
              <Link ref={reversedBy} to="/journal/$entryId" params={{ entryId: data.reversedByEntryId }} data-testid="reversed-by-link">
                {t('journal.fact.reversedBy.open')}
              </Link>
            </dd>
          </>
        )}
      </dl>
      <EntryLock entry={data} />
      <SettlementBlock entryId={entryId} />
      <EntryLines entry={data} />
      <div className={styles['below']}>
        <div id={notesId} className={styles['notes']}>
          <RecordNote kind="journal_entry" id={entryId} note={data.note ?? null} noteVersion={data.noteVersion ?? 0} />
          <ReceiptNotes notes={receiptNotes} several={carriedReceipts.length > 1} />
        </div>
        <InquiryPanel subject={{ kind: 'journal_entry', id: entryId }} />
      </div>
      <TechnicalDetails entry={data} />
      {reversing && (
        <ReverseDialog
          entryId={entryId}
          onClose={(reversalId) => {
            setReversing(false);
            // After a reversal the button is gone: focus goes to the link to the reversal, as it would to the button after a cancel.
            if (reversalId !== undefined) requestAnimationFrame(() => reversedBy.current?.focus());
            else requestAnimationFrame(() => button.current?.focus());
          }}
        />
      )}
    </>
  );
}

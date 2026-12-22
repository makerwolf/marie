import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useCan } from '../../api/hooks';
import { usePaletteItems } from '../../app/palette';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import styles from './Journal.module.css';
import { EntryLock } from './lock';
import { ReverseDialog } from './ReverseDialog';
import { SettlementBlock, useEntryDocuments } from './SettlementParts';
import { StatusBadge, useAccounts, useEntry, type Entry } from './shared';
import { useTaxCodeNames } from './taxNames';

type Line = Entry['lines'][number];

/** The receipts an entry's lines belong to, once each, in order. One receipt: it is shown in the entry's header; several: per line. */
export function receiptsOf(entry: Pick<Entry, 'lines'>): string[] {
  return [...new Set(entry.lines.flatMap((line) => (line.receiptId === undefined ? [] : [line.receiptId])))];
}

/** The invoices an entry's lines belong to (the payment of an invoice carries its id on every line). */
export function invoicesOf(entry: Pick<Entry, 'lines'>): string[] {
  return [...new Set(entry.lines.flatMap((line) => (line.documentId === undefined ? [] : [line.documentId])))];
}

function TaxCell({ line, entryDate, nameOf }: { line: Line; entryDate: string; nameOf: (key: string, date: string) => string | undefined }) {
  const { t, percentBp, money, date } = useI18n();
  if (line.tax === undefined) return <span className="muted">–</span>;
  const { tax } = line;
  const name = nameOf(tax.code, tax.pointDate ?? entryDate);
  return (
    <div className={styles['tax']}>
      <span title={tax.code}>
        {name ?? percentBp(tax.rateBp)}
        {name !== undefined && !name.includes('%') && ` · ${percentBp(tax.rateBp)}`}
      </span>
      <span className={styles['taxPair']}>
        <span>{t('journal.tax.base')}</span> <span className="num">{money(tax.baseAmount, line.currency)}</span>
      </span>
      <span className={styles['taxPair']}>
        <span>{t('journal.tax.amount')}</span> <span className="num">{money(tax.amount, line.currency)}</span>
      </span>
      {tax.pointDate !== undefined && (
        <span className={styles['taxPair']}>
          <span>{t('journal.tax.pointDate')}</span> <span className="num">{date(tax.pointDate)}</span>
        </span>
      )}
    </div>
  );
}

/** The amount in the currency of the document, for a line that was converted (ADR-0026): a secondary detail below the booked figure. */
function OriginalAmount({ line }: { line: Line }) {
  const { t, money } = useI18n();
  if (line.original === undefined) return null;
  return (
    <div className="muted" data-testid="line-original">
      {t('journal.line.original', { amount: money(Math.abs(line.original.amount), line.original.currency) })}
    </div>
  );
}

/**
 * The lines of an entry: accounts and tax codes by name (their keys are in the tooltip and in the technical details of the
 * entry page, for support), debit and credit, tax. The receipt column appears only when the lines belong to different receipts;
 * with one receipt the entry's header carries the link once.
 */
export function EntryLines({ entry }: { entry: Entry }) {
  const i18n = useI18n();
  const { t, money } = i18n;
  const accounts = useAccounts();
  const nameOf = useTaxCodeNames(i18n, entry.lines.flatMap((line) => (line.tax === undefined ? [] : [line.tax.pointDate ?? entry.entryDate])));
  const byId = new Map(accounts.data?.accounts.map((account) => [account.id, account]));
  const perLineReceipts = receiptsOf(entry).length > 1;
  const totals = new Map<string, { debit: number; credit: number }>();
  for (const line of entry.lines) {
    const total = totals.get(line.currency) ?? { debit: 0, credit: 0 };
    if (line.amount > 0) total.debit += line.amount;
    else total.credit += -line.amount;
    totals.set(line.currency, total);
  }
  return (
    <div className={`table-wrap ${styles['linesWrap']}`} role="region" tabIndex={0} aria-label={t('journal.lines.caption')}>
      <table className={styles['lines']}>
        <caption className="visually-hidden">{t('journal.lines.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('journal.col.account')}</th>
            <th scope="col" className="num">
              {t('journal.col.debit')}
            </th>
            <th scope="col" className="num">
              {t('journal.col.credit')}
            </th>
            <th scope="col">{t('journal.col.tax')}</th>
            {perLineReceipts && <th scope="col">{t('journal.col.receipt')}</th>}
          </tr>
        </thead>
        <tbody>
          {entry.lines.map((line, index) => {
            const account = byId.get(line.accountId);
            return (
              <tr key={`${line.accountId}-${index}`}>
                <th scope="row">
                  {account === undefined ? <span className="muted">{accounts.isPending ? t('common.loading') : t('journal.account.unknown')}</span> : <span title={account.key}>{account.name}</span>}
                  {line.purpose === 'private_share' && (
                    <strong data-testid="private-share-row"> · {t('journal.purpose.private_share')}</strong>
                  )}
                </th>
                <td className="num" data-label={t('journal.col.debit')}>
                  {line.amount > 0 ? money(line.amount, line.currency) : ''}
                  {line.amount > 0 && <OriginalAmount line={line} />}
                </td>
                <td className="num" data-label={t('journal.col.credit')}>
                  {line.amount < 0 ? money(-line.amount, line.currency) : ''}
                  {line.amount < 0 && <OriginalAmount line={line} />}
                </td>
                <td {...(line.tax === undefined && { className: styles['noTax'] })}>
                  <TaxCell line={line} entryDate={entry.entryDate} nameOf={nameOf} />
                </td>
                {perLineReceipts && (
                  <td {...(line.receiptId === undefined && { className: styles['noTax'] })}>
                    {line.receiptId === undefined ? (
                      <span className="muted">–</span>
                    ) : (
                      <Link to="/receipts/$receiptId" params={{ receiptId: line.receiptId }}>
                        {t('journal.receipt.open')}
                      </Link>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          {[...totals].map(([currency, total]) => (
            <tr key={currency} className={styles['sum']}>
              <th scope="row">{t('journal.total', { currency })}</th>
              <td className="num" data-label={t('journal.col.debit')}>
                {money(total.debit, currency)}
              </td>
              <td className="num" data-label={t('journal.col.credit')}>
                {money(total.credit, currency)}
              </td>
              <td colSpan={perLineReceipts ? 2 : 1} />
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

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
  // The payment of an invoice of a closed year carries no invoice id on its lines; only the server knows the archived invoice (ADR-0067).
  const archived = useEntryDocuments(entryId).data?.archivedInvoices ?? [];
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
      <PageHeader title={title} lead={data.description === '' ? t('journal.noDescription') : data.description} actions={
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
          {t(`journal.source.${data.sourceType}`)}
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
      <InquiryPanel subject={{ kind: 'journal_entry', id: entryId }} />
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

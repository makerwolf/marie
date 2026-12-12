import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { commandQuery, useSession } from '../../api/hooks';
import type { CommandOutput } from '../../api/client';
import { useI18n, type Translator } from '../../i18n';
import { useAccounts } from './shared';

export type EntryDocuments = CommandOutput<'journal.documents'>;

/** What an entry is made of (`journal.documents`). A page that cannot read it (no scope, an error) simply shows no settlement. */
export function useEntryDocuments(entryId: string | null | undefined) {
  return useQuery({ ...commandQuery('journal.documents', { id: entryId ?? '' }, 30_000), enabled: entryId !== null && entryId !== undefined, retry: false });
}

export const isSettlement = (documents: EntryDocuments | undefined): documents is EntryDocuments => documents?.settlement === true;

/** The documents of a settlement in words, for the reversal dialog and the notes: "Rechnung RE-1, Beleg ER-9". */
export function documentNames(i18n: Translator, documents: EntryDocuments, except?: { invoiceId?: string; receiptId?: string }): string[] {
  const names: string[] = [];
  for (const invoice of documents.invoices ?? []) if (invoice.id !== except?.invoiceId) names.push(i18n.t('settle.doc.invoice', { number: invoice.number ?? '–' }));
  for (const receipt of documents.receipts ?? []) {
    if (receipt.id !== except?.receiptId) names.push(receipt.documentNumber === null ? i18n.t('settle.doc.receiptNoNumber') : i18n.t('settle.doc.receipt', { number: receipt.documentNumber }));
  }
  return names;
}

function InvoiceItem({ invoice }: { invoice: NonNullable<EntryDocuments['invoices']>[number] }) {
  const { t, money } = useI18n();
  const currency = useSession().organization.baseCurrency;
  return (
    <li data-testid="settle-doc-invoice">
      <Link to="/invoices/$invoiceId" params={{ invoiceId: invoice.id }}>
        {t('settle.doc.invoice', { number: invoice.number ?? '–' })}
      </Link>
      {invoice.contactName !== null && ` · ${invoice.contactName}`}
      {' · '}
      {t(invoice.kind === 'refund' ? 'settle.entry.refund' : 'settle.entry.payment', { amount: money(invoice.amount, currency) })}
    </li>
  );
}

function ReceiptItem({ receipt }: { receipt: NonNullable<EntryDocuments['receipts']>[number] }) {
  const { t, money } = useI18n();
  const currency = useSession().organization.baseCurrency;
  return (
    <li data-testid="settle-doc-receipt">
      <Link to="/receipts/$receiptId" params={{ receiptId: receipt.id }}>
        {receipt.documentNumber === null ? t('settle.doc.receiptNoNumber') : t('settle.doc.receipt', { number: receipt.documentNumber })}
      </Link>
      {receipt.supplierName !== null && ` · ${receipt.supplierName}`}
      {receipt.grossTotal !== null && ` · ${money(receipt.grossTotal, currency)}`}
      {receipt.direction === 'income' && ` · ${t('settle.entry.income')}`}
    </li>
  );
}

/** The journal entry page: every part of a settlement, linked. Nothing for an entry that is no settlement. */
export function SettlementBlock({ entryId }: { entryId: string }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const documents = useEntryDocuments(entryId);
  const accounts = useAccounts();
  // The movements carry no currency of their own: the entry of a settlement is in the base currency.
  const currency = useSession().organization.baseCurrency;
  if (!isSettlement(documents.data)) return null;
  const data = documents.data;
  const byId = new Map((accounts.data?.accounts ?? []).map((account) => [account.id, account]));
  return (
    <section className="card stack" aria-labelledby="settlement-title" data-testid="settlement-block">
      <h2 id="settlement-title" className="h3">
        {t('settle.entry.title')}
      </h2>
      <p>{t('settle.entry.lead')}</p>
      {(data.invoices ?? []).length > 0 && (
        <div className="stack-sm">
          <h3 className="h4">{t('settle.entry.invoices')}</h3>
          <ul className="stack-sm">
            {(data.invoices ?? []).map((invoice) => (
              <InvoiceItem key={`${invoice.id}-${invoice.kind}`} invoice={invoice} />
            ))}
          </ul>
        </div>
      )}
      {(data.receipts ?? []).length > 0 && (
        <div className="stack-sm">
          <h3 className="h4">{t('settle.entry.receipts')}</h3>
          <ul className="stack-sm">
            {(data.receipts ?? []).map((receipt) => (
              <ReceiptItem key={receipt.id} receipt={receipt} />
            ))}
          </ul>
        </div>
      )}
      {(data.bankTransactions ?? []).length > 0 && (
        <div className="stack-sm">
          <h3 className="h4">{t('settle.entry.bank')}</h3>
          <ul className="stack-sm">
            {(data.bankTransactions ?? []).map((transaction) => (
              <li key={transaction.id} data-testid="settle-doc-bank">
                <Link to="/bank" search={{ account: transaction.bankAccountId, tx: transaction.id }}>
                  {t('reverse.effect.bank', { date: date(transaction.bookingDate), amount: money(transaction.amount, transaction.currency) })}
                </Link>
                {` · ${t('settle.entry.linked', { amount: money(transaction.linkedAmount, transaction.currency) })}`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.movements.length > 0 && (
        <div className="stack-sm">
          <h3 className="h4">{t('settle.entry.movements')}</h3>
          <ul className="stack-sm">
            {data.movements.map((movement) => (
              <li key={movement.accountId} data-testid="settle-doc-movement">
                {byId.get(movement.accountId)?.name ?? movement.accountId}
                {' · '}
                {t(movement.amount >= 0 ? 'settle.entry.debit' : 'settle.entry.credit', { amount: money(Math.abs(movement.amount), currency) })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * On the page of an invoice or a receipt: this payment or booking belongs to a settlement; the other documents are listed with links.
 * `self` is the document of the page, left out of the list. Nothing for an entry that is no settlement.
 */
export function SettlementNote({ entryId, self }: { entryId: string | null | undefined; self?: { invoiceId?: string; receiptId?: string } }) {
  const i18n = useI18n();
  const { t } = i18n;
  const documents = useEntryDocuments(entryId);
  if (entryId === null || entryId === undefined || !isSettlement(documents.data)) return null;
  const data = documents.data;
  const invoices = (data.invoices ?? []).filter((invoice) => invoice.id !== self?.invoiceId);
  const receipts = (data.receipts ?? []).filter((receipt) => receipt.id !== self?.receiptId);
  return (
    <div className="stack-sm" data-testid="settlement-note">
      <p>
        <strong>{t('settle.doc.title')}.</strong> {t('settle.page.note')}
      </p>
      {invoices.length + receipts.length > 0 && (
        <>
          <p>{t('settle.page.others')}</p>
          <ul className="stack-sm">
            {invoices.map((invoice) => (
              <InvoiceItem key={`${invoice.id}-${invoice.kind}`} invoice={invoice} />
            ))}
            {receipts.map((receipt) => (
              <ReceiptItem key={receipt.id} receipt={receipt} />
            ))}
          </ul>
        </>
      )}
      <p>
        <Link to="/journal/$entryId" params={{ entryId }}>
          {t('settle.page.open')}
        </Link>
      </p>
    </div>
  );
}

/** On a bank link with one document at most: still a settlement when a movement without a document is part of the entry (a fee). */
export function SettlementHint({ entryId }: { entryId: string }) {
  const { t } = useI18n();
  const documents = useEntryDocuments(entryId);
  if (!isSettlement(documents.data)) return null;
  return (
    <p data-testid="tx-link-settlement">
      <strong>{t('settle.doc.title')}.</strong> {t('settle.doc.tx')}{' '}
      <Link to="/journal/$entryId" params={{ entryId }}>
        {t('settle.page.open')}
      </Link>
    </p>
  );
}

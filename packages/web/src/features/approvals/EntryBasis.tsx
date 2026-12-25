import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { ApiError } from '../../api/errors';
import { commandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { useNearViewport } from '../../lib/useNearViewport';
import { Alert, ErrorNotice } from '../../ui/Alert';
import bank from '../bank/Bank.module.css';
import { DocumentActions, DocumentFacts, DocumentPreview, Facts, keyOf, type KnownDocument } from '../bank/DocumentParts';
import { receiptsOf } from '../journal/EntryLines';
import { documentPartOf, expectsLink, leavesRest, unlinkedAccounts } from '../journal/EntryPayment';
import { useEntryDocuments, type EntryDocuments } from '../journal/SettlementParts';
import { useAccounts, type Entry } from '../journal/shared';
import styles from './Approvals.module.css';

type Transaction = NonNullable<EntryDocuments['bankTransactions']>[number];
type ArchivedInvoice = NonNullable<EntryDocuments['archivedInvoices']>[number];

/** The documents the entry names, in the order receipts, invoices; a list the person may not read counts as empty here. */
function knownOf(documents: EntryDocuments, currency: string): KnownDocument[] {
  return [
    ...(documents.receipts ?? []).map((receipt) => ({ kind: 'receipt' as const, id: receipt.id, number: receipt.documentNumber, name: receipt.supplierName, date: null, currency })),
    ...(documents.invoices ?? []).map((invoice) => ({ kind: 'invoice' as const, id: invoice.id, number: invoice.number, name: invoice.contactName, date: null, currency })),
  ];
}

/** What is missing or does not fit, for a request that still waits. Says nothing about a part the person may not read, or that is not read yet. */
function Notices({ entry, documents }: { entry: Entry; documents: EntryDocuments }) {
  const { t, money, date } = useI18n();
  const base = useSession().organization.baseCurrency;
  const accounts = useAccounts();
  const receipts = documents.receipts;
  const read = useQueries({ queries: (receipts ?? []).map((receipt) => commandQuery('receipt.get', { id: receipt.id })) });
  const transactions = documents.bankTransactions;

  const stray = receipts !== null && receiptsOf(entry).some((id) => !receipts.some((receipt) => receipt.id === id));
  const kinds = new Map((accounts.data?.accounts ?? []).map((account) => [account.id, account.kind]));
  const noDocument =
    !stray &&
    receipts !== null &&
    receipts.length === 0 &&
    documents.invoices !== null &&
    documents.invoices.length === 0 &&
    (documents.archivedInvoices ?? []).length === 0 &&
    entry.sourceType === 'manual' &&
    entry.lines.some((line) => kinds.get(line.accountId) === 'income' || kinds.get(line.accountId) === 'expense');

  // One receipt, one movement, both in the base currency: what the movement leaves for the receipt is what the receipt asks for.
  const receipt = receipts?.length === 1 && (documents.invoices?.length ?? 0) === 0 && (documents.archivedInvoices?.length ?? 0) === 0 ? read[0]?.data : undefined;
  const movement = transactions?.length === 1 ? transactions[0] : undefined;
  let mismatch: { movement: number; receipt: number } | undefined;
  if (receipt !== undefined && movement !== undefined && receipt.paidTotal !== null && (receipt.currency ?? base) === base && movement.currency === base) {
    const part = Math.abs(documentPartOf(documents, movement));
    const asked = Math.abs(receipt.paidTotal);
    if (part !== asked) mismatch = { movement: part, receipt: asked };
  }

  return (
    <>
      {stray && (
        <Alert kind="warn" live={false}>
          <span>{t('approvals.basis.stray')}</span>
        </Alert>
      )}
      {noDocument && (
        <Alert kind="warn" live={false}>
          <span>{t(transactions === null ? 'approvals.basis.noDocument.document' : transactions.length > 0 ? 'approvals.basis.noDocument.movement' : 'approvals.basis.noDocument.nothing')}</span>
        </Alert>
      )}
      {read.map((query) =>
        query.data === undefined || query.data.files.length > 0 ? null : (
          <Alert key={query.data.id} kind="warn" live={false} {...(read.length > 1 && { title: query.data.documentNumber ?? t('approvals.basis.noNumber') })}>
            <span>{t('approvals.basis.noFile')}</span>
          </Alert>
        ),
      )}
      {leavesRest(documents) &&
        transactions?.map((transaction) =>
          transaction.openAmount === 0 ? null : (
            <Alert key={transaction.id} kind="warn" live={false} title={t('entryPayment.rest', { amount: money(Math.abs(transaction.openAmount), transaction.currency) })}>
              <span>{t((receipts?.length ?? 0) > 0 ? 'entryPayment.rest.body' : 'approvals.basis.restBody')}</span>
            </Alert>
          ),
        )}
      {transactions !== null &&
        expectsLink(entry) &&
        unlinkedAccounts(documents).map((account) => {
          const through = account.lastBookingDate;
          if (through === null) return null;
          const early = through < entry.entryDate;
          return (
            <Alert key={account.id} kind={early ? 'info' : 'warn'} live={false} title={t('entryPayment.noMovement')}>
              <span>
                {t('entryPayment.noMovement.body', { account: account.name, date: date(entry.entryDate) })}{' '}
                {t(early ? 'entryPayment.noMovement.early' : 'approvals.basis.noMovement.choose', { through: date(through) })}
              </span>
            </Alert>
          );
        })}
      {mismatch !== undefined && (
        <Alert kind="warn" live={false} title={t('approvals.basis.mismatch.title')}>
          <span>{t('approvals.basis.mismatch.body', { movement: money(mismatch.movement, base), receipt: money(mismatch.receipt, base) })}</span>
        </Alert>
      )}
    </>
  );
}

function Movement({ transaction, several }: { transaction: Transaction; several: boolean }) {
  const { t, money, date } = useI18n();
  const open = t('approvals.basis.openMovement');
  return (
    <div className="stack-sm" data-testid="basis-movement">
      <h4 className={styles['subhead']}>{t('approvals.basis.title.movement')}</h4>
      <Facts
        rows={[
          [t('approvals.basis.account'), transaction.bankAccountName],
          [t('bankTx.bookingDate'), date(transaction.bookingDate)],
          [t('approvals.basis.amount'), <span key="a" className="num">{money(transaction.amount, transaction.currency)}</span>],
          [t('bankTx.counterparty'), transaction.counterpartyName === null ? null : <span className={bank['plain']}>{transaction.counterpartyName}</span>],
          [t('bankTx.iban'), transaction.counterpartyIban === null ? null : <span className={`mono ${bank['plain']}`}>{transaction.counterpartyIban}</span>],
          [t('approvals.basis.text'), transaction.remittance === null ? null : <span className={bank['plain']}>{transaction.remittance}</span>],
        ]}
      />
      <div>
        <Link
          to="/bank"
          search={{ account: transaction.bankAccountId, tx: transaction.id }}
          target="_blank"
          rel="noopener"
          aria-label={several ? `${open}: ${date(transaction.bookingDate)} · ${money(transaction.amount, transaction.currency)}` : open}
        >
          {open}
        </Link>
      </div>
    </div>
  );
}

/** An invoice of an imported closed year (ADR-0067): no lines and no open amount, only what the archive list knows. */
function Archived({ invoice }: { invoice: ArchivedInvoice }) {
  const { t, money } = useI18n();
  const base = useSession().organization.baseCurrency;
  return (
    <div className="stack-sm" data-testid="basis-document">
      <h4 className={styles['subhead']}>{t('approvals.basis.title.archived')}</h4>
      <Facts
        rows={[
          [t('bankStrongList.doc.customer'), invoice.customerName],
          [t('bankStrongList.doc.number'), invoice.number],
          [t('bankStrongList.doc.total'), invoice.grossTotal === null ? null : money(invoice.grossTotal, invoice.currency ?? base)],
        ]}
      />
      <div>
        <Link to="/invoices/archive/$archivedId" params={{ archivedId: invoice.id }} target="_blank" rel="noopener">
          {t('bankStrongList.newTab.invoice')}
        </Link>
      </div>
    </div>
  );
}

/**
 * What an entry that waits for approval rests on (`journal.documents`): the bank movement and the receipt or invoice, the file on request,
 * and above them what is missing (`notices`, for an open posting only). Read once the card is near the visible area.
 */
export function EntryBasis({ entry, notices }: { entry: Entry; notices: boolean }) {
  const { t } = useI18n();
  const base = useSession().organization.baseCurrency;
  const root = useRef<HTMLDivElement>(null);
  const near = useNearViewport(root);
  const query = useEntryDocuments(near ? entry.id : undefined);
  const [shown, setShown] = useState<string | undefined>(undefined);
  const data = query.data;
  const documents = data === undefined ? [] : knownOf(data, base);
  const transactions = data?.bankTransactions ?? [];
  const archived = data?.archivedInvoices ?? [];
  const preview = documents.find((document) => keyOf(document) === shown);
  const several = documents.length > 1;

  let body;
  if (data === undefined && query.isError) {
    if (query.error instanceof ApiError && query.error.status === 404) {
      body = notices ? (
        <Alert kind="warn" live={false}>
          <span>{t('approvals.basis.gone')}</span>
        </Alert>
      ) : (
        <p className="muted">{t('approvals.basis.gone.history')}</p>
      );
    } else body = <ErrorNotice error={query.error} />;
  } else if (data === undefined) {
    body = (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  } else {
    const left = transactions.length > 0;
    const right = documents.length > 0 || archived.length > 0;
    body = (
      <>
        {notices && <Notices entry={entry} documents={data} />}
        {(left || right) && (
          <div className={styles['basisColumns']} {...(left && right && { 'data-two': true })}>
            {left && (
              <div className={`${styles['basisColumn']} ${bank['factsBlock']}`}>
                {transactions.map((transaction) => (
                  <Movement key={transaction.id} transaction={transaction} several={transactions.length > 1} />
                ))}
              </div>
            )}
            {right && (
              <div className={`${styles['basisColumn']} ${bank['factsBlock']}`}>
                {documents.map((document) => (
                  <div key={keyOf(document)} className="stack-sm" data-testid="basis-document">
                    <h4 className={styles['subhead']}>{t(`approvals.basis.title.${document.kind}`)}</h4>
                    <DocumentFacts known={document} near={near} bookingDate={transactions[0]?.bookingDate ?? entry.entryDate} />
                    <DocumentActions
                      known={document}
                      near={near}
                      several={several}
                      quietNoFile={notices}
                      shown={shown === keyOf(document)}
                      onToggle={() => setShown((current) => (current === keyOf(document) ? undefined : keyOf(document)))}
                    />
                  </div>
                ))}
                {archived.map((invoice) => (
                  <Archived key={invoice.id} invoice={invoice} />
                ))}
              </div>
            )}
          </div>
        )}
        {preview !== undefined && <DocumentPreview document={preview} keysWithin />}
      </>
    );
  }
  return (
    <div ref={root} className={styles['basis']} data-testid="entry-basis">
      {body}
    </div>
  );
}

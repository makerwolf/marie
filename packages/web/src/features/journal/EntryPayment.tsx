import { Link } from '@tanstack/react-router';
import { Fragment } from 'react';
import { useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import styles from './Journal.module.css';
import { useEntryDocuments, type EntryDocuments } from './SettlementParts';
import { useAccounts, type Entry } from './shared';

type Transaction = NonNullable<EntryDocuments['bankTransactions']>[number];
type BankAccountPart = NonNullable<EntryDocuments['bankAccounts']>[number];

/** The bank accounts the entry moves without any movement of theirs being linked to it. */
export function unlinkedAccounts(documents: EntryDocuments): BankAccountPart[] {
  const linked = new Set((documents.bankTransactions ?? []).map((transaction) => transaction.bankAccountId));
  return (documents.bankAccounts ?? []).filter((account) => account.amount !== account.linkedAmount && !linked.has(account.id));
}

/** A linked movement of the entry is larger than what the entry explains. */
export const leavesRest = (documents: EntryDocuments | undefined): boolean => (documents?.bankTransactions ?? []).some((transaction) => transaction.openAmount !== 0);

/** The category the country module books the bank's own charges on (`bankCharges` of the chart). */
const isChargesAccount = (templateKey: string | null | undefined): boolean => templateKey?.endsWith(':ea.bank_fees') === true;

interface Props {
  entry: Pick<Entry, 'id' | 'entryDate' | 'sourceType' | 'status' | 'reversesEntryId' | 'reversedByEntryId'>;
  /** A link of the block is followed (a dialog closes then). */
  onLeave?: (() => void) | undefined;
}

function AccountLink({ id, name, onLeave }: { id: string; name: string; onLeave: (() => void) | undefined }) {
  return (
    <Link to="/bank" search={{ account: id }} {...(onLeave !== undefined && { onClick: onLeave })}>
      {name}
    </Link>
  );
}

/** Bank account, movement and the bank's text of one linked movement, as terms of a `dl`. */
function MovementTerms({ transaction, onLeave, withRest }: { transaction: Transaction; onLeave: (() => void) | undefined; withRest: boolean }) {
  const { t, money, date } = useI18n();
  return (
    <>
      <dt>{t('entryPayment.account')}</dt>
      <dd>
        <AccountLink id={transaction.bankAccountId} name={transaction.bankAccountName} onLeave={onLeave} />
      </dd>
      <dt>{t('entryPayment.movement')}</dt>
      <dd data-testid="payment-movement">
        <Link to="/bank" search={{ account: transaction.bankAccountId, tx: transaction.id }} {...(onLeave !== undefined && { onClick: onLeave })}>
          {date(transaction.bookingDate)} · {money(transaction.amount, transaction.currency)}
        </Link>
        {withRest && transaction.openAmount !== 0 && <div data-testid="payment-rest">{t('entryPayment.rest', { amount: money(Math.abs(transaction.openAmount), transaction.currency) })}</div>}
      </dd>
      {transaction.remittance !== null && transaction.remittance.trim() !== '' && (
        <>
          <dt>{t('entryPayment.text')}</dt>
          <dd className={styles['remittance']} data-testid="payment-text">
            {transaction.remittance}
          </dd>
        </>
      )}
    </>
  );
}

/**
 * The bank side of an entry on the page of the entry (`journal.documents`), as terms inside its facts: account, movement, the bank's text,
 * what stays open, or that no movement is linked. Nothing while it loads, on an error or without the right to read the bank.
 */
export function EntryPaymentFacts({ entry, onLeave }: Props) {
  const { t } = useI18n();
  const documents = useEntryDocuments(entry.id).data;
  if (documents === undefined || documents.bankTransactions === null) return null;
  const expected = expectsLink(entry);
  return (
    <>
      {documents.bankTransactions.map((transaction) => (
        <MovementTerms key={transaction.id} transaction={transaction} onLeave={onLeave} withRest />
      ))}
      {unlinkedAccounts(documents).map((account) => (
        <Fragment key={account.id}>
          <dt>{t('entryPayment.account')}</dt>
          <dd>
            <AccountLink id={account.id} name={account.name} onLeave={onLeave} />
          </dd>
          {expected && (
            <>
              <dt>{t('entryPayment.movement')}</dt>
              <dd data-testid="payment-unlinked">{t('entryPayment.unlinked')}</dd>
            </>
          )}
        </Fragment>
      ))}
    </>
  );
}

/** An entry that was never meant to have a movement: saying that none is linked would only worry. */
export const expectsLink = (entry: Pick<Entry, 'reversesEntryId' | 'reversedByEntryId' | 'sourceType'>): boolean =>
  entry.reversesEntryId === null && entry.reversedByEntryId === null && entry.sourceType !== 'opening' && entry.sourceType !== 'import';

/** What of a linked movement is left for the documents, apart from the movements without a document (debit positive, see `Split`). */
export function documentPartOf(documents: EntryDocuments, transaction: Transaction): number {
  const moved = documents.movements.reduce((sum, movement) => sum + movement.amount, 0);
  // Movements are signed debit positive: on money out they are part of what left the account, on money in they were taken off.
  const linked = Math.abs(transaction.linkedAmount);
  return transaction.amount < 0 ? linked - moved : linked + moved;
}

/** What of the one linked movement is the document, what the bank's charges or another booking without a document. */
function Split({ documents, transaction }: { documents: EntryDocuments; transaction: Transaction }) {
  const { t, money } = useI18n();
  const currency = useSession().organization.baseCurrency;
  const accounts = useAccounts();
  const byId = new Map((accounts.data?.accounts ?? []).map((account) => [account.id, account]));
  const invoices = documents.invoices?.length ?? 0;
  const count = invoices + (documents.receipts?.length ?? 0);
  const document = documentPartOf(documents, transaction);
  return (
    <>
      {count === 1 && (
        <>
          <dt>{t(invoices === 1 ? 'bankSuggest.kind.invoice' : 'bankSuggest.kind.receipt')}</dt>
          <dd data-testid="payment-document">
            {money(Math.abs(document), currency)}
          </dd>
        </>
      )}
      {count > 1 && (
        <>
          <dt>{t('entryPayment.collective')}</dt>
          <dd data-testid="payment-document">{t('entryPayment.collective.count', { count })}</dd>
        </>
      )}
      {documents.movements.map((movement) => {
        const account = byId.get(movement.accountId);
        const name = account?.name ?? '';
        const amount = money(Math.abs(movement.amount), currency);
        const charges = isChargesAccount(account?.templateKey);
        return (
          <Fragment key={movement.accountId}>
            <dt>{charges ? t('entryPayment.charges') : name}</dt>
            <dd data-testid="payment-part">
              {amount}
              {charges && ` · ${name}`}
            </dd>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * "Zahlung" in the dialog that books a receipt: what the draft (or the posted entry) does with the bank account, with a warning when a
 * part of the movement stays open or when the booking lies on a bank account without any movement. `onSearch` leads back to the choice of
 * the movement (only while it is a draft).
 */
export function EntryPayment({ entry, onLeave, onSearch, busy = false }: Props & { onSearch?: (() => void) | undefined; busy?: boolean }) {
  const { t, money, date } = useI18n();
  const query = useEntryDocuments(entry.id);
  if (query.isPending) {
    return (
      <p role="status" className="muted" data-testid="payment-loading">
        {t('entryPayment.loading')}
      </p>
    );
  }
  const documents = query.data;
  if (documents === undefined || documents.bankTransactions === null) return null;
  const transactions = documents.bankTransactions;
  const unlinked = unlinkedAccounts(documents);
  if (transactions.length === 0 && unlinked.length === 0) return null;
  const only = transactions.length === 1 ? transactions[0] : undefined;
  return (
    <section className="stack-sm" aria-labelledby="entry-payment-title" data-testid="entry-payment">
      <h3 id="entry-payment-title" className="h3">
        {t('entryPayment.title')}
      </h3>
      {transactions.map((transaction) =>
        transaction.openAmount === 0 ? null : (
          <Alert key={transaction.id} kind="warn" title={t('entryPayment.rest', { amount: money(Math.abs(transaction.openAmount), transaction.currency) })}>
            <span data-testid="payment-rest">{t('entryPayment.rest.body')}</span>
          </Alert>
        ),
      )}
      {unlinked.map((account) => {
        const through = account.lastBookingDate;
        if (through === null) return null;
        const early = through < entry.entryDate;
        return (
          <Alert key={account.id} kind={early ? 'info' : 'warn'} title={t('entryPayment.noMovement')}>
            <span data-testid="payment-no-movement">
              {t('entryPayment.noMovement.body', { account: account.name, date: date(entry.entryDate) })}{' '}
              {t(early ? 'entryPayment.noMovement.early' : 'entryPayment.noMovement.choose', { through: date(through) })}
            </span>
            {onSearch !== undefined && (
              <div>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={onSearch} data-testid="payment-search">
                  {t('entryPayment.search')}
                </button>
              </div>
            )}
          </Alert>
        );
      })}
      {(transactions.length > 0 || unlinked.length > 0) && (
        <dl className={`${styles['facts']} ${styles['paymentFacts']}`}>
          {transactions.map((transaction) => (
            <MovementTerms key={transaction.id} transaction={transaction} onLeave={onLeave} withRest={false} />
          ))}
          {only !== undefined && <Split documents={documents} transaction={only} />}
          {unlinked.map((account) => (
            <Fragment key={account.id}>
              <dt>{t('entryPayment.account')}</dt>
              <dd>
                <AccountLink id={account.id} name={account.name} onLeave={onLeave} />
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </section>
  );
}

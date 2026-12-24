import { Link } from '@tanstack/react-router';
import { useI18n, type Translator } from '../../i18n';
import { reasonsOf, type EntrySuggestion, type Transaction } from './bankModel';
import { reasonText } from './Matching';
import styles from './Bank.module.css';

/** The words that name an entry: its number once it is posted, "Entwurf" before. */
export function entryLabel(entry: EntrySuggestion, t: Translator['t']): string {
  return entry.sequenceNo === null ? t('bankEntry.draft') : t('journal.detail.numbered', { number: entry.sequenceNo });
}

/**
 * What an entry that is booked already is, for the card and the rows: number or draft, date, description (plain text), the documents it
 * belongs to with links, what is free on the bank account, and the reasons the server found.
 */
export function EntryFacts({ entry, transaction, newTab = false }: { entry: EntrySuggestion; transaction: Pick<Transaction, 'currency' | 'openAmount'>; newTab?: boolean }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const sourceKey = `journal.source.${entry.sourceType}`;
  // In a dialog the links open a new tab, so that what was chosen there is not lost.
  const tab = newTab ? ({ target: '_blank', rel: 'noopener' } as const) : {};
  const suffix = newTab ? ` ${t('bankStrongList.newTab.suffix')}` : '';
  return (
    <div className="stack-sm">
      <p className="cluster">
        <span className={styles['kind']} data-testid="entry-label">
          {entryLabel(entry, t)}
        </span>
        <strong className={styles['plain']}>{entry.description}</strong>
      </p>
      <p className="muted">
        {date(entry.entryDate)} · {i18n.has(sourceKey) ? t(sourceKey) : entry.sourceType}
      </p>
      {entry.documents.length > 0 && (
        <ul className="stack-sm" aria-label={t('bankEntry.documents')} data-testid="entry-documents">
          {entry.documents.map((document) => (
            <li key={`${document.kind}-${document.id}`}>
              {document.kind === 'invoice' ? (
                <Link to="/invoices/$invoiceId" params={{ invoiceId: document.id }} {...tab}>
                  {t('bankTx.link.invoice', { number: document.number ?? '' })}
                  {suffix}
                </Link>
              ) : (
                <Link to="/receipts/$receiptId" params={{ receiptId: document.id }} {...tab}>
                  {document.number === null ? t('settle.doc.receiptNoNumber') : t('settle.doc.receipt', { number: document.number })}
                  {suffix}
                </Link>
              )}
              {document.name !== null && document.name !== '' && <span className={styles['plain']}> · {document.name}</span>}
            </li>
          ))}
        </ul>
      )}
      <p>
        <span className={`num ${styles['strongAmount']}`}>{money(entry.free, transaction.currency)}</span>
        {entry.free !== entry.moved && <span className="muted"> · {t('bankEntry.free', { free: money(entry.free, transaction.currency), moved: money(entry.moved, transaction.currency) })}</span>}
      </p>
      {reasonsOf(entry).length > 0 && (
        <ul className={styles['reasons']} aria-label={t('bankSuggest.reasons')}>
          {reasonsOf(entry).map((reason, index) => (
            <li key={`${reason.code}-${index}`}>{reason.code === 'date_distance' ? t('bankEntry.reason.date', { days: reason.days }) : reasonText(i18n, reason, transaction.currency)}</li>
          ))}
        </ul>
      )}
      <EntryLinkNote entry={entry} transaction={transaction} />
      <p>
        <Link to="/journal/$entryId" params={{ entryId: entry.entryId }} data-testid="entry-open" {...tab}>
          {newTab ? t('bankStrongList.newTab.entry') : t('bankEntry.open')}
        </Link>
      </p>
    </div>
  );
}

/** What the link will cover, when that is not the whole of both: a smaller entry leaves some of the movement open, a larger one keeps a rest. */
export function EntryLinkNote({ entry, transaction }: { entry: EntrySuggestion; transaction: Pick<Transaction, 'currency' | 'openAmount'> }) {
  const { t, money } = useI18n();
  const open = Math.abs(transaction.openAmount);
  const link = Math.abs(entry.linkAmount);
  if (link < open) return <p className="hint" data-testid="entry-link-note">{t('bankEntry.note.smaller', { linked: money(link, transaction.currency), rest: money(open - link, transaction.currency) })}</p>;
  if (link < Math.abs(entry.free)) return <p className="hint" data-testid="entry-link-note">{t('bankEntry.note.larger', { linked: money(link, transaction.currency), rest: money(Math.abs(entry.free) - link, transaction.currency) })}</p>;
  return null;
}

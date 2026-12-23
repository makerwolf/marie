import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import styles from './Journal.module.css';
import { useAccounts, type Entry } from './shared';
import { useTaxCodeNames } from './taxNames';

type Line = Entry['lines'][number];

/** Where an entry comes from, in words: one that was made from a bank movement is not "typed by hand". */
export const sourceKeyOf = (sourceType: Entry['sourceType'], linked: boolean) => (sourceType === 'manual' && linked ? ('journal.source.bank' as const) : (`journal.source.${sourceType}` as const));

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

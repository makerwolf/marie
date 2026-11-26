import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import styles from './Journal.module.css';
import { StatusBadge, useAccounts, useEntry, type Entry } from './shared';

type Line = Entry['lines'][number];

function TaxCell({ line }: { line: Line }) {
  const { t, percentBp, money, date } = useI18n();
  if (line.tax === undefined) return <span className="muted">–</span>;
  const { tax } = line;
  return (
    <div className={styles['tax']}>
      <span>
        <code>{tax.code}</code> · {percentBp(tax.rateBp)}
      </span>
      <span>
        {t('journal.tax.base')} <span className="num">{money(tax.baseAmount, line.currency)}</span>
      </span>
      <span>
        {t('journal.tax.amount')} <span className="num">{money(tax.amount, line.currency)}</span>
      </span>
      {tax.pointDate !== undefined && (
        <span>
          {t('journal.tax.pointDate')} {date(tax.pointDate)}
        </span>
      )}
    </div>
  );
}

export function EntryLines({ entry }: { entry: Entry }) {
  const { t, money } = useI18n();
  const accounts = useAccounts();
  const byId = new Map(accounts.data?.accounts.map((account) => [account.id, account]));
  const totals = new Map<string, { debit: number; credit: number }>();
  for (const line of entry.lines) {
    const total = totals.get(line.currency) ?? { debit: 0, credit: 0 };
    if (line.amount > 0) total.debit += line.amount;
    else total.credit += -line.amount;
    totals.set(line.currency, total);
  }
  return (
    <div className="table-wrap" role="region" tabIndex={0} aria-label={t('journal.lines.caption')}>
      <table>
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
            <th scope="col">{t('journal.col.receipt')}</th>
          </tr>
        </thead>
        <tbody>
          {entry.lines.map((line, index) => {
            const account = byId.get(line.accountId);
            return (
              <tr key={`${line.accountId}-${index}`}>
                <th scope="row">
                  {account === undefined ? <span className="muted">{accounts.isPending ? t('common.loading') : t('journal.account.unknown')}</span> : account.name}
                  {account !== undefined && <span className={styles['accountKey']}>{account.key}</span>}
                </th>
                <td className="num">{line.amount > 0 ? money(line.amount, line.currency) : ''}</td>
                <td className="num">{line.amount < 0 ? money(-line.amount, line.currency) : ''}</td>
                <td>
                  <TaxCell line={line} />
                </td>
                <td>
                  {line.receiptId === undefined ? (
                    <span className="muted">–</span>
                  ) : (
                    <Link to="/receipts/$receiptId" params={{ receiptId: line.receiptId }}>
                      {t('journal.receipt.open')}
                    </Link>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          {[...totals].map(([currency, total]) => (
            <tr key={currency} className={styles['sum']}>
              <th scope="row">{t('journal.total', { currency })}</th>
              <td className="num">{money(total.debit, currency)}</td>
              <td className="num">{money(total.credit, currency)}</td>
              <td colSpan={2} />
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

export function JournalDetail({ entryId }: { entryId: string }) {
  const { t, date, dateTime } = useI18n();
  const entry = useEntry(entryId);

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
      <PageHeader title={title} lead={data.description === '' ? t('journal.noDescription') : data.description} actions={<Link to="/journal" className="btn btn-sm">{t('journal.back')}</Link>} />
      <dl className={styles['facts']}>
        <dt>{t('journal.col.date')}</dt>
        <dd>{date(data.entryDate, 'long')}</dd>
        <dt>{t('journal.col.status')}</dt>
        <dd>
          <StatusBadge entry={data} />
        </dd>
        <dt>{t('journal.fact.source')}</dt>
        <dd>{t(`journal.source.${data.sourceType}`)}</dd>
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
      </dl>
      <EntryLines entry={data} />
    </>
  );
}

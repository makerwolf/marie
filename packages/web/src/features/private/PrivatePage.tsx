import { Link } from '@tanstack/react-router';
import { useCommandQuery } from '../../api/hooks';
import { downloadBlob } from '../../lib/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { todayIso } from '../../i18n/format';
import { FilteredEmpty, ListFilterBar, ListFilterChips, activeFilterCount, emptyListFilters, periodLabel, periodRange, type ListFilterBarOptions, type ListFilters } from '../filters';
import styles from './Private.module.css';
import { COLUMNS, PRIVATE_FILTER_OPTIONS, displayRows, monthTotals, privateCsv, privateFileName, type DisplayRow, type PerCurrency, type PrivateKind } from './privateModel';

function Amounts({ values }: { values: PerCurrency }) {
  const { money } = useI18n();
  const entries = [...values].filter(([, amount]) => amount !== 0).sort(([a], [b]) => (a < b ? -1 : 1));
  if (entries.length === 0) return <span className="muted">–</span>;
  return <>{entries.map(([currency, amount]) => money(amount, currency)).join(' + ')}</>;
}

function Cell({ row, column }: { row: DisplayRow; column: PrivateKind }) {
  const { t, money } = useI18n();
  if (row.kind !== column) return <td className="num" />;
  if (column === 'income_tax' && row.charges !== 0) {
    return (
      <td className="num">
        <details className={styles['charges']}>
          <summary>{money(row.amount, row.currency)}</summary>
          <dl className={styles['parts']} data-testid="income-tax-parts">
            <dt>{t('private.part.income_tax')}</dt>
            <dd>{money(row.amount - row.charges, row.currency)}</dd>
            <dt>{t('private.part.income_tax_charges')}</dt>
            <dd>{money(row.charges, row.currency)}</dd>
          </dl>
        </details>
      </td>
    );
  }
  return (
    <td className="num">
      {money(row.amount, row.currency)}
      {(column === 'paid_receipt' || column === 'private_share') && row.receiptId !== null && (
        <div>
          <Link to="/receipts/$receiptId" params={{ receiptId: row.receiptId }} className={styles['docLink']}>
            {t('private.document.receipt')}
          </Link>
        </div>
      )}
      {column === 'paid_receipt' && row.documentId !== null && (
        <div>
          <Link to="/invoices/$invoiceId" params={{ invoiceId: row.documentId }} className={styles['docLink']}>
            {t('private.document.invoice')}
          </Link>
        </div>
      )}
    </td>
  );
}

/** The private money of a period (ADR-0040, section 5; the period bar of ADR-0053): when money went to or came from the owner, and what income tax cost. */
export function PrivatePage({ filters, onFilters }: { filters: ListFilters; onFilters: (next: ListFilters) => void }) {
  const i18n = useI18n();
  const { t, date, locale, month: monthName } = i18n;
  const barOptions: ListFilterBarOptions = {
    ...PRIVATE_FILTER_OPTIONS,
    dateLabel: t('private.filter.dateLabel'),
    directionLabels: { deposit: t('private.filter.deposit'), withdrawal: t('private.filter.withdrawal') },
    directionName: t('private.filter.direction'),
  };
  const range = periodRange(filters.period, todayIso());
  const input = {
    ...(range.from !== undefined && { from: range.from }),
    ...(range.to !== undefined && { to: range.to }),
    ...(filters.direction !== undefined && { direction: filters.direction as 'deposit' | 'withdrawal' }),
    ...(filters.amountFrom !== undefined && { amountFrom: filters.amountFrom }),
    ...(filters.amountTo !== undefined && { amountTo: filters.amountTo }),
  };
  const list = useCommandQuery('private.list', input, { staleTime: 0 });
  const filtered = activeFilterCount(filters, barOptions) > 0;
  // The totals are those of the rows shown; an amount or a direction makes them a part of the period's, and the page says so.
  const totalsFiltered = filters.direction !== undefined || filters.amountFrom !== undefined || filters.amountTo !== undefined;
  const period = periodLabel(filters.period, i18n);
  const rows = list.data === undefined ? [] : displayRows(list.data.rows);
  const totals = list.data === undefined ? undefined : monthTotals(list.data);
  const manyYears = totals !== undefined && new Set(totals.months.map((month) => month.year)).size > 1;
  const caption = t('private.table.caption', { period });

  const exportCsv = (): void => {
    if (list.data === undefined) return;
    const text = privateCsv(list.data, {
      locale: locale === 'en' ? 'en' : 'de',
      header: [t('private.col.date'), t('private.col.kind'), t('private.col.purpose'), t('private.col.text'), t('private.csv.amount'), t('private.csv.currency')],
      kind: (kind) => t(`private.kind.${kind}`),
      purpose: (purpose) => t(`private.part.${purpose}`),
    });
    downloadBlob(privateFileName(range), new Blob([text], { type: 'text/csv;charset=utf-8' }));
  };

  return (
    <>
      <PageHeader title={t('private.title')} lead={t('private.lead')} />
      <ListFilterBar value={filters} onChange={onFilters} options={barOptions} />
      <ListFilterChips value={filters} onChange={onFilters} options={barOptions} />
      <div className={styles['toolbar']}>
        {list.data !== undefined && rows.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={exportCsv} data-testid="private-csv">
            {t('private.csv')}
          </button>
        )}
      </div>
      {list.isError && <ErrorNotice error={list.error} />}
      {list.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {list.data !== undefined && totals !== undefined && (
        <div className="stack">
          <p className="hint">{t('private.note.signs')}</p>
          {rows.length === 0 && filtered ? (
            <FilteredEmpty onClear={() => onFilters(emptyListFilters(PRIVATE_FILTER_OPTIONS))} />
          ) : rows.length === 0 ? (
            <p className="muted" data-testid="private-empty">
              {t('private.empty', { period })}
            </p>
          ) : (
            <>
              <div className="table-wrap" role="region" tabIndex={0} aria-label={t('private.months.caption', { period })}>
                <table className={styles['table']} data-testid="private-months">
                  <caption className="visually-hidden">{t('private.months.caption', { period })}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('private.col.month')}</th>
                      {COLUMNS.map((column) => (
                        <th key={column} scope="col" className="num">
                          {t(`private.kind.${column}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {totals.months.map((month) => (
                      <tr key={month.month} data-testid="private-month">
                        <th scope="row">{manyYears ? monthName(`${month.year}-${String(month.month).padStart(2, '0')}-01`) : t(`private.month.${month.month}` as 'private.month.1')}</th>
                        {COLUMNS.map((column) => (
                          <td key={column} className="num">
                            <Amounts values={month.byKind[column]} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className={styles['sum']} data-testid="private-totals">
                      <th scope="row">
                        {t('private.totals', { period })}
                        {totalsFiltered && <span data-testid="private-filtered"> ({t('private.filtered')})</span>}
                      </th>
                      {COLUMNS.map((column) => (
                        <td key={column} className="num">
                          <Amounts values={totals.year[column]} />
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
                <table className={styles['table']} data-testid="private-rows">
                  <caption className="visually-hidden">{caption}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('private.col.date')}</th>
                      <th scope="col">{t('private.col.text')}</th>
                      {COLUMNS.map((column) => (
                        <th key={column} scope="col" className="num">
                          {t(`private.kind.${column}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.key} data-testid="private-row" data-kind={row.kind}>
                        <td>{date(row.entryDate)}</td>
                        <th scope="row">
                          <Link to="/journal/$entryId" params={{ entryId: row.entryId }}>
                            {row.description === '' ? t('journal.noDescription') : row.description}
                          </Link>
                        </th>
                        {COLUMNS.map((column) => (
                          <Cell key={column} row={row} column={column} />
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}

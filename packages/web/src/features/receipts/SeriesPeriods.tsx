import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { callCommand } from '../../api/client';
import { useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { AttachDocument } from './AttachDocument';
import { ReceiptStatus } from './ReviewPage';
import type { SeriesDetail } from './seriesModel';
import styles from './Series.module.css';

type Period = SeriesDetail['periods'][number];

/**
 * The periods of a series, newest first: what became of each (a receipt, none yet, the next one, no template for the day). A period that is
 * due and has no receipt can be made by hand (the server job makes it by itself; this is for a period it left out).
 */
export function PeriodTable({ series }: { series: SeriesDetail }) {
  const { t, date } = useI18n();
  const canWrite = useCan('receipts:write');
  const client = useQueryClient();
  const make = useMutation({
    mutationFn: (period: string) => callCommand('receipt_series.create_receipt', { seriesId: series.id, period }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['command', 'receipt_series.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
    },
  });
  const rows: Period[] = [...series.periods].sort((a, b) => b.period.localeCompare(a.period));
  const caption = t('series.periods.caption', { name: series.name });
  if (rows.length === 0) return null;
  return (
    <div className="stack">
      {make.error !== null && <ErrorNotice error={make.error} />}
      <div className="table-wrap" role="region" tabIndex={0} aria-label={caption}>
        <table data-testid="series-periods">
          <caption className="visually-hidden">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{t('series.periods.col.period')}</th>
              <th scope="col">{t('series.col.status')}</th>
              <th scope="col">
                <span className="visually-hidden">{t('series.periods.col.action')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.period} data-testid="series-period" data-state={row.state}>
                <th scope="row">{date(row.period)}</th>
                <td>
                  {row.state === 'receipt' && row.receipt !== undefined && (
                    <span className={styles['periodReceipt']}>
                      <Link to="/receipts/$receiptId" params={{ receiptId: row.receipt.id }}>
                        {t('series.periods.receipt')}
                      </Link>{' '}
                      <ReceiptStatus status={row.receipt.status} />
                      {series.kind === 'per_period' && !row.receipt.hasFile && row.receipt.status !== 'rejected' && row.receipt.status !== 'booked' && (
                        <>
                          {' '}
                          <span className="muted" data-testid="period-waits">
                            {t('series.periods.waits')}
                          </span>
                        </>
                      )}
                    </span>
                  )}
                  {row.state === 'open' && <span>{t('series.periods.open')}</span>}
                  {row.state === 'upcoming' && <span className="muted">{t('series.periods.upcoming', { date: date(row.period) })}</span>}
                  {row.state === 'no_template' && <span className="muted">{t('series.periods.noTemplate')}</span>}
                </td>
                <td className="num">
                  {row.state === 'receipt' && row.receipt !== undefined && series.kind === 'per_period' && canWrite && row.receipt.replaceable && !row.receipt.hasFile && (
                    <AttachDocument receiptId={row.receipt.id} label={t('series.periods.upload')} ariaLabel={t('series.periods.upload.label', { date: date(row.period) })} testId="period-upload" />
                  )}
                  {row.state === 'open' && canWrite && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={make.isPending}
                      aria-label={t('series.periods.create.label', { date: date(row.period) })}
                      onClick={() => make.mutate(row.period)}
                      data-testid="period-create"
                    >
                      {t('series.periods.create')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

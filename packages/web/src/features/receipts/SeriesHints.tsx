import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { CommandOutput } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';

type Hints = CommandOutput<'receipt_series.hints'>;
type Kind = 'overdue' | 'waitingForDocument' | 'stalled';

/** The kinds of hint that have something to show, in the order they are listed. */
export function activeKinds(hints: Pick<Hints, Kind>): Kind[] {
  return (['overdue', 'waitingForDocument', 'stalled'] as const).filter((kind) => hints[kind].count > 0);
}

/** One list of hints: what, for which series and period, and where to go (the receipt, or for a stalled series the end dialog of its page). */
function HintList({ kind, list }: { kind: Kind; list: Hints[Kind] }) {
  const { t, date, money } = useI18n();
  return (
    <section className="stack-sm" aria-labelledby={`hints-${kind}`} data-testid={`hints-${kind}`}>
      <h2 id={`hints-${kind}`} className="h3">
        {t(`hints.${kind}.title`, { count: list.count })}
      </h2>
      <p className="muted">{t(`hints.${kind}.lead`)}</p>
      <div className="table-wrap" role="region" tabIndex={0} aria-label={t(`hints.${kind}.title`, { count: list.count })}>
        <table>
          <caption className="visually-hidden">{t(`hints.${kind}.title`, { count: list.count })}</caption>
          <thead>
            <tr>
              <th scope="col">{t('hints.col.series')}</th>
              <th scope="col">{t('hints.col.period')}</th>
              <th scope="col">{t('hints.col.due')}</th>
              <th scope="col" className="num">
                {t('hints.col.gross')}
              </th>
              <th scope="col">
                <span className="visually-hidden">{t('series.periods.col.action')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((item) => (
              <tr key={`${kind}-${item.receiptId}`} data-testid="hint-row">
                <th scope="row">
                  <Link to="/receipts/series/$seriesId" params={{ seriesId: item.seriesId }}>
                    {item.seriesName}
                  </Link>
                </th>
                <td>{date(item.period)}</td>
                <td>{item.dueDate === null ? <span className="muted">–</span> : date(item.dueDate)}</td>
                <td className="num">{item.grossTotal === null ? <span className="muted">–</span> : money(item.grossTotal, item.currency ?? 'EUR')}</td>
                <td className="num">
                  {kind === 'stalled' ? (
                    <Link to="/receipts/series/$seriesId" params={{ seriesId: item.seriesId }} search={{ end: true }} className="btn btn-sm btn-danger" data-testid="hint-end">
                      {t('series.end.action')}
                    </Link>
                  ) : (
                    <Link to="/receipts/$receiptId" params={{ receiptId: item.receiptId }} className="btn btn-sm">
                      {t('series.periods.receipt')}
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.count > list.items.length && <p className="muted">{t('hints.more', { count: list.count - list.items.length })}</p>}
    </section>
  );
}

/**
 * The three lists at the top of the overview of the series: receipts that are overdue, receipts that wait for their document, and series
 * that pile up unpaid receipts (offer: end it). Nothing is shown while all three are empty.
 */
export function SeriesHintLists() {
  const hints = useQuery({ ...commandQuery('receipt_series.hints', {}, 0), refetchOnMount: 'always' });
  if (hints.isError) return <ErrorNotice error={hints.error} />;
  if (hints.data === undefined) return null;
  const kinds = activeKinds(hints.data);
  if (kinds.length === 0) return null;
  return (
    <div className="stack" data-testid="series-hints">
      {kinds.map((kind) => (
        <HintList key={kind} kind={kind} list={hints.data[kind]} />
      ))}
    </div>
  );
}

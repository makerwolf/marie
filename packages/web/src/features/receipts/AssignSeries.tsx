import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import type { SeriesDetail } from './seriesModel';
import { keepNote } from '../notes/noteCache';

type Period = SeriesDetail['periods'][number];

/** What a period offers to a captured receipt: still empty, the next one, one with an empty receipt of the series (it is set aside), or one whose only receipt was rejected. */
export type PeriodOffer = 'open' | 'upcoming' | 'replace' | 'free';

/** The periods a captured receipt may take (ADR-0044 slice 3), newest first, each with what happens to it. Others (a receipt with a document or a booking) are not offered. */
export function offeredPeriods(periods: readonly Period[]): Array<{ period: string; offer: PeriodOffer }> {
  const result: Array<{ period: string; offer: PeriodOffer }> = [];
  for (const entry of periods) {
    if (entry.state === 'open') result.push({ period: entry.period, offer: 'open' });
    else if (entry.state === 'upcoming') result.push({ period: entry.period, offer: 'upcoming' });
    else if (entry.state === 'receipt' && entry.receipt !== undefined) {
      if (entry.receipt.replaceable) result.push({ period: entry.period, offer: 'replace' });
      else if (entry.receipt.status === 'rejected') result.push({ period: entry.period, offer: 'free' });
    }
  }
  return result.sort((a, b) => b.period.localeCompare(a.period));
}

/**
 * "Einer Serie zuordnen": a receipt that was captured on its own takes a period of a running series: it joins the series for good and the period
 * has this receipt, not an empty one made by the series. The page says what happens to the empty receipt of the period before the person confirms.
 */
export function AssignSeries({ receiptId }: { receiptId: string }) {
  const { t, date } = useI18n();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [seriesId, setSeriesId] = useState('');
  const [period, setPeriod] = useState('');
  const titleId = useId();
  const selectId = useId();
  const list = useQuery({ ...commandQuery('receipt_series.list', { limit: 200 }, 0), enabled: open, refetchOnMount: 'always' });
  const running = (list.data?.series ?? []).filter((entry) => entry.running);
  const detail = useQuery({ ...commandQuery('receipt_series.get', { id: seriesId }, 0), enabled: open && seriesId !== '', refetchOnMount: 'always' });
  const offers = detail.data === undefined ? [] : offeredPeriods(detail.data.periods);
  const chosen = offers.find((offer) => offer.period === period);
  const close = (): void => {
    setOpen(false);
    setSeriesId('');
    setPeriod('');
    assign.reset();
  };
  const assign = useMutation({
    mutationFn: () => callCommand('receipt_series.assign_receipt', { seriesId, period, receiptId }),
    onSuccess: async (result) => {
      keepNote(client, 'receipt.get', receiptId, result.receipt);
      for (const name of ['receipt_series.get', 'receipt_series.list', 'receipt_series.hints', 'overview.get', 'receipt.list']) await client.invalidateQueries({ queryKey: ['command', name] });
      close();
    },
  });
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => setOpen(true)} data-testid="assign-series-open">
        {t('assign.open')}
      </button>
      <Dialog open={open} onClose={close} labelledBy={titleId}>
        <div className="stack" data-testid="assign-series">
          <h2 id={titleId}>{t('assign.title')}</h2>
          <p>{t('assign.lead')}</p>
          {list.isError && <ErrorNotice error={list.error} />}
          {list.data !== undefined && running.length === 0 && <p className="muted">{t('assign.noSeries')}</p>}
          {running.length > 0 && (
            <div className="field">
              <label htmlFor={selectId}>{t('assign.series')}</label>
              <select
                id={selectId}
                className="select"
                value={seriesId}
                onChange={(event) => {
                  setSeriesId(event.target.value);
                  setPeriod('');
                }}
                data-testid="assign-series-select"
              >
                <option value="">{t('assign.series.choose')}</option>
                {running.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {seriesId !== '' && detail.isError && <ErrorNotice error={detail.error} />}
          {seriesId !== '' && detail.data !== undefined && (
            <fieldset className="stack-sm" data-testid="assign-periods">
              <legend>{t('assign.period')}</legend>
              {offers.length === 0 && <p className="muted">{t('assign.noPeriod')}</p>}
              {offers.map((offer) => (
                <label key={offer.period} className="cluster">
                  <input type="radio" name="assign-period" value={offer.period} checked={period === offer.period} onChange={() => setPeriod(offer.period)} data-testid="assign-period" />
                  <span>
                    {date(offer.period)} <span className="muted">· {t(`assign.offer.${offer.offer}`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {chosen !== undefined && (
            <p role="status" data-testid="assign-effect">
              {t(`assign.effect.${chosen.offer}`, { date: date(chosen.period) })}
            </p>
          )}
          {assign.error !== null && <ErrorNotice error={assign.error} />}
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={chosen === undefined || assign.isPending} onClick={() => assign.mutate()} data-testid="assign-series-confirm">
              {t('assign.confirm')}
            </button>
            <button type="button" className="btn" onClick={close}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

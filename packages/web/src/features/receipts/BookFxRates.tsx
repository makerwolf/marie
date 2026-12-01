import { useEffect } from 'react';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { convertToBase } from './fxModel';
import type { ReceiptDetail } from './receiptModel';
import { useDebounced } from './useDebounced';

type Receipt = Pick<ReceiptDetail, 'currency' | 'netTotal' | 'grossTotal' | 'lines'>;

/** The rate a booking would use for a day: looked up on the server (nothing is stored), after the day has stopped changing. */
function useRateOn(currency: string, day: string | undefined) {
  const settled = useDebounced(day, 300);
  const query = useCommandQuery('fx_rate.find', { currency, date: settled ?? '' }, { enabled: settled !== undefined });
  // While the day is still changing, the answer on screen is not the one for the day in the form.
  const pending = day !== settled || (settled !== undefined && query.isFetching);
  return { rate: settled === undefined ? undefined : query.data?.rate, pending, failed: query.isError };
}

/** The tax base of the document in the base currency: each line converted as the server posts it, else the net total. */
function taxBaseOf(receipt: Receipt, currency: string, rate: string, baseCurrency: string): number | null {
  const nets = receipt.lines.length > 0 ? receipt.lines.map((line) => line.net) : receipt.netTotal !== null ? [receipt.netTotal] : [];
  if (nets.length === 0) return null;
  let sum = 0;
  for (const net of nets) {
    const converted = convertToBase(net, currency, rate, baseCurrency);
    if (converted === null) return null;
    sum += converted;
  }
  return sum;
}

/**
 * The line "which rate does the VAT side get": source and day, the rate, and the tax base that follows. A rate typed by hand replaces
 * the looked-up one. When no rate is found it says so and asks the dialog to open the field for a manual rate.
 */
export function VatRateLine({
  receipt,
  baseCurrency,
  day,
  manualRate,
  onMissing,
}: {
  receipt: Receipt;
  baseCurrency: string;
  /** The day the server will take the rate of; undefined while the dates in the form are not valid. */
  day: string | undefined;
  /** A rate typed by hand that is valid. */
  manualRate: string | undefined;
  onMissing: () => void;
}) {
  const i18n = useI18n();
  const { t, date, money } = i18n;
  const currency = receipt.currency as string;
  const looked = useRateOn(currency, manualRate === undefined ? day : undefined);
  const missing = manualRate === undefined && day !== undefined && !looked.pending && looked.rate === null;
  useEffect(() => {
    if (missing) onMissing();
  }, [missing, onMissing]);

  const rateText = (rate: string): string => t('fx.rate.value', { base: baseCurrency, rate: i18n.number(Number(rate), { minimumFractionDigits: 4, maximumFractionDigits: 8 }), currency });
  const shown =
    manualRate !== undefined
      ? { rate: manualRate, date: day, source: 'manual' as const }
      : looked.rate != null && !looked.pending
        ? { rate: looked.rate.rate, date: looked.rate.date, source: looked.rate.source }
        : undefined;
  const base = shown === undefined ? null : taxBaseOf(receipt, currency, shown.rate, baseCurrency);

  return (
    <div className="stack-sm" data-testid="book-fx-vat-line" role="status">
      {shown !== undefined ? (
        <>
          <div>
            <strong>{t('book.fx.vatLine.title')}</strong>
            {': '}
            <span data-testid="book-fx-vat-rate">{rateText(shown.rate)}</span>
            <span className="muted">
              {' · '}
              {shown.date !== undefined && (
                <>
                  {t('fx.vatRate.day', { date: date(shown.date) })}
                  {' · '}
                </>
              )}
              {t(`fx.source.${shown.source}`)}
            </span>
          </div>
          {base !== null && (
            <div className="hint" data-testid="book-fx-tax-base">
              {t('book.fx.vatLine.base', { base: money(base, baseCurrency) })}
            </div>
          )}
        </>
      ) : missing ? (
        <div className="hint" data-testid="book-fx-vat-missing">
          {t('book.fx.vatLine.missing', { currency })}
        </div>
      ) : day !== undefined && !looked.failed ? (
        <div className="hint">{t('book.fx.vatLine.loading')}</div>
      ) : null}
    </div>
  );
}

/**
 * A suggestion for the amount paid: the document total at the rate of the payment day. The field is filled only by the click, and
 * the text says that the statement of the bank or the card is what counts.
 */
export function PaidSuggestion({
  receipt,
  baseCurrency,
  day,
  onTake,
}: {
  receipt: Receipt;
  baseCurrency: string;
  /** The payment day; undefined while the date in the form is not valid. */
  day: string | undefined;
  onTake: (text: string) => void;
}) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const currency = receipt.currency as string;
  const looked = useRateOn(currency, day);
  if (day === undefined || looked.pending || looked.rate == null || receipt.grossTotal === null) return null;
  const suggested = convertToBase(Math.abs(receipt.grossTotal), currency, looked.rate.rate, baseCurrency);
  if (suggested === null || suggested <= 0) return null;
  return (
    <div className="stack-sm" data-testid="book-fx-suggestion" role="status">
      <div>
        {t(`book.fx.suggest.${looked.rate.source}`, { date: date(looked.rate.date), amount: i18n.money(suggested, baseCurrency) })}{' '}
        <button type="button" className="btn btn-quiet" onClick={() => onTake(i18n.amount(suggested, baseCurrency))}>
          {t('book.fx.suggest.take')}
        </button>
      </div>
      <div className="hint">{t('book.fx.suggest.hint')}</div>
    </div>
  );
}

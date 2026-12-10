import { useI18n } from '../../i18n';
import styles from './Fx.module.css';
import { derivedRate } from './fxModel';
import type { ReceiptDetail } from './receiptModel';

/**
 * The conversion of a receipt in a foreign currency, as it stands in the booking draft or the posted booking: the document total in
 * its currency, the rate the VAT base was converted with (day, source), what was paid in the base currency and the rate that
 * payment implies, and why the two differ. Display only: every figure but the derived rate comes from the server.
 */
export function FxBlock({ receipt, baseCurrency, compact = false }: { receipt: Pick<ReceiptDetail, 'currency' | 'grossTotal' | 'fx'> & Partial<Pick<ReceiptDetail, 'direction'>>; baseCurrency: string; compact?: boolean }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const { fx, currency, grossTotal } = receipt;
  // An income receipt speaks of what was credited, not of what was paid (ADR-0045 section 6).
  const suffix = receipt.direction === 'income' ? '.income' : '';
  if (fx === null || currency === null) return null;
  const implied = grossTotal === null ? null : derivedRate(Math.abs(grossTotal), currency, fx.paidBase, baseCurrency);
  const rateLine = (rate: string): string => t('fx.rate.value', { base: baseCurrency, rate: i18n.number(Number(rate), { minimumFractionDigits: 4, maximumFractionDigits: 8 }), currency });
  return (
    <section className="card stack-sm" aria-labelledby="fx-block-title" data-testid="fx-block">
      <h3 id="fx-block-title" className="h3">
        {t('fx.block.title')}
      </h3>
      <dl className={styles['facts']}>
        {grossTotal !== null && (
          <div>
            <dt>{t('fx.document')}</dt>
            <dd className="num" data-testid="fx-document">
              {money(grossTotal, currency)}
            </dd>
          </div>
        )}
        <div>
          <dt>{t('fx.vatRate')}</dt>
          <dd data-testid="fx-vat-rate">
            {rateLine(fx.vatRate)}
            <span className="muted">
              {' · '}
              {t('fx.vatRate.day', { date: date(fx.vatRateDate) })}
              {' · '}
              {t(`fx.source.${fx.vatRateSource}`)}
            </span>
          </dd>
        </div>
        <div>
          <dt>{t(`fx.paid${suffix}`)}</dt>
          <dd className="num" data-testid="fx-paid">
            {money(fx.paidBase, baseCurrency)}
          </dd>
        </div>
        {implied !== null && (
          <div>
            <dt>{t('fx.impliedRate')}</dt>
            <dd data-testid="fx-implied-rate">{rateLine(implied)}</dd>
          </div>
        )}
      </dl>
      {!compact && <p className="hint">{t(`fx.why${suffix}`, { base: baseCurrency })}</p>}
    </section>
  );
}

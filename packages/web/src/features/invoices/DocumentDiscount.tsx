import { useId } from 'react';
import { useI18n } from '../../i18n';
import type { DiscountMode, Doc } from './model';
import styles from './Invoices.module.css';

interface FieldProps {
  /** Prefix of the ids (`invoice` or `estimate`). */
  idPrefix: string;
  mode: DiscountMode;
  text: string;
  currency: string;
  priceMode: 'net' | 'gross';
  disabled: boolean;
  invalid: boolean;
  onChange: (patch: { discountMode?: DiscountMode; discountText?: string }) => void;
}

/**
 * The discount on the whole document (ADR-0037), below the lines: a value and its unit (% or the currency), like the discount of a line. Empty is no discount.
 * What it comes to is the server's answer; nothing is worked out here.
 */
export function DocumentDiscountField({ idPrefix, mode, text, currency, priceMode, disabled, invalid, onChange }: FieldProps) {
  const { t } = useI18n();
  const hintId = useId();
  const base = `${idPrefix}-discount`;
  return (
    <div className={styles['docDiscount']} data-testid="document-discount">
      <label htmlFor={`${base}-value`} className={styles['docDiscountLabel']}>
        {t('invoice.docDiscount')}
      </label>
      <div className={styles['discountPair']}>
        <input
          id={`${base}-value`}
          className="input"
          inputMode="decimal"
          value={text}
          disabled={disabled}
          aria-describedby={hintId}
          aria-invalid={invalid ? true : undefined}
          onChange={(event) => onChange(mode === 'none' ? { discountText: event.target.value, discountMode: 'percent' } : { discountText: event.target.value })}
        />
        <select id={`${base}-mode`} className="select" aria-label={t('invoice.line.discount.unit')} value={mode === 'amount' ? 'amount' : 'percent'} disabled={disabled} onChange={(event) => onChange({ discountMode: event.target.value as DiscountMode })}>
          <option value="percent">%</option>
          <option value="amount">{currency === 'EUR' ? '€' : currency}</option>
        </select>
      </div>
      {invalid && <div className="field-error">{t('invoice.line.discount.invalid')}</div>}
      <p id={hintId} className="hint">
        {t(priceMode === 'gross' ? 'invoice.docDiscount.hint.gross' : 'invoice.docDiscount.hint.net')}
      </p>
    </div>
  );
}

/** The rows of a totals list that come before the rows per tax rate when the document has a discount: the sum before it and the discount. */
export function DiscountTotalsRows({ doc }: { doc: Pick<Doc, 'totals' | 'discount' | 'currency'> }) {
  const { t, money, percentBp } = useI18n();
  if (doc.totals.discountNet === 0) return null;
  return (
    <>
      <div data-testid="totals-lines-before">
        <dt>{t('invoice.totals.linesBefore')}</dt>
        <dd className="num">{money(doc.totals.net + doc.totals.discountNet, doc.currency)}</dd>
      </div>
      <div data-testid="totals-doc-discount">
        <dt>{doc.discount !== null && 'percentBp' in doc.discount ? t('invoice.totals.docDiscountPercent', { rate: percentBp(doc.discount.percentBp) }) : t('invoice.totals.docDiscount')}</dt>
        <dd className="num">{money(-doc.totals.discountNet, doc.currency)}</dd>
      </div>
      {/* the web shows each line after its share (the PDF shows the lines before it): say so where the discount is shown */}
      <div className={`muted ${styles['totalsNote']}`} data-testid="totals-doc-discount-note">
        <dt className="visually-hidden">{t('invoice.totals.docDiscount')}</dt>
        <dd>{t('invoice.docDiscount.sharesNote')}</dd>
      </div>
    </>
  );
}

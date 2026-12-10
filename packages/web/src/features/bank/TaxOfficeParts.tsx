import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import type { MessageKey, Translator } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import type { Transaction } from './bankModel';
import { initialPartTexts, readParts, taxReasonsOf, TAX_PARTS, type PartTexts, type TaxOfficeReason, type TaxPart } from './taxPartsModel';

const LABEL = {
  vat: 'bankBook.taxOffice.part.vat',
  vat_charges: 'bankBook.taxOffice.part.vat_charges',
  income_tax: 'bankBook.taxOffice.part.income_tax',
  income_tax_charges: 'bankBook.taxOffice.part.income_tax_charges',
} as const;
const HINT = {
  vat: 'bankBook.taxOffice.part.vat.hint',
  vat_charges: 'bankBook.taxOffice.part.vat_charges.hint',
  income_tax: 'bankBook.taxOffice.part.income_tax.hint',
  income_tax_charges: 'bankBook.taxOffice.part.income_tax_charges.hint',
} as const;

/** The tax profile in force on a date charges no VAT (a small business): then a refund of VAT is not presumed. */
function useSmallBusiness(on: string): boolean {
  const profiles = useQuery(commandQuery('tax_profile.list', {}, 5 * 60_000));
  const options = useQuery(commandQuery('tax_profile.options', {}, 10 * 60_000));
  const period = profiles.data?.periods.find((candidate) => candidate.validFrom <= on && (candidate.validTo === null || on <= candidate.validTo));
  const scheme = options.data?.schemes.find((candidate) => candidate.key === period?.vatScheme);
  return scheme !== undefined && !scheme.chargesVat;
}

export function taxOfficeReasonText(reason: TaxOfficeReason, t: Translator['t']): string | undefined {
  switch (reason.code) {
    case 'tax_office_name':
      return t('bankBook.taxOffice.reason.name');
    case 'tax_office_iban':
      return t(`bankBook.taxOffice.reason.iban.${reason.basis}` as MessageKey);
    case 'remittance_code':
      return t(reason.period === null ? 'bankBook.taxOffice.reason.code' : 'bankBook.taxOffice.reason.codePeriod', { code: reason.settlementCode, period: reason.period ?? '' });
    case 'charges_choose_tax':
      return t('bankBook.taxOffice.reason.charges', { code: reason.settlementCode });
    case 'unknown_code':
      return t('bankBook.taxOffice.reason.unknown', { code: reason.settlementCode });
    case 'no_code':
      return t('bankBook.taxOffice.reason.none');
    case 'several_parts':
      return t('bankBook.taxOffice.reason.several');
    case 'vat_filing_payable_equal':
      return t('bankBook.taxOffice.reason.filing', { from: reason.from, to: reason.to });
    default:
      return undefined;
  }
}

/**
 * The tax-office booking in parts: four amounts (VAT; surcharges and interest on the VAT; income tax; surcharges and interest on the income
 * tax), prefilled from the proposal, the part that is not distributed yet shown, and the booking offered only when the parts add up to the
 * open amount. Reports the parts it reads (or `undefined` while the form is not ready).
 */
export function TaxOfficeParts({ transaction, onParts }: { transaction: Transaction; onParts: (parts: ReadonlyArray<{ part: TaxPart; amount: number }> | undefined) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const wanted = Math.abs(transaction.openAmount);
  const credit = transaction.openAmount > 0;
  const suggestion = useQuery({ ...commandQuery('bank_transaction.suggest', { id: transaction.id, limit: 8 }, 0), refetchOnMount: 'always' });
  const small = useSmallBusiness(transaction.bookingDate);
  const proposal = suggestion.data?.taxOffice ?? null;
  const initial = useMemo(() => initialPartTexts(proposal, wanted, credit, small, i18n.locale), [proposal, wanted, credit, small, i18n.locale]);
  const [edited, setEdited] = useState<Partial<Record<TaxPart, string>>>({});
  const texts: PartTexts = { ...initial, ...edited };
  const read = readParts(texts, wanted);

  const key = JSON.stringify(read.ready ? read.parts : null);
  useEffect(() => {
    onParts(read.ready ? read.parts : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const reasons = proposal === null ? [] : taxReasonsOf(proposal).flatMap((reason) => {
    const text = taxOfficeReasonText(reason, t);
    return text === undefined ? [] : [text];
  });
  const chargesPending = proposal?.parts.some((entry) => entry.part === null) === true;

  return (
    <div className="stack-sm" data-testid="tax-office-fields">
      {suggestion.isError && <ErrorNotice error={suggestion.error} />}
      {reasons.length > 0 && (
        <ul className="hint" aria-label={t('bankBook.taxOffice.reasons')} data-testid="tax-office-reasons">
          {reasons.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      {chargesPending && (
        <p className="hint" data-testid="tax-office-choose-tax">
          {t('bankBook.taxOffice.chooseTax')}
        </p>
      )}
      <p className="hint">{t('bankBook.taxOffice.lead', { amount: i18n.money(wanted, transaction.currency) })}</p>
      {TAX_PARTS.map((part) => {
        const error = read.errors[part];
        return (
          <div className="field" key={part}>
            <label htmlFor={`bank-book-part-${part}`}>{t(LABEL[part])}</label>
            <input
              id={`bank-book-part-${part}`}
              className="input"
              inputMode="decimal"
              autoComplete="off"
              value={texts[part]}
              onChange={(event) => setEdited((previous) => ({ ...previous, [part]: event.target.value }))}
              aria-invalid={error === undefined ? undefined : true}
              aria-describedby={`bank-book-part-${part}-hint`}
              style={{ maxWidth: '12rem' }}
            />
            <div className="hint" id={`bank-book-part-${part}-hint`}>
              {t(HINT[part])}
            </div>
            {error !== undefined && <div className="field-error">{error === 'ambiguous' ? t('invoice.line.price.ambiguous') : t('invoice.line.price.invalid')}</div>}
          </div>
        );
      })}
      <p data-testid="tax-office-rest" className={read.rest === 0 ? undefined : 'field-error'}>
        {read.rest === 0 ? t('bankBook.taxOffice.restNone') : read.rest > 0 ? t('bankBook.taxOffice.restOpen', { amount: i18n.money(read.rest, transaction.currency), wanted: i18n.money(wanted, transaction.currency) }) : t('bankBook.taxOffice.restOver', { amount: i18n.money(-read.rest, transaction.currency), wanted: i18n.money(wanted, transaction.currency) })}
      </p>
    </div>
  );
}

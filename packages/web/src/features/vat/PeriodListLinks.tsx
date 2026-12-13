import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { listFiltersToSearch, useVatDateChoices, type ListFilters, type Period } from '../filters';
import styles from './Vat.module.css';
import { periodRange, type PeriodRef } from './vatModel';

/**
 * From a VAT period to the lists behind it (ADR-0053, section 7): "Belege dieses Zeitraums" and "Rechnungen dieses Zeitraums",
 * filtered by the period and the date that decides it under the tax profile: the payment date under cash-basis VAT, the supply
 * date under accrual-basis VAT. A profile that changes inside the period leaves both open: the links then use each list's own
 * date and no second one. The receipts link goes to the tab of booked receipts (the ones that are in the return), the invoices
 * link to "Bezahlt" under the payment date and to the open ones otherwise (the tabs of the list are states, there is no tab for all).
 */
export function PeriodListLinks({ period }: { period: PeriodRef }) {
  const { t } = useI18n();
  const choices = useVatDateChoices(periodRange(period));
  if (choices === undefined) return null;
  const dateField = choices.length === 1 ? choices[0] : undefined;
  const listPeriod: Period = period.kind === 'month' ? { kind: 'month', year: period.year, month: period.number } : { kind: 'quarter', year: period.year, quarter: period.number };
  const filters: ListFilters = { period: listPeriod, ...(dateField !== undefined && { dateField }) };
  const search = listFiltersToSearch(filters);
  return (
    <nav className={styles['listLinks']} aria-label={t('vat.listLinks.label')} data-testid="vat-list-links">
      <Link to="/receipts" search={{ status: 'booked', ...search }} data-testid="vat-receipts-link">
        {t('vat.listLinks.receipts')}
      </Link>
      <Link to="/invoices" search={{ ...(dateField === 'payment' && { tab: 'paid' as const }), ...search }} data-testid="vat-invoices-link">
        {t('vat.listLinks.invoices')}
      </Link>
    </nav>
  );
}

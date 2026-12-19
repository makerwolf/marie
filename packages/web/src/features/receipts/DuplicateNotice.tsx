import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import type { ReceiptDetail } from './receiptModel';

/**
 * Other receipts that may be the same document in another file (a scan, a photo, a newly downloaded PDF): found by the server from the values of this
 * receipt. Each is a link to its page; the person decides, and sets this receipt aside with "Ablehnen" if it is the same document.
 */
export function DuplicateNotice({ receipt }: { receipt: Pick<ReceiptDetail, 'duplicates'> }) {
  const { t, money, date } = useI18n();
  // Older answers and test doubles may lack the field.
  const duplicates = receipt.duplicates ?? [];
  if (duplicates.length === 0) return null;
  return (
    <Alert kind="warn" live={false} title={t('review.duplicates.title')}>
      <ul className="stack-sm" data-testid="duplicates">
        {duplicates.map((other) => (
          <li key={other.receiptId} data-testid="duplicate">
            <Link to="/receipts/$receiptId" params={{ receiptId: other.receiptId }}>
              {[
                other.supplierName ?? t('review.duplicates.noSupplier'),
                other.documentNumber,
                other.issueDate === null ? null : date(other.issueDate),
                other.grossTotal === null ? null : money(other.grossTotal, other.currency ?? 'EUR'),
              ]
                .filter((part) => part !== null && part !== '')
                .join(' · ')}
            </Link>{' '}
            <span className="muted">
              ({t(`receipts.status.${other.status}`)}): {t(`review.duplicates.reason.${other.reason}`)}
            </span>
          </li>
        ))}
      </ul>
      <p>{t('review.duplicates.advice')}</p>
    </Alert>
  );
}

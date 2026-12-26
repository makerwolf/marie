import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import styles from './Notes.module.css';

/**
 * Below the note of a booking: the notes of the receipts it carries, read where they are and changed there (ADR-0075 section 3). Nothing is shown for
 * a receipt without a note, without `receipts:read`, or when reading the receipt fails.
 */
export function ReceiptNotes({ receiptIds }: { receiptIds: readonly string[] }) {
  const { t } = useI18n();
  const canRead = useCan('receipts:read');
  const canWrite = useCan('receipts:write');
  const titleId = useId();
  const receipts = useQueries({ queries: receiptIds.map((id) => ({ ...commandQuery('receipt.get', { id }, 30_000), enabled: canRead })) });
  return receipts.map((query, index) => {
    const data = query.data;
    const note = data?.note ?? null;
    const id = receiptIds[index];
    if (!canRead || data === undefined || note === null || id === undefined) return null;
    const name = data.supplierName || data.files[0]?.originalName;
    return (
      <section key={id} className="stack-sm" aria-labelledby={`${titleId}-${index}`} data-testid="receipt-note">
        <h2 id={`${titleId}-${index}`} className="h3">
          {receiptIds.length > 1 && name ? t('note.receiptOf', { name }) : t('note.receipt')}
        </h2>
        <p className={styles['text']}>{note.text}</p>
        <p>
          <Link to="/receipts/$receiptId" params={{ receiptId: id }}>
            {t(canWrite ? 'note.receipt.change' : 'note.receipt.open')}
          </Link>
        </p>
      </section>
    );
  });
}

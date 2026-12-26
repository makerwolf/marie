import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import styles from './Notes.module.css';

/** A note of something a booking carries. */
export interface CarriedNote {
  readonly id: string;
  readonly name: string | null | undefined;
  readonly text: string;
}

/**
 * The notes of the receipts a booking carries (ADR-0075 section 3). Nothing for a receipt without a note, without `receipts:read`, or when reading the
 * receipt fails. The page reads them once, for the sign beside its title and the blocks below.
 */
export function useReceiptNotes(receiptIds: readonly string[]): readonly CarriedNote[] {
  const canRead = useCan('receipts:read');
  const receipts = useQueries({ queries: receiptIds.map((id) => ({ ...commandQuery('receipt.get', { id }, 30_000), enabled: canRead })) });
  return receipts.flatMap(({ data }, index) => {
    const id = receiptIds[index];
    const note = data?.note ?? null;
    return !canRead || data === undefined || note === null || id === undefined ? [] : [{ id, name: data.supplierName || data.files[0]?.originalName, text: note.text }];
  });
}

/** Below the note of a booking: read where they are and changed there. */
export function ReceiptNotes({ notes, several }: { notes: readonly CarriedNote[]; /** The entry carries more than one receipt: each block names its own. */ several: boolean }) {
  const { t } = useI18n();
  const canWrite = useCan('receipts:write');
  const titleId = useId();
  return notes.map(({ id, name, text }, index) => (
    <section key={id} className="stack-sm" aria-labelledby={`${titleId}-${index}`} data-testid="receipt-note">
      <h2 id={`${titleId}-${index}`} className="h3" tabIndex={-1} data-note-heading>
        {several && name ? t('note.receiptOf', { name }) : t('note.receipt')}
      </h2>
      <p className={styles['text']}>{text}</p>
      <p>
        <Link to="/receipts/$receiptId" params={{ receiptId: id }}>
          {t(canWrite ? 'note.receipt.change' : 'note.receipt.open')}
        </Link>
      </p>
    </section>
  ));
}

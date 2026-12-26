import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import styles from './Notes.module.css';

/** A note of a receipt or invoice that a booking carries. */
export interface CarriedNote {
  readonly kind: 'receipt' | 'invoice' | 'archived_invoice';
  readonly id: string;
  /** The supplier of a receipt, the number of an invoice. */
  readonly name: string | null | undefined;
  /** How many of its kind the entry carries: with several, each block names its own. */
  readonly of: number;
  readonly text: string;
}

/**
 * The notes of what a booking carries (ADR-0075 section 3). Nothing for a record without a note, without the right to read it, or when reading it
 * fails. The page reads them once, for the sign beside its title and the blocks below.
 */
export function useCarriedNotes(receiptIds: readonly string[], invoiceIds: readonly string[], archivedIds: readonly string[]): readonly CarriedNote[] {
  const canReceipts = useCan('receipts:read');
  const canInvoices = useCan('invoices:read');
  const receipts = useQueries({ queries: receiptIds.map((id) => ({ ...commandQuery('receipt.get', { id }, 30_000), enabled: canReceipts })) });
  const invoices = useQueries({ queries: invoiceIds.map((id) => ({ ...commandQuery('invoice.get', { id }, 30_000), enabled: canInvoices })) });
  const archived = useQueries({ queries: archivedIds.map((id) => ({ ...commandQuery('archived_invoice.get', { id }, 30_000), enabled: canInvoices })) });
  const carried = (kind: CarriedNote['kind'], ids: readonly string[], allowed: boolean, records: readonly ({ name: string | null | undefined; text: string | undefined } | undefined)[]): CarriedNote[] =>
    records.flatMap((record, index) => {
      const id = ids[index];
      return !allowed || record?.text === undefined || id === undefined ? [] : [{ kind, id, name: record.name, of: ids.length, text: record.text }];
    });
  return [
    ...carried('receipt', receiptIds, canReceipts, receipts.map(({ data }) => data && { name: data.supplierName || data.files[0]?.originalName, text: data.note?.text })),
    ...carried('invoice', invoiceIds, canInvoices, invoices.map(({ data }) => data && { name: data.document.number, text: data.document.note?.text })),
    ...carried('archived_invoice', archivedIds, canInvoices, archived.map(({ data }) => data && { name: data.invoice.number, text: data.invoice.note?.text })),
  ];
}

/** Below the note of a booking: read where they are and changed there. */
export function CarriedNotes({ notes }: { notes: readonly CarriedNote[] }) {
  const { t } = useI18n();
  const canWriteReceipts = useCan('receipts:write');
  const canWriteInvoices = useCan('invoices:write');
  const titleId = useId();
  return notes.map(({ kind, id, name, of, text }) => {
    const receipt = kind === 'receipt';
    const title = receipt ? (of > 1 && name ? t('note.receiptOf', { name }) : t('note.receipt')) : of > 1 && name ? t('note.invoiceOf', { name }) : t('note.invoice');
    const link = receipt ? t(canWriteReceipts ? 'note.receipt.change' : 'note.receipt.open') : t(canWriteInvoices ? 'note.invoice.change' : 'note.invoice.open');
    return (
      <section key={id} className="stack-sm" aria-labelledby={`${titleId}-${id}`} data-testid={receipt ? 'receipt-note' : 'invoice-note'}>
        <h2 id={`${titleId}-${id}`} className="h3" tabIndex={-1} data-note-heading>
          {title}
        </h2>
        <p className={styles['text']}>{text}</p>
        <p>
          {receipt ? (
            <Link to="/receipts/$receiptId" params={{ receiptId: id }}>
              {link}
            </Link>
          ) : kind === 'invoice' ? (
            <Link to="/invoices/$invoiceId" params={{ invoiceId: id }}>
              {link}
            </Link>
          ) : (
            <Link to="/invoices/archive/$archivedId" params={{ archivedId: id }}>
              {link}
            </Link>
          )}
        </p>
      </section>
    );
  });
}

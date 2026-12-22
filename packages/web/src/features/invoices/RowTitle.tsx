import styles from './Invoices.module.css';

/** The title of a document in a list row (ADR-0068), below the customer; nothing without one. */
export function RowTitle({ title }: { title: string | null | undefined }) {
  if (title === null || title === undefined || title === '') return null;
  return (
    <span className={styles['rowTitle']} data-testid="row-title">
      {title}
    </span>
  );
}

import { useId, useState } from 'react';
import { useI18n } from '../../i18n';
import type { ReceiptDetail } from './receiptModel';
import styles from './Review.module.css';

/** The names of the systems MARIE can import from, as a person knows them. Any other code is not shown as a name. */
const SYSTEM_NAMES: Readonly<Record<string, string>> = { sevdesk: 'sevdesk' };

/**
 * A small remark in the header of a receipt that came in from another system (origin `import`): a muted tag that says so; pressing it
 * shows the checksum of the original file beside it, so that a person can compare it with the file of the old system.
 */
export function ImportedNote({ receipt }: { receipt: Pick<ReceiptDetail, 'origin' | 'importedFrom' | 'files'> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (receipt.origin !== 'import') return null;
  const system = receipt.importedFrom === null ? undefined : SYSTEM_NAMES[receipt.importedFrom.sourceSystem];
  const label = system === undefined ? t('review.imported.generic') : t('review.imported.from', { system });
  return (
    <>
      {receipt.files.length > 0 ? (
        <button
          type="button"
          className={`${styles['importedTag']} ${styles['importedToggle']}`}
          aria-expanded={open}
          aria-controls={panelId}
          title={t('review.imported.checksumShow')}
          onClick={() => setOpen(!open)}
          data-testid="imported-from"
        >
          {label}
        </button>
      ) : (
        <span className={styles['importedTag']} data-testid="imported-from">
          {label}
        </span>
      )}
      {receipt.importedFrom?.sourceKind === 'invoice_receipt' && (
        <span className={styles['importedTag']} data-testid="imported-from-invoice">
          {t('review.imported.fromInvoice')}
        </span>
      )}
      <span id={panelId} className={styles['importedChecksums']} hidden={!open}>
        {open &&
          receipt.files.map((file) => (
            <span key={file.id} data-testid="imported-checksum">
              {t('review.imported.checksum')}: <code>{file.sha256}</code>
            </span>
          ))}
      </span>
    </>
  );
}

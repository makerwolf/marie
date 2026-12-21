import { useId, useState } from 'react';
import { useI18n } from '../../i18n';
import type { ReceiptDetail } from './receiptModel';
import styles from './Review.module.css';

/** The names of the systems MARIE can import from, as a person knows them. Any other code is not shown as a name. */
const SYSTEM_NAMES: Readonly<Record<string, string>> = { sevdesk: 'sevdesk' };

/**
 * A small remark in the header of a receipt that came in from another system (origin `import`): a muted tag that says so, and a quiet
 * button that shows the checksum of the original file, so that a person can compare it with the file of the old system.
 */
export function ImportedNote({ receipt }: { receipt: Pick<ReceiptDetail, 'origin' | 'importedFrom' | 'files'> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (receipt.origin !== 'import') return null;
  const system = receipt.importedFrom === null ? undefined : SYSTEM_NAMES[receipt.importedFrom.sourceSystem];
  return (
    <>
      <span className={styles['importedTag']} data-testid="imported-from">
        {system === undefined ? t('review.imported.generic') : t('review.imported.from', { system })}
      </span>
      {receipt.importedFrom?.sourceKind === 'invoice_receipt' && (
        <span className={styles['importedTag']} data-testid="imported-from-invoice">
          {t('review.imported.fromInvoice')}
        </span>
      )}
      {receipt.files.length > 0 && (
        <button type="button" className="btn btn-sm btn-quiet" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)} data-testid="imported-checksum-toggle">
          {t('review.imported.checksumShow')}
        </button>
      )}
      <span id={panelId} className={styles['importedChecksums']} hidden={!open}>
        {open &&
          receipt.files.map((file) => (
            <span key={file.id} className="muted" data-testid="imported-checksum">
              {t('review.imported.checksum')}: <code>{file.sha256}</code>
            </span>
          ))}
      </span>
    </>
  );
}

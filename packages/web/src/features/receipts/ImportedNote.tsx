import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import type { ReceiptDetail } from './receiptModel';

/** The names of the systems MARIE can import from, as a person knows them. Any other code is not shown as a name. */
const SYSTEM_NAMES: Readonly<Record<string, string>> = { sevdesk: 'sevdesk' };

/**
 * A receipt that came in from another system (origin `import`): says so, and shows the checksum of the original file, so that a person can
 * compare it with the file of the old system.
 */
export function ImportedNote({ receipt }: { receipt: Pick<ReceiptDetail, 'origin' | 'importedFrom' | 'files'> }) {
  const { t } = useI18n();
  if (receipt.origin !== 'import') return null;
  const system = receipt.importedFrom === null ? undefined : SYSTEM_NAMES[receipt.importedFrom.sourceSystem];
  return (
    <Alert kind="info" live={false}>
      <span data-testid="imported-from">{system === undefined ? t('review.imported.generic') : t('review.imported.from', { system })}</span>
      {receipt.importedFrom?.sourceKind === 'invoice_receipt' && (
        <p data-testid="imported-from-invoice">
          <strong>{t('review.imported.fromInvoice')}</strong>
        </p>
      )}
      {receipt.files.map((file) => (
        <p key={file.id} className="muted" data-testid="imported-checksum">
          {t('review.imported.checksum')}: <code>{file.sha256}</code>
        </p>
      ))}
    </Alert>
  );
}

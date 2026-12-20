import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { ReadAgain } from './ExtractionNote';
import type { ReceiptDetail } from './receiptModel';

export const showsUnreadPages = (receipt: ReceiptDetail): boolean => (receipt.unreadPages ?? 0) > 0 && (receipt.status === 'needs_review' || receipt.status === 'ready');

/**
 * Pages that came after the latest reading (ADR-0065 section 4): the values of the receipt come from a reading that did not know them. A receipt in review offers the
 * second reading (it replaces the values: the dialog says so); a receipt that is ready says to take it back to review first; a booked one says nothing.
 */
export function UnreadPagesNote({ receipt, canWrite, rulesCanRead, unsaved }: { receipt: ReceiptDetail; canWrite: boolean; rulesCanRead: boolean; unsaved: boolean }) {
  const { t } = useI18n();
  // Older answers and test doubles may lack the field.
  const count = receipt.unreadPages ?? 0;
  if (!showsUnreadPages(receipt)) return null;
  const inSeries = receipt.series !== null && receipt.series !== undefined;
  const modelOn = receipt.extractionState.providerOn;
  const canRead = canWrite && !inSeries && (modelOn || rulesCanRead);
  return (
    <Alert kind="warn" live={false} title={t('rfiles.unread.title', { count })}>
      <span data-testid="unread-pages">{t('rfiles.unread.body', { count })}</span>
      {receipt.status === 'ready' ? (
        <span data-testid="unread-ready">{t('rfiles.unread.ready')}</span>
      ) : canRead ? (
        <ReadAgain receiptId={receipt.id} unsaved={unsaved} storedHint={receipt.extractionHint ?? ''} modelOn={modelOn} />
      ) : (
        canWrite && !inSeries && <span data-testid="unread-cannot">{t('rfiles.unread.cannot')}</span>
      )}
    </Alert>
  );
}

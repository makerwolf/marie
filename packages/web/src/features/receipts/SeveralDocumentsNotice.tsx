import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { refreshAfterFiles } from './receiptFilesModel';
import type { ReceiptDetail } from './receiptModel';
import { SplitDialog, useRangesText } from './SplitDialog';
import { documentRangesOf, proposalFileOf } from './splitModel';

/**
 * The first reading found several documents in one PDF (ADR-0066 section 4): no values were stored and the receipt waits in the inbox. Three ways on, nothing happens by itself:
 * split as proposed, look at the pages and set the cuts, or read the file as one document.
 */
export function SeveralDocumentsNotice({ receipt, canWrite }: { receipt: ReceiptDetail; canWrite: boolean }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const textOf = useRangesText();
  const [looking, setLooking] = useState(false);
  const proposal = documentRangesOf(receipt.extraction) ?? [];
  // The dialog outlives the proposal: once the split went through the run is gone, and the dialog still names the new receipts.
  const kept = useRef(proposal);
  if (proposal.length >= 2) kept.current = proposal;
  const file = proposalFileOf(receipt);
  const editable = receipt.status === 'inbox' || receipt.status === 'needs_review' || receipt.status === 'ready';

  const accept = useMutation({
    mutationFn: () =>
      callCommand('receipt.split', {
        receiptId: receipt.id,
        fileId: file?.id ?? '',
        ranges: proposal,
      }),
    onSuccess: (result) =>
      refreshAfterFiles(
        client,
        receipt.id,
        result.receipt as ReceiptDetail,
        result.newReceipts.map((entry) => entry.id),
      ),
  });
  const asOne = useMutation({
    mutationFn: () => callCommand('receipt.extract', { id: receipt.id, asOneDocument: true }),
    onSuccess: (updated) => refreshAfterFiles(client, receipt.id, updated),
  });

  const shown = proposal.length >= 2 && editable && file !== undefined;
  const busy = accept.isPending || asOne.isPending;
  const error = accept.error ?? asOne.error;
  return (
    <>
      {shown && (
        <Alert kind="warn" live={false} title={t('split.notice.title', { count: proposal.length })}>
          <div className="stack-sm" data-testid="several-documents">
            <p>{t('split.notice.body', { ranges: textOf(proposal) })}</p>
            {canWrite && (
              <div className="cluster">
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => accept.mutate()} data-testid="split-accept">
                  {accept.isPending ? t('split.notice.busy') : t('split.notice.accept')}
                </button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setLooking(true)} data-testid="split-look">
                  {t('split.notice.look')}
                </button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => asOne.mutate()} data-testid="split-as-one">
                  {asOne.isPending ? t('split.notice.busy') : t('split.notice.asOne')}
                </button>
              </div>
            )}
            {error !== null && <ErrorNotice error={error} />}
          </div>
        </Alert>
      )}
      {canWrite && <SplitDialog receipt={receipt} open={looking} onClose={() => setLooking(false)} proposal={kept.current} />}
    </>
  );
}

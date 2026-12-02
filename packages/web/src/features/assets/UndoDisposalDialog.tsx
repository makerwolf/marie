import { useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { invalidateAfterDisposal } from './DisposeDialog';

/** Taking a disposal back: a confirmation first, the refusal (closed year, and so on) shown inside. */
export function UndoDisposalDialog({ assetId, onClose }: { assetId: string; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const client = useQueryClient();
  const undo = useCommandMutation('asset.undo_disposal', {
    onSuccess: async () => {
      await invalidateAfterDisposal(client);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      footer={
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={undo.isPending} onClick={() => undo.mutate({ id: assetId })} data-testid="confirm-undo-disposal">
            {undo.isPending ? t('asset.undo.working') : t('asset.undo.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={undo.isPending}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('asset.undo.title')}</h2>
        <p>{t('asset.undo.lead')}</p>
        {undo.isError && <ErrorNotice error={undo.error} />}
      </div>
    </Dialog>
  );
}

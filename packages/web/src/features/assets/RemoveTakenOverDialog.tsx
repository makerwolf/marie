import { useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import { useCommandMutation } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { invalidateAfterTakeOver } from './TakeOverDialog';

/** Taking the taking over back: a confirmation first, the refusal (closed year, depreciation posted, disposed) shown inside. */
export function RemoveTakenOverDialog({ assetId, onClose }: { assetId: string; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const client = useQueryClient();
  const remove = useCommandMutation('asset.remove_taken_over', {
    onSuccess: async () => {
      await invalidateAfterTakeOver(client);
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
          <button type="button" className="btn btn-primary" disabled={remove.isPending} onClick={() => remove.mutate({ id: assetId })} data-testid="confirm-remove-taken-over">
            {remove.isPending ? t('asset.removeTakenOver.working') : t('asset.removeTakenOver.confirm')}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={remove.isPending}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('asset.removeTakenOver.title')}</h2>
        <p>{t('asset.removeTakenOver.lead')}</p>
        {remove.isError && <ErrorNotice error={remove.error} />}
      </div>
    </Dialog>
  );
}

import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCan, useCommandMutation, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';

/**
 * The hint where receipt recognition is missing (ADR-0056, section 4): "Einrichten" opens the page, "Ohne Erkennung arbeiten" stores `off`
 * and the hint is gone. The caller shows it only to a person who may change the setting and only while the setting is undecided.
 */
export function ExtractionHintBox({ title }: { title?: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const turnOff = useCommandMutation('extraction_settings.set', {
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['command', 'extraction_settings.get'] }),
        client.invalidateQueries({ queryKey: ['command', 'receipt.get'] }),
        client.invalidateQueries({ queryKey: ['command', 'receipt.list'] }),
      ]);
    },
  });
  return (
    <Alert kind="info" title={title ?? t('extractionSetup.hint.title')} live={false}>
      <span data-testid="extraction-hint">{t('extractionSetup.hint.body')}</span>
      {turnOff.error !== null && <ErrorNotice error={turnOff.error} />}
      <span className="cluster">
        <Link to="/settings/extraction" className="btn btn-sm btn-primary" data-testid="extraction-hint-setup">
          {t('extractionSetup.hint.setup')}
        </Link>
        <button type="button" className="btn btn-sm" disabled={turnOff.isPending} onClick={() => turnOff.mutate({ state: 'off' })} data-testid="extraction-hint-off">
          {t('extractionSetup.hint.off')}
        </button>
      </span>
    </Alert>
  );
}

/** Above the receipt list: reads the setting, and shows the hint to the owner while nothing was decided. Others, and every other state, see nothing. */
export function ExtractionListHint() {
  const canSetUp = useCan('extraction_settings:write');
  const setting = useCommandQuery('extraction_settings.get', {}, { enabled: canSetUp });
  if (!canSetUp || setting.data?.state !== 'undecided') return null;
  return <ExtractionHintBox />;
}

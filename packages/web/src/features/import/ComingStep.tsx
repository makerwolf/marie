import { useI18n, type MessageKey } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { stepStateKey, type Draft, type ImportStep } from './importModel';
import styles from './Import.module.css';

/**
 * The page of a step whose screen is built later: what the step is for, its state, and that the command line can fill it meanwhile.
 * Only the exceptions step uses it now; it gets a component of its own when its screen exists.
 */
export function ComingStep({ step, draft, description }: { step: ImportStep; draft: Draft; description: MessageKey }) {
  const { t, date } = useI18n();
  const state = stepStateKey(step, draft, undefined, date);
  return (
    <div className="stack" data-testid={`import-later-${step}`}>
      <p className="muted">{t(description)}</p>
      <Alert kind="info" title={t('import.later.title')} live={false}>
        <span>{t('import.later.body')}</span>
      </Alert>
      <dl className={styles['facts']}>
        <dt>{t('import.later.state')}</dt>
        <dd>{t(state.key, state.values)}</dd>
      </dl>
    </div>
  );
}

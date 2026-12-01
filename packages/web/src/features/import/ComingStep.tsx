import { useI18n, type MessageKey } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { stepStateKey, type Draft, type ImportStep } from './importModel';
import styles from './Import.module.css';

/**
 * The page of a step whose screen is built later: what the step is for, its state, and that the command line can fill it meanwhile.
 * Each of the four steps that use it (bank, accounts, invoices, exceptions) gets a component of its own when its screen exists.
 */
export function ComingStep({ step, draft, description, mapping }: { step: ImportStep; draft: Draft; description: MessageKey; mapping?: keyof Draft['mappings'] }) {
  const { t, date } = useI18n();
  const state = stepStateKey(step, draft, undefined, date);
  const saved = mapping === undefined ? undefined : draft.mappings[mapping];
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
      {saved !== undefined && saved.rows !== null && saved.rows > 0 && <p>{t('import.later.rows', { count: saved.rows })}</p>}
      {saved !== undefined && saved.problems.length > 0 && (
        <section className="stack-sm" aria-labelledby={`import-later-problems-${step}`}>
          <h3 id={`import-later-problems-${step}`} className="h4">
            {t('import.later.problems')}
          </h3>
          <ul className={styles['list']}>
            {saved.problems.map((problem) => (
              <li key={problem.code}>
                <code>{problem.code}</code>: {problem.count}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

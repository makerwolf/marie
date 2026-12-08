import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { domainText, reasonText, type Draft, type MappingState } from './importModel';
import styles from './Import.module.css';

/** What the form needs of the mutation of its set command. It lives in the step, outside the form, so it survives the form being rebuilt after a save. */
export interface SaveMutation {
  readonly mutate: (mapping: Record<string, unknown>) => void;
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly error: Error | null;
}

/** The mapping screens need the plan: say which step comes first when there is none. */
export function PlanGate({ draft, children }: { draft: Draft; children: ReactNode }) {
  const i18n = useI18n();
  const { t } = i18n;
  const plan = draft.plan;
  if (plan.state === 'ready') return <>{children}</>;
  const first = plan.state === 'source_missing' || plan.state === 'not_configured' ? 'source' : plan.state === 'scope_missing' ? 'scope' : null;
  return (
    <Alert kind="info" title={t('import.mapping.notReady.title')} live={false} id="import-mapping-not-ready">
      {first !== null ? (
        <span>
          {t('import.mapping.notReady.first', { step: t(`import.step.${first}`) })}{' '}
          <Link to="/settings/import" search={first === 'source' ? {} : { step: first }}>
            {t('import.mapping.notReady.go', { step: t(`import.step.${first}`) })}
          </Link>
        </span>
      ) : (
        <span>{t('import.mapping.notReady.failed', { reason: domainText(i18n, plan.code) })}</span>
      )}
    </Alert>
  );
}

/** The state of the saved mapping and the problem codes with their counts. */
export function SavedState({ state, problems, rows }: { state: MappingState; problems: readonly { code: string; count: number }[]; rows?: number | null }) {
  const i18n = useI18n();
  const { t, number } = i18n;
  return (
    <section className="stack-sm" aria-labelledby="import-saved-title" data-testid="import-mapping-state">
      <h3 id="import-saved-title" className="h4">
        {t('import.mapping.saved.title')}
      </h3>
      <p>
        <strong>{t(`import.state.mapping.${state}`)}</strong>
        {rows != null && rows > 0 ? `. ${t('import.mapping.saved.rows', { count: rows })}` : ''}
      </p>
      {problems.length > 0 && (
        <ul className={styles['list']}>
          {problems.map((problem) => (
            <li key={problem.code}>
              {reasonText(i18n, problem.code)} <code className={styles['code']}>{problem.code}</code>: {number(problem.count)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The save button, the mark for unsaved changes and the refusal of the server (the person's input stays in the form). */
export function SaveBar({ canWrite, dirty, mutation, localError, openCount, onJumpOpen }: { canWrite: boolean; dirty: boolean; mutation: SaveMutation; localError?: string | undefined; openCount?: number | undefined; onJumpOpen?: (() => void) | undefined }) {
  const { t } = useI18n();
  return (
    <div className={`stack-sm ${styles['saveBar']}`} data-testid="import-mapping-savebar">
      {localError !== undefined && <Alert kind="error">{localError}</Alert>}
      {mutation.error !== null && <ErrorNotice error={mutation.error} />}
      {mutation.isSuccess && !dirty && mutation.error === null && <Alert kind="ok">{t('import.mapping.saved.done')}</Alert>}
      {canWrite && (
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={mutation.isPending} data-testid="import-mapping-save">
            {t('import.mapping.save')}
          </button>
          {dirty && (
            <span className="muted" role="status" data-testid="import-mapping-dirty">
              {t('import.mapping.unsaved')}
            </span>
          )}
          {openCount !== undefined && openCount > 0 && (
            <>
              <span className="muted" data-testid="import-mapping-open-count">
                {t('import.mapping.open.count', { count: openCount })}
              </span>
              {onJumpOpen !== undefined && (
                <button type="button" className="btn" onClick={onJumpOpen} data-testid="import-mapping-jump-open">
                  {t('import.mapping.open.jump')}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

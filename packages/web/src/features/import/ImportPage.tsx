import { Link } from '@tanstack/react-router';
import { ApiError } from '../../api/errors';
import { useCan, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { AccountsStep } from './AccountsStep';
import { BankStep } from './BankStep';
import { ExceptionsStep } from './ExceptionsStep';
import { IMPORT_STEPS, stepStateKey, type Draft, type ImportStep } from './importModel';
import { useImportDraft, useRunStatus } from './importQueries';
import { InvoicesStep } from './InvoicesStep';
import { ReportStep } from './ReportStep';
import { RunStep } from './RunStep';
import { ScopeStep } from './ScopeStep';
import { SourceStep } from './SourceStep';
import { StartStep } from './StartStep';
import styles from './Import.module.css';

/** The server has no import folder: say what to set, without guessing where it is. */
function NotConfigured() {
  const { t } = useI18n();
  return (
    <Alert kind="info" title={t('import.notConfigured.title')} live={false}>
      <span>{t('import.notConfigured.body')}</span>
    </Alert>
  );
}

function StepNav({ draft }: { draft: Draft }) {
  const { t, date } = useI18n();
  const run = useRunStatus();
  const profiles = useCommandQuery('tax_profile.list', {}, { staleTime: 5 * 60_000 });
  const profileFrom = profiles.data?.periods.map((period) => period.validFrom).sort()[0] ?? null;
  return (
    <nav className={styles['stepNav']} aria-label={t('import.steps.label')}>
      <ol className={styles['steps']}>
        {IMPORT_STEPS.map((step) => {
          const state = stepStateKey(step, draft, run.data, date, profileFrom);
          return (
            <li key={step} className={styles['step']}>
              <Link to="/settings/import" search={step === 'source' ? {} : { step }} className={styles['stepLink']} activeOptions={{ exact: true, includeSearch: true }} data-testid={`import-step-${step}`}>
                <span className={styles['stepName']}>{t(`import.step.${step}`)}</span>
                <span className={styles['stepState']}>{t(state.key, state.values)}</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StepBody({ step, draft, canWrite }: { step: ImportStep; draft: Draft; canWrite: boolean }) {
  switch (step) {
    case 'source':
      return <SourceStep draft={draft} canWrite={canWrite} />;
    case 'scope':
      return <ScopeStep draft={draft} canWrite={canWrite} />;
    case 'start':
      return <StartStep draft={draft} canWrite={canWrite} />;
    case 'bank':
      return <BankStep draft={draft} canWrite={canWrite} />;
    case 'accounts':
      return <AccountsStep draft={draft} canWrite={canWrite} />;
    case 'invoices':
      return <InvoicesStep draft={draft} canWrite={canWrite} />;
    case 'report':
      return <ReportStep draft={draft} />;
    case 'exceptions':
      return <ExceptionsStep draft={draft} canWrite={canWrite} />;
    case 'run':
      return <RunStep draft={draft} canWrite={canWrite} />;
  }
}

function Steps({ step }: { step: ImportStep }) {
  const { t } = useI18n();
  const canWrite = useCan('import:write');
  const draft = useImportDraft();
  if (draft.isError) {
    // Every other command is refused with this code when the server has no import folder.
    return draft.error instanceof ApiError && draft.error.code === 'import_not_configured' ? <NotConfigured /> : <ErrorNotice error={draft.error} />;
  }
  if (draft.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  if (!draft.data.configured) return <NotConfigured />;
  const data = draft.data;
  return (
    <div className={styles['layout']} data-full-width>
      <StepNav draft={data} />
      <section className={`card stack ${styles['panel']}`} aria-labelledby="import-step-title">
        <div className="stack-sm">
          <p className="hint">{t('import.step.number', { number: IMPORT_STEPS.indexOf(step) + 1, total: IMPORT_STEPS.length })}</p>
          <h2 id="import-step-title" className="h3">
            {t(`import.step.${step}`)}
          </h2>
        </div>
        {!canWrite && (
          <Alert kind="info" live={false}>
            <span>{t('import.readOnly')}</span>
          </Alert>
        )}
        <StepBody step={step} draft={data} canWrite={canWrite} />
      </section>
    </div>
  );
}

export function ImportPage({ step }: { step: ImportStep }) {
  const { t } = useI18n();
  const canRead = useCan('import:read');
  return (
    <>
      <PageHeader
        title={t('import.title')}
        lead={t('import.lead')}
        actions={
          <Link to="/settings" className="btn">
            {t('import.back')}
          </Link>
        }
      />
      {canRead ? (
        <Steps step={step} />
      ) : (
        <Alert kind="warn" live={false}>
          <span>{t('import.noAccess')}</span>
        </Alert>
      )}
    </>
  );
}

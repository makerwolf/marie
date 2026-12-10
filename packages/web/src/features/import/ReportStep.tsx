import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { BlockerText } from './BlockerText';
import { blockersOf, domainText, type Blocker, type Draft, type ImportStep } from './importModel';
import { useImportPreview } from './importQueries';
import { ReportView } from './ReportView';
import styles from './Import.module.css';

/** The step where a person solves a blocker (a tax year blocker carries its own link). */
function stepOf(blocker: Blocker): ImportStep | null {
  switch (blocker.kind) {
    case 'plan':
      return blocker.state === 'scope_missing' ? 'scope' : 'source';
    case 'mapping':
      return blocker.mapping === 'bank' ? 'bank' : blocker.mapping === 'account' ? 'accounts' : 'invoices';
    case 'undecided':
      return 'exceptions';
    case 'foreignCurrency':
      return null;
    case 'blocking':
      return 'source';
    case 'taxYears':
    case 'running':
      return null;
  }
}

export function ReportStep({ draft }: { draft: Draft }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const ready = draft.plan.state === 'ready';
  const preview = useImportPreview(ready);

  if (draft.plan.state !== 'ready') {
    return (
      <Alert kind="info" title={t('import.report.waiting.title')} live={false}>
        <span>{t(`import.report.waiting.${draft.plan.state}`)}</span>
        {draft.plan.code !== null && <small>{domainText(i18n, draft.plan.code)}</small>}
      </Alert>
    );
  }
  if (preview.isError) return <ErrorNotice error={preview.error} />;
  if (preview.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const { report, seal } = preview.data;
  const blockers = blockersOf(draft, preview.data, false);
  return (
    <div className="stack">
      {blockers.length === 0 ? (
        <Alert kind="ok" title={t('import.report.verdict.ok')} live={false}>
          <Link to="/settings/import" search={{ step: 'run' }}>
            {t('import.report.verdict.ok.link', { step: t('import.step.run') })}
          </Link>
        </Alert>
      ) : (
        <Alert kind="warn" title={t('import.report.verdict.todo')} live={false}>
          <ul className={styles['list']} data-testid="import-report-blockers">
            {blockers.map((blocker) => {
              const step = stepOf(blocker);
              return (
                <li key={blocker.kind === 'mapping' ? `mapping-${blocker.mapping}` : blocker.kind}>
                  <BlockerText blocker={blocker} />
                  {step !== null && (
                    <>
                      {' '}
                      <Link to="/settings/import" search={{ step }}>
                        {t('import.report.toStep', { step: t(`import.step.${step}`) })}
                      </Link>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Alert>
      )}
      <p className="muted">{t('import.report.lead')}</p>
      <dl className={styles['facts']}>
        <dt>{t('import.report.facts.cutover')}</dt>
        <dd>{date(report.cutover)}</dd>
        <dt>{t('import.report.facts.closed')}</dt>
        <dd>{report.closedThroughYear === null ? t('import.report.facts.noClosed') : report.closedThroughYear}</dd>
        <dt>{t('import.report.facts.seal')}</dt>
        <dd>{t(`import.source.seal.${seal}`)}</dd>
      </dl>
      <ReportView report={report} />
    </div>
  );
}

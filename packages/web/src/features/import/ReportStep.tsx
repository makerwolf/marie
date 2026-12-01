import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { domainText, type Draft } from './importModel';
import { useImportPreview } from './importQueries';
import { ReportView } from './ReportView';
import styles from './Import.module.css';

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
  const { report, seal, undecided } = preview.data;
  return (
    <div className="stack">
      <p className="muted">{t('import.report.lead')}</p>
      <dl className={styles['facts']}>
        <dt>{t('import.report.facts.cutover')}</dt>
        <dd>{date(report.cutover)}</dd>
        <dt>{t('import.report.facts.closed')}</dt>
        <dd>{report.closedThroughYear === null ? t('import.report.facts.noClosed') : report.closedThroughYear}</dd>
        <dt>{t('import.report.facts.seal')}</dt>
        <dd>{t(`import.source.seal.${seal}`)}</dd>
        <dt>{t('import.report.facts.undecided')}</dt>
        <dd>{undecided}</dd>
      </dl>
      <ReportView report={report} />
    </div>
  );
}

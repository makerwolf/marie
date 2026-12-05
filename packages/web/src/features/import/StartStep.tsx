import { useCan, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { schemeName, TaxProfileForm } from '../start/TaxProfileForm';
import { type Draft } from './importModel';
import { useImportPreview } from './importQueries';
import styles from './Import.module.css';

/** The step "start" (ADR-0033, section 1): the VAT scheme and the date from which the books use it. The import books payments from the year of this date on. */
export function StartStep({ draft }: { draft: Draft; canWrite: boolean }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const canSet = useCan('ledger:write');
  const profiles = useCommandQuery('tax_profile.list', {}, { staleTime: 5 * 60_000 });
  const ready = draft.plan.state === 'ready';
  const preview = useImportPreview(ready);
  const options = useCommandQuery('tax_profile.options', {}, { staleTime: 5 * 60_000, enabled: profiles.data !== undefined && profiles.data.periods.length === 0 && ready });

  if (profiles.isError) return <ErrorNotice error={profiles.error} />;
  if (profiles.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }

  const periods = [...profiles.data.periods].sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
  const first = periods[0];
  if (first !== undefined) {
    const years = preview.data?.report.blockingTaxYears ?? [];
    return (
      <div className="stack">
        <p className="muted">{t('import.start.exists')}</p>
        <dl className={styles['facts']}>
          <dt>{t('import.start.scheme')}</dt>
          <dd>{schemeName(i18n, first.vatScheme)}</dd>
          <dt>{t('import.start.from')}</dt>
          <dd>{date(first.validFrom)}</dd>
        </dl>
        {years.length > 0 && (
          <Alert kind="warn" live={false}>
            <span>{t('import.run.blocker.taxYears', { years: years.join(', ') })}</span>
          </Alert>
        )}
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="stack">
        <p className="muted">{t('import.start.lead')}</p>
        <p>{t('import.start.waiting')}</p>
      </div>
    );
  }
  if (!canSet) return <p>{t('import.start.noAccess')}</p>;
  if (preview.isError) return <ErrorNotice error={preview.error} />;
  if (options.isError) return <ErrorNotice error={options.error} />;
  if (preview.data === undefined || options.data === undefined) {
    return (
      <p role="status" className="muted">
        {t('common.loading')}
      </p>
    );
  }
  const { proposed, latest } = preview.data.startDate;
  return (
    <div className="stack">
      <p className="muted">{t('import.start.lead')}</p>
      <p>{t('import.start.proposed', { date: date(proposed) })}</p>
      <TaxProfileForm
        options={options.data}
        initialDate={proposed}
        latest={{ date: latest, message: t('import.start.latest', { latest: date(latest) }) }}
        submitLabel={t('import.start.submit')}
        onDone={() => undefined}
      />
    </div>
  );
}

import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useId } from 'react';
import { callCommand } from '../../api/client';
import { useCommandQuery } from '../../api/hooks';
import { downloadBlob } from '../../lib/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { yearChoices } from '../assets/AssetRegister';
import { Notices } from './Notices';
import { ResultTable, SectionTable } from './ReportLines';
import { UnassignedBlock } from './Unassigned';
import { YearEndTabs } from './YearEndTabs';
import { isEmptyReport, labelOf, shownLines, type Report } from './yearEndModel';
import styles from './YearEnd.module.css';

/** The report as a file: PDF or CSV in the language of the screen. The server makes it; the browser saves it. */
function ExportButtons({ year }: { year: number }) {
  const { t, locale } = useI18n();
  const mutation = useMutation({
    mutationFn: (format: 'pdf' | 'csv') => callCommand('annual_report.export', { year, format, locale: locale === 'en' ? 'en' : 'de' }),
    onSuccess: (file) => {
      const bytes = Uint8Array.from(atob(file.contentBase64), (char) => char.charCodeAt(0));
      downloadBlob(file.fileName, new Blob([bytes], { type: file.mimeType }));
    },
  });
  return (
    <div className="cluster" role="group" aria-label={t('yearEnd.export.label', { year: String(year) })} title={t('yearEnd.export.note')}>
      {(['pdf', 'csv'] as const).map((format) => (
        <button key={format} type="button" className="btn btn-sm" disabled={mutation.isPending} onClick={() => mutation.mutate(format)} data-testid={`year-end-export-${format}`}>
          {t(`yearEnd.export.${format}`)}
        </button>
      ))}
      {mutation.isError && <ErrorNotice error={mutation.error} />}
    </div>
  );
}

function AllowanceBlock({ report }: { report: Report }) {
  const { t, money, locale } = useI18n();
  const proposal = report.allowanceProposal;
  const line = proposal === null ? undefined : report.lines.find((candidate) => candidate.lineKey === proposal.lineKey);
  return (
    <section aria-labelledby="year-end-allowance" className={`stack-sm ${styles['allowance']}`} data-testid="allowance">
      <h2 id="year-end-allowance">{t('yearEnd.allowance.title')}</h2>
      {proposal === null ? (
        <p className="muted">{t('yearEnd.allowance.none')}</p>
      ) : (
        <>
          <p>
            <strong data-testid="allowance-amount">{t('yearEnd.allowance.amount', { line: proposal.lineKey, amount: money(proposal.amount, report.currency) })}</strong>
            {line !== undefined && <span className="muted"> ({labelOf(line, locale)})</span>}
          </p>
          <p className="muted">{t('yearEnd.allowance.note')}</p>
        </>
      )}
    </section>
  );
}

function NotKept({ report }: { report: Report }) {
  const { t, locale } = useI18n();
  const lines = report.lines.filter((line) => !line.kept && line.section !== 'allowance');
  if (lines.length === 0) return null;
  return (
    <details className={styles['notKept']} data-testid="not-kept">
      <summary>{t('yearEnd.notKept.title', { count: lines.length })}</summary>
      <p className="muted">{t('yearEnd.notKept.lead')}</p>
      <ul>
        {lines.map((line) => (
          <li key={line.lineKey}>
            <strong>{line.lineKey}</strong> {labelOf(line, locale)}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The annual profit report E 1a of one year (ADR-0051, slice 1): lines with a way down to the booking, what is in no line, a file to type from. */
export function YearEndReport({ year }: { year: number }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const yearId = useId();
  const report = useCommandQuery('annual_report.get', { year }, { staleTime: 0 });
  const accounts = useCommandQuery('account.list', { activeOnly: false }, { staleTime: 0 });
  const go = (next: number): void => void navigate({ to: '/year-end', search: { year: next } });
  const years = yearChoices(year, new Date().getFullYear());
  const data = report.data;
  const chart = accounts.data?.accounts ?? [];
  const yearText = String(year);
  const section = (key: 'income' | 'expense' | 'correction'): string => t('yearEnd.table.caption', { section: t(`yearEnd.section.${key}`), year: yearText });

  return (
    <>
      <PageHeader title={data?.form === null ? t('yearEnd.title.noForm', { year: yearText }) : t('yearEnd.title', { year: yearText })} lead={t('yearEnd.lead')} />
      <YearEndTabs year={year} />
      <div className={styles['toolbar']}>
        <div className="cluster">
          <button type="button" className="btn btn-sm" onClick={() => go(year - 1)} aria-label={t('yearEnd.year.prev')}>
            ‹
          </button>
          <div className="field">
            <label htmlFor={yearId} className="visually-hidden">
              {t('yearEnd.year')}
            </label>
            <select id={yearId} className="select" value={year} onChange={(event) => go(Number(event.target.value))}>
              {years.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => go(year + 1)} aria-label={t('yearEnd.year.next')}>
            ›
          </button>
        </div>
        <ExportButtons year={year} />
      </div>
      {report.isError && <ErrorNotice error={report.error} />}
      {report.isPending && (
        <p role="status" className="muted">
          {t('yearEnd.loading')}
        </p>
      )}
      {data !== undefined && (
        <div className="stack" data-testid="year-end-report">
          <Notices report={data} />
          {isEmptyReport(data) ? (
            <p className="muted" data-testid="year-end-empty">
              {t('yearEnd.empty', { year: yearText })}
            </p>
          ) : (
            <>
              {data.form !== null && (
                <>
                  <section aria-labelledby="year-end-income" className="stack-sm">
                    <h2 id="year-end-income">{t('yearEnd.section.income')}</h2>
                    <SectionTable testId="year-end-income-table" year={year} caption={section('income')} lines={shownLines(data, 'income')} accounts={chart} currency={data.currency} totalLabel={t('yearEnd.total.income')} total={data.totals.income} />
                  </section>
                  <section aria-labelledby="year-end-expense" className="stack-sm">
                    <h2 id="year-end-expense">{t('yearEnd.section.expense')}</h2>
                    <SectionTable testId="year-end-expense-table" year={year} caption={section('expense')} lines={shownLines(data, 'expense')} accounts={chart} currency={data.currency} totalLabel={t('yearEnd.total.expenses')} total={data.totals.expenses} />
                  </section>
                </>
              )}
              <section aria-labelledby="year-end-result" className="stack-sm">
                <h2 id="year-end-result">{t('yearEnd.section.result')}</h2>
                <ResultTable testId="year-end-result-table" caption={t('yearEnd.table.caption', { section: t('yearEnd.section.result'), year: yearText })} label={t('yearEnd.total.result')} total={data.totals.result} currency={data.currency} />
              </section>
              {data.form !== null && (
                <>
                  <section aria-labelledby="year-end-correction" className="stack-sm">
                    <h2 id="year-end-correction">{t('yearEnd.section.correction')}</h2>
                    <SectionTable testId="year-end-correction-table" year={year} caption={section('correction')} lines={shownLines(data, 'correction')} accounts={chart} currency={data.currency} totalLabel={t('yearEnd.total.corrections')} total={data.totals.corrections} />
                  </section>
                  <section aria-labelledby="year-end-after" className="stack-sm">
                    <h2 id="year-end-after">{t('yearEnd.section.afterCorrections')}</h2>
                    <ResultTable testId="year-end-after-table" caption={t('yearEnd.table.caption', { section: t('yearEnd.section.afterCorrections'), year: yearText })} label={t('yearEnd.total.afterCorrections')} total={data.totals.resultAfterCorrections} currency={data.currency} />
                  </section>
                  <AllowanceBlock report={data} />
                </>
              )}
              {data.unassigned.length > 0 && <UnassignedBlock year={year} rows={data.unassigned} accounts={chart} currency={data.currency} usual={data.form?.usualCategories ?? null} />}
              <NotKept report={data} />
            </>
          )}
        </div>
      )}
    </>
  );
}

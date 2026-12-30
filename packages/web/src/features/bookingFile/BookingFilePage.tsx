import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { CommandOutput } from '../../api/client';
import { commandQuery, useCan, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Field } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { megabytes, ownPeriod, yearChoices, yearPeriod, type Period } from '../handover/handoverModel';
import { Assignments } from './Assignments';
import { downloadHref, isRemarkCode, monthChoices, monthPeriod, type BookingFileState } from './bookingFileModel';
import { ChartUpload } from './ChartUpload';

const OTHER = 'other';
type Preview = CommandOutput<'booking_file.preview'>;

function Remarks({ rows, total }: { rows: Preview['skipped']; total: number }) {
  const { t, date } = useI18n();
  return (
    <>
      <ul className="stack-sm">
        {rows.map((row) => (
          <li key={`${row.number}-${row.code}`}>
            {t('bookingFile.remark.entry', { number: String(row.number), date: date(row.date), text: row.text })} {isRemarkCode(row.code) && t(`bookingFile.remark.${row.code}`)}
          </li>
        ))}
      </ul>
      {total > rows.length && <p className="muted">{t('bookingFile.remark.more', { count: total - rows.length })}</p>}
    </>
  );
}

/** Step 3: choose the period, see what the file will hold, download it. */
function Download({ state }: { state: BookingFileState }) {
  const { t, date, dateTime, number } = useI18n();
  const client = useQueryClient();
  const today = todayIso();
  const [choice, setChoice] = useState<string>(monthChoices(today)[1] as string);
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');
  const [onlyNew, setOnlyNew] = useState(true);
  const [withAssets, setWithAssets] = useState(true);
  const [requested, setRequested] = useState<(Period & { onlyNew: boolean; withAssets: boolean }) | undefined>(undefined);
  const [started, setStarted] = useState(false);

  const own = ownPeriod(fromText, toText);
  const period: Period | undefined = choice === OTHER ? (own.ok ? own.period : undefined) : choice.length === 4 ? yearPeriod(Number(choice)) : monthPeriod(choice);
  const preview = useQuery({ ...commandQuery('booking_file.preview', requested ?? { from: '', to: '', onlyNew, withAssets }, 0), enabled: requested !== undefined });
  const data = preview.data;
  // Any change of the choice makes the shown preview one of something else.
  const change = (apply: () => void): void => {
    apply();
    setRequested(undefined);
    setStarted(false);
  };

  return (
    <div className="stack">
      <Field label={t('bookingFile.period.choice')}>
        {(aria) => (
          <select className="select" {...aria} value={choice} onChange={(event) => change(() => setChoice(event.target.value))}>
            <optgroup label={t('bookingFile.period.months')}>
              {monthChoices(today).map((month) => (
                <option key={month} value={month}>
                  {`${month.slice(5)}/${month.slice(0, 4)}`}
                </option>
              ))}
            </optgroup>
            <optgroup label={t('bookingFile.period.years')}>
              {yearChoices(today).map((year) => (
                <option key={year} value={String(year)}>
                  {t('handover.period.year', { year })}
                </option>
              ))}
            </optgroup>
            <option value={OTHER}>{t('handover.period.other')}</option>
          </select>
        )}
      </Field>
      {choice === OTHER && (
        <div className="stack">
          <DateField label={t('handover.period.from')} text={fromText} onTextChange={(text) => change(() => setFromText(text))} />
          <DateField label={t('handover.period.to')} text={toText} onTextChange={(text) => change(() => setToText(text))} error={own.ok || own.problem !== 'order' ? undefined : t('handover.period.order')} />
        </div>
      )}
      <label className="check">
        <input type="checkbox" checked={onlyNew} onChange={(event) => change(() => setOnlyNew(event.target.checked))} />
        <span>{t('bookingFile.onlyNew')}</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={withAssets} onChange={(event) => change(() => setWithAssets(event.target.checked))} />
        <span>{t('bookingFile.withAssets')}</span>
      </label>
      <div>
        <button type="button" className="btn" disabled={period === undefined || preview.isFetching} onClick={() => period !== undefined && setRequested({ ...period, onlyNew, withAssets })}>
          {t('handover.preview.button')}
        </button>
      </div>

      {requested !== undefined && preview.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {requested !== undefined && preview.isError && <ErrorNotice error={preview.error} />}

      {requested !== undefined && data !== undefined && (
        <div className="stack" data-testid="booking-file-preview">
          <h3 className="h3">{t('bookingFile.preview.title', { from: date(requested.from), to: date(requested.to) })}</h3>
          <ul className="stack-sm">
            <li>{t('bookingFile.preview.written', { count: data.written })}</li>
            <li>{t('handover.count.documents', { count: data.documents.count, size: number(megabytes(data.documents.bytes), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</li>
            {data.before > 0 && <li>{t('bookingFile.preview.before', { count: data.before })}</li>}
            {data.assets > 0 && <li>{t('bookingFile.preview.assets', { count: data.assets })}</li>}
          </ul>
          {data.openAssignments.length > 0 && (
            <Alert kind="warn" title={t('bookingFile.preview.open.title')}>
              <p>{t('bookingFile.preview.open.text')}</p>
              <ul>
                {data.openAssignments.map((row) => (
                  <li key={`${row.accountId}-${row.taxCode ?? ''}`}>{t('bookingFile.preview.open.row', { account: row.accountName, count: row.lines })}</li>
                ))}
              </ul>
            </Alert>
          )}
          {data.skippedCount > 0 && (
            <Alert kind="warn" live={false} title={t('bookingFile.preview.skipped', { count: data.skippedCount })}>
              <Remarks rows={data.skipped} total={data.skippedCount} />
            </Alert>
          )}
          {data.remarkCount > 0 && (
            <details>
              <summary>{t('bookingFile.preview.remarks', { count: data.remarkCount })}</summary>
              <Remarks rows={data.remarks} total={data.remarkCount} />
            </details>
          )}
          {data.openAssignments.length === 0 &&
            (data.written + data.skippedCount === 0 ? (
              <p>{t('bookingFile.preview.nothing')}</p>
            ) : (
              <p>
                <a
                  className="btn btn-primary"
                  href={downloadHref(requested, requested)}
                  download
                  data-testid="booking-file-download"
                  onClick={() => {
                    setStarted(true);
                    // The server remembers the download once its last byte went out; the page learns of it a little later.
                    window.setTimeout(() => void client.invalidateQueries({ queryKey: ['command', 'booking_file.get'] }), 3000);
                  }}
                >
                  {t('bookingFile.download')}
                </a>
              </p>
            ))}
          {started && <Alert kind="info">{t('bookingFile.download.started')}</Alert>}
        </div>
      )}

      {state.runs.length > 0 && (
        <details data-testid="booking-file-runs">
          <summary>{t('bookingFile.runs', { count: state.runs.length })}</summary>
          <ul>
            {state.runs.map((run) => (
              <li key={run.createdAt}>{t('bookingFile.runs.row', { from: date(run.from), to: date(run.to), at: dateTime(run.createdAt), by: run.createdBy ?? '–' })}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Booking files for the tax advisor's program: the office's chart of accounts, the assignment, the download. */
export function BookingFilePage() {
  const { t, dateTime } = useI18n();
  const editable = useCan('booking_file:write');
  const query = useCommandQuery('booking_file.get', {}, { staleTime: 0 });
  const [replacing, setReplacing] = useState(false);
  const state = query.data;
  const chart = state?.chart ?? null;
  const program = state?.programs.find(({ key }) => key === chart?.program) ?? state?.programs[0];
  return (
    <>
      <SettingsBreadcrumb current={t('bookingFile.title')} />
      <PageHeader title={t('bookingFile.title')} lead={t('bookingFile.lead')} />
      {query.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {query.isError && <ErrorNotice error={query.error} />}
      {state !== undefined && program === undefined && <Alert kind="info">{t('bookingFile.noProgram')}</Alert>}
      {state !== undefined && program !== undefined && (
        <div className="stack-lg">
          <Alert kind="info" live={false} title={t('bookingFile.untested.title', { program: program.name })}>
            {t('bookingFile.untested.text')}
          </Alert>
          <section className="card stack" aria-labelledby="booking-file-chart">
            <h2 id="booking-file-chart" className="h3">
              {t('bookingFile.step.chart')}
            </h2>
            {chart !== null && (
              <p data-testid="chart-status">
                {t('bookingFile.chart.status', { program: program.name, count: chart.accountCount, at: dateTime(chart.uploadedAt), by: chart.uploadedBy ?? '–' })}
                {chart.fileName !== null && ` ${t('bookingFile.chart.file', { name: chart.fileName })}`}
              </p>
            )}
            {chart === null && !editable && <p>{t('bookingFile.chart.none')}</p>}
            {editable &&
              (chart === null || replacing ? (
                <ChartUpload state={state} onDone={() => setReplacing(false)} />
              ) : (
                <div>
                  <button type="button" className="btn" onClick={() => setReplacing(true)}>
                    {t('bookingFile.chart.replace')}
                  </button>
                </div>
              ))}
          </section>
          {chart !== null && (
            <>
              <section className="card stack" aria-labelledby="booking-file-assign">
                <h2 id="booking-file-assign" className="h3">
                  {t('bookingFile.step.assign')}
                </h2>
                <Assignments state={state} editable={editable} />
              </section>
              <section className="card stack" aria-labelledby="booking-file-download">
                <h2 id="booking-file-download" className="h3">
                  {t('bookingFile.step.download')}
                </h2>
                <Download state={state} />
              </section>
            </>
          )}
        </div>
      )}
    </>
  );
}

import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { PageHeader } from '../../ui/PageHeader';
import { SettingsBreadcrumb } from '../../ui/SettingsBreadcrumb';
import { defaultYear, downloadHref, isNoteCode, megabytes, ownPeriod, samePeriod, yearChoices, yearPeriod, type NoteCode, type Period } from './handoverModel';

const OTHER = 'other';

/** Where a person can look at the things a note counts. A note without a page (the register that cannot be made) has none. */
function NoteLink({ code, period }: { code: NoteCode; period: Period }) {
  const { t } = useI18n();
  const year = Number(period.from.slice(0, 4));
  if (code === 'asset_register_unavailable') return null;
  const label = t(`handover.note.${code}.link`);
  switch (code) {
    case 'receipts_needs_review':
      return <Link to="/receipts" search={{ status: 'needs_review' }}>{label}</Link>;
    case 'receipts_ready_not_booked':
      return (
        <>
          <Link to="/receipts" search={{ status: 'ready' }}>{label}</Link>{' '}
          <Link to="/receipts" search={{ status: 'drafted' }}>{t('handover.note.receipts_ready_not_booked.drafted')}</Link>
        </>
      );
    case 'draft_entries':
      return <Link to="/journal" search={{ status: 'draft' }}>{label}</Link>;
    case 'vat_periods_not_submitted':
      return <Link to="/vat" search={{ year }}>{label}</Link>;
    case 'inquiries_not_done':
      return <Link to="/inquiries" search={{ filter: 'open' }}>{label}</Link>;
    case 'depreciation_not_posted':
      return <Link to="/assets" search={{ year }}>{label}</Link>;
  }
}

/** The handover package: the books of a period as files, made at the moment of the download and kept nowhere. */
export function HandoverPage() {
  const { t, number, date } = useI18n();
  const today = todayIso();
  const [choice, setChoice] = useState<string>(String(defaultYear(today)));
  const [fromText, setFromText] = useState('');
  const [toText, setToText] = useState('');
  const [requested, setRequested] = useState<Period | undefined>(undefined);

  const own = ownPeriod(fromText, toText);
  const period: Period | undefined = choice === OTHER ? (own.ok ? own.period : undefined) : yearPeriod(Number(choice));
  const preview = useQuery({ ...commandQuery('handover.preview', requested ?? { from: '', to: '' }, 0), enabled: requested !== undefined });
  const shown = requested !== undefined && preview.data !== undefined ? requested : undefined;
  const current = samePeriod(shown, period);
  const data = preview.data;

  return (
    <>
      <SettingsBreadcrumb current={t('handover.title')} />
      <PageHeader title={t('handover.title')} lead={t('handover.lead')} />
      <div className="stack-lg">
        <section className="card stack" aria-labelledby="handover-period">
          <h2 id="handover-period" className="h3">
            {t('handover.period.title')}
          </h2>
          <div className="field">
            <label htmlFor="handover-choice">{t('handover.period.choice')}</label>
            <select id="handover-choice" className="select" value={choice} onChange={(event) => setChoice(event.target.value)}>
              {yearChoices(today).map((year) => (
                <option key={year} value={String(year)}>
                  {t('handover.period.year', { year })}
                </option>
              ))}
              <option value={OTHER}>{t('handover.period.other')}</option>
            </select>
          </div>
          {choice === OTHER && (
            <div className="stack">
              <DateField label={t('handover.period.from')} text={fromText} onTextChange={setFromText} />
              <DateField label={t('handover.period.to')} text={toText} onTextChange={setToText} error={own.ok || own.problem !== 'order' ? undefined : t('handover.period.order')} />
              <p className="hint">{t('handover.period.limit')}</p>
            </div>
          )}
          {period !== undefined && (
            <p>
              {t('handover.period.reads', { from: date(period.from, 'long'), to: date(period.to, 'long') })}
            </p>
          )}
          <div>
            <button type="button" className="btn" disabled={period === undefined || preview.isFetching} onClick={() => period !== undefined && setRequested(period)}>
              {t('handover.preview.button')}
            </button>
          </div>
        </section>

        {requested !== undefined && preview.isPending && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {requested !== undefined && preview.isError && (
          <div data-testid="handover-refusal">
            <ErrorNotice error={preview.error} />
          </div>
        )}

        {data !== undefined && shown !== undefined && (
          <section className="card stack" aria-labelledby="handover-preview" data-testid="handover-preview">
            <h2 id="handover-preview" className="h3">
              {t('handover.preview.title', { from: date(shown.from), to: date(shown.to) })}
            </h2>
            <ul className="stack-sm">
              <li>{t('handover.count.entries', { count: data.counts.entries })}</li>
              <li>{t('handover.count.receipts', { count: data.counts.receipts })}</li>
              <li>{t('handover.count.invoices', { count: data.counts.invoices })}</li>
              <li>{t('handover.count.openItems', { count: data.counts.openItems })}</li>
              <li>{t('handover.count.vatReturns', { count: data.counts.vatReturns })}</li>
              <li>{t('handover.count.assets', { count: data.counts.assets })}</li>
              <li>{t('handover.count.privateRows', { count: data.counts.privateRows })}</li>
              <li>{t('handover.count.inquiryPosts', { count: data.counts.inquiryPosts })}</li>
              <li>{t('handover.count.documents', { count: data.documents.count, size: number(megabytes(data.documents.bytes), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</li>
            </ul>
            {data.notes.length > 0 && (
              <div className="stack-sm" data-testid="handover-notes">
                <h3 className="h3">{t('handover.notes.title')}</h3>
                <ul className="stack-sm">
                  {data.notes.filter((note) => isNoteCode(note.code)).map((note) => (
                    <li key={note.code}>
                      {t(`handover.note.${note.code as NoteCode}`, { count: note.count })} <NoteLink code={note.code as NoteCode} period={shown} />
                    </li>
                  ))}
                </ul>
                <p className="muted">{t('handover.notes.free')}</p>
              </div>
            )}
          </section>
        )}

        {data !== undefined && (
          <section className="card stack-sm" aria-labelledby="handover-download">
            <h2 id="handover-download" className="h3">
              {t('handover.download.title')}
            </h2>
            {current && shown !== undefined ? (
              <>
                <p>
                  <a className="btn btn-primary" href={downloadHref(shown)} download data-testid="handover-download">
                    {t('handover.download.button')}
                  </a>
                </p>
                <p className="muted">{t('handover.download.note')}</p>
              </>
            ) : (
              <Alert kind="info" live={false}>
                {t('handover.download.stale')}
              </Alert>
            )}
          </section>
        )}

        {data !== undefined && (
          <section className="card stack-sm" aria-labelledby="handover-contents" data-testid="handover-contents">
            <h2 id="handover-contents" className="h3">
              {t('handover.contents.title')}
            </h2>
            <p className="muted">{t('handover.contents.lead')}</p>
            <ul className="stack-sm">
              {data.fileList.map((file) => (
                <li key={file.path}>
                  <code>{file.path}</code>: {file.description}
                </li>
              ))}
              <li>{t('handover.contents.documents')}</li>
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

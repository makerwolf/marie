import { Link, useNavigate } from '@tanstack/react-router';
import { useId } from 'react';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { periodName } from './vatModel';
import { zmParams, type StatementPeriods } from './zmModel';
import vatStyles from './Vat.module.css';
import styles from './Zm.module.css';

type Period = StatementPeriods['periods'][number];

function Row({ period }: { period: Period }) {
  const { t, date } = useI18n();
  const i18n = useI18n();
  const ref = { kind: period.kind, year: period.year, number: period.number } as const;
  const name = periodName(i18n, ref, period.from);
  const quiet = period.rows === 0 && period.problems === 0 && period.corrections === 0;
  return (
    <tr data-testid="zm-period">
      <th scope="row">{name}</th>
      <td data-label={t('zm.col.due')}>{t('zm.period.dueOn', { date: date(period.dueDate) })}</td>
      <td data-label={t('zm.col.rows')}>{period.rows === 0 ? <span className="muted">{t('zm.period.empty')}</span> : t('zm.period.rows', { count: period.rows })}</td>
      <td data-label={t('zm.col.notes')}>
        <div className={styles['notes']}>
          {period.problems > 0 && <span className={vatStyles['errorNote']}>{t('zm.period.problems', { count: period.problems })}</span>}
          {period.corrections > 0 && <span>{t('zm.period.corrections', { count: period.corrections })}</span>}
          {quiet && <span className="muted">{t('zm.period.quiet')}</span>}
        </div>
      </td>
      <td className={styles['open']}>
        <Link to="/vat/zm/$kind/$year/$number" params={zmParams(ref)} className="btn btn-sm" aria-label={t('zm.period.openLabel', { period: name })}>
          {t('zm.period.open')}
        </Link>
      </td>
    </tr>
  );
}

/** The periods of the recapitulative statement ("Zusammenfassende Meldung") of one year. */
export function ZmOverview({ year }: { year: number }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const yearId = useId();
  const periods = useCommandQuery('recapitulative_statement.periods', { year }, { staleTime: 0 });
  const go = (next: number): void => void navigate({ to: '/vat/zm', search: { year: next } });
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, index) => thisYear + 1 - index);
  if (!years.includes(year)) years.push(year);
  years.sort((a, b) => b - a);
  const data = periods.data;
  return (
    <>
      <div className={vatStyles['crumb']}>
        <Link to="/vat" search={{ year }}>
          ‹ {t('zm.back.vat')}
        </Link>
      </div>
      <PageHeader title={t('zm.title', { year: String(year) })} lead={t('zm.lead')} />
      <div className={vatStyles['toolbar']}>
        <div className="cluster">
          <button type="button" className="btn btn-sm" onClick={() => go(year - 1)} aria-label={t('zm.year.prev')}>
            ‹
          </button>
          <div className="field">
            <label htmlFor={yearId} className="visually-hidden">
              {t('zm.year')}
            </label>
            <select id={yearId} className="select" value={year} onChange={(event) => go(Number(event.target.value))}>
              {years.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => go(year + 1)} aria-label={t('zm.year.next')}>
            ›
          </button>
        </div>
      </div>
      {periods.isError && <ErrorNotice error={periods.error} />}
      {periods.isPending && (
        <p role="status" className="muted">
          {t('zm.loading')}
        </p>
      )}
      {data !== undefined && !data.available && (
        <p data-testid="zm-unavailable">{data.reason === null ? t('zm.unavailable.fallback') : t(`zm.unavailable.${data.reason}`)}</p>
      )}
      {data !== undefined && data.available && (
        <div className="stack">
          {data.kind !== null && (
            <p className="muted" data-testid="zm-frequency">
              {t(`zm.frequency.${data.kind}`)}
            </p>
          )}
          <div className="table-wrap">
            <table className={styles['periods']} data-testid="zm-periods">
              <caption className="visually-hidden">{t('zm.table.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('zm.col.period')}</th>
                  <th scope="col">{t('zm.col.due')}</th>
                  <th scope="col">{t('zm.col.rows')}</th>
                  <th scope="col">{t('zm.col.notes')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('zm.period.open')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.periods.map((period) => (
                  <Row key={period.from} period={period} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

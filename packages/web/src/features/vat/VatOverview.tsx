import { Link, useNavigate } from '@tanstack/react-router';
import { useId } from 'react';
import { useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { VatState, periodName, periodParams, refOf, refOfVatPeriod, type PeriodRow } from './vatModel';
import styles from './Vat.module.css';

/** The reason a period cannot be computed, in the user's language; the server's own sentence for a code this app has no text for. */
export function unavailableText(i18n: ReturnType<typeof useI18n>, reason: { code: string; message: string }): string {
  const key = `vat.unavailable.${reason.code}`;
  return i18n.has(key) ? i18n.t(key) : reason.message;
}

/** Today as `YYYY-MM-DD` in the local time zone. */
function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Past its due date and still to be submitted: a period with figures or a prepared return. Nothing booked, unavailable, submitted and corrections are not flagged. */
export function isOverdue(row: PeriodRow, on: string): boolean {
  return row.dueDate !== null && row.dueDate < on && (row.state === 'figures' || row.state === 'prepared');
}

function Row({ row, name }: { row: PeriodRow; name: string }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const { baseCurrency } = useSession().organization;
  const ref = refOf(row.period);
  return (
    <tr data-state={row.state}>
      <th scope="row">{name}</th>
      <td>
        <VatState state={row.state} submittedOn={row.filing?.submittedOn ?? null} />
        {row.dueDate !== null && (
          <div className="muted">
            {t('vat.dueOn', { date: date(row.dueDate) })}
            {isOverdue(row, today()) && (
              <>
                {' '}
                <span className="status status-r-rejected">{t('vat.overdue')}</span>
              </>
            )}
          </div>
        )}
        {row.differsFromActive === true && (
          <span className={styles['drift']}>
            <Icon name="warning" size={16} /> {t('vat.drift')}
          </span>
        )}
      </td>
      <td className="num">
        {row.state === 'external' ? (
          <span className="muted">{t('vat.payable.external')}</span>
        ) : row.state === 'unavailable' || row.payable === null || !row.hasFigures ? <span className="muted">–</span> : row.payable < 0 ? t('vat.payable.credit', { amount: money(-row.payable, baseCurrency) }) : money(row.payable, baseCurrency)}
      </td>
      {/* The cell stays a table cell (a flex cell loses its row divider); the stacking is done by a box inside it. */}
      <td data-testid="notes-cell">
        <div className={styles['notes']}>
          {row.unavailable !== null && <span className="muted">{unavailableText(i18n, row.unavailable)}</span>}
          {row.errorCount > 0 && <span className={styles['errorNote']}>{t('vat.notes.errors', { count: row.errorCount })}</span>}
          {row.warningCount > 0 && <span className="muted">{t('vat.notes.warnings', { count: row.warningCount })}</span>}
          {row.coveredByOther && <span className="muted">{t('vat.covered')}</span>}
        </div>
      </td>
      <td>
        {row.state !== 'unavailable' && (
          <Link to="/vat/$kind/$year/$number" params={periodParams(ref)} className="btn btn-sm" aria-label={t('vat.period.openLabel', { period: name })}>
            {t('vat.period.open')}
          </Link>
        )}
      </td>
    </tr>
  );
}

/** Up to this many missing periods are named in the hint; more are counted. */
const HINT_NAMES = 3;

/**
 * Quiet hint: a period before the carry-over date that was filed in the old system (ADR-0027 section 3) and has neither a carried-over amount nor "nothing open" yet.
 * Uses `opening.overview`; a failed or pending request shows nothing. `openingAmount` null = nothing stated yet; 0 = stated as nothing open, so it is not missing.
 */
function CarryOverHint() {
  const i18n = useI18n();
  const { t } = i18n;
  const overview = useCommandQuery('opening.overview', {}, { staleTime: 10_000 });
  const data = overview.data;
  if (data === undefined || data.carryOverDate === null) return null;
  const missing = data.vatPeriods.filter((period) => period.filedElsewhere !== null && period.openingAmount === null);
  if (missing.length === 0) return null;
  const names = missing.map((period) => periodName(i18n, refOfVatPeriod(period.period), period.period.from));
  return (
    <Alert kind="info" live={false}>
      <span data-testid="vat-carry-over-hint">
        {missing.length <= HINT_NAMES ? t('vat.carryOverHint.names', { periods: names.join(', ') }) : t('vat.carryOverHint.count', { count: missing.length })}{' '}
        <Link to="/settings/opening-balances">{t('vat.carryOverHint.link')}</Link>
      </span>
    </Alert>
  );
}

/** The periods of a year with their state. One request: the server says what each period is. */
export function VatOverview({ year, kind }: { year: number; kind: 'month' | 'quarter' | undefined }) {
  const i18n = useI18n();
  const { t } = i18n;
  const navigate = useNavigate();
  const yearId = useId();
  const periods = useCommandQuery('vat_return.periods', { year, ...(kind !== undefined && { kind }) }, { staleTime: 0 });
  const go = (next: { year?: number; kind?: 'month' | 'quarter' | undefined }): void => {
    void navigate({ to: '/vat', search: { year: next.year ?? year, ...((next.kind ?? kind) !== undefined && { kind: (next.kind ?? kind) as 'month' | 'quarter' }) } });
  };
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, index) => thisYear + 1 - index);
  if (!years.includes(year)) years.push(year);
  years.sort((a, b) => b - a);

  return (
    <>
      <PageHeader title={t('vat.title')} lead={t('vat.lead')} />
      <div className={styles['toolbar']}>
        <div className="cluster">
          <button type="button" className="btn btn-sm" onClick={() => go({ year: year - 1 })} aria-label={t('vat.year.prev')}>
            ‹
          </button>
          <div className="field">
            <label htmlFor={yearId} className="visually-hidden">
              {t('vat.year')}
            </label>
            <select id={yearId} className="select" value={year} onChange={(event) => go({ year: Number(event.target.value) })}>
              {years.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => go({ year: year + 1 })} aria-label={t('vat.year.next')}>
            ›
          </button>
        </div>
        <fieldset className={styles['kinds']}>
          <legend className="visually-hidden">{t('vat.kind.label')}</legend>
          {(['month', 'quarter'] as const).map((value) => (
            <label key={value} className={styles['kind']} data-checked={(periods.data?.kind ?? kind) === value}>
              <input type="radio" name="vat-kind" value={value} checked={(periods.data?.kind ?? kind) === value} onChange={() => go({ kind: value })} />
              <span>{t(`vat.kind.${value}`)}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <CarryOverHint />
      <p className={styles['zmLink']}>
        <Link to="/vat/zm" search={{ year }} data-testid="zm-link">
          {t('zm.link')}
        </Link>{' '}
        <span className="muted">{t('zm.link.lead')}</span>
      </p>
      {periods.isError && <ErrorNotice error={periods.error} />}
      {periods.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {periods.data !== undefined && (
        <div className="stack">
          <p className="muted" data-testid="vat-frequency">
            {t(`vat.frequency.${periods.data.frequency ?? 'unknown'}`)}
          </p>
          <div className="table-wrap" role="region" tabIndex={0} aria-label={t('vat.table.caption')}>
            <table className={styles['table']}>
              <caption className="visually-hidden">{t('vat.table.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('vat.col.period')}</th>
                  <th scope="col">{t('vat.col.state')}</th>
                  <th scope="col" className="num">
                    {t('vat.col.payable')}
                  </th>
                  <th scope="col">{t('vat.col.notes')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('vat.period.open')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {periods.data.periods.map((row) => (
                  <Row key={row.from} row={row} name={periodName(i18n, refOf(row.period), row.from)} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

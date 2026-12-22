import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CommandOutput } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { ErrorNotice } from '../../ui/Alert';
import { listFiltersToSearch, parseListFilters, periodLabel, periodRange, type Period } from '../filters';
import { PeriodFields } from '../filters/FilterFields';
import { MONEY_FLOW_FILTER_OPTIONS, changeOf, isLabelled, periodOfDays, scaleOf, searchWithPeriod, type FlowBucket, type MoneyFlow, type OverviewSearch } from './moneyFlowModel';
import styles from './MoneyFlow.module.css';

/**
 * Money in and money out over a period (`overview.money_flow`): filters, four figures, and a chart with money in above the line
 * and money out below it. Position tells the two apart, colour only supports. A column leads into its own days, a single day to
 * the journal; the arrow keys walk through the columns, and the table under the chart holds every value.
 */

type Overview = CommandOutput<'overview.get'>;

function Tile({ label, value, children, testId }: { label: ReactNode; value: string; children?: ReactNode; testId: string }) {
  return (
    <div className={styles['tile']} data-testid={testId}>
      <dt>{label}</dt>
      <dd className={styles['value']}>{value}</dd>
      {children !== undefined && <dd className={styles['sub']}>{children}</dd>}
    </div>
  );
}

/** What stands open today, whatever period the chart shows: receipts in review and invoices not paid yet. */
export function StandingTiles({ data }: { data: Pick<Overview, 'todo' | 'invoices' | 'currency'> }) {
  const { t, money, number } = useI18n();
  const { todo, invoices, currency } = data;
  if (todo.receiptsToReview === null && invoices === null) return null;
  return (
    <section aria-labelledby="overview-now" className="stack-sm">
      <h2 id="overview-now">{t('moneyFlow.now.title')}</h2>
      <dl className={styles['tiles']}>
        {todo.receiptsToReview !== null && (
          <Tile testId="tile-review" label={<Link to="/receipts">{t('moneyFlow.now.review')}</Link>} value={number(todo.receiptsToReview)}>
            {t('moneyFlow.now.ready', { count: todo.receiptsToBook ?? 0 })}
          </Tile>
        )}
        {invoices !== null && (
          <Tile testId="tile-invoices" label={<Link to="/invoices">{t('moneyFlow.now.invoices')}</Link>} value={money(invoices.openAmount, currency)}>
            {t('moneyFlow.now.invoiceCount', { count: invoices.openCount })}
            {invoices.overdueCount > 0 && (
              <>
                {', '}
                <Link to="/invoices" search={{ tab: 'overdue' }}>
                  {t('moneyFlow.now.overdue', { count: invoices.overdueCount, amount: money(invoices.overdueAmount, currency) })}
                </Link>
              </>
            )}
          </Tile>
        )}
      </dl>
    </section>
  );
}

const net = (bucket: Pick<FlowBucket, 'moneyIn' | 'moneyOut'>): number => bucket.moneyIn - bucket.moneyOut;

export function MoneyFlowSection({ search, bankOpen }: { search: OverviewSearch; bankOpen: number | null | undefined }) {
  const i18n = useI18n();
  const { t, money, number, date } = i18n;
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  const accountId = useId();
  const today = todayIso();
  const filters = parseListFilters(search, MONEY_FLOW_FILTER_OPTIONS);
  const input = {
    ...periodRange(filters.period, today),
    ...(search.account !== undefined && { accountId: search.account }),
    withoutPrivate: search.private === 'no',
  };
  const query = useQuery({ ...commandQuery('overview.money_flow', input, 0), placeholderData: keepPreviousData });
  const flow = query.data;
  // The page stays where it is: only the section below the filters changes.
  const go = (next: OverviewSearch): void => void navigate({ to: '/', search: next, resetScroll: false });
  const year = input.from?.slice(0, 4);
  const wholeYear = year !== undefined && year === input.to?.slice(0, 4) && !(input.from === `${year}-01-01` && input.to === `${year}-12-31`) ? year : undefined;

  const before = (now: number, value: number | undefined): string | undefined => {
    if (flow === undefined || flow.previous === null || value === undefined) return undefined;
    const change = changeOf(now, value);
    const amount = money(value, flow.currency);
    return change === undefined ? t('moneyFlow.before', { amount }) : t('moneyFlow.beforeChange', { amount, change: number(change, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }) });
  };
  const previous = flow?.previous ?? undefined;

  return (
    <section aria-labelledby="overview-money" className="stack">
      <div className="cluster-between">
        <h2 id="overview-money" ref={heading} tabIndex={-1}>
          {t('moneyFlow.title')}
        </h2>
        {wholeYear !== undefined && (
          <Link to="/" search={searchWithPeriod(search, periodOfDays(`${wholeYear}-01-01`, `${wholeYear}-12-31`, today))} resetScroll={false} onClick={() => heading.current?.focus({ preventScroll: true })}>
            {t('moneyFlow.wholeYear', { year: wholeYear })}
          </Link>
        )}
      </div>
      <div className={styles['filters']} role="group" aria-label={t('moneyFlow.filters')}>
        <PeriodFields value={filters} today={today} onChange={(next) => go(searchWithPeriod(search, next.period))} />
        {flow !== undefined && flow.accounts.length > 1 && (
          <div className="field">
            <label htmlFor={accountId} className="visually-hidden">
              {t('moneyFlow.account')}
            </label>
            <select
              id={accountId}
              className="select"
              value={search.account ?? ''}
              onChange={(event) => {
                const { account: _dropped, ...rest } = search;
                go(event.target.value === '' ? rest : { ...rest, account: event.target.value });
              }}
            >
              <option value="">{t('moneyFlow.allAccounts')}</option>
              {flow.accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={search.private === 'no'}
            onChange={(event) => {
              const { private: _dropped, ...rest } = search;
              go(event.target.checked ? { ...rest, private: 'no' } : rest);
            }}
          />
          <span>{t('moneyFlow.withoutPrivate')}</span>
        </label>
      </div>

      {query.isError && <ErrorNotice error={query.error} />}
      {query.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {flow !== undefined && !query.isError && (
        <div className="stack" data-loading={query.isPlaceholderData} aria-busy={query.isPlaceholderData}>
          <p className="visually-hidden" role="status">
            {query.isPlaceholderData ? '' : t('moneyFlow.spoken', { period: periodLabel(filters.period, i18n), moneyIn: money(flow.moneyIn, flow.currency), moneyOut: money(flow.moneyOut, flow.currency) })}
          </p>
          <dl className={styles['tiles']}>
            <Tile testId="tile-in" label={t('moneyFlow.in')} value={money(flow.moneyIn, flow.currency)}>
              {before(flow.moneyIn, previous?.moneyIn)}
            </Tile>
            <Tile testId="tile-out" label={t('moneyFlow.out')} value={money(flow.moneyOut, flow.currency)}>
              {before(flow.moneyOut, previous?.moneyOut)}
            </Tile>
            <Tile testId="tile-net" label={t('moneyFlow.net')} value={money(net(flow), flow.currency)}>
              {previous === undefined ? undefined : t('moneyFlow.before', { amount: money(net(previous), flow.currency) })}
            </Tile>
            {flow.receipts !== null && (
              <Tile testId="tile-receipts" label={t('moneyFlow.receipts')} value={number(flow.receipts.added)}>
                {flow.receipts.fromOldSystem > 0 ? t('moneyFlow.fromOldSystem', { count: flow.receipts.fromOldSystem }) : undefined}
              </Tile>
            )}
          </dl>
          {flow.buckets.every((bucket) => bucket.moneyIn === 0 && bucket.moneyOut === 0) ? (
            <p className={styles['empty']}>{t('moneyFlow.empty')}</p>
          ) : (
            <Chart key={`${flow.from}${flow.to}`} flow={flow} search={search} today={today} onOpen={() => heading.current?.focus({ preventScroll: true })} />
          )}
          <p className="muted">
            {t(search.account === undefined ? 'moneyFlow.hint' : 'moneyFlow.hintAccount')}
            {previous !== undefined && ` ${t('moneyFlow.hintBefore', { from: date(previous.from), to: date(previous.to) })}`}
          </p>
          {typeof bankOpen === 'number' && bankOpen > 0 && (
            <p>
              <Link to="/bank">{t('moneyFlow.bankOpen', { count: bankOpen })}</Link>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** The link of a column or a table row: into its own days, or for a single day to the journal of that day. */
function BucketLink({ bucket, search, today, onOpen, ...rest }: { bucket: FlowBucket; search: OverviewSearch; today: string; onOpen: () => void } & Record<string, unknown>) {
  if (bucket.from === bucket.to) return <Link to="/journal" search={listFiltersToSearch({ period: { kind: 'custom', from: bucket.from, to: bucket.to } })} {...rest} />;
  const period: Period = periodOfDays(bucket.from, bucket.to, today);
  return <Link to="/" search={searchWithPeriod(search, period)} resetScroll={false} onClick={onOpen} {...rest} />;
}

function Chart({ flow, search, today, onOpen }: { flow: MoneyFlow; search: OverviewSearch; today: string; onOpen: () => void }) {
  const { t, money, number, date, month, locale } = useI18n();
  const { buckets, currency, interval } = flow;
  const [active, setActive] = useState<number>();
  // One tab stop for the whole chart: the column the arrow keys stand on.
  const [stop, setStop] = useState(0);
  const plot = useRef<HTMLDivElement>(null);
  const scale = scaleOf(buckets);
  const zero = scale.y(0);

  const nameOf = (bucket: FlowBucket): string => {
    if (interval === 'month' && bucket.from.endsWith('-01')) return month(bucket.from);
    if (interval === 'year' && bucket.from.endsWith('-01-01')) return bucket.from.slice(0, 4);
    return bucket.from === bucket.to ? date(bucket.from) : t('moneyFlow.range', { from: date(bucket.from, 'short'), to: date(bucket.to, 'short') });
  };
  const shortName = (bucket: FlowBucket): string => {
    if (interval === 'year' || (interval === 'month' && buckets.length > 12 && bucket.from.slice(5, 7) === '01')) return bucket.from.slice(0, 4);
    if (interval === 'month') return month(bucket.from).slice(0, 3);
    return interval === 'day' ? String(Number(bucket.from.slice(8))) : date(bucket.from, 'short').slice(0, locale === 'en' ? 5 : 6);
  };
  const move = (event: KeyboardEvent): void => {
    const target = { ArrowRight: stop + 1, ArrowLeft: stop - 1, Home: 0, End: buckets.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = Math.min(Math.max(target, 0), buckets.length - 1);
    setStop(next);
    plot.current?.querySelectorAll('a')[next]?.focus();
  };

  // In single days the balance is nearly always one of the two bars: the line would only add noise. Steps that have not begun have no balance yet.
  const line = interval === 'day' ? [] : buckets.filter((bucket) => bucket.from <= today);
  const x = (index: number): number => ((index + 0.5) / buckets.length) * 100;
  const shown = active === undefined ? undefined : buckets[active];
  // The label moves with its column and never leaves the plot: at 0 % it hangs to the right, at 100 % to the left.
  const tipX = active === undefined ? 0 : x(active);

  return (
    <div className="stack-sm">
      <figure className={styles['figure']} aria-label={t('moneyFlow.chart')}>
        <ul className={styles['legend']} aria-hidden="true">
          <li data-key="in">{t('moneyFlow.in')}</li>
          <li data-key="out">{t('moneyFlow.out')}</li>
          {line.length > 1 && <li data-key="net">{t('moneyFlow.net')}</li>}
        </ul>
        <div className={styles['chart']}>
          <div className={styles['axis']} aria-hidden="true">
            {scale.ticks.map((tick) => (
              <span key={tick} style={{ top: `${scale.y(tick)}%` }} data-zero={tick === 0}>
                <span>{number(tick / 100, { maximumFractionDigits: 0 })}</span>
              </span>
            ))}
          </div>
          <div className={styles['plot']} ref={plot} role="group" aria-label={t('moneyFlow.columns')} onKeyDown={move} onPointerLeave={() => setActive(undefined)}>
            {buckets.map((bucket, index) => (
              <BucketLink
                key={bucket.from}
                bucket={bucket}
                search={search}
                today={today}
                onOpen={onOpen}
                className={styles['column']}
                tabIndex={index === stop ? 0 : -1}
                aria-label={t(bucket.from === bucket.to ? 'moneyFlow.columnDay' : 'moneyFlow.column', { period: nameOf(bucket), moneyIn: money(bucket.moneyIn, currency), moneyOut: money(bucket.moneyOut, currency), net: money(net(bucket), currency) })}
                data-active={index === active}
                onPointerEnter={() => setActive(index)}
                onFocus={() => {
                  setActive(index);
                  setStop(index);
                }}
                onBlur={() => setActive(undefined)}
              >
                {bucket.moneyIn > 0 && <span className={styles['in']} style={{ bottom: `${100 - zero}%`, height: `${zero - scale.y(bucket.moneyIn)}%` }} />}
                {bucket.moneyOut > 0 && <span className={styles['out']} style={{ top: `${zero}%`, height: `${scale.y(-bucket.moneyOut) - zero}%` }} />}
              </BucketLink>
            ))}
            {line.length > 1 && (
              <div className={styles['net']} aria-hidden="true">
                <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                  <polyline points={line.map((bucket, index) => `${x(index)},${scale.y(net(bucket))}`).join(' ')} vectorEffect="non-scaling-stroke" />
                </svg>
                {line.map((bucket, index) => (
                  <span key={bucket.from} style={{ left: `${x(index)}%`, top: `${scale.y(net(bucket))}%` }} />
                ))}
              </div>
            )}
            {shown !== undefined && (
              <div className={styles['tip']} style={{ left: `${tipX}%`, transform: `translateX(-${tipX}%)` }} aria-hidden="true" data-testid="money-tip">
                <strong>{nameOf(shown)}</strong>
                <dl>
                  {(['in', 'out', 'net'] as const).map((key) => (
                    <div key={key} data-key={key}>
                      <dt>{t(`moneyFlow.${key}`)}</dt>
                      <dd className="num">{money(key === 'in' ? shown.moneyIn : key === 'out' ? shown.moneyOut : net(shown), currency)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
          <div className={styles['labels']} aria-hidden="true">
            {buckets.map((bucket, index) => (isLabelled(flow, index) ? <span key={bucket.from} style={{ left: `${x(index)}%` }}>{shortName(bucket)}</span> : null))}
          </div>
        </div>
      </figure>
      <details className={styles['details']}>
        <summary>{t('moneyFlow.table')}</summary>
        <div className="table-wrap">
          <table>
            <caption className="visually-hidden">{t('moneyFlow.chart')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('moneyFlow.period')}</th>
                <th scope="col" className="num">{t('moneyFlow.in')}</th>
                <th scope="col" className="num">{t('moneyFlow.out')}</th>
                <th scope="col" className="num">{t('moneyFlow.net')}</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((bucket) => (
                <tr key={bucket.from}>
                  <th scope="row">
                    <BucketLink bucket={bucket} search={search} today={today} onOpen={onOpen}>
                      {nameOf(bucket)}
                    </BucketLink>
                  </th>
                  <td className="num">{money(bucket.moneyIn, currency)}</td>
                  <td className="num">{money(bucket.moneyOut, currency)}</td>
                  <td className={net(bucket) < 0 ? 'num neg' : 'num'}>{money(net(bucket), currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

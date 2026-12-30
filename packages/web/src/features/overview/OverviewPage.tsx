import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { pendingListQuery } from '../../api/pending';
import type { CommandOutput } from '../../api/client';
import { useCan, useCommandQuery, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { PageHeader } from '../../ui/PageHeader';
import { VatState, periodName, periodParams, refOf } from '../vat/vatModel';
import { MoneyFlowSection, StandingTiles } from './MoneyFlowSection';
import type { OverviewSearch } from './moneyFlowModel';
import { MonitorsSection } from './MonitorsSection';
import { SetupList } from './SetupList';
import styles from './Overview.module.css';

type Overview = CommandOutput<'overview.get'>;

/** One row of the list of what waits: a link to the list, and how many. A count of zero is shown quietly. */
function TodoRow({ count, children }: { count: number; children: ReactNode }) {
  return (
    <tr data-zero={count === 0}>
      <th scope="row">{children}</th>
      <td className={count === 0 ? 'num muted' : 'num'}>{count}</td>
    </tr>
  );
}

function TodoSection({ todo, approvals, year }: { todo: Overview['todo']; approvals: number | undefined; year: number }) {
  const { t } = useI18n();
  const counts = [todo.receiptsToReview, todo.receiptsToBook, todo.bankOpen, todo.bankDrafted, todo.journalDrafts, todo.depreciationToPost, todo.yearToClose, approvals].filter((count): count is number => count !== null && count !== undefined);
  const nothing = counts.every((count) => count === 0);
  return (
    <section aria-labelledby="overview-todo" className="stack-sm">
      <h2 id="overview-todo">{t('overview.todo.title')}</h2>
      {nothing ? (
        <p>{t('overview.todo.empty')}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <caption className="visually-hidden">{t('overview.todo.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('overview.todo.col.item')}</th>
                <th scope="col" className="num">
                  {t('overview.todo.col.count')}
                </th>
              </tr>
            </thead>
            <tbody>
              {todo.receiptsToReview !== null && (
                <TodoRow count={todo.receiptsToReview}>
                  <Link to="/receipts">{t('overview.todo.receiptsToReview')}</Link>
                </TodoRow>
              )}
              {todo.receiptsToBook !== null && (
                <TodoRow count={todo.receiptsToBook}>
                  <Link to="/receipts" search={{ status: 'ready' }}>
                    {t('overview.todo.receiptsToBook')}
                  </Link>
                </TodoRow>
              )}
              {todo.bankOpen !== null && (
                <TodoRow count={todo.bankOpen}>
                  <Link to="/bank">{t('overview.todo.bankOpen')}</Link>
                </TodoRow>
              )}
              {todo.bankDrafted !== null && (
                <TodoRow count={todo.bankDrafted}>
                  <Link to="/bank" search={{ state: 'drafted' }}>
                    {t('overview.todo.bankDrafted')}
                  </Link>
                </TodoRow>
              )}
              <TodoRow count={todo.journalDrafts}>
                <Link to="/journal" search={{ status: 'draft' }}>
                  {t('overview.todo.journalDrafts')}
                </Link>
              </TodoRow>
              {todo.depreciationToPost > 0 && (
                <TodoRow count={todo.depreciationToPost}>
                  <Link to="/assets" search={{ year }}>
                    {t('overview.todo.depreciation', { year: String(year) })}
                  </Link>
                </TodoRow>
              )}
              {todo.yearToClose !== null && (
                <TodoRow count={1}>
                  <Link to="/year-end/close" search={{ year: todo.yearToClose }}>
                    {t('overview.todo.yearToClose', { year: String(todo.yearToClose) })}
                  </Link>
                </TodoRow>
              )}
              {approvals !== undefined && (
                <TodoRow count={approvals}>
                  <Link to="/approvals">{t('overview.todo.approvals')}</Link>
                </TodoRow>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * Hints about the receipts of recurring bills (ADR-0044): overdue ones, ones that wait for their document, series that pile up unpaid receipts.
 * One line for each kind that has something, each linking to the overview of the series (which lists them); nothing at all when there is none.
 */
export function SeriesHintsSection({ hints }: { hints: Overview['seriesHints'] }) {
  const { t } = useI18n();
  // Older answers and test doubles may lack the field.
  if (hints === null || hints === undefined) return null;
  const lines = [
    { key: 'overdue', count: hints.overdue, text: t('overview.series.overdue', { count: hints.overdue, days: hints.overdueAfterDays }) },
    { key: 'waiting', count: hints.waitingForDocument, text: t('overview.series.waiting', { count: hints.waitingForDocument }) },
    { key: 'stalled', count: hints.stalled, text: t('overview.series.stalled', { count: hints.stalled }) },
  ].filter((line) => line.count > 0);
  if (lines.length === 0) return null;
  return (
    <section aria-labelledby="overview-series" className="stack-sm" data-testid="overview-series-hints">
      <h2 id="overview-series">{t('overview.series.title')}</h2>
      <ul className="stack-sm">
        {lines.map((line) => (
          <li key={line.key} data-testid={`overview-series-${line.key}`}>
            <Link to="/receipts/series">{line.text}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function VatSection({ vat, currency }: { vat: Overview['vat']; currency: string }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  return (
    <section aria-labelledby="overview-vat" className="stack-sm">
      <h2 id="overview-vat">{t('overview.vat.title')}</h2>
      <dl className={styles['facts']}>
        <div>
          <dt>{vat.position < 0 ? t('overview.vat.credit') : t('overview.vat.owed')}</dt>
          <dd className="num">{money(Math.abs(vat.position), currency)}</dd>
        </div>
      </dl>
      <p className="muted">{t('overview.vat.hint')}</p>
      {vat.periods.length === 0 ? (
        <p className="muted">{t('overview.vat.noPeriods')}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <caption className="visually-hidden">{t('overview.vat.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('overview.vat.col.period')}</th>
                <th scope="col">{t('overview.vat.col.due')}</th>
                <th scope="col">{t('overview.vat.col.state')}</th>
                <th scope="col" className="num">
                  {t('overview.vat.col.payable')}
                </th>
              </tr>
            </thead>
            <tbody>
              {vat.periods.map((row) => {
                const ref = refOf(row.period);
                const name = periodName(i18n, ref, row.from);
                return (
                  <tr key={row.from} data-state={row.state}>
                    <th scope="row">
                      <Link to="/vat/$kind/$year/$number" params={periodParams(ref)} aria-label={t('overview.vat.periodLink', { period: name })}>
                        {name}
                      </Link>
                    </th>
                    <td>
                      {row.dueDate === null ? (
                        <span className="muted">–</span>
                      ) : (
                        <>
                          {date(row.dueDate)}
                          {row.overdue && (
                            <>
                              {' '}
                              <span className="status status-r-rejected">{t('vat.overdue')}</span>
                            </>
                          )}
                        </>
                      )}
                    </td>
                    <td>
                      <VatState state={row.state} />
                    </td>
                    <td className="num">
                      {row.payable === null || row.state === 'empty' ? <span className="muted">–</span> : row.payable < 0 ? t('vat.payable.credit', { amount: money(-row.payable, currency) }) : money(row.payable, currency)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p>
        <Link to="/vat">{t('overview.vat.link')}</Link>
      </p>
    </section>
  );
}

function InvoicesSection({ invoices, currency }: { invoices: NonNullable<Overview['invoices']>; currency: string }) {
  const { t, money } = useI18n();
  return (
    <section aria-labelledby="overview-invoices" className="stack-sm">
      <h2 id="overview-invoices">{t('overview.invoices.title')}</h2>
      <div className="table-wrap">
        <table>
          <caption className="visually-hidden">{t('overview.invoices.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('overview.invoices.col.what')}</th>
              <th scope="col" className="num">
                {t('overview.invoices.col.count')}
              </th>
              <th scope="col" className="num">
                {t('overview.invoices.col.amount')}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr data-zero={invoices.openCount === 0}>
              <th scope="row">
                <Link to="/invoices">{t('overview.invoices.open')}</Link>
              </th>
              <td className={invoices.openCount === 0 ? 'num muted' : 'num'}>{invoices.openCount}</td>
              <td className={invoices.openCount === 0 ? 'num muted' : 'num'}>{money(invoices.openAmount, currency)}</td>
            </tr>
            <tr data-zero={invoices.overdueCount === 0}>
              <th scope="row">
                <Link to="/invoices" search={{ tab: 'overdue' }}>
                  {t('overview.invoices.overdue')}
                </Link>
              </th>
              <td className={invoices.overdueCount === 0 ? 'num muted' : 'num'}>{invoices.overdueCount}</td>
              <td className={invoices.overdueCount === 0 ? 'num muted' : 'num'}>{money(invoices.overdueAmount, currency)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {invoices.otherCurrencies > 0 && <p className="muted">{t('overview.invoices.otherCurrencies', { count: invoices.otherCurrencies })}</p>}
    </section>
  );
}

function YearSection({ profit, currency, year }: { profit: Overview['profit']; currency: string; year: number }) {
  const { t, money, date } = useI18n();
  const canReadLedger = useCan('ledger:read');
  return (
    <section aria-labelledby="overview-year" className="stack-sm">
      <h2 id="overview-year">{t('overview.year.title')}</h2>
      <p className="muted">{t('overview.year.period', { from: date(profit.from), to: date(profit.to) })}</p>
      <div className="table-wrap">
        <table>
          <caption className="visually-hidden">{t('overview.year.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('overview.year.col.what')}</th>
              <th scope="col" className="num">
                {t('overview.year.col.amount')}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{t('overview.year.income')}</th>
              <td className="num">{money(profit.income, currency)}</td>
            </tr>
            <tr>
              <th scope="row">{t('overview.year.expenses')}</th>
              <td className="num">{money(profit.expenses, currency)}</td>
            </tr>
            <tr className={styles['result']}>
              <th scope="row">{t('overview.year.result')}</th>
              <td className={profit.result < 0 ? 'num neg' : 'num'}>{money(profit.result, currency)}</td>
            </tr>
            {profit.plannedDepreciation > 0 && (
              <>
                <tr data-testid="overview-planned-depreciation">
                  <th scope="row">{t('overview.year.planned')}</th>
                  <td className="num">{money(-profit.plannedDepreciation, currency)}</td>
                </tr>
                <tr className={styles['result']} data-testid="overview-result-after-planned">
                  <th scope="row">{t('overview.year.afterPlanned')}</th>
                  <td className={profit.resultAfterPlanned < 0 ? 'num neg' : 'num'}>{money(profit.resultAfterPlanned, currency)}</td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </div>
      <p className="muted">{t('overview.year.hint')}</p>
      {profit.plannedDepreciation > 0 && <p className="muted">{t('overview.year.plannedHint')}</p>}
      <p className="cluster">
        <Link to="/journal">{t('overview.year.link')}</Link>
        {canReadLedger && (
          <Link to="/year-end" search={{ year }}>
            {t('overview.year.e1a', { year: String(year) })}
          </Link>
        )}
      </p>
    </section>
  );
}

/** The country module's rules end soon: asks for an update before the turn of the year. The date comes from the module. */
function KnowledgeNotice({ knowledge }: { knowledge: Overview['knowledge'] }) {
  const { t, date, locale } = useI18n();
  if (!knowledge.endingSoon) return null;
  const country = new Intl.DisplayNames([locale === 'en' ? 'en' : 'de-AT'], { type: 'region' }).of(knowledge.country) ?? knowledge.country;
  return (
    <Alert kind="warn" live={false}>
      {t('overview.knowledge.ending', { country, date: date(knowledge.until, 'long') })}
    </Alert>
  );
}

/**
 * One line for the owner when a member (above all the tax advisor) has done something since the owner last looked (ADR-0048 section 4). Only for a
 * person who may read members: nobody else sends the request. It links to the list of that member, or to "Personen" when several have news.
 */
export function MemberActivityHint() {
  const { t } = useI18n();
  const allowed = useCan('members:read');
  const list = useCommandQuery('member.list', {}, { enabled: allowed, staleTime: 0 });
  const withNews = (list.data?.members ?? []).filter((member) => member.unseenCount > 0);
  const [only] = withNews;
  if (!allowed || only === undefined) return null;
  const capped = withNews.some((member) => member.unseenCapped);
  const total = withNews.reduce((sum, member) => sum + member.unseenCount, 0);
  const advisors = withNews.every((member) => member.role === 'advisor_books' || member.role === 'advisor_reads');
  const text =
    withNews.length > 1
      ? t('overview.members.several', { count: withNews.length })
      : advisors
        ? t(capped ? 'overview.members.advisorMany' : 'overview.members.advisor', { count: total })
        : t(capped ? 'overview.members.personMany' : 'overview.members.person', { name: only.name, count: total });
  return (
    <p data-testid="overview-member-activity">
      {withNews.length > 1 ? (
        <Link to="/settings/members">{text}</Link>
      ) : (
        <Link to="/settings/members/$memberId/activity" params={{ memberId: only.id }}>
          {text}
        </Link>
      )}
    </p>
  );
}

/** For an advisor who may export: the booking file for the office's program (ADR-0080) and the handover package of a period (ADR-0048 section 7). Advisors reach it here; there is no entry in the main navigation. */
export function HandoverHint() {
  const { t } = useI18n();
  const role = useSession().organization.role;
  const allowed = useCan('handover:export');
  if (!allowed || (role !== 'advisor_reads' && role !== 'advisor_books')) return null;
  return (
    <ul className="stack-sm" data-testid="overview-handover">
      <li>
        <Link to="/booking-file">{t('bookingFile.overviewLink')}</Link>
      </li>
      <li>
        <Link to="/handover">{t('handover.overviewLink')}</Link>
      </li>
    </ul>
  );
}

/** The first page of the app: what waits, what belongs to the tax office, who owes money, how the year is going. One request, and one more for the money chart, whose filters stand in the address. */
export function OverviewPage({ search = {} }: { search?: OverviewSearch }) {
  const { t } = useI18n();
  const session = useSession();
  const overview = useCommandQuery('overview.get', {}, { staleTime: 0 });
  // Approvals are the agents' requests to this person: they come from their own endpoint, not from the books. A failure here only leaves the row out.
  const approvals = useQuery({ ...pendingListQuery, enabled: session.scopes.includes('agents:read') });
  const data = overview.data;
  return (
    <>
      <PageHeader title={t('overview.title')} lead={t('overview.lead')} />
      <div className={`stack-lg ${styles['sections']}`}>
        <SetupList />
      </div>
      {overview.isError && <ErrorNotice error={overview.error} />}
      {overview.isPending && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {data !== undefined && (
        <div className={`stack-lg ${styles['sections']}`}>
          <KnowledgeNotice knowledge={data.knowledge} />
          <MemberActivityHint />
          <HandoverHint />
          <StandingTiles data={data} />
          <MoneyFlowSection search={search} bankOpen={data.todo.bankOpen} />
          <TodoSection todo={data.todo} approvals={approvals.data?.pendingActions.length} year={data.year} />
          <SeriesHintsSection hints={data.seriesHints} />
          <VatSection vat={data.vat} currency={data.currency} />
          <MonitorsSection monitors={data.monitors} />
          {data.invoices !== null && <InvoicesSection invoices={data.invoices} currency={data.currency} />}
          <YearSection profit={data.profit} currency={data.currency} year={data.year} />
        </div>
      )}
    </>
  );
}

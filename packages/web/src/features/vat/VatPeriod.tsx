import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { AssumedFormNotice } from './AssumedFormNotice';
import { OwedTaxBox, type OwedTaxOpen } from './OwedTaxBox';
import { TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { InquiryPanel } from '../inquiries/InquiryPanel';
import { useAccounts } from '../journal/shared';
import { useTaxCodeNames } from '../journal/taxNames';
import { PeriodListLinks } from './PeriodListLinks';
import { VatActions } from './VatActions';
import styles from './Vat.module.css';
import { VatState, commandPeriod, lineWording, periodName, periodRange, type Computed, type Filing, type FilingSummary, type PeriodRef, type State } from './vatModel';

type Line = Computed['lines'][number];

/**
 * Resolves invoice links for every contribution of an expanded VAT line in one paginated `journal.list`
 * query instead of firing one `journal.get` POST per row. Only runs while the line is expanded.
 */
function useEntryInvoices(contributions: Line['contributions']) {
  const dates = contributions.map((item) => item.entryDate).sort();
  const from = dates[0];
  const to = dates.at(-1);
  return useQuery({
    queryKey: ['command', 'journal.list', 'vat-drill-invoices', from, to],
    enabled: from !== undefined && to !== undefined,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const invoices = new Map<string, string>();
      if (from === undefined || to === undefined) return invoices;
      let afterId: string | undefined;
      for (let page = 0; page < 50; page += 1) {
        const result = await callCommand(
          'journal.list',
          { status: 'posted', from, to, limit: 200, ...(afterId !== undefined && { afterId }) },
          { signal },
        );
        for (const entry of result.entries) {
          if (entry.sourceType === 'document' && entry.sourceId !== null) invoices.set(entry.id, entry.sourceId);
        }
        if (result.nextAfterId === null) break;
        afterId = result.nextAfterId;
      }
      return invoices;
    },
  });
}

function Contributions({ line }: { line: Line }) {
  const i18n = useI18n();
  const { t, money, date } = i18n;
  const { baseCurrency } = useSession().organization;
  const accounts = useAccounts();
  const byId = new Map(accounts.data?.accounts.map((account) => [account.id, account.name]));
  const nameOf = useTaxCodeNames(i18n, line.contributions.map((item) => item.taxPointDate));
  const entryInvoices = useEntryInvoices(line.contributions);
  return (
    <div className="table-wrap" role="region" tabIndex={0} aria-label={t('vat.drill.caption', { line: line.lineKey })}>
      <table>
        <caption className="visually-hidden">{t('vat.drill.caption', { line: line.lineKey })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('vat.drill.entry')}</th>
            <th scope="col">{t('vat.drill.date')}</th>
            <th scope="col">{t('vat.drill.description')}</th>
            <th scope="col">{t('vat.drill.account')}</th>
            <th scope="col">{t('vat.drill.taxCode')}</th>
            <th scope="col">{t('vat.drill.what')}</th>
            <th scope="col" className="num">
              {t('vat.drill.amount')}
            </th>
          </tr>
        </thead>
        <tbody>
          {line.contributions.map((item) => {
            const invoiceId = entryInvoices.data?.get(item.entryId);
            return (
              <tr key={`${item.journalLineId}-${item.side}-${item.amountType}`}>
                <th scope="row">
                  <Link to="/journal/$entryId" params={{ entryId: item.entryId }}>
                    {t('journal.detail.numbered', { number: item.sequenceNo })}
                  </Link>
                  {invoiceId !== undefined && (
                    <>
                      {' · '}
                      <Link to="/invoices/$invoiceId" params={{ invoiceId }} data-testid="drill-invoice-link">
                        {t('vat.drill.invoice')}
                      </Link>
                    </>
                  )}
                </th>
                <td className="num">{date(item.taxPointDate)}</td>
                <td>{item.entryDescription}</td>
                <td>{byId.get(item.accountId) ?? ''}</td>
                <td title={item.taxCode}>{nameOf(item.taxCode, item.taxPointDate) ?? ''}</td>
                <td>
                  {t(`vat.side.${item.side}`)} · {t(`vat.amountType.${item.amountType}`)}
                </td>
                <td className={`num ${item.amount < 0 ? 'neg' : ''}`}>{money(item.amount, baseCurrency)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Figures({ lines }: { lines: readonly Line[] }) {
  const { t, money, locale } = useI18n();
  const { baseCurrency } = useSession().organization;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string): void =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  if (lines.length === 0) return <p className="muted">{t('vat.lines.empty')}</p>;
  const unofficial = lines.some((line) => lineWording(line, locale).unofficial);
  return (
    <div className="stack-sm">
      {unofficial && (
        <p className="muted" data-testid="unofficial-wording">
          {t('vat.lines.unofficial')}
        </p>
      )}
    <div className="table-wrap" role="region" tabIndex={0} aria-label={t('vat.lines.caption')}>
      <table className={styles['figures']} data-testid="vat-lines">
        <caption className="visually-hidden">{t('vat.lines.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('vat.col.line')}</th>
            <th scope="col">{t('vat.col.label')}</th>
            <th scope="col" className="num">
              {t('vat.col.amount')}
            </th>
            <th scope="col">{t('vat.col.bookings')}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const expanded = open.has(line.lineKey);
            const id = `drill-${line.lineKey}`;
            return (
              <Fragment key={line.lineKey}>
                <tr data-line={line.lineKey}>
                  <th scope="row" className="mono">
                    {line.lineKey}
                  </th>
                  <td>{lineWording(line, locale).text}</td>
                  <td className={`num ${line.amount < 0 ? 'neg' : ''}`}>{money(line.amount, baseCurrency)}</td>
                  <td>
                    {line.contributions.length > 0 ? (
                      <button type="button" className="btn btn-sm" aria-expanded={expanded} aria-controls={id} onClick={() => toggle(line.lineKey)}>
                        {expanded ? t('vat.drill.hide') : t('vat.drill.show', { count: line.contributions.length })}
                      </button>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                </tr>
                {expanded && (
                  <tr className={styles['drillRow']}>
                    <td colSpan={4} id={id}>
                      <Contributions line={line} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
    </div>
  );
}

function Estimate({ summary }: { summary: Computed['summary'] }) {
  const { t, money, has } = useI18n();
  const { baseCurrency } = useSession().organization;
  if (summary.length === 0) return null;
  const noted = summary.find((item) => item.note !== undefined || item.noteKey !== undefined);
  // The note comes as a key of the country module: shown in the person's language; the module's own English text only for a key this app does not know yet.
  const noteKey = noted?.noteKey === undefined ? undefined : `vat.note.${noted.noteKey}`;
  const note = noteKey !== undefined && has(noteKey) ? t(noteKey) : noted?.note;
  return (
    <section className={`card stack-sm ${styles['estimate']}`} aria-labelledby="estimate-title" data-testid="vat-estimate">
      <div className="cluster-between">
        <h2 id="estimate-title" className="h3">
          {t('vat.estimate.title')}
        </h2>
        <span className={styles['estimateBadge']}>{t('vat.estimate.badge')}</span>
      </div>
      <dl className={styles['summary']}>
        {summary.map((item) => {
          const known = ['output_tax', 'input_tax'].includes(item.key);
          const label = item.key === 'payable' ? (item.amount < 0 ? t('vat.estimate.credit') : t('vat.estimate.payable')) : known ? t(`vat.estimate.${item.key as 'output_tax' | 'input_tax'}`) : item.label;
          return (
            <div key={item.key} className={item.key === 'payable' ? styles['payable'] : undefined}>
              <dt>{label}</dt>
              <dd className="num">{money(item.key === 'payable' ? Math.abs(item.amount) : item.amount, baseCurrency)}</dd>
            </div>
          );
        })}
      </dl>
      <p className="muted">{t('vat.estimate.note')}</p>
      {note !== undefined && <p className="muted">{note}</p>}
    </section>
  );
}

function Problems({ problems, warnings }: { problems: Computed['problems']; warnings: Computed['warnings'] }) {
  const i18n = useI18n();
  const { t } = i18n;
  const errors = problems.filter((problem) => problem.severity === 'error');
  const notes = problems.filter((problem) => problem.severity === 'warning');
  const text = (rule: string, message: string): string => (i18n.has(`vat.problem.${rule}`) ? i18n.t(`vat.problem.${rule}` as 'vat.problem.unknown_line') : message);
  const detail = (rule: string, message: string): string | undefined => (i18n.has(`vat.problem.${rule}`) ? message : undefined);
  return (
    <>
      {errors.length > 0 && (
        <Alert kind="error" title={t('vat.problems.title')}>
          <span>{t('vat.problems.errorsLead')}</span>
          <ul className="stack-sm" data-testid="vat-errors">
            {errors.map((problem, index) => (
              <li key={`${problem.rule}-${index}`}>
                <strong>{text(problem.rule, problem.message)}</strong>
                {detail(problem.rule, problem.message) !== undefined && <small className="mono"> {detail(problem.rule, problem.message)}</small>}
                <br />
                <small>
                  {t('vat.problems.todo')}: {t('vat.problems.todo.error')}{' '}
                  {problem.entryId !== undefined && (
                    <Link to="/journal/$entryId" params={{ entryId: problem.entryId }}>
                      {t('vat.problems.entry')}
                    </Link>
                  )}
                </small>
              </li>
            ))}
          </ul>
        </Alert>
      )}
      {(notes.length > 0 || warnings.length > 0) && (
        <Alert kind="warn" title={t('vat.warnings.title')}>
          <ul className="stack-sm" data-testid="vat-warnings">
            {notes.map((problem, index) => (
              <li key={`${problem.rule}-${index}`}>
                {text(problem.rule, problem.message)}
                {problem.entryId !== undefined && (
                  <>
                    {' '}
                    <Link to="/journal/$entryId" params={{ entryId: problem.entryId }}>
                      {t('vat.problems.entry')}
                    </Link>
                  </>
                )}
              </li>
            ))}
            {warnings.map((warning) => (
              <li key={warning.code}>{text(warning.code, warning.message)}</li>
            ))}
          </ul>
        </Alert>
      )}
    </>
  );
}

type Declaration = Computed['parameterDeclarations'][number];

/** The wording of a declared parameter in the person's language; the module's first locale when the language has none. */
function declared(texts: Readonly<Record<string, string>>, locale: string): string {
  return texts[locale] ?? Object.values(texts)[0] ?? '';
}

/**
 * The extra facts a form needs for the figures shown (the country module declares them; line 020 of the Austrian U 30 needs the number
 * of the exemption provision). Shown only for a parameter these figures need. A value is applied with the button or when the field is left.
 */
function ParameterFields({
  declarations,
  values,
  suggested,
  locked,
  onApply,
}: {
  declarations: readonly Declaration[];
  values: Readonly<Record<string, string>>;
  suggested: ReadonlySet<string>;
  locked: boolean;
  onApply: (key: string, value: string) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <section className="card stack-sm" aria-labelledby="parameters-title" data-testid="vat-parameters">
      <h2 id="parameters-title" className="h3">
        {t('vat.parameters.title')}
      </h2>
      {declarations.map((declaration) => (
        <ParameterField
          key={`${declaration.key}-${values[declaration.key] ?? ''}`}
          declaration={declaration}
          value={values[declaration.key] ?? ''}
          suggested={suggested.has(declaration.key)}
          locked={locked}
          onApply={onApply}
          locale={locale}
        />
      ))}
      <p className="muted">{t('vat.parameters.oneNumber')}</p>
    </section>
  );
}

function ParameterField({
  declaration,
  value,
  suggested,
  locked,
  onApply,
  locale,
}: {
  declaration: Declaration;
  value: string;
  suggested: boolean;
  locked: boolean;
  onApply: (key: string, value: string) => void;
  locale: string;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  const apply = (): void => {
    if (draft.trim() !== value) onApply(declaration.key, draft.trim());
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    apply();
  };
  return (
    <form className="stack-sm" onSubmit={submit} noValidate>
      <TextField
        label={declared(declaration.labels, locale)}
        hint={`${declared(declaration.hints, locale)}${suggested && !locked ? ` ${t('vat.parameters.prefilled')}` : ''}${locked ? ` ${t('vat.parameters.locked')}` : ''}`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={apply}
        disabled={locked}
        autoComplete="off"
        spellCheck={false}
        maxLength={4}
        name={declaration.key}
      />
      {!locked && (
        <div className="cluster">
          <button type="submit" className="btn btn-sm" data-testid={`apply-${declaration.key}`}>
            {t('vat.parameters.apply')}
          </button>
        </div>
      )}
    </form>
  );
}

/** Lines that differ between the stored state and now: both values side by side (the server says which lines differ). */
function Compare({ stored, live, keys, status }: { stored: Filing; live: Computed; keys: readonly string[]; status: 'prepared' | 'submitted' }) {
  const { t, money, locale } = useI18n();
  const { baseCurrency } = useSession().organization;
  const lineKeys = keys.filter((key) => !key.startsWith('summary:') && key !== 'form');
  const amountOf = (lines: readonly Line[], key: string): number => lines.find((line) => line.lineKey === key)?.amount ?? 0;
  const payableOf = (summary: Computed['summary']): number | undefined => summary.find((item) => item.key === 'payable')?.amount;
  const summaryDiffers = keys.includes('summary:payable');
  return (
    <section className={`card stack-sm ${styles['compare']}`} aria-labelledby="compare-title" data-testid="vat-compare">
      <h2 id="compare-title" className="h3">
        {t('vat.compare.title', { state: t(`vat.compare.state.${status}`) })}
      </h2>
      <p>{t('vat.compare.lead')}</p>
      <div className="table-wrap" role="region" tabIndex={0} aria-label={t('vat.compare.caption')}>
        <table>
          <caption className="visually-hidden">{t('vat.compare.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('vat.col.line')}</th>
              <th scope="col" className="num">
                {t(`vat.compare.then.${status}`)}
              </th>
              <th scope="col" className="num">
                {t('vat.compare.now')}
              </th>
            </tr>
          </thead>
          <tbody>
            {lineKeys.map((key) => (
              <tr key={key}>
                <th scope="row">
                  <span className="mono">{key}</span> <span className="muted">{lineWording(live.lines.find((line) => line.lineKey === key) ?? stored.lines.find((line) => line.lineKey === key) ?? {}, locale).text}</span>
                </th>
                <td className="num">{money(amountOf(stored.lines, key), baseCurrency)}</td>
                <td className="num">{money(amountOf(live.lines, key), baseCurrency)}</td>
              </tr>
            ))}
            {summaryDiffers && (
              <tr>
                <th scope="row">{t('vat.compare.summary')}</th>
                <td className="num">{payableOf(stored.summary) === undefined ? '–' : money(payableOf(stored.summary) as number, baseCurrency)}</td>
                <td className="num">{payableOf(live.summary) === undefined ? '–' : money(payableOf(live.summary) as number, baseCurrency)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * A period the person filed in another system: when, what they wrote, that it is locked, and that MARIE has no figures for it.
 * No figures, no estimate, no export and no correction are offered; the one action is to withdraw the record.
 */
function ExternalPeriod({ period, filing, range, notice, onNotice, owed }: { period: PeriodRef; filing: FilingSummary; range: { from: string; to: string }; notice: string | undefined; onNotice: (message: string | undefined) => void; owed: OwedTaxOpen | undefined }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const canFile = useCan('filings:write');
  const name = periodName(i18n, period, range.from);
  return (
    <>
      <div className={styles['crumb']}>
        <Link to="/vat" search={{ year: period.year }}>
          ‹ {t('vat.back')}
        </Link>
      </div>
      <PageHeader title={name} titleSuffix={t('vat.title')} lead={t('vat.dates', { from: date(range.from), to: date(range.to) })} />
      <PeriodListLinks period={period} />
      <div className="stack-lg">
        <div className={styles['head']}>
          <VatState state="external" submittedOn={filing.submittedOn} />
        </div>
        {owed !== undefined && <OwedTaxBox open={owed} submitted onDone={onNotice} />}
        <section className="card stack-sm" aria-labelledby="external-title" data-testid="vat-external">
          <h2 id="external-title" className="h3">
            {t('vat.external.title')}
          </h2>
          <p>{t('vat.external.lead', { date: filing.submittedOn === null ? '–' : date(filing.submittedOn) })}</p>
          <p>{t('vat.external.locked', { from: date(range.from), to: date(range.to) })}</p>
          {(filing.submissionReference !== null || filing.note !== null) && (
            <dl className={styles['summary']} aria-label={t('vat.external.facts')}>
              {filing.submissionReference !== null && (
                <div>
                  <dt>{t('vat.external.reference')}</dt>
                  <dd>{filing.submissionReference}</dd>
                </div>
              )}
              {filing.note !== null && (
                <div>
                  <dt>{t('vat.external.note')}</dt>
                  <dd>{filing.note}</dd>
                </div>
              )}
            </dl>
          )}
          <p className="muted">{t('vat.external.noFigures')}</p>
          <p className="muted">{t('vat.external.correctionHint')}</p>
        </section>
        <VatActions period={period} range={range} state="external" active={filing} errorCount={0} drift={false} canFile={canFile} notice={notice} onNotice={onNotice} />
        <InquiryPanel subject={{ kind: 'vat_return', id: filing.id }} />
      </div>
    </>
  );
}

/** One period: the state, the figures with the bookings behind each, the estimate, the problems, what changed, and the actions. */
export function VatPeriod({ period }: { period: PeriodRef }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const canFile = useCan('filings:write');
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // The stored filings come first: a period filed in another system has no figures to compute (the command refuses it).
  const days = periodRange(period);
  const filings = useQuery({ ...commandQuery('vat_return.list', { from: days.from, to: days.to, limit: 50 }, 0), refetchOnMount: 'always' });
  const exactFilings: FilingSummary[] = (filings.data?.filings ?? []).filter((filing) => filing.period.from === days.from && filing.period.to === days.to);
  const elsewhere = exactFilings.find((filing) => filing.origin === 'external' && filing.status === 'submitted');
  const firstCompute = useQuery({ ...commandQuery('vat_return.compute', { period: commandPeriod(period) }, 0), refetchOnMount: 'always', enabled: filings.isSuccess && elsewhere === undefined });
  // Extra facts the form needs for these figures (number of the exemption provision for line 020): what the person entered, what the
  // stored filing of the period holds, else the newest stored return of the organization that has one. Applied figures are computed again with them.
  const [entered, setEntered] = useState<Readonly<Record<string, string>>>({});
  const needed = (firstCompute.data?.parameterDeclarations ?? []).filter((declaration) => declaration.needed);
  const stored0 = firstCompute.data?.parameters ?? {};
  const history = useQuery({ ...commandQuery('vat_return.list', { limit: 200 }, 60_000), enabled: needed.length > 0 });
  const newest = (key: string): string | undefined =>
    [...(history.data?.filings ?? [])].reverse().find((filing) => filing.origin === 'marie' && filing.status !== 'discarded' && (filing.parameters[key] ?? '') !== '')?.parameters[key];
  const valueOf = (key: string): string => entered[key] ?? stored0[key] ?? newest(key) ?? '';
  const applied = Object.fromEntries(needed.map((declaration) => [declaration.key, valueOf(declaration.key).trim()] as const).filter(([, value]) => value !== ''));
  const changed = Object.keys(applied).length > 0 && JSON.stringify(applied) !== JSON.stringify(stored0);
  const secondCompute = useQuery({
    ...commandQuery('vat_return.compute', { period: commandPeriod(period), parameters: applied }, 0),
    refetchOnMount: 'always',
    enabled: changed,
    placeholderData: keepPreviousData,
  });
  const compute = changed && secondCompute.data !== undefined ? secondCompute : firstCompute;
  const range = compute.data?.period;
  const exact = exactFilings;
  const active = exact.find((filing) => filing.status === 'prepared' || filing.status === 'submitted');
  const superseded = exact.filter((filing) => filing.status === 'superseded').at(-1);
  const snapshot = useQuery({ ...commandQuery('vat_return.get', { filingId: active?.id ?? '00000000-0000-0000-0000-000000000000' }, 0), enabled: active !== undefined, refetchOnMount: 'always' });

  const live = compute.data;
  const parameterValues = Object.fromEntries(needed.map((declaration) => [declaration.key, valueOf(declaration.key)] as const));
  const suggested = new Set(
    needed.filter((declaration) => entered[declaration.key] === undefined && stored0[declaration.key] === undefined && newest(declaration.key) !== undefined).map((declaration) => declaration.key),
  );
  const state: State | undefined = live === undefined ? undefined : active !== undefined ? (active.status as 'prepared' | 'submitted') : superseded !== undefined ? 'correction' : live.lines.some((line) => line.contributions.length > 0) ? 'figures' : 'empty';
  const name = periodName(i18n, period, range?.from ?? `${period.year}-${String(period.kind === 'month' ? period.number : (period.number - 1) * 3 + 1).padStart(2, '0')}-01`);
  const stored = active !== undefined ? snapshot.data : undefined;
  const drift = live?.filing.differsFromActive === true && stored !== undefined && active !== undefined;
  const figures = stored ?? live;
  const errorCount = live?.problems.filter((problem) => problem.severity === 'error').length ?? 0;

  // Unpaid purchases whose tax belongs into this period and is not booked (ADR-0070): their own box, in place of the warning.
  const canReadReceipts = useCan('receipts:read');
  const owed = useQuery({ ...commandQuery('receipt.owed_tax_open', days, 0), enabled: canReadReceipts, refetchOnMount: 'always' });
  const owedOpen = owed.data !== undefined && (owed.data.receipts?.length ?? 0) > 0 ? owed.data : undefined;

  if (elsewhere !== undefined) return <ExternalPeriod period={period} filing={elsewhere} range={days} notice={notice} onNotice={setNotice} owed={owedOpen} />;

  return (
    <>
      <div className={styles['crumb']}>
        <Link to="/vat" search={{ year: period.year }}>
          ‹ {t('vat.back')}
        </Link>
      </div>
      <PageHeader title={name} titleSuffix={t('vat.title')} lead={range === undefined ? undefined : t('vat.dates', { from: date(range.from), to: date(range.to) })} />
      <PeriodListLinks period={period} />
      {compute.isError && (
        <div className="stack">
          <ErrorNotice error={compute.error} />
        </div>
      )}
      {filings.isError && <ErrorNotice error={filings.error} />}
      {(compute.isPending || filings.isPending) && !compute.isError && !filings.isError && (
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      )}
      {live !== undefined && state !== undefined && !filings.isPending && (
        <div className="stack-lg">
          <div className={styles['head']}>
            <VatState state={state} submittedOn={active?.submittedOn ?? null} />
            <span className="muted">{t('vat.form', { form: live.formKey, version: live.formVersion })}</span>
          </div>

          <VatActions
            period={period}
            range={live.period}
            state={state}
            active={active}
            errorCount={errorCount}
            parameters={applied}
            drift={drift}
            canFile={canFile}
            notice={notice}
            onNotice={setNotice}
          />

          {owedOpen !== undefined && <OwedTaxBox open={owedOpen} submitted={state === 'submitted'} onDone={setNotice} />}
          <AssumedFormNotice version={live.formVersion} status={live.formStatus} assumedFrom={live.assumedFrom} />
          <Problems problems={live.problems} warnings={owedOpen === undefined ? live.warnings : live.warnings.filter((warning) => warning.code !== 'owed_tax_not_booked')} />
          {needed.length > 0 && (
            <ParameterFields
              declarations={needed}
              values={parameterValues}
              suggested={suggested}
              locked={state === 'submitted'}
              onApply={(key, value) => setEntered((current) => ({ ...current, [key]: value }))}
            />
          )}
          {drift && active !== undefined && stored !== undefined && <Compare stored={stored} live={live} keys={live.filing.differingKeys} status={active.status as 'prepared' | 'submitted'} />}

          <section className="stack-sm" aria-labelledby="figures-title">
            <h2 id="figures-title" className="h3">
              {t('vat.figures.title')}
            </h2>
            <p className="muted">
              {stored !== undefined && active !== undefined
                ? t(active.status === 'submitted' ? 'vat.figures.snapshot.submitted' : 'vat.figures.snapshot.prepared', { date: date(active.preparedAt.slice(0, 10)) })
                : t('vat.figures.live')}
            </p>
            {active !== undefined && stored === undefined && snapshot.isPending ? (
              <p role="status" className="muted">
                {t('common.loading')}
              </p>
            ) : (
              <Figures lines={figures?.lines ?? []} />
            )}
          </section>

          <Estimate summary={figures?.summary ?? []} />
          {active !== undefined && <InquiryPanel subject={{ kind: 'vat_return', id: active.id }} />}
        </div>
      )}
    </>
  );
}

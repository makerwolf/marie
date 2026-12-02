import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors';
import { callCommand, type CommandOutput } from '../../api/client';
import { useCan, useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { minorToInput, parseMoneyText } from '../../lib/moneyInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { useRefreshBank } from '../bank/bankQueries';
import { commandPeriod, periodName, type PeriodRef } from '../vat/vatModel';
import styles from './OpeningBalances.module.css';

type Overview = CommandOutput<'opening.overview'>;
type Target = Overview['bankAccounts'][number];
type VatPeriod = Overview['vatPeriods'][number];

/** `1.234,56`, `-250,00`, `` (empty: no balance) to signed minor units; undefined when the text cannot be read. */
export function parseSignedAmount(text: string): number | undefined {
  const trimmed = text.trim().replace(/^[-−]\s*/u, (sign) => (sign === '' ? '' : '-'));
  if (trimmed === '') return 0;
  const negative = trimmed.startsWith('-');
  const parsed = parseMoneyText(negative ? trimmed.slice(1).trim() : trimmed);
  if (!parsed.ok) return undefined;
  return negative ? -parsed.minor : parsed.minor;
}

type Outcome = 'set' | 'changed' | 'removed' | 'unchanged';
type VatOutcome = Outcome | 'nothing';
interface Result {
  readonly name: string;
  readonly outcome: Outcome;
  readonly amount: number;
}

function outcomeOf(before: number | null, answer: CommandOutput<'opening.set_balance'>): Outcome {
  if (!answer.changed) return 'unchanged';
  if (answer.target.openingAmount === null) return 'removed';
  return before === null ? 'set' : 'changed';
}

function TargetForm({ target, carryOverDate, currency, onDone, onFailed }: { target: Target; carryOverDate: string | null; currency: string; onDone: (result: Result) => void; onFailed: (error: unknown) => void }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshBank();
  const [amountText, setAmountText] = useState(target.openingAmount === null ? '' : minorToInput(target.openingAmount, locale));
  const [dateText, setDateText] = useState(target.entryDate === null ? '' : isoToInput(target.entryDate));
  const [showProblem, setShowProblem] = useState(false);
  const needsDate = target.kind === 'cash' && carryOverDate === null;
  const amount = parseSignedAmount(amountText);
  const date = parseDateText(dateText);
  const dateProblem = needsDate && dateText.trim() !== '' && !date.ok;

  const save = useMutation({
    mutationFn: (minor: number) =>
      target.kind === 'cash'
        ? callCommand('opening.set_balance', { target: 'cash', amount: minor, expectedEntryId: target.entryId, ...(needsDate && date.ok && { date: date.iso }) })
        : callCommand('opening.set_balance', { target: 'bank_account', bankAccountId: target.bankAccountId as string, amount: minor, expectedEntryId: target.entryId }),
    onSuccess: async (answer, minor) => {
      onDone({ name: target.name, outcome: outcomeOf(target.openingAmount, answer), amount: minor });
      await refresh();
    },
    // Someone else changed it meanwhile: read the overview again, so the form shows what stands now.
    onError: async (error) => {
      // The card is rebuilt by the reload, so the page holds the message.
      if (error instanceof ApiError && error.code === 'opening_changed') {
        onFailed(error);
        await refresh();
      }
    },
  });

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowProblem(true);
    if (amount === undefined || dateProblem) return;
    save.mutate(amount);
  };

  return (
    <form className={`stack ${styles['edit']}`} onSubmit={submit} noValidate data-testid="opening-form">
      {save.error !== null && <ErrorNotice error={save.error} />}
      <TextField
        label={t('opening.amount.label', { name: target.name })}
        hint={`${t('opening.amount.hint')} (${currency})`}
        value={amountText}
        onChange={(event) => setAmountText(event.target.value)}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        error={showProblem && amount === undefined ? t('opening.amount.invalid') : undefined}
      />
      {needsDate && <DateField label={t('opening.date.label', { name: target.name })} text={dateText} onTextChange={setDateText} hint={t('opening.date.hint')} />}
      <div>
        <button type="submit" className="btn btn-primary" disabled={save.isPending} aria-label={t('opening.save.label', { name: target.name })}>
          {t('opening.save')}
        </button>
      </div>
    </form>
  );
}

function TargetCard({ target, overview, canWrite, onDone, onFailed }: { target: Target; overview: Overview; canWrite: boolean; onDone: (result: Result) => void; onFailed: (error: unknown) => void }) {
  const { t, money, date } = useI18n();
  const editable = canWrite && target.active;
  return (
    <li className={`card stack ${styles['target']}`} data-testid="opening-row">
      <div className="stack-sm">
        <h3 className="h3">{target.name}</h3>
        <small className="muted">{t(`opening.kind.${target.kind}`)}</small>
      </div>
      <dl className={styles['facts']}>
        <dt>{t('opening.date')}</dt>
        <dd>{target.entryDate !== null ? date(target.entryDate) : target.date !== null ? date(target.date) : t('opening.date.none')}</dd>
        <dt>{t('opening.amount.current')}</dt>
        <dd data-testid="opening-amount">{target.openingAmount === null ? t('opening.amount.none') : money(target.openingAmount, overview.currency)}</dd>
        <dt>{t('opening.balanceToday')}</dt>
        <dd>
          <span data-testid="opening-ledger-balance">{money(target.ledgerBalance, overview.currency)}</span>
          <small className="muted">{t('opening.balanceToday.hint')}</small>
        </dd>
      </dl>
      {!target.active && <Alert kind="info">{t('opening.inactive')}</Alert>}
      {editable && <TargetForm target={target} carryOverDate={overview.carryOverDate} currency={overview.currency} onDone={onDone} onFailed={onFailed} />}
    </li>
  );
}

interface VatResult {
  readonly period: string;
  readonly outcome: VatOutcome;
  readonly amount: number;
}

const sameRef = (a: PeriodRef, b: PeriodRef): boolean => a.kind === b.kind && a.year === b.year && a.number === b.number;

/** The period of a row as the VAT screens name it: the quarter is counted from the first day. */
export function refOfVatPeriod(period: VatPeriod['period']): PeriodRef {
  const year = Number(period.from.slice(0, 4));
  const month = Number(period.from.slice(5, 7));
  return { kind: period.kind, year, number: period.kind === 'month' ? month : Math.floor((month - 1) / 3) + 1 };
}

function vatOutcomeOf(before: number | null, answer: CommandOutput<'opening.set_vat_carry_over'>): VatOutcome {
  if (!answer.changed) return 'unchanged';
  // 0 is a stated "nothing open": new when the period had no statement yet, a removal when there was an amount.
  if (answer.period.openingAmount === 0) return before === null ? 'nothing' : 'removed';
  return before === null ? 'set' : 'changed';
}

function VatPeriodForm({ period, label, currency, onDone, onFailed }: { period: VatPeriod; label: string; currency: string; onDone: (result: VatResult) => void; onFailed: (error: unknown) => void }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshBank();
  const [amountText, setAmountText] = useState(period.openingAmount === null ? '' : minorToInput(period.openingAmount, locale));
  const [showProblem, setShowProblem] = useState(false);
  const amount = parseSignedAmount(amountText);
  const save = useMutation({
    mutationFn: (minor: number) => callCommand('opening.set_vat_carry_over', { period: commandPeriod(refOfVatPeriod(period.period)), amount: minor, expectedEntryId: period.entryId }),
    onSuccess: async (answer, minor) => {
      onDone({ period: label, outcome: vatOutcomeOf(period.openingAmount, answer), amount: minor });
      await refresh();
    },
    // Someone else changed it meanwhile: read the overview again, so the form shows what stands now.
    onError: async (error) => {
      if (error instanceof ApiError && error.code === 'opening_changed') {
        onFailed(error);
        await refresh();
      }
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowProblem(true);
    if (amount === undefined) return;
    save.mutate(amount);
  };
  return (
    <form className={`stack ${styles['edit']}`} onSubmit={submit} noValidate data-testid="opening-vat-form">
      {save.error !== null && <ErrorNotice error={save.error} />}
      <TextField
        label={t('opening.vat.amount.label', { period: label })}
        hint={`${t('opening.vat.amount.hint')} (${currency})`}
        value={amountText}
        onChange={(event) => setAmountText(event.target.value)}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        error={showProblem && amount === undefined ? t('opening.amount.invalid') : undefined}
      />
      <div>
        <button type="submit" className="btn btn-primary" disabled={save.isPending} aria-label={t('opening.vat.save.label', { period: label })}>
          {t('opening.save')}
        </button>
      </div>
    </form>
  );
}

function VatPeriodCard({ period, currency, canWrite, onDone, onFailed }: { period: VatPeriod; currency: string; canWrite: boolean; onDone: (result: VatResult) => void; onFailed: (error: unknown) => void }) {
  const i18n = useI18n();
  const { t, money } = i18n;
  const ref = refOfVatPeriod(period.period);
  const label = periodName(i18n, ref, period.period.from);
  return (
    <li className={`card stack ${styles['target']}`} data-testid="opening-vat-row">
      <div className="stack-sm">
        <h3 className="h3">{label}</h3>
        {period.filedElsewhere !== null && (
          <small className="muted" data-testid="opening-vat-filed">
            {t('opening.vat.filedElsewhere')}
            {period.filedElsewhere.note !== null && period.filedElsewhere.note !== '' ? `: ${period.filedElsewhere.note}` : ''}
          </small>
        )}
      </div>
      <dl className={styles['facts']}>
        <dt>{t('opening.vat.amount.current')}</dt>
        <dd data-testid="opening-vat-amount">{period.openingAmount === null ? t('opening.amount.none') : period.openingAmount === 0 ? t('opening.vat.amount.nothing') : money(period.openingAmount, currency)}</dd>
      </dl>
      {canWrite && <VatPeriodForm key={`${period.entryId}:${period.openingAmount}`} period={period} label={label} currency={currency} onDone={onDone} onFailed={onFailed} />}
    </li>
  );
}

function monthName(locale: string, month: number): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-AT', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, month - 1, 1)));
}

function VatAddForm({ carryOverDate, currency, periods, onDone, onFailed }: { carryOverDate: string; currency: string; periods: readonly VatPeriod[]; onDone: (result: VatResult) => void; onFailed: (error: unknown) => void }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const refresh = useRefreshBank();
  const [kind, setKind] = useState<'month' | 'quarter'>('quarter');
  const [yearText, setYearText] = useState(String(Number(carryOverDate.slice(0, 4)) - 1));
  const [number, setNumber] = useState(4);
  const [amountText, setAmountText] = useState('');
  const [showProblem, setShowProblem] = useState(false);
  const year = /^\d{4}$/u.test(yearText.trim()) ? Number(yearText.trim()) : undefined;
  const amount = parseSignedAmount(amountText);
  const amountProblem = amount === undefined || amount === 0;
  const save = useMutation({
    mutationFn: (input: { ref: PeriodRef; minor: number }) => {
      // The period may be listed already (then its entry is the one the person saw); a new one has none.
      const listed = periods.find((row) => row.period.kind === input.ref.kind && sameRef(refOfVatPeriod(row.period), input.ref));
      return callCommand('opening.set_vat_carry_over', { period: commandPeriod(input.ref), amount: input.minor, expectedEntryId: listed?.entryId ?? null });
    },
    onSuccess: async (answer, input) => {
      onDone({ period: periodName(i18n, input.ref, answer.period.period.from), outcome: vatOutcomeOf(null, answer), amount: input.minor });
      setAmountText('');
      setShowProblem(false);
      await refresh();
    },
    onError: async (error) => {
      if (error instanceof ApiError && error.code === 'opening_changed') {
        onFailed(error);
        await refresh();
      }
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setShowProblem(true);
    if (year === undefined || amount === undefined || amount === 0) return;
    save.mutate({ ref: { kind, year, number }, minor: amount });
  };
  const count = kind === 'month' ? 12 : 4;
  return (
    <form className="card stack" onSubmit={submit} noValidate data-testid="opening-vat-add" aria-labelledby="opening-vat-add-title">
      <h3 className="h3" id="opening-vat-add-title">
        {t('opening.vat.add.title')}
      </h3>
      {save.error !== null && <ErrorNotice error={save.error} />}
      <div className="field">
        <label htmlFor="opening-vat-kind">{t('opening.vat.add.kind')}</label>
        <select
          id="opening-vat-kind"
          className="select"
          value={kind}
          onChange={(event) => {
            const next = event.target.value === 'month' ? 'month' : 'quarter';
            setKind(next);
            setNumber(next === 'month' ? 12 : 4);
          }}
        >
          <option value="quarter">{t('opening.vat.add.kind.quarter')}</option>
          <option value="month">{t('opening.vat.add.kind.month')}</option>
        </select>
      </div>
      <TextField label={t('opening.vat.add.year')} value={yearText} onChange={(event) => setYearText(event.target.value)} inputMode="numeric" autoComplete="off" error={showProblem && year === undefined ? t('opening.vat.add.year.invalid') : undefined} />
      <div className="field">
        <label htmlFor="opening-vat-number">{kind === 'month' ? t('opening.vat.add.month') : t('opening.vat.add.quarter')}</label>
        <select id="opening-vat-number" className="select" value={number} onChange={(event) => setNumber(Number(event.target.value))}>
          {Array.from({ length: count }, (_, index) => index + 1).map((value) => (
            <option key={value} value={value}>
              {kind === 'month' ? monthName(locale, value) : t('opening.vat.add.quarter.option', { quarter: value })}
            </option>
          ))}
        </select>
      </div>
      <TextField
        label={t('opening.vat.add.amount')}
        hint={`${t('opening.vat.add.amount.hint')} (${currency})`}
        value={amountText}
        onChange={(event) => setAmountText(event.target.value)}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        error={showProblem && amountProblem ? t('opening.vat.add.amount.invalid') : undefined}
      />
      <div>
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {t('opening.vat.add.save')}
        </button>
      </div>
    </form>
  );
}

function VatSection({ overview }: { overview: Overview }) {
  const { t, money } = useI18n();
  const canWrite = useCan('filings:write');
  const [result, setResult] = useState<VatResult | undefined>(undefined);
  const [failure, setFailure] = useState<unknown>(null);
  const done = (next: VatResult): void => {
    setFailure(null);
    setResult(next);
  };
  const failed = (error: unknown): void => {
    setResult(undefined);
    setFailure(error);
  };
  return (
    <section className="stack" aria-labelledby="opening-vat-title" data-testid="opening-vat">
      <h2 className="h2" id="opening-vat-title">
        {t('opening.vat.title')}
      </h2>
      {overview.carryOverDate === null ? (
        <p data-testid="opening-vat-none">{t('opening.vat.noCarryOver')}</p>
      ) : (
        <>
          <p>{t('opening.vat.lead')}</p>
          {!canWrite && <Alert kind="info">{t('opening.vat.readOnly')}</Alert>}
          {failure !== null && <ErrorNotice error={failure} />}
          {result !== undefined && (
            <Alert kind="ok">
              <span data-testid="opening-vat-result">{t(`opening.vat.result.${result.outcome}`, { period: result.period, amount: money(result.amount, overview.currency) })}</span>
            </Alert>
          )}
          {overview.vatPeriods.length === 0 && <p className="muted">{t('opening.vat.empty')}</p>}
          {overview.vatPeriods.length > 0 && (
            <ul className={styles['list']} aria-label={t('opening.vat.list')}>
              {overview.vatPeriods.map((period) => (
                <VatPeriodCard key={`${period.period.kind}:${period.period.from}`} period={period} currency={overview.currency} canWrite={canWrite} onDone={done} onFailed={failed} />
              ))}
            </ul>
          )}
          {canWrite && <VatAddForm carryOverDate={overview.carryOverDate} currency={overview.currency} periods={overview.vatPeriods} onDone={done} onFailed={failed} />}
        </>
      )}
    </section>
  );
}

/** Settings: the opening balance of every bank account and of the cash box (ADR-0027). */
export function OpeningBalancesPage() {
  const { t, money, date } = useI18n();
  const canWrite = useCan('bank:write');
  const overview = useCommandQuery('opening.overview', {}, { staleTime: 10_000 });
  const [result, setResult] = useState<Result | undefined>(undefined);
  const [failure, setFailure] = useState<unknown>(null);
  const data = overview.data;
  const targets: readonly Target[] = data === undefined ? [] : [...(data.cash === null ? [] : [data.cash]), ...data.bankAccounts];
  return (
    <>
      <PageHeader title={t('opening.title')} lead={t('opening.lead')} />
      <div className="stack">
        <p>
          <Link to="/settings">‹ {t('nav.settings')}</Link>
        </p>
        {overview.isError && <ErrorNotice error={overview.error} />}
        {overview.isPending && !overview.isError && (
          <p role="status" className="muted">
            {t('common.loading')}
          </p>
        )}
        {data !== undefined && (
          <>
            <p data-testid="opening-carry-over">{data.carryOverDate === null ? t('opening.noCarryOver') : t('opening.carryOver', { date: date(data.carryOverDate, 'long') })}</p>
            {!canWrite && <Alert kind="info">{t('opening.readOnly')}</Alert>}
            {failure !== null && <ErrorNotice error={failure} />}
            {result !== undefined && (
              <Alert kind="ok" id="opening-result">
                <span data-testid="opening-result">{t(`opening.result.${result.outcome}`, { name: result.name, amount: money(result.amount, data.currency) })}</span>
              </Alert>
            )}
            {targets.length === 0 && <p className="muted">{t('opening.empty')}</p>}
            {targets.length > 0 && (
              <ul className={styles['list']} aria-label={t('opening.list')}>
                {targets.map((target) => (
                  <TargetCard key={`${target.kind}:${target.bankAccountId ?? 'cash'}:${target.entryId}:${target.openingAmount}:${target.entryDate}`} target={target} overview={data} canWrite={canWrite}
                    onDone={(done) => {
                      setFailure(null);
                      setResult(done);
                    }}
                    onFailed={(error) => {
                      setResult(undefined);
                      setFailure(error);
                    }}
                  />
                ))}
              </ul>
            )}
            <VatSection overview={data} />
          </>
        )}
      </div>
    </>
  );
}

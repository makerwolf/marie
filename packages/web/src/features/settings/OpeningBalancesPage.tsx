import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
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
import styles from './OpeningBalances.module.css';

type Overview = CommandOutput<'opening.overview'>;
type Target = Overview['bankAccounts'][number];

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

function TargetForm({ target, carryOverDate, currency, onDone }: { target: Target; carryOverDate: string | null; currency: string; onDone: (result: Result) => void }) {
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
        ? callCommand('opening.set_balance', { target: 'cash', amount: minor, ...(needsDate && date.ok && { date: date.iso }) })
        : callCommand('opening.set_balance', { target: 'bank_account', bankAccountId: target.bankAccountId as string, amount: minor }),
    onSuccess: async (answer, minor) => {
      onDone({ name: target.name, outcome: outcomeOf(target.openingAmount, answer), amount: minor });
      await refresh();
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

function TargetCard({ target, overview, canWrite, onDone }: { target: Target; overview: Overview; canWrite: boolean; onDone: (result: Result) => void }) {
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
      {editable && <TargetForm target={target} carryOverDate={overview.carryOverDate} currency={overview.currency} onDone={onDone} />}
    </li>
  );
}

/** Settings: the opening balance of every bank account and of the cash box (ADR-0027). */
export function OpeningBalancesPage() {
  const { t, money, date } = useI18n();
  const canWrite = useCan('bank:write');
  const overview = useCommandQuery('opening.overview', {}, { staleTime: 10_000 });
  const [result, setResult] = useState<Result | undefined>(undefined);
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
            {result !== undefined && (
              <Alert kind="ok" id="opening-result">
                <span data-testid="opening-result">{t(`opening.result.${result.outcome}`, { name: result.name, amount: money(result.amount, data.currency) })}</span>
              </Alert>
            )}
            {targets.length === 0 && <p className="muted">{t('opening.empty')}</p>}
            {targets.length > 0 && (
              <ul className={styles['list']} aria-label={t('opening.list')}>
                {targets.map((target) => (
                  <TargetCard key={`${target.kind}:${target.bankAccountId ?? 'cash'}:${target.openingAmount}:${target.entryDate}`} target={target} overview={data} canWrite={canWrite} onDone={setResult} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </>
  );
}

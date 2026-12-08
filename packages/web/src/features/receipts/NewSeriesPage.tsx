import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useRef, useState, type FormEvent } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan, useSession } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { todayIso } from '../../i18n/format';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import type { ReceiptDetail } from './receiptModel';
import { buildCreate, emptySeries, firstPeriodForInterval, INTERVAL_CHOICES, intervalMonthsOf, seriesFromReceipt, type IntervalChoice, type Problems, type SeriesForm } from './seriesForm';
import styles from './Series.module.css';
import { TemplateFields, useTemplateData } from './TemplateFields';

/**
 * A new receipt series, empty or made from a receipt ("Als wiederkehrend anlegen"): the receipt then becomes the first of the series and
 * gives the template. The server makes the receipt of every period by itself from the first period on.
 */
export function NewSeriesPage({ fromReceiptId }: { fromReceiptId?: string | undefined }) {
  const { t } = useI18n();
  const canWrite = useCan('receipts:write');
  const receipt = useQuery({ ...commandQuery('receipt.get', { id: fromReceiptId ?? '' }, 0), enabled: fromReceiptId !== undefined });
  const back = fromReceiptId === undefined ? ({ to: '/receipts/series' } as const) : ({ to: '/receipts/$receiptId', params: { receiptId: fromReceiptId } } as const);
  const header = (
    <PageHeader
      title={t('series.new.title')}
      lead={t('series.new.lead')}
      actions={
        <Link {...back} className="btn btn-sm">
          {t('common.cancel')}
        </Link>
      }
    />
  );
  if (!canWrite) {
    return (
      <div className="stack">
        {header}
        <Alert kind="info" live={false}>
          <span>{t('series.readonly')}</span>
        </Alert>
      </div>
    );
  }
  if (fromReceiptId !== undefined && receipt.isError) {
    return (
      <div className="stack">
        {header}
        <ErrorNotice error={receipt.error} />
      </div>
    );
  }
  if (fromReceiptId !== undefined && receipt.data === undefined) {
    return (
      <div className="stack">
        {header}
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </div>
    );
  }
  if (receipt.data?.series != null) {
    return (
      <div className="stack">
        {header}
        <Alert kind="warn" live={false}>
          <span>{t('series.new.alreadyInSeries', { name: receipt.data.series.name })}</span>
        </Alert>
      </div>
    );
  }
  return (
    <div className="stack">
      {header}
      <SeriesFormBody fromReceipt={receipt.data} />
    </div>
  );
}

function SeriesFormBody({ fromReceipt }: { fromReceipt: ReceiptDetail | undefined }) {
  const i18n = useI18n();
  const { t } = i18n;
  const client = useQueryClient();
  const navigate = useNavigate();
  const session = useSession();
  const today = todayIso();
  const baseCurrency = session.organization.baseCurrency;
  const [form, setForm] = useState<SeriesForm>(() =>
    fromReceipt === undefined ? emptySeries(today, baseCurrency) : seriesFromReceipt(fromReceipt, today, baseCurrency, { amount: (minor) => i18n.amount(minor, fromReceipt.currency ?? baseCurrency), percentBp: (bp) => i18n.percentBp(bp) }),
  );
  const [problems, setProblems] = useState<Problems>({});
  const [tried, setTried] = useState(false);
  const firstTouched = useRef(false);
  const summary = useRef<HTMLDivElement>(null);
  const firstIso = parseDateText(form.firstPeriod);
  const data = useTemplateData(form.template, firstIso.ok ? firstIso.iso : today);

  const kindName = useRef('series-kind-' + Math.random().toString(36).slice(2, 8)).current;
  const change = (patch: Partial<SeriesForm>): void => setForm((current) => ({ ...current, ...patch }));
  const setInterval = (patch: Pick<SeriesForm, 'interval'> & Partial<Pick<SeriesForm, 'customMonths'>>): void => {
    const next = { ...form, ...patch };
    const months = intervalMonthsOf(next);
    // A series made from a receipt starts one interval after it, until the person chose a first period of their own.
    if (fromReceipt !== undefined && !firstTouched.current && months !== undefined) {
      setForm({ ...next, firstPeriod: isoToInput(firstPeriodForInterval(fromReceipt.issueDate, months, today)) });
    } else setForm(next);
  };

  const create = useMutation({
    mutationFn: async () => {
      const built = buildCreate(form, data.derived, {
        accountName: (id) => data.accounts.find((account) => account.id === id)?.name,
        pending: data.pending,
        ...(fromReceipt !== undefined && { fromReceiptId: fromReceipt.id }),
      });
      if ('problems' in built) {
        setProblems(built.problems);
        setTried(true);
        summary.current?.focus();
        throw new ProblemsError();
      }
      setProblems({});
      return callCommand('receipt_series.create', built.input);
    },
    onSuccess: async (made) => {
      await client.invalidateQueries({ queryKey: ['command', 'receipt_series.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt.get'] });
      void navigate({ to: '/receipts/series/$seriesId', params: { seriesId: made.id } });
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    create.mutate();
  };
  const message = (key: string | undefined): string | undefined => (key === undefined ? undefined : i18n.has(key) ? i18n.t(key as 'form.required') : key);
  const serverError = create.error !== null && !(create.error instanceof ProblemsError) ? create.error : null;
  const hasProblems = tried && Object.keys(problems).length > 0;

  return (
    <form className={styles['form']} onSubmit={submit} noValidate data-testid="series-form">
      {fromReceipt !== undefined && (
        <Alert kind="info" live={false}>
          <span data-testid="series-from-receipt">{t('series.new.fromReceipt', { name: fromReceipt.supplierName ?? t('receipts.unnamed') })}</span>
        </Alert>
      )}
      <div ref={summary} tabIndex={-1} className={styles['summary']}>
        {hasProblems && (
          <Alert kind="error">
            <span>{t('series.form.problems')}</span>
          </Alert>
        )}
        {serverError !== null && <ErrorNotice error={serverError} />}
      </div>

      <fieldset className={styles['group']}>
        <legend className="h3">{t('series.form.basics')}</legend>
        <TextField label={t('series.form.name')} hint={t('series.form.name.hint')} value={form.name} onChange={(event) => change({ name: event.target.value })} error={message(problems['name'])} autoComplete="off" name="name" />
        <div className="field">
          <label htmlFor="series-description">{t('series.form.description')}</label>
          <textarea id="series-description" className="input" rows={2} value={form.description} onChange={(event) => change({ description: event.target.value })} />
        </div>
      </fieldset>

      <fieldset className={styles['group']} aria-describedby={problems['kind'] === undefined ? undefined : 'series-kind-error'}>
        <legend className="h3">{t('series.form.kind')}</legend>
        <div className={styles['choices']}>
          {(['per_period', 'standing'] as const).map((value) => (
            <label key={value} className="choice">
              <input type="radio" name={kindName} value={value} checked={form.kind === value} onChange={() => change({ kind: value })} data-testid={`kind-${value}`} />
              <span className="stack-sm">
                <strong>{t(`series.form.kind.${value}`)}</strong>
                <span className="hint">{t(`series.form.kind.${value}.hint`)}</span>
              </span>
            </label>
          ))}
        </div>
        {problems['kind'] !== undefined && (
          <div className="field-error" id="series-kind-error">
            {message(problems['kind'])}
          </div>
        )}
      </fieldset>

      <fieldset className={styles['group']}>
        <legend className="h3">{t('series.form.rhythm')}</legend>
        <div className={styles['grid']}>
          <Field label={t('series.interval')} error={message(problems['interval'])}>
            {(aria) => (
              <select className="select" {...aria} value={form.interval} onChange={(event) => setInterval({ interval: event.target.value as IntervalChoice })} data-testid="interval">
                {INTERVAL_CHOICES.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice === 'custom' ? t('series.form.interval.custom') : t(({ '1': 'series.interval.monthly', '3': 'series.interval.quarterly', '6': 'series.interval.half_yearly', '12': 'series.interval.yearly' } as const)[choice])}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {form.interval === 'custom' && (
            <TextField label={t('series.form.interval.months')} value={form.customMonths} onChange={(event) => setInterval({ interval: 'custom', customMonths: event.target.value })} inputMode="numeric" autoComplete="off" name="customMonths" hint={t('series.form.interval.months.hint')} />
          )}
          <DateField
            label={t('series.form.firstPeriod')}
            hint={t('series.form.firstPeriod.hint')}
            text={form.firstPeriod}
            onTextChange={(text) => {
              firstTouched.current = true;
              change({ firstPeriod: text });
            }}
            error={message(problems['firstPeriod'])}
            name="firstPeriod"
          />
          <DateField label={t('series.form.endDate')} hint={t('series.form.endDate.hint')} text={form.endDate} onTextChange={(text) => change({ endDate: text })} error={message(problems['endDate'])} name="endDate" />
        </div>
      </fieldset>

      <TemplateFields
        form={form.template}
        onForm={(template) => change({ template })}
        data={data}
        kind={form.kind}
        errors={problems}
        confirmed={form.confirmed}
        onConfirmed={(confirmed) => change({ confirmed })}
      />

      <div className={styles['actions']}>
        <button type="submit" className="btn btn-primary" disabled={create.isPending} data-testid="series-create">
          {create.isPending ? t('common.loading') : t('series.form.create')}
        </button>
      </div>
    </form>
  );
}

class ProblemsError extends Error {}

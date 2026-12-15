import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { callCommand } from '../../api/client';
import { useCommandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { downloadBlob, useCopy } from '../../lib/hooks';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import { PageHeader } from '../../ui/PageHeader';
import { periodName, type PeriodRef } from './vatModel';
import { cancelledNumbers, hasErrors, kindName, localized, zmParams, type Statement, type StatementCorrection, type StatementProblem, type StatementRow } from './zmModel';
import vatStyles from './Vat.module.css';
import styles from './Zm.module.css';

function InvoiceLink({ id, number }: { id: string; number: string | null }) {
  const { t } = useI18n();
  return (
    <Link to="/invoices/$invoiceId" params={{ invoiceId: id }}>
      {number ?? t('zm.invoices.noNumber')}
    </Link>
  );
}

function CopyVatId({ vatId }: { vatId: string }) {
  const { t } = useI18n();
  const { copy, copied, failed } = useCopy();
  return (
    <span className={styles['uid']}>
      <span className="mono" data-testid="zm-vat-id">
        {vatId}
      </span>
      <button type="button" className="btn btn-sm" aria-label={t('zm.copyLabel', { vatId })} onClick={() => void copy(vatId)}>
        <Icon name={copied ? 'check' : 'copy'} size={16} />
        <span>{copied ? t('zm.copied') : t('zm.copy')}</span>
      </button>
      {failed && <small className="field-error">{t('zm.copyFailed')}</small>}
    </span>
  );
}

function Documents({ row, id, currency }: { row: StatementRow; id: string; currency: string }) {
  const { t, money, date } = useI18n();
  return (
    <tr id={id} className={styles['detail']} data-testid="zm-documents">
      <td colSpan={5}>
        <ul className={styles['documents']} aria-label={t('zm.invoices.caption', { vatId: row.vatId })}>
          {row.documents.map((document) => (
            <li key={document.documentId} data-counts={document.counts}>
              <span className={styles['docNumber']}>
                <InvoiceLink id={document.documentId} number={document.number} />
                {document.type === 'credit_note' && <span className="muted"> ({t('zm.invoices.creditNote')})</span>}
              </span>
              <span>
                <span className={styles['label']}>{t('zm.invoices.issued')}</span> {date(document.issueDate)}
              </span>
              <span>
                <span className={styles['label']}>{t('zm.invoices.supply')}</span> {date(document.supplyDate)}
              </span>
              <span className="num">
                <span className={styles['label']}>{t('zm.invoices.net')}</span> {money(document.net, currency)}
              </span>
              {document.cancelledBy !== null && (
                <span className={`muted ${styles['cancelled']}`}>{t('zm.invoices.cancelled', { number: document.cancelledBy.number ?? t('zm.invoices.noNumber'), date: date(document.cancelledBy.issueDate) })}</span>
              )}
            </li>
          ))}
          <li className={`muted ${styles['exact']}`}>{t('zm.invoices.exact', { amount: money(row.exactAmount, currency), whole: String(row.amount) })}</li>
        </ul>
      </td>
    </tr>
  );
}

function Row({ row, currency }: { row: StatementRow; currency: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [open, setOpen] = useState(false);
  const detail = useId();
  const shown = t('zm.invoices.show', { count: row.documents.filter((document) => document.counts).length });
  return (
    <>
      <tr data-testid="zm-row" data-vat-id={row.vatId}>
        <th scope="row">
          <CopyVatId vatId={row.vatId} />
        </th>
        <td data-label={t('zm.col.kind')}>{kindName(i18n, row.kind)}</td>
        <td className="num" data-label={t('zm.col.amount', { currency })}>
          <span className="mono" data-testid="zm-amount">
            {row.amount}
          </span>
        </td>
        <td data-label={t('zm.col.customer')}>{row.customerNames.join(', ')}</td>
        <td className={styles['toggleCell']}>
          <button type="button" className={styles['toggle']} aria-expanded={open} aria-controls={detail} aria-label={t('zm.invoices.showLabel', { label: shown, vatId: row.vatId, kind: kindName(i18n, row.kind) })} onClick={() => setOpen(!open)}>
            <span className={styles['chevron']} aria-hidden="true">
              ›
            </span>
            <span>{shown}</span>
          </button>
        </td>
      </tr>
      {open && <Documents row={row} id={detail} currency={currency} />}
    </>
  );
}

function RowsTable({ data }: { data: Statement }) {
  const { t } = useI18n();
  const { currency } = data;
  return (
    <div className="table-wrap">
      <table className={styles['rows']} data-testid="zm-rows">
        <caption className="visually-hidden">{t('zm.table.rows.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('zm.col.vatId')}</th>
            <th scope="col">{t('zm.col.kind')}</th>
            <th scope="col" className="num">
              {t('zm.col.amount', { currency })}
            </th>
            <th scope="col">{t('zm.col.customer')}</th>
            <th scope="col">{t('zm.col.invoices')}</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => (
            <Row key={`${row.vatId}-${row.kind}`} row={row} currency={currency} />
          ))}
        </tbody>
        <tfoot>
          <tr className={styles['total']} data-testid="zm-total">
            <th scope="row">{t('zm.total.label')}</th>
            <td>{t('zm.total.rows', { count: data.totals.rows })}</td>
            <td className="num">
              <span className="mono" data-testid="zm-total-amount">
                {data.totals.amount}
              </span>
            </td>
            <td />
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Problem({ problem, currency }: { problem: StatementProblem; currency: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const known = i18n.has(`zm.problem.${problem.code}`);
  const values = { number: problem.documentNumber ?? t('zm.problems.noNumber'), name: problem.customerName ?? '–', vatId: problem.vatId ?? '–', currency };
  return (
    <li className={styles['problem']} data-testid="zm-problem" data-code={problem.code} data-severity={problem.severity}>
      <span className={styles['severity']} data-severity={problem.severity}>
        <Icon name={problem.severity === 'error' ? 'error' : 'warning'} size={16} />
        {problem.severity === 'error' ? t('zm.problems.error') : t('zm.problems.warning')}
      </span>
      <div className="stack-sm">
        <p>{known ? t(`zm.problem.${problem.code}` as 'zm.problem.fallback', values) : t('zm.problem.fallback')}</p>
        <p className="muted">{known ? t(`zm.problem.${problem.code}.todo` as 'zm.problem.fallback.todo') : t('zm.problem.fallback.todo')}</p>
        {problem.documentId !== null && (
          <p>
            <Link to="/invoices/$invoiceId" params={{ invoiceId: problem.documentId }}>
              {t('zm.problems.openInvoice', { number: problem.documentNumber ?? t('zm.problems.noNumber') })}
            </Link>
          </p>
        )}
      </div>
    </li>
  );
}

function Correction({ correction, currency }: { correction: StatementCorrection; currency: string }) {
  const i18n = useI18n();
  const { t } = i18n;
  const ref: PeriodRef = { kind: correction.period.kind, year: correction.period.year, number: correction.period.number };
  const name = periodName(i18n, ref, correction.period.from);
  const whole = (amount: number): string => `${amount} ${currency}`;
  const numbers = cancelledNumbers(correction);
  return (
    <li className={styles['correction']} data-testid="zm-correction">
      <p>
        {t('zm.corrections.row', { period: name, vatId: correction.vatId, kind: kindName(i18n, correction.kind), previous: whole(correction.previousAmount), next: whole(correction.newAmount) })}
        {numbers !== '' && <> {t('zm.corrections.cancelled', { numbers })}</>}
      </p>
      <Link to="/vat/zm/$kind/$year/$number" params={zmParams(ref)}>
        {t('zm.corrections.open', { period: name })}
      </Link>
    </li>
  );
}

function CsvButton({ period, data }: { period: PeriodRef; data: Statement }) {
  const { t, locale } = useI18n();
  const reasonId = useId();
  const mutation = useMutation({
    mutationFn: () => callCommand('recapitulative_statement.export', { year: period.year, kind: period.kind, number: period.number, locale: locale === 'en' ? 'en' : 'de' }),
    onSuccess: (file) => {
      const bytes = Uint8Array.from(atob(file.contentBase64), (char) => char.charCodeAt(0));
      downloadBlob(file.fileName, new Blob([bytes], { type: file.mimeType }));
    },
  });
  const blocked = hasErrors(data.problems);
  const empty = data.rows.length === 0;
  const reason = blocked ? t('zm.csv.blocked') : empty ? t('zm.csv.empty') : t('zm.csv.note');
  return (
    <div className="stack-sm" data-testid="zm-csv-block">
      <div className="cluster">
        <button type="button" className="btn" disabled={blocked || empty || mutation.isPending} aria-describedby={reasonId} aria-label={t('zm.csv.label')} onClick={() => mutation.mutate()} data-testid="zm-csv">
          {t('zm.csv')}
        </button>
        <span id={reasonId} className="muted">
          {reason}
        </span>
      </div>
      {mutation.isError && <ErrorNotice error={mutation.error} />}
    </div>
  );
}

function Notes({ data }: { data: Statement }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const portal = localized(data.portal, locale);
  return (
    <div className="stack-sm">
      {data.notes.map((note) => {
        const key = `zm.note.${note.code}`;
        const known = i18n.has(key);
        const kind = note.code === 'changed_after_period_end' || note.code === 'corrections_needed' ? 'warn' : 'info';
        return (
          <Alert key={note.code} kind={kind} live={false}>
            <span data-testid={`zm-note-${note.code}`}>{known ? t(key as 'zm.note.fallback', { portal, count: note.documentIds.length }) : t('zm.note.fallback')}</span>
          </Alert>
        );
      })}
    </div>
  );
}

/** One period of the recapitulative statement: the list to type from, what must be cleared up first, and the earlier statements it changes. */
export function ZmPeriod({ period }: { period: PeriodRef }) {
  const i18n = useI18n();
  const { t, date, locale } = i18n;
  const statement = useCommandQuery('recapitulative_statement.get', { year: period.year, kind: period.kind, number: period.number }, { staleTime: 0 });
  const data = statement.data;
  const name = periodName(i18n, period, data?.period.from ?? `${period.year}-${String(period.kind === 'month' ? period.number : (period.number - 1) * 3 + 1).padStart(2, '0')}-01`);
  return (
    <>
      <div className={vatStyles['crumb']}>
        <Link to="/vat/zm" search={{ year: period.year }}>
          ‹ {t('zm.back.list')}
        </Link>
      </div>
      <PageHeader
        title={t('zm.period.title', { period: name })}
        {...(data !== undefined && { titleSuffix: localized(data.formName, locale), lead: `${localized(data.formName, locale)} · ${t('zm.period.dates', { from: date(data.period.from), to: date(data.period.to) })} · ${t('zm.period.due', { date: date(data.dueDate) })} · ${t('zm.period.portal', { portal: localized(data.portal, locale) })}` })}
      />
      {statement.isError && <ErrorNotice error={statement.error} />}
      {statement.isPending && (
        <p role="status" className="muted">
          {t('zm.loading')}
        </p>
      )}
      {data !== undefined && (
        <div className="stack-lg" data-testid="zm-period-page">
          <Notes data={data} />
          <section className="stack-sm" aria-labelledby="zm-method">
            <h2 id="zm-method" className="h3">
              {t('zm.method.title')}
            </h2>
            <ul className={styles['method']}>
              <li>{t('zm.method.typing')}</li>
              <li>{t('zm.method.when')}</li>
              <li>{t('zm.method.cents')}</li>
              <li>{t('zm.method.unreviewed')}</li>
            </ul>
          </section>
          {data.problems.length > 0 && (
            <section className="stack-sm" aria-labelledby="zm-problems" data-testid="zm-problems">
              <h2 id="zm-problems" className="h3">
                {t('zm.problems.title')}
              </h2>
              <p className="muted">{t('zm.problems.lead')}</p>
              <ul className={styles['problems']}>
                {data.problems.map((problem, index) => (
                  <Problem key={`${problem.code}-${problem.documentId ?? problem.vatId ?? index}-${index}`} problem={problem} currency={data.currency} />
                ))}
              </ul>
            </section>
          )}
          {data.rows.length === 0 ? (
            <section className="stack-sm" aria-labelledby="zm-empty" data-testid="zm-empty">
              <h2 id="zm-empty" className="h3">
                {t('zm.empty')}
              </h2>
              <p>{t('zm.empty.lead')}</p>
            </section>
          ) : (
            <RowsTable data={data} />
          )}
          {data.corrections.length > 0 && (
            <section className="stack-sm" aria-labelledby="zm-corrections" data-testid="zm-corrections">
              <h2 id="zm-corrections" className="h3">
                {t('zm.corrections.title')}
              </h2>
              <p>{t('zm.corrections.lead')}</p>
              <ul className={styles['corrections']} aria-label={t('zm.corrections.table')}>
                {data.corrections.map((correction) => (
                  <Correction key={`${correction.period.year}-${correction.period.number}-${correction.vatId}-${correction.kind}`} correction={correction} currency={data.currency} />
                ))}
              </ul>
            </section>
          )}
          <CsvButton period={period} data={data} />
          {data.sources.length > 0 && (
            <section className="stack-sm" aria-labelledby="zm-sources">
              <h2 id="zm-sources" className="h3">
                {t('zm.sources.title')}
              </h2>
              <ul className={styles['sources']}>
                {data.sources.map((source) => (
                  <li key={source.citation}>
                    {/^https?:\/\//u.test(source.url) ? (
                      <a href={source.url} target="_blank" rel="noreferrer noopener">
                        {source.citation}
                      </a>
                    ) : (
                      source.citation
                    )}{' '}
                    ({source.reviewedByTaxAdvisor ? t('zm.sources.reviewed', { date: date(source.checkedOn) }) : t('zm.sources.checked', { date: date(source.checkedOn) })})
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </>
  );
}

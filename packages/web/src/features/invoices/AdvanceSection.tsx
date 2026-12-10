import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { Link } from '@tanstack/react-router';
import { commandQuery } from '../../api/hooks';
import { useI18n, type Translator } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import type { AdvanceCandidate, AdvancePlan } from './model';
import styles from './Invoices.module.css';

const PLAN_PROBLEM_CODES = ['deduction_rate_not_in_lines', 'deduction_exceeds_lines', 'advance_has_draft_payment', 'final_needs_advance_invoice'];

/** The plain-words sentence for a problem of the deduction plan (by its code, with the advance invoice and rate it names); the server's own (English) message follows as detail. An unknown code shows the English text. */
export function planProblemText(problem: AdvancePlan['problems'][number], i18n: Pick<Translator, 't' | 'percentBp'>): { text: string; detail: string | undefined } {
  if (!PLAN_PROBLEM_CODES.includes(problem.code)) return { text: problem.message, detail: undefined };
  const values = { number: problem.params.advanceNumber ?? '–', rate: problem.params.rateBp === undefined ? '–' : i18n.percentBp(problem.params.rateBp) };
  return { text: i18n.t(`invoice.final.problem.${problem.code}` as 'invoice.final.problem.other', values), detail: problem.message };
}

/**
 * The deductions an issue would freeze, and what is still due, exactly as the server reports them (`advancePlan`): the amounts are
 * read, never added up here. Used in the editor (below the choice) and by the issue dialog.
 */
export function DeductionBlock({ plan, grossTotal, currency, stale, selectedCount }: { plan: AdvancePlan | null | undefined; grossTotal: number; currency: string; stale: boolean; selectedCount: number }) {
  const i18n = useI18n();
  const { t, money, percentBp } = i18n;
  const titleId = useId();
  const numberOf = (id: string): string => plan?.advances.find((advance) => advance.id === id)?.number ?? '–';
  return (
    <section className="stack-sm" aria-labelledby={titleId} data-testid="deduction-plan">
      <h3 id={titleId} className="h3">
        {t('invoice.final.deduct.title')}
      </h3>
      <p className="hint">{t('invoice.final.deduct.lead')}</p>
      {selectedCount === 0 && <p className="muted">{t('invoice.final.deduct.pickOne')}</p>}
      {selectedCount > 0 && (stale || plan == null) && (
        <p className="muted" role="status" data-testid="deduction-pending">
          {t('invoice.final.deduct.pending')}
        </p>
      )}
      {selectedCount > 0 && !stale && plan != null && (
        <dl className={`${styles['totals']} ${styles['deductRows']}`}>
          <div>
            <dt>{t('invoice.final.deduct.total')}</dt>
            <dd className="num">{money(grossTotal, currency)}</dd>
          </div>
          {plan.deductions.map((row) => (
            <div key={`${row.advanceInvoiceId}-${row.rateBp}`} data-testid="deduction-row">
              <dt>{t('invoice.final.deduct.row', { number: numberOf(row.advanceInvoiceId), rate: percentBp(row.rateBp) })}</dt>
              <dd>{t('invoice.final.deduct.rowValue', { net: money(row.net, currency), tax: money(row.tax, currency) })}</dd>
            </div>
          ))}
          <div>
            <dt>{t('invoice.final.deduct.deducted')}</dt>
            <dd className="num" data-testid="deducted-amount">
              {money(plan.deductedAmount, currency)}
            </dd>
          </div>
          <div className={styles['grand']}>
            <dt>{t('invoice.final.deduct.due')}</dt>
            <dd className="num" data-testid="amount-due">
              {money(plan.amountDue, currency)}
            </dd>
          </div>
        </dl>
      )}
      {selectedCount > 0 && !stale && plan != null && plan.amountDue === 0 && plan.problems.length === 0 && <p>{t('invoice.final.deduct.covered')}</p>}
      {!stale && plan != null && plan.problems.length > 0 && selectedCount > 0 && (
        <Alert kind="warn" live={false} title={t('invoice.final.problems.title')}>
          <ul className="stack-sm" data-testid="plan-problems">
            {plan.problems.map((problem, index) => {
              const { text, detail } = planProblemText(problem, i18n);
              return (
                <li key={`${problem.code}-${index}`}>
                  <span>{text}</span>
                  {detail !== undefined && <span className="muted"> {t('invoice.final.problem.server', { message: detail })}</span>}
                </li>
              );
            })}
          </ul>
        </Alert>
      )}
    </section>
  );
}

/**
 * The advance invoices of the customer that this final invoice can settle (`invoice.advance_candidates`): number, date, amount, what was
 * received so far, and a plain hint where nothing was received or a payment is still a draft entry. Below it, the deductions.
 */
export function AdvanceSection({
  finalId,
  contactId,
  selected,
  onChange,
  plan,
  planStale,
  grossTotal,
  currency,
  disabled,
}: {
  finalId: string;
  contactId: string;
  selected: readonly string[];
  onChange: (ids: string[]) => void;
  plan: AdvancePlan | null | undefined;
  planStale: boolean;
  grossTotal: number;
  currency: string;
  disabled: boolean;
}) {
  const { t, money, date } = useI18n();
  const candidates = useQuery({ ...commandQuery('invoice.advance_candidates', { contactId, finalId, for: 'final' }, 0), enabled: contactId !== '' });
  const list: readonly AdvanceCandidate[] = candidates.data?.candidates ?? [];
  const missing = candidates.data === undefined ? [] : selected.filter((id) => !list.some((candidate) => candidate.id === id));
  const toggle = (id: string, on: boolean): void => onChange(on ? [...selected.filter((other) => other !== id), id] : selected.filter((other) => other !== id));
  return (
    <section id="invoice-advance" tabIndex={-1} className="stack" aria-labelledby="invoice-advance-title" data-testid="advance-section">
      <div className="stack-sm">
        <h2 id="invoice-advance-title" className="h3">
          {t('invoice.final.title')}
        </h2>
        <p className="hint">{t('invoice.final.lead')}</p>
      </div>
      {contactId === '' ? (
        <p className="muted">{t('invoice.final.noContact')}</p>
      ) : candidates.isError ? (
        <ErrorNotice error={candidates.error} />
      ) : candidates.data === undefined ? (
        <p role="status" className="muted">
          {t('invoice.final.loading')}
        </p>
      ) : list.length === 0 && missing.length === 0 ? (
        <p className="muted" data-testid="advance-none">
          {t('invoice.final.none')}
        </p>
      ) : (
        <ul className={styles['advanceList']} data-testid="advance-candidates">
          {list.map((candidate) => {
            const label = candidate.number ?? candidate.id;
            const inputId = `advance-${candidate.id}`;
            const infoId = `${inputId}-info`;
            const none = candidate.receivedGross === 0 && !candidate.hasDraftPayment;
            return (
              <li key={candidate.id} className={styles['advanceItem']} data-advance-id={candidate.id}>
                <input id={inputId} type="checkbox" checked={selected.includes(candidate.id)} disabled={disabled} aria-describedby={infoId} onChange={(event) => toggle(candidate.id, event.target.checked)} />
                <div className="stack-sm">
                  <div className="cluster">
                    <label htmlFor={inputId}>
                      <strong>{t('invoice.final.itemTitle', { number: label, date: date(candidate.issueDate) })}</strong>
                      <span className="visually-hidden"> – {t('invoice.final.choose', { number: label })}</span>
                    </label>
                    <Link to="/invoices/$invoiceId" params={{ invoiceId: candidate.id }} className="btn btn-sm btn-quiet" aria-label={t('invoice.final.open', { number: label })}>
                      {t('invoice.final.openShort')}
                    </Link>
                  </div>
                  <div id={infoId} className="stack-sm">
                    <span>{t('invoice.final.amounts', { total: money(candidate.grossTotal, candidate.currency), received: money(candidate.receivedGross, candidate.currency) })}</span>
                    {candidate.origin === 'import' && <span className="muted">{t('invoices.imported.short')}</span>}
                    {none && (
                      <span className="muted" data-testid="advance-hint-none">
                        {t('invoice.final.hint.noneReceived')}
                      </span>
                    )}
                    {candidate.hasDraftPayment && (
                      <span className={styles['advanceWarn']} data-testid="advance-hint-draft">
                        {t('invoice.final.hint.draftPayment')}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
          {missing.map((id) => (
            <li key={id} className={styles['advanceItem']} data-testid="advance-missing">
              <span aria-hidden="true" />
              <div className="stack-sm">
                <span>{t('invoice.final.missing')}</span>
                {!disabled && (
                  <button type="button" className="btn btn-sm" onClick={() => toggle(id, false)}>
                    {t('invoice.final.missing.remove')}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <DeductionBlock plan={plan} grossTotal={grossTotal} currency={currency} stale={planStale} selectedCount={selected.length} />
    </section>
  );
}

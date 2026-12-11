import { useMutation, useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { LAYOUT_OVERFLOW_WARNING, LayoutOverflowNotice, needsLayoutOverflowAck } from '../invoices/LayoutOverflowAck';
import { addressLines } from '../contacts/model';
import { issueText, type Doc, type Issue } from '../invoices/model';

/**
 * The last look before an estimate is finalized: the number it will get, the recipient, the validity, the total, the warnings
 * that were acknowledged, and in plain words what can no longer be changed.
 */
export function EstimateIssueDialog({
  doc,
  numberToBe,
  issues,
  acknowledged,
  onClose,
  onIssued,
}: {
  doc: Doc;
  numberToBe: string;
  issues: readonly Issue[];
  acknowledged: readonly string[];
  onClose: () => void;
  onIssued: () => Promise<void>;
}) {
  const { t, money, date, locale, percentBp } = useI18n();
  const titleId = useId();
  const contact = useQuery(commandQuery('contact.get', { id: doc.contactId ?? '' }, 30_000));
  const issue = useMutation({
    mutationFn: (extra: readonly string[]) => callCommand('estimate.issue', { id: doc.id, acknowledgedWarnings: [...acknowledged, ...extra] }),
    onSuccess: onIssued,
  });
  const needsLayoutAck = needsLayoutOverflowAck(issue.error);
  const acknowledgedIssues = issues.filter((entry) => acknowledged.includes(entry.id));
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={issue.isPending} onClick={() => issue.mutate(needsLayoutAck ? [LAYOUT_OVERFLOW_WARNING] : [])} data-testid="confirm-issue">
            {issue.isPending ? t('estimate.issue.working') : needsLayoutAck ? t('invoice.issue.layoutOverflow.confirm') : t('estimate.issue.confirm', { number: numberToBe })}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={issue.isPending}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('estimate.issue.title')}</h2>
        <Alert kind="warn" live={false} title={t('estimate.issue.frozen.title')}>
          <span>{t('estimate.issue.frozen.body')}</span>
        </Alert>
        <dl className="stack-sm" data-testid="issue-summary">
          <div>
            <dt className="muted">{t('estimate.issue.number')}</dt>
            <dd>
              <strong className="mono" data-testid="issue-number">
                {numberToBe}
              </strong>
            </dd>
          </div>
          <div>
            <dt className="muted">{t('estimate.issue.recipient')}</dt>
            <dd>
              <strong>{doc.contactName}</strong>
              {contact.data !== undefined && addressLines(contact.data.contact).map((line) => <div key={line}>{line}</div>)}
              {contact.data?.contact.vatId != null && <div className="mono">{contact.data.contact.vatId}</div>}
            </dd>
          </div>
          <div>
            <dt className="muted">{t('estimate.issue.dates')}</dt>
            <dd>{t('estimate.issue.datesValue', { issue: date(doc.issueDate), until: doc.validUntil === null ? t('estimate.issue.unlimited') : date(doc.validUntil) })}</dd>
          </div>
          <div>
            <dt className="muted">{t('invoice.totals')}</dt>
            <dd>
              {doc.totals.discountNet !== 0 && <div data-testid="issue-discount">{t('invoice.docDiscount.issue', { amount: money(doc.totals.discountNet, doc.currency) })}</div>}
              {doc.totals.byRate.map((rate) => (
                <div key={rate.taxCodeKey}>{t('invoice.issue.rateLine', { rate: percentBp(rate.rateBp), net: money(rate.net, doc.currency), tax: money(rate.tax, doc.currency) })}</div>
              ))}
              <div>
                <strong>
                  {t('invoice.totals.gross')}: {money(doc.totals.gross, doc.currency)}
                </strong>
              </div>
            </dd>
          </div>
        </dl>
        {acknowledgedIssues.length > 0 && (
          <section className="stack-sm" aria-labelledby="ack-title">
            <h3 id="ack-title" className="h3">
              {t('invoice.issue.acknowledged')}
            </h3>
            <ul className="stack-sm" data-testid="issue-acknowledged">
              {acknowledgedIssues.map((entry) => (
                <li key={entry.id}>{issueText(entry, locale)}</li>
              ))}
            </ul>
          </section>
        )}
        {needsLayoutAck && <LayoutOverflowNotice />}
        {issue.error !== null && !needsLayoutAck && <ErrorNotice error={issue.error} />}
      </div>
    </Dialog>
  );
}

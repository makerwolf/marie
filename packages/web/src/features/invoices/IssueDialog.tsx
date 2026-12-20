import { useMutation, useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery } from '../../api/hooks';
import { useRememberAutoBooked } from '../bank/AutoBookedNotice';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { LAYOUT_OVERFLOW_WARNING, LayoutOverflowNotice, needsLayoutOverflowAck } from './LayoutOverflowAck';
import { addressLines } from '../contacts/model';
import { DeductionBlock } from './AdvanceSection';
import { issueText, type AdvancePlan, type Doc, type Validation } from './model';
import { NotesPreview } from './ValidationPanel';

/**
 * The last look before an invoice is issued: the number it will get (the server's preview of the next number), the recipient,
 * the totals, the notes that will be printed, the warnings that were acknowledged, and in plain words what can no longer be
 * changed. Issuing is irreversible; this dialog is the only way to it, and it shows what the server will freeze.
 */
export function IssueDialog({
  doc,
  plan,
  validation,
  acknowledged,
  onClose,
  onIssued,
}: {
  doc: Doc;
  /** A final invoice: the deductions the issue freezes (the server's plan of the last save). */
  plan?: AdvancePlan | null | undefined;
  validation: Validation;
  acknowledged: readonly string[];
  onClose: () => void;
  onIssued: () => Promise<void>;
}) {
  const { t, money, date, locale, percentBp } = useI18n();
  const titleId = useId();
  const contact = useQuery(commandQuery('contact.get', { id: doc.contactId ?? '' }, 30_000));
  const remember = useRememberAutoBooked();
  const issue = useMutation({
    mutationFn: (extra: readonly string[]) => callCommand('invoice.issue', { id: doc.id, acknowledgedWarnings: [...acknowledged, ...extra] }),
    onSuccess: async (issued) => {
      remember('invoice', doc.id, issued.autoBooked);
      await onIssued();
    },
  });
  const needsLayoutAck = needsLayoutOverflowAck(issue.error);
  const acknowledgedIssues = validation.issues.filter((entry) => acknowledged.includes(entry.id));
  return (
    <Dialog
      open
      onClose={onClose}
      labelledBy={titleId}
      wide
      footer={
        <div className="cluster">
          <button type="button" className="btn btn-primary" disabled={issue.isPending} onClick={() => issue.mutate(needsLayoutAck ? [LAYOUT_OVERFLOW_WARNING] : [])} data-testid="confirm-issue">
            {issue.isPending ? t('invoice.issue.working') : needsLayoutAck ? t('invoice.issue.layoutOverflow.confirm') : t('invoice.issue.confirm', { number: validation.numberToBe ?? '' })}
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={issue.isPending}>
            {t('common.cancel')}
          </button>
        </div>
      }
    >
      <div className="stack">
        <h2 id={titleId}>{t('invoice.issue.title')}</h2>
        {doc.reopened && <p data-testid="reissue-note">{t('reopen.issue.note', { next: doc.revision + 1, number: doc.number ?? '' })}</p>}
        <Alert kind="warn" live={false} title={t('invoice.issue.frozen.title')}>
          <span>{t('invoice.issue.frozen.body')}</span>
        </Alert>
        <dl className="stack-sm" data-testid="issue-summary">
          <div>
            <dt className="muted">{t('invoice.issue.number')}</dt>
            <dd>
              <strong className="mono" data-testid="issue-number">
                {validation.numberToBe ?? '–'}
              </strong>
            </dd>
          </div>
          <div>
            <dt className="muted">{t('invoice.issue.recipient')}</dt>
            <dd>
              <strong>{doc.contactName}</strong>
              {contact.data !== undefined && addressLines(contact.data.contact).map((line) => <div key={line}>{line}</div>)}
              {contact.data?.contact.vatId != null && <div className="mono">{contact.data.contact.vatId}</div>}
            </dd>
          </div>
          {doc.kind !== 'regular' && (
            <div>
              <dt className="muted">{t('invoice.issue.kind')}</dt>
              <dd data-testid="issue-kind">
                <strong>{t(`invoice.kind.${doc.kind}`)}</strong>
              </dd>
            </div>
          )}
          <div>
            <dt className="muted">{t('invoice.issue.dates')}</dt>
            <dd>
              {doc.kind === 'advance' && doc.expectedSupply === 'none_agreed'
                ? t('invoice.issue.datesAdvanceNone', { issue: date(doc.issueDate), due: doc.dueDate === null ? '–' : date(doc.dueDate) })
                : t(doc.kind === 'advance' ? 'invoice.issue.datesAdvance' : 'invoice.issue.datesValue', { issue: date(doc.issueDate), service: doc.serviceFrom === doc.serviceTo ? date(doc.serviceFrom) : `${date(doc.serviceFrom)} – ${date(doc.serviceTo)}`, due: doc.dueDate === null ? '–' : date(doc.dueDate) })}
            </dd>
          </div>
          <div>
            <dt className="muted">{t('invoice.totals')}</dt>
            <dd>
              {doc.totals.discountNet !== 0 && <div data-testid="issue-discount">{t('invoice.docDiscount.issue', { amount: money(doc.totals.discountNet, doc.currency) })}</div>}
              {doc.totals.byRate.map((rate) => (
                <div key={rate.taxCodeKey}>{t('invoice.issue.rateLine', { rate: percentBp(rate.rateBp), net: money(rate.net, doc.currency), tax: money(rate.tax, doc.currency) })}</div>
              ))}
              <div>
                <strong>{t('invoice.totals.gross')}: {money(doc.totals.gross, doc.currency)}</strong>
              </div>
            </dd>
          </div>
        </dl>
        {(doc.kind === 'final' || doc.advanceDeductions.length > 0) && (
          <div data-testid="issue-deductions">
            <DeductionBlock plan={plan} grossTotal={doc.totals.gross} currency={doc.currency} stale={plan == null} selectedCount={doc.kind === 'final' ? doc.advanceInvoiceIds.length : doc.advanceDeductions.length} regular={doc.kind !== 'final'} />
          </div>
        )}
        <NotesPreview notes={validation.requiredNotes} language={doc.language} />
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
        {!validation.embeddedXml && <p className="muted">{t('invoice.validation.noXml')}</p>}
        {needsLayoutAck && <LayoutOverflowNotice />}
        {issue.error !== null && !needsLayoutAck && <ErrorNotice error={issue.error} />}
      </div>
    </Dialog>
  );
}

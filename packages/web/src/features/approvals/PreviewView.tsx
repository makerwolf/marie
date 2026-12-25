import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { EntryLines } from '../journal/EntryLines';
import { EntryBasis } from './EntryBasis';
import type { Entry } from '../journal/shared';
import styles from './Approvals.module.css';
import { AssumedFormNotice } from '../vat/AssumedFormNotice';
import { asChartPreview, asEntry, asFilingPreview, isRecord, type Json } from './model';

const CHART_LIST_LIMIT = 8;

function Facts({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className={styles['facts']}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A value of an unknown command, readable: scalars as text, lists as a count, objects as a nested list (two levels deep, then a count). */
function Value({ value, depth }: { value: unknown; depth: number }) {
  const { t } = useI18n();
  if (value === null || value === undefined) return <span className="muted">–</span>;
  if (typeof value === 'boolean') return <>{value ? t('approvals.generic.yes') : t('approvals.generic.no')}</>;
  if (typeof value === 'string' || typeof value === 'number') return <span className={typeof value === 'number' ? 'num' : undefined}>{String(value)}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="muted">{t('approvals.generic.empty')}</span>;
    if (depth >= 2 || value.some((item) => typeof item === 'object' && item !== null)) return <>{t('approvals.generic.items', { count: value.length })}</>;
    return <>{value.map(String).join(', ')}</>;
  }
  if (isRecord(value)) {
    if (depth >= 2) return <>{t('approvals.generic.items', { count: Object.keys(value).length })}</>;
    return <KeyValues data={value} depth={depth + 1} />;
  }
  return <>{String(value)}</>;
}

function KeyValues({ data, depth = 0 }: { data: Json; depth?: number }) {
  const entries = Object.entries(data);
  const { t } = useI18n();
  if (entries.length === 0) return <span className="muted">{t('approvals.generic.empty')}</span>;
  return (
    <dl className={styles['facts']}>
      {entries.map(([key, value]) => (
        <div key={key}>
          <dt className="mono">{key}</dt>
          <dd>
            <Value value={value} depth={depth} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PostPreview({ entry, open }: { entry: Entry; open: boolean }) {
  const { t, date } = useI18n();
  return (
    <div className="stack-sm">
      <p>{t('approvals.post.lead')}</p>
      <Facts rows={[[t('approvals.post.date'), date(entry.entryDate, 'long')], [t('approvals.post.description'), entry.description === '' ? t('journal.noDescription') : entry.description]]} />
      <EntryBasis entry={entry} notices={open} />
      <EntryLines entry={entry} />
    </div>
  );
}

function ReversePreview({ entry, preview }: { entry: Entry; preview: Json }) {
  const { t, date } = useI18n();
  const mirrored = Array.isArray(preview['mirroredLines']) ? asEntry({ ...entry, lines: preview['mirroredLines'] }) : undefined;
  return (
    <div className="stack-sm">
      <p>{t('approvals.reverse.lead')}</p>
      <Facts
        rows={[
          [t('approvals.reverse.original'), `${entry.sequenceNo === null ? '' : `${t('journal.detail.numbered', { number: entry.sequenceNo })} · `}${date(entry.entryDate)} · ${entry.description === '' ? t('journal.noDescription') : entry.description}`],
        ]}
      />
      <p>
        <Link to="/journal/$entryId" params={{ entryId: entry.id }}>
          {t('approvals.reverse.openOriginal')}
        </Link>
      </p>
      <EntryBasis entry={entry} notices={false} />
      {mirrored !== undefined && (
        <>
          <h4 className={styles['subhead']}>{t('approvals.reverse.mirror')}</h4>
          <EntryLines entry={mirrored} />
        </>
      )}
    </div>
  );
}

function ChartPreview({ preview }: { preview: NonNullable<ReturnType<typeof asChartPreview>> }) {
  const { t } = useI18n();
  const shown = preview.wouldCreate.slice(0, CHART_LIST_LIMIT);
  return (
    <div className="stack-sm">
      <p>{t('approvals.chart.lead', { count: preview.wouldCreate.length, existing: preview.existing })}</p>
      {shown.length > 0 && (
        <ul className={styles['plain']}>
          {shown.map((account) => (
            <li key={account.key}>{account.name}</li>
          ))}
          {preview.wouldCreate.length > shown.length && <li className="muted">{t('approvals.chart.more', { count: preview.wouldCreate.length - shown.length })}</li>}
        </ul>
      )}
    </div>
  );
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

function InvoiceIssuePreview({ preview, acknowledged }: { preview: Json; acknowledged: unknown }) {
  const { t, date, money, locale } = useI18n();
  const recipient = isRecord(preview['recipient']) ? preview['recipient'] : {};
  const totals = isRecord(preview['totals']) ? preview['totals'] : {};
  const lines = Array.isArray(recipient['addressLines']) ? recipient['addressLines'].filter((line): line is string => typeof line === 'string') : [];
  const notes = Array.isArray(preview['requiredNotes']) ? preview['requiredNotes'].filter(isRecord) : [];
  const issues = Array.isArray(preview['issues']) ? preview['issues'].filter(isRecord) : [];
  const issue = str(preview['issueDate']);
  const from = str(preview['serviceFrom']);
  const to = str(preview['serviceTo']);
  const due = str(preview['dueDate']);
  const language = str(preview['language']) === 'en' ? 'en' : 'de-AT';
  const gross = num(totals['gross']);
  // A preview stored before the currency was added carries none: the base currency of today.
  const currency = str(preview['currency']) ?? 'EUR';
  const rows: [string, string][] = [
    [t('approvals.invoice.number'), str(preview['numberToBe']) ?? '–'],
    [t('approvals.invoice.recipient'), [str(recipient['name']), ...lines, str(recipient['vatId'])].filter(Boolean).join(', ')],
  ];
  if (issue !== undefined && from !== undefined && to !== undefined) rows.push([t('approvals.invoice.dates'), t('invoice.issue.datesValue', { issue: date(issue), service: from === to ? date(from) : `${date(from)} – ${date(to)}`, due: due === undefined ? '–' : date(due) })]);
  if (gross !== undefined) rows.push([t('approvals.invoice.total'), money(gross, currency)]);
  const kind = str(preview['kind']);
  if (kind === 'advance' || kind === 'final' || kind === 'regular') rows.splice(1, 0, [t('approvals.invoice.kind'), t(`invoice.kind.${kind}`)]);
  // A final invoice, or an ordinary one that deducts in parts (ADR-0047): the advance invoices it deducts and what is still due, as the server's own plan reports them.
  const plan = isRecord(preview['advancePlan']) ? preview['advancePlan'] : undefined;
  const planAdvances = Array.isArray(plan?.['advances']) ? plan['advances'].filter(isRecord) : [];
  const planDeductions = Array.isArray(plan?.['deductions']) ? plan['deductions'].filter(isRecord) : [];
  const deductsAdvances = plan !== undefined && (kind === 'final' || planAdvances.length > 0);
  const deducted = deductsAdvances && plan !== undefined ? num(plan['deductedAmount']) : undefined;
  const amountDue = deductsAdvances && plan !== undefined ? num(plan['amountDue']) : undefined;
  const documentId = str(preview['documentId']);
  // The warnings the agent listed in `acknowledgedWarnings`, in the words the check gave them (by id), else the code itself.
  const acknowledgedIds = Array.isArray(acknowledged) ? acknowledged.filter((value): value is string => typeof value === 'string') : [];
  const acknowledgedText = (code: string): string => {
    const found = issues.find((entry) => entry['id'] === code);
    const message = found !== undefined && isRecord(found['message']) ? found['message'] : {};
    return str(message[locale]) ?? str(message['en']) ?? code;
  };
  return (
    <div className="stack-sm" data-testid="invoice-issue-preview">
      <p>{t('approvals.invoice.issue.lead')}</p>
      <Facts rows={rows} />
      {deductsAdvances && (
        <div className="stack-sm" data-testid="invoice-issue-deductions">
          <h4 className={styles['subhead']}>{t('approvals.invoice.deductions')}</h4>
          {planAdvances.length === 0 ? (
            <p className="muted">{t('approvals.invoice.deductions.none')}</p>
          ) : (
            <ul className={styles['plain']}>
              {planAdvances.map((advance, index) => {
                const advanceId = str(advance['id']);
                const taken = planDeductions.filter((row) => row['advanceInvoiceId'] === advanceId).reduce((sum, row) => sum + (num(row['gross']) ?? 0), 0);
                return (
                  <li key={advanceId ?? index}>
                    {t('approvals.invoice.deductions.row', { number: str(advance['number']) ?? '–', amount: money(taken, currency) })}
                  </li>
                );
              })}
            </ul>
          )}
          <Facts
            rows={[
              ...(deducted === undefined ? [] : [[t('invoice.final.deduct.deducted'), money(deducted, currency)] as const]),
              ...(amountDue === undefined ? [] : [[t('invoice.final.deduct.due'), money(amountDue, currency)] as const]),
            ]}
          />
        </div>
      )}
      {notes.length > 0 && (
        <div className="stack-sm">
          <h4 className={styles['subhead']}>{t('approvals.invoice.notes')}</h4>
          {notes.map((note, index) => {
            const texts = isRecord(note['texts']) ? note['texts'] : {};
            return (
              <p key={index} lang={language}>
                {str(texts[language]) ?? str(texts['en'])}
                {note['wordingNeedsReview'] === true && <span className="muted"> ({t('invoice.notes.review')})</span>}
              </p>
            );
          })}
        </div>
      )}
      <div className="stack-sm">
        <h4 className={styles['subhead']}>{t('approvals.invoice.issues')}</h4>
        <p>{preview['canIssue'] === true ? t('approvals.invoice.canIssue') : t('approvals.invoice.cannotIssue')}</p>
        {issues.length > 0 && (
          <ul className={styles['plain']}>
            {issues.map((entry, index) => {
              const message = isRecord(entry['message']) ? entry['message'] : {};
              return (
                <li key={index}>
                  {entry['severity'] === 'error' ? t('invoice.issue.error') : t('invoice.issue.warning')}: {str(message[locale]) ?? str(message['en'])}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="stack-sm" data-testid="acknowledged-warnings">
        <h4 className={styles['subhead']}>{t('approvals.invoice.acknowledged')}</h4>
        {acknowledgedIds.length === 0 ? (
          <p className="muted">{t('approvals.invoice.acknowledged.none')}</p>
        ) : (
          <ul className={styles['plain']}>
            {acknowledgedIds.map((code) => (
              <li key={code}>
                {acknowledgedText(code)} <span className="muted mono">({code})</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {documentId !== undefined && (
        <p>
          <Link to="/invoices/$invoiceId" params={{ invoiceId: documentId }}>
            {t('approvals.invoice.open')}
          </Link>
        </p>
      )}
    </div>
  );
}

function InvoiceCancelPreview({ preview, invoiceId }: { preview: Json; invoiceId: string | undefined }) {
  const { t, date, money } = useI18n();
  const would = isRecord(preview['wouldCancel']) ? preview['wouldCancel'] : {};
  const totals = isRecord(would['totals']) ? would['totals'] : {};
  const gross = num(totals['gross']);
  const original = str(would['originalIssueDate']);
  return (
    <div className="stack-sm" data-testid="invoice-cancel-preview">
      <p>{t('approvals.invoice.cancel.lead')}</p>
      <Facts
        rows={[
          [t('approvals.invoice.cancel.original'), `${str(would['originalNumber']) ?? '–'}${original === undefined ? '' : ` · ${date(original)}`}`],
          [t('approvals.invoice.cancel.number'), str(would['numberToBe']) ?? '–'],
          ...(gross === undefined ? [] : [[t('approvals.invoice.total'), money(gross, 'EUR')] as [string, string]]),
        ]}
      />
      {invoiceId !== undefined && (
        <p>
          <Link to="/invoices/$invoiceId" params={{ invoiceId }}>
            {t('approvals.invoice.open')}
          </Link>
        </p>
      )}
    </div>
  );
}

function InvoiceReopenPreview({ would, invoiceId }: { would: Json; invoiceId: string | undefined }) {
  const { t, date, dateTime, money } = useI18n();
  const totals = isRecord(would['totals']) ? would['totals'] : {};
  const recipient = isRecord(would['recipient']) ? would['recipient'] : {};
  const left = isRecord(would['leftMarie']) ? would['leftMarie'] : {};
  const policy = str(would['policy']);
  const gross = num(totals['gross']);
  const issued = str(would['issueDate']);
  const leftAt = str(left['at']);
  const rows: [string, string][] = [
    [t('approvals.reopen.invoice'), `${str(would['number']) ?? '–'}${issued === undefined ? '' : ` · ${date(issued)}`}`],
    [t('approvals.reopen.recipient'), [str(recipient['name']), str(recipient['vatId'])].filter(Boolean).join(', ') || '–'],
    ...(gross === undefined ? [] : [[t('approvals.reopen.total'), money(gross, 'EUR')] as [string, string]]),
    [t('approvals.reopen.revision'), String(num(would['revision']) ?? '–')],
    [t('approvals.reopen.policy'), policy === 'strict' || policy === 'until_released' || policy === 'with_warning' ? t(`policy.${policy}.name`) : '–'],
    [t('approvals.reopen.left'), left['left'] === true && leftAt !== undefined ? `${dateTime(leftAt)} (${str(left['kind']) ?? ''})` : t('approvals.generic.no')],
  ];
  return (
    <div className="stack-sm" data-testid="invoice-reopen-preview">
      <p>{t('approvals.reopen.lead')}</p>
      <Facts rows={rows} />
      <p className="muted">{t('approvals.reopen.note')}</p>
      {invoiceId !== undefined && (
        <p>
          <Link to="/invoices/$invoiceId" params={{ invoiceId }}>
            {t('approvals.invoice.open')}
          </Link>
        </p>
      )}
    </div>
  );
}

function InvoiceRestorePreview({ would, invoiceId }: { would: Json; invoiceId: string | undefined }) {
  const { t } = useI18n();
  return (
    <div className="stack-sm" data-testid="invoice-restore-preview">
      <p>{t('approvals.restore.lead')}</p>
      <Facts rows={[[t('approvals.reopen.invoice'), str(would['number']) ?? '–'], [t('approvals.restore.revision'), String(num(would['restoresRevision']) ?? '–')]]} />
      {invoiceId !== undefined && (
        <p>
          <Link to="/invoices/$invoiceId" params={{ invoiceId }}>
            {t('approvals.invoice.open')}
          </Link>
        </p>
      )}
    </div>
  );
}

function PolicyPreview({ would }: { would: Json }) {
  const { t } = useI18n();
  const name = (value: string | undefined): string => (value === 'strict' || value === 'until_released' || value === 'with_warning' ? t(`policy.${value}.name`) : '–');
  const to = str(would['to']);
  return (
    <div className="stack-sm" data-testid="policy-preview">
      <p>{t('approvals.policy.lead')}</p>
      <Facts rows={[[t('approvals.policy.from'), name(str(would['from']))], [t('approvals.policy.to'), name(to)]]} />
      {to !== undefined && to !== 'strict' && <p className="muted">{t('approvals.policy.advice')}</p>}
    </div>
  );
}

/** An agent's change of the receipt recognition (ADR-0063): the old and the new state, the host the pages would go to, the model and the reasoning effort. */
function ExtractionChangePreview({ would }: { would: Json }) {
  const { t } = useI18n();
  const side = (value: unknown): Json => (isRecord(value) ? value : {});
  const hostOf = (url: unknown): string | undefined => {
    try {
      return typeof url === 'string' && url !== '' ? new URL(url).host : undefined;
    } catch {
      return undefined;
    }
  };
  const from = side(would['from']);
  const to = side(would['to']);
  const stateText = (value: Json): string => {
    const state = str(value['state']) ?? 'undecided';
    return state === 'off' || state === 'undecided' || state === 'ollama' || state === 'openai_compatible' ? t(`approvals.extraction.state.${state}`) : state;
  };
  const text = (value: unknown): string => (value === null || value === undefined || value === '' ? t('approvals.profile.empty') : String(value));
  const rows: [string, string][] = [];
  const add = (label: string, a: string, b: string): void => {
    if (a !== b) rows.push([label, t('approvals.profile.change', { from: a, to: b })]);
  };
  add(t('approvals.extraction.state'), stateText(from), stateText(to));
  add(t('approvals.extraction.address'), text(from['url']), text(to['url']));
  add(t('approvals.extraction.host'), text(hostOf(from['url'])), text(hostOf(to['url'])));
  add(t('approvals.extraction.model'), text(from['model']), text(to['model']));
  add(t('approvals.extraction.effort'), text(from['reasoningEffort']), text(to['reasoningEffort']));
  add(t('approvals.extraction.trusted'), from['trustedNetwork'] === true ? t('approvals.generic.yes') : t('approvals.generic.no'), to['trustedNetwork'] === true ? t('approvals.generic.yes') : t('approvals.generic.no'));
  return (
    <div className="stack-sm" data-testid="extraction-change-preview">
      <p>{t('approvals.extraction.lead')}</p>
      {rows.length === 0 ? <p className="muted">{t('approvals.extraction.none')}</p> : <Facts rows={rows} />}
      {str(to['state']) === 'openai_compatible' && <p>{t('approvals.extraction.external')}</p>}
    </div>
  );
}

/** An agent's late file (ADR-0065 section 3): the receipt that gets the files and the one they come from, each a link, the files by name, and that it cannot be undone. */
function LateFilePreview({ preview }: { preview: Json }) {
  const { t, date, money } = useI18n();
  const link = (value: unknown): ReactNode => {
    if (!isRecord(value)) return '–';
    const receiptId = str(value['id']);
    const text = [
      str(value['supplierName']) ?? t('approvals.lateFile.noName'),
      str(value['documentNumber']),
      str(value['issueDate']) === undefined ? undefined : date(str(value['issueDate']) ?? ''),
      num(value['grossTotal']) === undefined ? undefined : money(num(value['grossTotal']) ?? 0, str(value['currency']) ?? 'EUR'),
    ]
      .filter((part) => part !== undefined && part !== null && part !== '')
      .join(' · ');
    return receiptId === undefined ? (
      text
    ) : (
      <Link to="/receipts/$receiptId" params={{ receiptId }} aria-label={`${text}: ${t('approvals.lateFile.open')}`}>
        {text}
      </Link>
    );
  };
  const files = Array.isArray(preview['files']) ? preview['files'].filter(isRecord).map((file) => str(file['originalName']) ?? '').filter((name) => name !== '') : [];
  return (
    <div className="stack-sm" data-testid="late-file-preview">
      <p>{t('approvals.lateFile.lead')}</p>
      <dl className={styles['facts']}>
        <div>
          <dt>{t('approvals.lateFile.receipt')}</dt>
          <dd>{link(preview['receipt'])}</dd>
        </div>
        <div>
          <dt>{t('approvals.lateFile.from')}</dt>
          <dd>{link(preview['from'])}</dd>
        </div>
        <div>
          <dt>{t('approvals.lateFile.role')}</dt>
          <dd>{t(str(preview['role']) === 'attachment' ? 'approvals.lateFile.role.attachment' : 'approvals.lateFile.role.page')}</dd>
        </div>
        {files.length > 0 && (
          <div>
            <dt>{t('approvals.lateFile.files')}</dt>
            <dd>{files.join(', ')}</dd>
          </div>
        )}
      </dl>
      <p>{t('approvals.lateFile.rejected')}</p>
    </div>
  );
}

function ProfileChangePreview({ would }: { would: Json }) {
  const { t } = useI18n();
  const changes = Array.isArray(would['changes']) ? would['changes'].filter(isRecord) : [];
  const privateIbans = isRecord(would['privateIbans']) ? would['privateIbans'] : {};
  const added = num(privateIbans['added']) ?? 0;
  const removed = num(privateIbans['removed']) ?? 0;
  const shown = (field: string, value: unknown): string => {
    if (value === null || value === undefined || value === '') return t('approvals.profile.empty');
    if (typeof value === 'boolean') return value ? t('approvals.generic.yes') : t('approvals.generic.no');
    if (field === 'logoFileId') return t('approvals.profile.logo.set');
    if (field === 'defaultIncomeAccountId') return t('approvals.profile.account.set');
    return String(value);
  };
  const rows: [string, string][] = changes.map((change) => {
    const field = str(change['field']) ?? '';
    const label = `approvals.profile.field.${field}`;
    return [t(label as never), t('approvals.profile.change', { from: shown(field, change['from']), to: shown(field, change['to']) })];
  });
  if (added > 0 || removed > 0) {
    rows.push([t('approvals.profile.privateIbans'), [added > 0 ? t('approvals.profile.privateIbans.added', { count: added }) : '', removed > 0 ? t('approvals.profile.privateIbans.removed', { count: removed }) : ''].filter(Boolean).join(', ')]);
  }
  return (
    <div className="stack-sm" data-testid="profile-change-preview">
      <p>{t('approvals.profile.lead')}</p>
      {would['first'] === true && <p>{t('approvals.profile.first')}</p>}
      {rows.length === 0 ? <p className="muted">{t('approvals.profile.none')}</p> : <Facts rows={rows} />}
      {(added > 0 || removed > 0) && <p className="muted">{t('approvals.profile.privateIbans.note')}</p>}
    </div>
  );
}

function SequencePreview({ input }: { input: Json }) {
  const { t } = useI18n();
  return (
    <div className="stack-sm" data-testid="sequence-preview">
      <p>{t('approvals.sequence.lead')}</p>
      <Facts
        rows={[
          [t('approvals.sequence.scope'), str(input['scope']) === 'cancellation' ? t('sequence.scope.cancellation') : t('sequence.scope.invoice')],
          [t('approvals.sequence.pattern'), str(input['pattern']) ?? '–'],
          [t('approvals.sequence.reset'), str(input['reset']) === 'never' ? t('sequence.reset.never') : t('sequence.reset.yearly')],
          [t('approvals.sequence.next'), String(num(input['nextValue']) ?? '–')],
        ]}
      />
    </div>
  );
}

function FilingPreviewView({ command, filing }: { command: string; filing: NonNullable<ReturnType<typeof asFilingPreview>> }) {
  const { t, date, money } = useI18n();
  const period = `${date(filing.period.from)} – ${date(filing.period.to)}`;
  const assumed = filing.assumedForm === undefined ? null : <AssumedFormNotice version={filing.assumedForm.version} status="assumed" assumedFrom={filing.assumedForm.assumedFrom} />;
  if (command === 'vat_return.start_correction') {
    return (
      <div className="stack-sm">
        <p>{t('approvals.correction.lead')}</p>
        <Facts rows={[[t('approvals.submit.period'), period]]} />
        <p>{t('approvals.correction.unlocks', { from: date(filing.period.from), to: date(filing.period.to) })}</p>
      </div>
    );
  }
  if (command === 'vat_return.withdraw_external') {
    return (
      <div className="stack-sm">
        <p>{t('approvals.withdraw.lead')}</p>
        <Facts rows={[[t('approvals.submit.period'), period]]} />
        <p>{t('approvals.correction.unlocks', { from: date(filing.period.from), to: date(filing.period.to) })}</p>
      </div>
    );
  }
  if (command === 'vat_return.record_external') {
    return (
      <div className="stack-sm">
        <p>{t('approvals.external.lead')}</p>
        <Facts rows={[[t('approvals.submit.period'), period], ...(filing.submittedOn === undefined ? [] : [[t('approvals.submit.date'), date(filing.submittedOn, 'long')] as [string, string]])]} />
        {assumed}
        <p>{t('approvals.external.locks', { from: date(filing.period.from), to: date(filing.period.to) })}</p>
      </div>
    );
  }
  const rows: [string, string][] = [[t('approvals.submit.period'), period]];
  if (filing.submittedOn !== undefined) rows.push([t('approvals.submit.date'), date(filing.submittedOn, 'long')]);
  if (filing.payable !== undefined) rows.push([filing.payable < 0 ? t('approvals.submit.credit') : t('approvals.submit.payable'), money(Math.abs(filing.payable), 'EUR')]);
  return (
    <div className="stack-sm">
      <p>{t('approvals.submit.lead')}</p>
      <Facts rows={rows} />
      {assumed}
      <p>{t('approvals.submit.locks', { from: date(filing.period.from), to: date(filing.period.to) })}</p>
    </div>
  );
}

/**
 * What would happen if the person approves, in words and tables: the preview that MARIE computed from the stored input
 * (never the agent's own description of it). Commands with a known preview shape get a readable view; any other command
 * shows its preview or, without one, the stored input as a plain list, so nothing is ever approved blind.
 */
export function PreviewView({ command, input, preview, open = false }: { command: string; input: unknown; preview: unknown; /** The request still waits for a decision. */ open?: boolean }) {
  const { t } = useI18n();
  const body = ((): ReactNode => {
    if (isRecord(preview)) {
      if (command === 'journal.post') {
        const entry = asEntry(preview['wouldPost']);
        if (entry !== undefined) return <PostPreview entry={entry} open={open} />;
      }
      if (command === 'receipt.book_owed_tax') {
        const entry = asEntry(preview['wouldBook']);
        if (entry) return <EntryLines entry={entry} />;
      }
      if (command === 'journal.reverse') {
        const entry = asEntry(preview['wouldReverse']);
        if (entry !== undefined) return <ReversePreview entry={entry} preview={preview} />;
      }
      if (command === 'chart.install_country_template' || command === 'chart.install_template') {
        const chart = asChartPreview(preview);
        if (chart !== undefined) return <ChartPreview preview={chart} />;
      }
      if (command === 'invoice.issue' && isRecord(preview['wouldIssue'])) return <InvoiceIssuePreview preview={preview['wouldIssue']} acknowledged={isRecord(input) ? input['acknowledgedWarnings'] : undefined} />;
      if (command === 'invoice.cancel' && isRecord(preview['wouldCancel'])) return <InvoiceCancelPreview preview={preview} invoiceId={isRecord(input) ? str(input['id']) : undefined} />;
      if (command === 'invoice.reopen' && isRecord(preview['wouldReopen'])) return <InvoiceReopenPreview would={preview['wouldReopen']} invoiceId={isRecord(input) ? str(input['id']) : undefined} />;
      if (command === 'invoice.reopen.cancel' && isRecord(preview['wouldRestore'])) return <InvoiceRestorePreview would={preview['wouldRestore']} invoiceId={isRecord(input) ? str(input['id']) : undefined} />;
      if (command === 'invoice_policy.set' && isRecord(preview['wouldChangePolicy'])) return <PolicyPreview would={preview['wouldChangePolicy']} />;
      if (command === 'organization_profile.set' && isRecord(preview['wouldChange'])) return <ProfileChangePreview would={preview['wouldChange']} />;
      if (command === 'receipt.add_late_file' && isRecord(preview['receipt']) && isRecord(preview['from'])) return <LateFilePreview preview={preview} />;
      if (command === 'extraction_settings.set' && isRecord(preview['wouldChange'])) return <ExtractionChangePreview would={preview['wouldChange']} />;
      if (command === 'vat_return.mark_submitted' || command === 'vat_return.start_correction' || command === 'vat_return.record_external' || command === 'vat_return.withdraw_external') {
        const filing = asFilingPreview(command, preview);
        if (filing !== undefined) return <FilingPreviewView command={command} filing={filing} />;
      }
    }
    if (command === 'number_sequence.set' && isRecord(input)) return <SequencePreview input={input} />;
    if (isRecord(input)) {
      return (
        <div className="stack-sm">
          {preview === null || preview === undefined ? <p className="muted">{t('approvals.preview.none')}</p> : null}
          <p>{t('approvals.generic.lead')}</p>
          <KeyValues data={isRecord(preview) ? preview : input} />
        </div>
      );
    }
    return <p className="muted">{t('approvals.preview.none')}</p>;
  })();
  return (
    <section className={styles['preview']} aria-label={t('approvals.preview.title')}>
      <h3 className={styles['subhead']}>{t('approvals.preview.title')}</h3>
      {body}
    </section>
  );
}

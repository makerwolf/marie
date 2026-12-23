import { Link } from '@tanstack/react-router';
import { useI18n } from '../../i18n';
import { Alert } from '../../ui/Alert';
import { issueTarget, issueText, type Issue, type IssueTarget, type Validation } from './model';

/** The legal notes that will be printed, in the language of the invoice; the wording of MARIE's own proposals is marked. */
export function NotesPreview({ notes, language }: { notes: Validation['requiredNotes']; language: 'de-AT' | 'en' }) {
  const { t } = useI18n();
  if (notes.length === 0) return null;
  return (
    <section className="stack-sm" aria-labelledby="invoice-notes-title" data-testid="invoice-notes">
      <h3 id="invoice-notes-title" className="h3">
        {t('invoice.notes.title')}
      </h3>
      <p className="muted">{t('invoice.notes.lead', { language: t(language === 'en' ? 'invoice.language.en' : 'invoice.language.de') })}</p>
      <ul className="stack-sm">
        {notes.map((note) => (
          <li key={note.key}>
            <blockquote lang={language === 'en' ? 'en' : 'de-AT'}>{note.texts[language] ?? note.texts['en'] ?? Object.values(note.texts)[0]}</blockquote>
            {note.wordingNeedsReview && <span className="muted">{t('invoice.notes.review')}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function IssueRow({
  issue,
  acknowledged,
  onToggle,
  onGo,
  contactId,
  disabled,
}: {
  issue: Issue;
  acknowledged: boolean;
  onToggle: (id: string) => void;
  onGo: (target: IssueTarget) => void;
  contactId: string;
  disabled: boolean;
}) {
  const { t, locale } = useI18n();
  const target = issueTarget(issue.path);
  return (
    <li className="stack-sm" data-issue-id={issue.id} data-severity={issue.severity}>
      <div className="cluster">
        <span className={`status ${issue.severity === 'error' ? 'status-r-rejected' : 'status-reversal'}`}>{t(issue.severity === 'error' ? 'invoice.issue.error' : 'invoice.issue.warning')}</span>
        <span>{issueText(issue, locale)}</span>
      </div>
      <div className="cluster">
        {target.kind === 'field' || target.kind === 'line' ? (
          <button type="button" className="btn btn-sm btn-quiet" onClick={() => onGo(target)}>
            {t('invoice.issue.goto')}
          </button>
        ) : target.kind === 'company' ? (
          <Link to="/settings/company" className="btn btn-sm btn-quiet">
            {t('invoice.issue.gotoCompany')}
          </Link>
        ) : target.kind === 'contact' ? (
          <Link to="/contacts/$contactId" params={{ contactId }} className="btn btn-sm btn-quiet">
            {t('invoice.issue.gotoContact')}
          </Link>
        ) : null}
        {issue.severity === 'warning' && issue.advisory !== true && (
          <label className="check">
            <input type="checkbox" checked={acknowledged} disabled={disabled} onChange={() => onToggle(issue.id)} />
            <span>{t('invoice.issue.acknowledge')}</span>
          </label>
        )}
      </div>
      <details>
        <summary>{t('invoice.issue.source')}</summary>
        {issue.source === null ? (
          <p className="muted">{t('invoice.issue.source.technical')}</p>
        ) : (
          <div className="stack-sm">
            <p lang="de-AT">{issue.source.citation}</p>
            <p className="muted">
              <a href={issue.source.url} target="_blank" rel="noopener noreferrer">
                {issue.source.url}
              </a>{' '}
              · {t('invoice.issue.source.checked', { date: issue.source.checkedOn })} {issue.source.reviewedByTaxAdvisor ? t('invoice.issue.source.reviewed') : t('invoice.issue.source.notReviewed')}
            </p>
          </div>
        )}
      </details>
    </li>
  );
}

/**
 * What the server says about issuing this draft (`invoice.validate`): errors block and link to the field, warnings can be
 * acknowledged one by one (the ids go into `invoice.issue`), each with the provision behind it on demand. Nothing here is the
 * browser's judgement; it shows the answer of the country module.
 */
export function ValidationPanel({
  validation,
  stale,
  acknowledged,
  onToggle,
  onGo,
  contactId,
  language,
  disabled = false,
}: {
  validation: Validation | undefined;
  /** The draft changed since the answer: it is shown dimmed, with a note, until the next answer. */
  stale: boolean;
  acknowledged: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onGo: (target: IssueTarget) => void;
  contactId: string;
  language: 'de-AT' | 'en';
  disabled?: boolean;
}) {
  const { t } = useI18n();
  if (validation === undefined) {
    return (
      <section className="card" aria-labelledby="validation-title">
        <h2 id="validation-title" className="h3" tabIndex={-1}>
          {t('invoice.validation.title')}
        </h2>
        <p role="status" className="muted">
          {t('common.loading')}
        </p>
      </section>
    );
  }
  const errors = validation.issues.filter((issue) => issue.severity === 'error');
  const warnings = validation.issues.filter((issue) => issue.severity === 'warning');
  return (
    <section className="card stack" aria-labelledby="validation-title" aria-busy={stale} data-testid="validation-panel">
      <h2 id="validation-title" className="h3" tabIndex={-1}>
        {t('invoice.validation.title')}
      </h2>
      <p className="muted reserve-line" role="status">
        {stale ? t('invoice.validation.stale') : ''}
      </p>
      {validation.issues.length === 0 ? (
        <Alert kind="ok" live={false}>
          <span>{t('invoice.validation.clean')}</span>
        </Alert>
      ) : (
        <>
          <p data-testid="validation-summary">{t('invoice.validation.summary', { errors: errors.length, warnings: warnings.length })}</p>
          <ul className="stack">
            {[...errors, ...warnings].map((issue) => (
              <IssueRow key={issue.id} issue={issue} acknowledged={acknowledged.has(issue.id)} onToggle={onToggle} onGo={onGo} contactId={contactId} disabled={disabled} />
            ))}
          </ul>
        </>
      )}
      {validation.simplified && <p className="muted">{t('invoice.validation.simplified')}</p>}
      {!validation.embeddedXml && <p className="muted">{t('invoice.validation.noXml')}</p>}
      <NotesPreview notes={validation.requiredNotes} language={language} />
    </section>
  );
}

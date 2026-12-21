import { useId, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { callCommand } from '../../api/client';
import { useI18n } from '../../i18n';
import { Link } from '@tanstack/react-router';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Icon } from '../../ui/Icon';
import styles from './ExtractionNote.module.css';
import { Dialog } from '../../ui/Dialog';
import { ExtractionHintField } from './ExtractionHintField';
import { ExtractionHintBox } from '../extraction/ExtractionHint';
import { allWithoutTextLayer, checkedByTextRecognition, fieldsToLookAt, fieldsToLookAtByName, modelFailureOf, modelReadable, readFromRecognisedText, readTogetherWithRules, type LineState } from './extractionModel';
import type { ReceiptDetail } from './receiptModel';

type Extraction = NonNullable<ReceiptDetail['extraction']>;
type State = ReceiptDetail['extractionState'];

/** The problem codes of the reader the screen can say in words; any other shows the reader's own message. */
const PROBLEM_KEYS = {
  amount_precision: 'extraction.problem.amount_precision',
  amount_invalid: 'extraction.problem.amount_invalid',
  rate_invalid: 'extraction.problem.rate_invalid',
  decimal_invalid: 'extraction.problem.decimal_invalid',
  date_invalid: 'extraction.problem.date_invalid',
  breakdown_differs_from_totals: 'extraction.problem.breakdown_differs_from_totals',
  gross_differs: 'extraction.problem.gross_differs',
  lines_not_taken: 'extraction.problem.lines_not_taken',
  lines_no_breakdown: 'extraction.problem.lines_no_breakdown',
  lines_breakdown_failed: 'extraction.problem.lines_breakdown_failed',
  buyer_not_organization: 'extraction.problem.buyer_not_organization',
  nothing_found: 'extraction.problem.nothing_found',
  categories_not_assigned: 'extraction.problem.categories_not_assigned',
  not_applied: 'extraction.problem.not_applied',
  provider_unreachable: 'extraction.problem.provider_unreachable',
  timeout: 'extraction.problem.timeout',
  provider_refused: 'extraction.problem.provider_refused',
  provider_error: 'extraction.problem.provider_error',
  provider_auth: 'extraction.problem.provider_auth',
  model_unavailable: 'extraction.problem.model_unavailable',
  provider_budget: 'extraction.problem.provider_budget',
  rate_limited: 'extraction.problem.rate_limited',
  request_too_large: 'extraction.problem.request_too_large',
  invalid_output: 'extraction.problem.invalid_output',
  file_unreadable: 'extraction.problem.file_unreadable',
  extraction_error: 'extraction.problem.extraction_error',
} as const;

/** Reasons of a failed run that lie with the provider, not with the document: the owner may want to look at the setting. */
const PROVIDER_PROBLEMS: ReadonlySet<string> = new Set(['provider_unreachable', 'provider_refused', 'provider_auth', 'model_unavailable', 'provider_budget']);

const isKnownProblem = (code: string): code is keyof typeof PROBLEM_KEYS => Object.hasOwn(PROBLEM_KEYS, code);

/** ebInterface names its version `6p1`; a person reads 6.1. */
const versionLabel = (specification: string | null): string | undefined => (specification === null ? undefined : specification.replace(/p/gu, '.'));

/**
 * Where the values of a receipt come from when a reader took them out of a structured e-invoice (ADR-0029): the format in words, whether
 * the invoice was attached to a PDF, and what the reader doubted. A quiet note above the fields; the fields stay ordinary fields.
 */
export function ExtractionNote({
  extraction,
  state,
  receiptId,
  status,
  mimeType,
  canWrite = false,
  canSetUp = false,
  historyAgrees,
  inSeries = false,
  unsaved = false,
  extractionHint = null,
  rulesCanRead = false,
  againElsewhere = false,
}: {
  extraction: Extraction | null;
  /** Whether a model is on and a job is reading this receipt now (a model, or the rules over the text of a PDF); absent: nothing is said about a model that is not there. */
  state?: State | undefined;
  receiptId?: string | undefined;
  status?: ReceiptDetail['status'] | undefined;
  mimeType?: string | null | undefined;
  /** The person may change receipts: only then the note offers to read the document. */
  canWrite?: boolean;
  /** The person may change the receipt recognition setting (ADR-0056): only then the note hints at it and links to it. */
  canSetUp?: boolean;
  /** The positions of lines whose category the supplier history proposes too: their quiet history mark stands, and the note does not count them. */
  historyAgrees?: ReadonlySet<number> | undefined;
  /** The receipt belongs to a receipt series: a model does not read it again. */
  inSeries?: boolean;
  /** The form holds input that is not saved: reading again waits until it is saved or discarded. */
  unsaved?: boolean;
  /** The hint stored on the receipt: the dialog of a second reading starts with it. */
  extractionHint?: string | null | undefined;
  /** No model is on, but MARIE's own rules can read this document (a PDF, or a photo or scan when the server recognises text): a second reading is offered all the same (ADR-0065). */
  rulesCanRead?: boolean;
  /** The notice about unread pages above offers the second reading already: one button is enough. */
  againElsewhere?: boolean;
}) {
  const { t } = useI18n();
  if (state?.jobRunning === true) {
    return (
      <Alert kind="info" title={t('extraction.running.title')}>
        <span>{t(state.providerOn ? 'extraction.running.body' : 'extraction.rules.running.body')}</span>
      </Alert>
    );
  }
  const canAsk = canWrite && state?.providerOn === true && status === 'inbox' && receiptId !== undefined && modelReadable(mimeType);
  const canAskByRules = canWrite && state?.providerOn === false && rulesCanRead && status === 'inbox' && receiptId !== undefined && modelReadable(mimeType) && !inSeries;
  // A second reading (`receipt.extract` with `replace`): a receipt in review, read before or filled by hand, never a series receipt or a structured e-invoice.
  const canAskAgain =
    canWrite && (state?.providerOn === true || rulesCanRead) && status === 'needs_review' && receiptId !== undefined && modelReadable(mimeType) && !inSeries && (extraction === null || extraction.method !== 'structured');
  // A receipt in review that was never read (filled by hand, imported): the button asks for a first reading, not for "once more".
  const again =
    canAskAgain && !againElsewhere && receiptId !== undefined ? <ReadAgain receiptId={receiptId} unsaved={unsaved} storedHint={extractionHint ?? ''} modelOn={state?.providerOn === true} neverRead={extraction === null} /> : null;
  if (extraction === null) {
    if (again !== null) {
      return <CompactNote kind="info" title={t('extraction.idle.title')} action={again} details={<p>{state?.providerOn === true ? idleBody(t, state) : t('rfiles.idle.rules.body')}</p>} />;
    }
    // No model, but MARIE's rules can read it (a PDF, or a photo or scan with the server's text recognition): the first reading is offered here too (ADR-0065 section 6: pages that were
    // uploaded one by one are not read before the last one is there, and a closed page leaves them unread).
    if (canAskByRules) {
      return (
        <CompactNote
          kind="info"
          title={t('extraction.idle.title')}
          action={<ReadAgain first modelOn={false} receiptId={receiptId} unsaved={unsaved} storedHint={extractionHint ?? ''} />}
          details={<p>{t('rfiles.idle.rules.body')}</p>}
        />
      );
    }
    // Nothing was decided about receipt recognition: a receipt in the inbox that no model will read says where to set it up (ADR-0056, section 4).
    if (canSetUp && state?.setting === 'undecided' && status === 'inbox') return <ExtractionHintBox title={t('extraction.idle.title')} />;
    if (!canAsk) return null;
    return <CompactNote kind="info" title={t('extraction.idle.title')} action={<ReadAgain first receiptId={receiptId} unsaved={unsaved} storedHint={extractionHint ?? ''} />} details={<p>{idleBody(t, state)}</p>} />;
  }
  if (extraction.method === 'rules') return <RulesNote run={extraction} again={again} canSetUp={canSetUp} historyAgrees={historyAgrees} />;
  if (extraction.method === 'model') return <ModelNote run={extraction} canAsk={canAsk} again={again} receiptId={receiptId} canSetUp={canSetUp} historyAgrees={historyAgrees} />;
  const version = extraction.syntax === 'ebinterface' ? versionLabel(extraction.specification) : undefined;
  const syntax = version === undefined ? t(`extraction.syntax.${extraction.syntax}`) : t('extraction.syntax.ebinterfaceVersion', { version });
  return (
    <CompactNote
      kind="info"
      title={t('extraction.title')}
      problems={extraction.problems.length}
      details={
        <>
          <p data-testid="extraction-from">{t(extraction.container === 'pdf' ? 'extraction.from.pdf' : 'extraction.from.xml', { syntax })}</p>
          {extraction.syntax !== 'ebinterface' && extraction.specification !== null && <p data-testid="extraction-specification">{t('extraction.specification', { specification: extraction.specification })}</p>}
          <ProblemList problems={extraction.problems} />
        </>
      }
    />
  );
}

/**
 * The note of a run of the rules that read the text layer of a PDF (ADR-0060 section 6): where the values come from (the text of the PDF, on this server, no
 * model), that every value is a proposal, how many fields ask for a look. A second reading by a model is offered when one is set up (`again`).
 */
function RulesNote({ run, again, canSetUp, historyAgrees }: { run: Extract<Extraction, { method: 'rules' }>; again: ReactNode; canSetUp: boolean; historyAgrees: ReadonlySet<number> | undefined }) {
  const { t } = useI18n();
  const applied = run.outcome === 'applied';
  const lineState: LineState | undefined = historyAgrees === undefined ? undefined : { untouched: () => true, historyAgrees: (position) => historyAgrees.has(position) };
  const look = fieldsToLookAt(run, lineState);
  // A model was asked first and failed (ADR-0060 slice 3): the note must not say that no model was in use.
  const failed = modelFailureOf(run) !== undefined;
  // The text was recognised from a picture (ADR-0060 slice 4): the sentences about "the text of the PDF" are not true for it.
  const key = `extraction.rules.${readFromRecognisedText(run) ? 'scan.' : ''}${failed ? 'modelFailed.' : ''}` as const;
  return (
    <CompactNote
      kind={failed ? 'warn' : 'info'}
      title={t(`${key}title`)}
      summary={applied && run.fields.length > 0 ? <LookCount look={look} /> : undefined}
      action={again}
      problems={run.problems.length}
      details={
        <>
          {applied && <LookList run={run} lineState={lineState} />}
          <p data-testid="extraction-from">{applied ? t(`${key}body`) : t('extraction.rules.notApplied')}</p>
          <ProblemList problems={run.problems} />
          {canSetUp && run.problems.some((problem) => PROVIDER_PROBLEMS.has(problem.code)) && <SettingsLink />}
        </>
      }
    />
  );
}

/**
 * The note in one line: title, what to look at and the button stand at once; where the values come from, what was noticed and the link to the
 * setting fold open under "Mehr dazu" (the owner, 2026-12-21: the first look shows only what is needed and the way to a reading).
 */
function CompactNote({ kind, title, summary, action, details, problems = 0 }: { kind: 'info' | 'warn'; title: string; summary?: ReactNode; action?: ReactNode; details?: ReactNode; problems?: number }) {
  const { t } = useI18n();
  return (
    <div className={`alert alert-${kind} ${styles['note']}`} role="note" data-testid="extraction-note">
      <Icon name={kind === 'warn' ? 'warning' : 'info'} />
      <div className={styles['body']}>
        <div className={styles['head']}>
          <div className={styles['text']}>
            <strong>{title}</strong>
            {summary}
          </div>
          {action !== undefined && action !== null && action !== false && <div className={styles['action']}>{action}</div>}
        </div>
        {details !== undefined && (
          <details className={styles['more']} data-testid="extraction-more">
            <summary>{problems > 0 ? t('extraction.moreProblems', { count: problems }) : t('extraction.more')}</summary>
            <div className={styles['details']}>{details}</div>
          </details>
        )}
      </div>
    </div>
  );
}

function LookCount({ look }: { look: number }) {
  const { t } = useI18n();
  return (
    <span data-testid="extraction-look" data-count={look}>
      {look > 0 ? t('extraction.model.look', { count: look }) : t('extraction.model.lookNone')}
    </span>
  );
}

/** The fields the count above names, by their labels, in the order of the form. */
function LookList({ run, lineState }: { run: Extract<Extraction, { method: 'model' | 'rules' }>; lineState: LineState | undefined }) {
  const { t } = useI18n();
  const fields = fieldsToLookAtByName(run, lineState);
  if (fields.length === 0) return null;
  return (
    <div data-testid="extraction-look-list">
      <p>{t('extraction.lookList')}</p>
      <ul>
        {fields.map(({ name, lines }) => (
          <li key={name} data-field={name}>
            {t(`extraction.field.${name}`, { count: lines })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SettingsLink() {
  const { t } = useI18n();
  return (
    <p>
      <Link to="/settings/extraction" data-testid="extraction-settings-link">
        {t('extractionSetup.failedLink')}
      </Link>
    </p>
  );
}

function ProblemList({ problems }: { problems: Extraction['problems'] }) {
  const { t } = useI18n();
  if (problems.length === 0) return null;
  return (
    <div className="stack-sm" data-testid="extraction-problems">
      <strong>{t('extraction.problems')}</strong>
      <ul>
        {problems.map((problem, index) => (
          <li key={`${problem.code}-${index}`} data-code={problem.code}>
            {isKnownProblem(problem.code) ? t(PROBLEM_KEYS[problem.code]) : problem.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What an unread receipt says about the model that would read it: a local one, or one of an external provider with its host (the pages leave the server). */
function idleBody(t: ReturnType<typeof useI18n>['t'], state: State | undefined): string {
  const host = state?.providerHost ?? null;
  return host === null ? t('extraction.idle.body', { model: state?.model ?? '' }) : t('extraction.idle.bodyExternal', { model: state?.model ?? '', host });
}

/** The note of a run of a local model (ADR-0030 section 7): who read it, that every value is a proposal, how many fields ask for a look. */
function ModelNote({ run, canAsk, again, receiptId, canSetUp, historyAgrees }: { run: Extract<Extraction, { method: 'model' }>; canAsk: boolean; again: ReactNode; receiptId: string | undefined; canSetUp: boolean; historyAgrees: ReadonlySet<number> | undefined }) {
  const { t } = useI18n();
  if (run.outcome === 'failed') {
    return (
      <CompactNote
        kind="warn"
        title={t('extraction.failed.title')}
        action={
          <>
            {canAsk && receiptId !== undefined && <ExtractButton receiptId={receiptId} label={t('extraction.retry')} />}
            {again}
          </>
        }
        problems={run.problems.length}
        details={
          <>
            <p data-testid="extraction-from">{run.providerHost == null ? t('extraction.failed.body', { model: run.model }) : t('extraction.failed.bodyExternal', { model: run.model, host: run.providerHost })}</p>
            <ProblemList problems={run.problems} />
            {canSetUp && run.problems.some((problem) => PROVIDER_PROBLEMS.has(problem.code)) && <SettingsLink />}
          </>
        }
      />
    );
  }
  const applied = run.outcome === 'applied';
  const host = run.providerHost ?? undefined;
  const lineState: LineState | undefined = historyAgrees === undefined ? undefined : { untouched: () => true, historyAgrees: (position) => historyAgrees.has(position) };
  const look = fieldsToLookAt(run, lineState);
  return (
    <CompactNote
      kind="info"
      title={t(host === undefined ? 'extraction.model.title' : 'extraction.model.titleExternal')}
      summary={applied && run.fields.length > 0 ? <LookCount look={look} /> : undefined}
      action={again}
      problems={run.problems.length}
      details={
        <>
          {applied && <LookList run={run} lineState={lineState} />}
          <p data-testid="extraction-from">
            {host === undefined
              ? applied
                ? t('extraction.model.body', { model: run.model })
                : t('extraction.model.notApplied', { model: run.model })
              : applied
                ? t('extraction.model.bodyExternal', { model: run.model, host })
                : t('extraction.model.notAppliedExternal', { model: run.model, host })}
          </p>
          {applied && allWithoutTextLayer(run) && <p data-testid="extraction-no-text">{t('extraction.model.noText')}</p>}
          {/* one sentence that is true: the rules read the text of a PDF, or the recognised text of a picture, or the text was only checked against */}
          {applied && readTogetherWithRules(run) && !readFromRecognisedText(run) && <p data-testid="extraction-joint">{t('extraction.model.joint')}</p>}
          {applied && readTogetherWithRules(run) && readFromRecognisedText(run) && <p data-testid="extraction-ocr">{t('extraction.model.jointScan')}</p>}
          {applied && !readTogetherWithRules(run) && checkedByTextRecognition(run) && <p data-testid="extraction-ocr">{t('extraction.model.ocr')}</p>}
          <ProblemList problems={run.problems} />
        </>
      }
    />
  );
}

/**
 * `first`: the first reading of a receipt in the inbox asks what the document is for before the model runs; it replaces nothing.
 * Otherwise reading a receipt in review once more: a confirmation first, because the new run overwrites what the model reads, also what a person changed, and
 * replaces the lines. While the form holds unsaved input the button is disabled and says why (the new values would meet input that is not saved).
 */
export function ReadAgain({
  receiptId,
  unsaved,
  storedHint,
  first = false,
  modelOn = true,
  neverRead = false,
}: {
  receiptId: string;
  unsaved: boolean;
  storedHint: string;
  first?: boolean;
  /** False: no model is set up, the rules of MARIE read (the dialog says so). */
  modelOn?: boolean;
  /** A receipt in review that was never read: it replaces like a second reading, but the button and the dialog do not say "once more". */
  neverRead?: boolean;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const whyId = useId();
  // The field starts with what is stored; confirming saves it when it changed (`receipt.extract` takes it and stores it before the reading starts), empty clears it.
  const [hint, setHint] = useState(storedHint);
  const ask = useMutation({
    mutationFn: () => callCommand('receipt.extract', { id: receiptId, ...(!first && { replace: true }), ...(hint.trim() !== storedHint.trim() && { extractionHint: hint.trim() === '' ? null : hint.trim() }) }),
    onSuccess: async (updated) => {
      setOpen(false);
      client.setQueryData(['command', 'receipt.get', { id: receiptId }], updated);
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'overview.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt.extraction_hints'] });
    },
  });
  return (
    <>
      <p>
        <button
          type="button"
          className={`btn btn-sm${first ? ' btn-primary' : ''}`}
          disabled={unsaved}
          aria-describedby={unsaved ? whyId : undefined}
          onClick={() => {
            ask.reset();
            setHint(storedHint);
            setOpen(true);
          }}
          data-testid={first ? 'extract' : 'extract-again'}
        >
          {t(first || neverRead ? 'extraction.start' : 'extraction.again')}
        </button>
      </p>
      {unsaved && (
        <p id={whyId} className={`muted ${styles['why']}`} data-testid="extract-again-why">
          {t('extraction.again.unsaved')}
        </p>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} labelledBy={titleId}>
        <div className="stack">
          <h2 id={titleId}>{t(first ? 'extraction.first.title' : neverRead ? 'extraction.neverRead.title' : 'extraction.again.title')}</h2>
          {!first && <p>{t(neverRead ? 'extraction.neverRead.body' : modelOn ? 'extraction.again.body' : 'rfiles.again.rules.body')}</p>}
          <ExtractionHintField value={hint} onChange={setHint} label={t(first ? 'upload.ask.label' : 'extraction.again.hint.label')} help={t(first ? (modelOn ? 'extraction.first.help' : 'rfiles.first.rules.help') : 'extraction.again.hint.help')} autoFocus={first} testId="extract-again-hint" onEnter={() => !ask.isPending && ask.mutate()} />
          {ask.error !== null && <ErrorNotice error={ask.error} />}
          <div className="cluster">
            <button type="button" className="btn btn-primary" disabled={ask.isPending} onClick={() => ask.mutate()} data-testid="extract-again-confirm">
              {t('extraction.again.confirm')}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

/** Asks the server for a run (`receipt.extract`); the page sees the running job in the answer and asks again by itself until it is over. */
function ExtractButton({ receiptId, label }: { receiptId: string; label: string }) {
  const client = useQueryClient();
  const ask = useMutation({
    mutationFn: () => callCommand('receipt.extract', { id: receiptId }),
    onSuccess: async (updated) => {
      client.setQueryData(['command', 'receipt.get', { id: receiptId }], updated);
      await client.invalidateQueries({ queryKey: ['command', 'receipt.list'] });
      await client.invalidateQueries({ queryKey: ['command', 'receipt.extraction_hints'] });
    },
  });
  return (
    <>
      {ask.error !== null && <ErrorNotice error={ask.error} />}
      <p>
        <button type="button" className="btn btn-sm" disabled={ask.isPending} onClick={() => ask.mutate()} data-testid="extract">
          {label}
        </button>
      </p>
    </>
  );
}

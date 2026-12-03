import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { addDaysIso, daysBetweenIso } from '../../lib/dates';
import { readStored, writeStored } from '../../lib/storage';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { Field } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { ContactPicker } from '../contacts/ContactPicker';
import { FromEstimate } from '../estimates/FromEstimate';
import { addressLines, localized } from '../contacts/model';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { AdvanceSection } from './AdvanceSection';
import { IssueDialog } from './IssueDialog';
import { LineEditor } from './LineEditor';
import { ReopenBanner, type Detail } from './reopen';
import { SplitView } from './SplitView';
import { blankRow, KINDS, readRow, rowFromLine, type Doc, type DocLine, type IssueTarget, type Kind, type Row, type Suggestion } from './model';
import { ValidationPanel } from './ValidationPanel';
import styles from './Invoices.module.css';

type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'invalid';

interface Header {
  kind: Kind;
  /** Advance invoices: "no time of supply agreed" (then the service dates mean nothing and are not shown). */
  noSupply: boolean;
  /** Final invoices: the advance invoices this invoice settles. */
  advanceIds: string[];
  contactId: string;
  issueDate: string;
  serviceFrom: string;
  serviceTo: string;
  dueDate: string;
  /** `date`: the person set the due date (or the number of days, which is one way to set it): it goes to the server as it is. */
  dueSource: 'date' | 'stored';
  language: 'de-AT' | 'en';
  priceMode: 'net' | 'gross';
  headerText: string;
  footerText: string;
  paymentTerms: string;
}

/** An advance invoice whose time of supply is not stated (yet) or not agreed has no service dates to show: its stored dates mean nothing. */
const hasServiceDates = (doc: Doc): boolean => doc.kind !== 'advance' || doc.expectedSupply === 'dated';

function headerOf(doc: Doc): Header {
  return {
    kind: doc.kind,
    noSupply: doc.kind === 'advance' && doc.expectedSupply === 'none_agreed',
    advanceIds: [...doc.advanceInvoiceIds],
    contactId: doc.contactId ?? '',
    issueDate: isoToInput(doc.issueDate),
    serviceFrom: hasServiceDates(doc) ? isoToInput(doc.serviceFrom) : '',
    serviceTo: !hasServiceDates(doc) || doc.serviceTo === doc.serviceFrom ? '' : isoToInput(doc.serviceTo),
    dueDate: doc.dueDate === null ? '' : isoToInput(doc.dueDate),
    dueSource: 'stored',
    language: doc.language,
    priceMode: doc.priceMode,
    headerText: doc.headerText ?? '',
    footerText: doc.footerText ?? '',
    paymentTerms: doc.paymentTerms ?? '',
  };
}

const PREVIEW_KEY = 'marie.invoice.preview';
const rowsKey = (invoiceId: string): string => `marie.invoice.rows.${invoiceId}`;

function readSessionRows(invoiceId: string): Row[] {
  try {
    const parsed: unknown = JSON.parse(globalThis.sessionStorage.getItem(rowsKey(invoiceId)) ?? '[]');
    return Array.isArray(parsed) ? (parsed as Row[]).filter((row) => typeof row === 'object' && row !== null && typeof row.description === 'string').map((row) => ({ ...row, key: blankRow().key })) : [];
  } catch {
    return [];
  }
}

function writeSessionRows(invoiceId: string, rows: readonly Row[]): void {
  try {
    if (rows.length === 0) globalThis.sessionStorage.removeItem(rowsKey(invoiceId));
    else globalThis.sessionStorage.setItem(rowsKey(invoiceId), JSON.stringify(rows));
  } catch {
    // Session storage can be missing or full: the rows are then only on the screen, as before.
  }
}

const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/**
 * The draft editor: the form on the left, the PDF as the server draws it on the right (fetched again, debounced, after each
 * successful save). Every change is saved by itself (the state is always visible); all arithmetic is the server's: the save
 * returns the computed lines and totals, and what is shown for a line or a total is that answer, never a calculation here.
 * A row the server cannot take yet (no description, an unreadable price, a tax code nobody chose where the country module has
 * no verified rule) stays on the screen, marked, and is kept out of the save until it is complete.
 */
export function InvoiceEditor({ doc: initial, detail }: { doc: Doc; detail?: Detail }) {
  const i18n = useI18n();
  const { t, money, locale, percentBp } = i18n;
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('invoices:write');
  const canIssue = useCan('invoices:issue');
  const id = initial.id;

  const [doc, setDoc] = useState<Doc>(initial);
  const [header, setHeader] = useState<Header>(() => headerOf(initial));
  const accounts = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const incomeAccounts = useMemo(() => (accounts.data?.accounts ?? []).filter((account) => account.kind === 'income').map((account) => ({ id: account.id, name: account.name })), [accounts.data]);

  const serviceFromIso = parseDateText(header.serviceFrom);
  const serviceToParsed = header.serviceTo.trim() === '' ? serviceFromIso : parseDateText(header.serviceTo);
  const suggestion = useQuery({
    ...commandQuery('invoice.tax_suggestion', { contactId: header.contactId, serviceTo: serviceToParsed.ok ? serviceToParsed.iso : initial.serviceTo }, 0),
    enabled: header.contactId !== '',
  });
  const defaultCode = suggestion.data?.suggestions.find((entry) => entry.isDefault)?.taxCodeKey;
  const suggestionKnown = suggestion.data !== undefined;

  const [rows, setRows] = useState<Row[]>(() => {
    // The code and account the server filled in are the defaults: a row keeps them automatic unless the person chose another.
    const first = initial.lines[0];
    const stored = initial.lines.map((line) => rowFromLine(line, locale, { taxCodeKey: first?.taxCodeKey, accountId: first?.accountId }));
    // Rows that could not be saved (no description yet, no tax chosen) were kept in this browser session: they come back.
    return [...stored, ...readSessionRows(initial.id)];
  });
  useEffect(() => {
    setRestored(readSessionRows(id).length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [computed, setComputed] = useState<ReadonlyMap<string, DocLine>>(() => new Map());
  const [sentKeys, setSentKeys] = useState<readonly string[]>(() => rows.map((row) => row.key));
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [saveError, setSaveError] = useState<unknown>(undefined);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [pane, setPane] = useState<'form' | 'preview'>('form');
  // The preview is shown by default on wide windows and hidden on narrower ones; the choice is remembered in this browser.
  const [previewOn, setPreviewOnState] = useState<boolean>(() => {
    const stored = readStored(PREVIEW_KEY);
    return stored === 'on' ? true : stored === 'off' ? false : window.innerWidth >= 1500;
  });
  const setPreviewOn = useCallback((on: boolean) => {
    setPreviewOnState(on);
    writeStored(PREVIEW_KEY, on ? 'on' : 'off');
  }, []);
  const [periodOpen, setPeriodOpen] = useState(false);
  const [restored, setRestored] = useState(0);
  const recipientQuery = useQuery({ ...commandQuery('contact.get', { id: header.contactId }, 30_000), enabled: header.contactId !== '' });
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  const [issueOpen, setIssueOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | undefined>(undefined);
  const version = useRef(0);
  const savedVersion = useRef(0);
  const failedVersion = useRef<number | null>(null);
  const [changeTick, setChangeTick] = useState(0);
  const touch = useCallback(() => {
    version.current += 1;
    failedVersion.current = null;
    setChangeTick((n) => n + 1);
    setSaveState((state) => (state === 'saving' ? state : 'dirty'));
  }, []);

  // The first answer of the server also fills the computed lines of the rows that came with the draft.
  useEffect(() => {
    const map = new Map<string, DocLine>();
    rows.forEach((row, index) => {
      const line = initial.lines[index];
      if (line !== undefined) map.set(row.key, line);
    });
    setComputed(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const latest = useRef({ header, rows, defaultCode, suggestionKnown, expectedSupply: doc.expectedSupply });
  latest.current = { header, rows, defaultCode, suggestionKnown, expectedSupply: doc.expectedSupply };
  const saving = useRef(false);
  const again = useRef(false);

  const save = useCallback(async (): Promise<void> => {
    if (saving.current) {
      again.current = true;
      return;
    }
    const { header: h, rows: current, defaultCode: code, suggestionKnown: known, expectedSupply } = latest.current;
    const issue = parseDateText(h.issueDate);
    const from = parseDateText(h.serviceFrom);
    const to = h.serviceTo.trim() === '' ? from : parseDateText(h.serviceTo);
    const due = parseDateText(h.dueDate);
    // What the draft says about the time of supply: the dates (any invoice; an advance invoice's expected period), the statement that
    // none is agreed, or - an advance invoice with neither yet - nothing, which the check at issue then names.
    const advance = h.kind === 'advance';
    const datesWanted = !advance || (!h.noSupply && h.serviceFrom.trim() !== '');
    // An expected period the server already holds cannot be taken back by leaving the field empty: say so instead of saving silently.
    const emptiedDated = advance && !h.noSupply && h.serviceFrom.trim() === '' && expectedSupply === 'dated';
    if (!issue.ok || (datesWanted && (!from.ok || !to.ok)) || emptiedDated || h.contactId === '' || !known) {
      setSaveState('invalid');
      return;
    }
    const supply = !datesWanted ? { noSupplyTimeAgreed: h.noSupply } : from.ok && to.ok ? { serviceFrom: from.iso, serviceTo: to.iso, ...(advance && { noSupplyTimeAgreed: false }) } : {};
    if (h.dueSource === 'date' && h.dueDate.trim() !== '' && !due.ok) {
      setSaveState('invalid');
      return;
    }
    const read = current.map((row) => ({ row, read: readRow(row, code) }));
    const sendable = read.filter((entry) => entry.read.input !== undefined);
    const started = version.current;
    failedVersion.current = null;
    saving.current = true;
    setSaveState('saving');
    try {
      const result = await callCommand('invoice.draft.update', {
        id,
        contactId: h.contactId,
        issueDate: issue.iso,
        kind: h.kind,
        ...supply,
        ...(h.kind === 'final' && { advanceInvoiceIds: h.advanceIds }),
        ...(h.dueSource === 'date' && { dueDate: h.dueDate.trim() === '' ? null : due.ok ? due.iso : null }),
        language: h.language,
        priceMode: h.priceMode,
        headerText: orNull(h.headerText),
        footerText: orNull(h.footerText),
        paymentTerms: orNull(h.paymentTerms),
        lines: sendable.map((entry) => entry.read.input as NonNullable<typeof entry.read.input>),
      });
      setDoc(result);
      const map = new Map<string, DocLine>();
      sendable.forEach((entry, index) => {
        const line = result.lines[index];
        if (line !== undefined) map.set(entry.row.key, line);
      });
      setComputed(map);
      setSentKeys(sendable.map((entry) => entry.row.key));
      savedVersion.current = started;
      failedVersion.current = null;
      setSaveError(undefined);
      setSaveState(version.current === started ? 'saved' : 'dirty');
      if (version.current > started) setChangeTick((n) => n + 1);
      setPreviewVersion((value) => value + 1);
      await client.invalidateQueries({ queryKey: ['command', 'invoice.validate'] });
      await client.invalidateQueries({ queryKey: ['command', 'invoice.list'] });
      // The deductions a final invoice would freeze come with `invoice.get`: asked again after each save (the lines, the list or the payments may have changed).
      if (result.kind === 'final') await client.invalidateQueries({ queryKey: ['command', 'invoice.get'] });
    } catch (error) {
      failedVersion.current = started;
      setSaveError(error);
      setSaveState('error');
    } finally {
      saving.current = false;
      if (again.current) {
        again.current = false;
        void save();
      }
    }
  }, [client, id]);

  // Autosave: shortly after the last change, skipping the current version once it failed until another change or explicit retry.
  useEffect(() => {
    if (version.current === savedVersion.current || failedVersion.current === version.current || !canWrite) return;
    const timer = setTimeout(() => void save(), 800);
    return () => clearTimeout(timer);
  }, [changeTick, canWrite, save]);

  // A suggestion that arrives later makes rows saveable that were waiting for it.
  useEffect(() => {
    if (suggestionKnown && version.current !== savedVersion.current) touch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionKnown, defaultCode]);

  // Leaving: what is not saved is saved first, and the browser asks before the page is closed with unsaved work.
  useEffect(() => {
    const onBefore = (event: BeforeUnloadEvent): void => {
      if (version.current !== savedVersion.current || saving.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBefore);
    return () => {
      window.removeEventListener('beforeunload', onBefore);
      if (version.current !== savedVersion.current) void save();
    };
  }, [save]);

  // Ctrl+S saves at once.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void save();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [save]);

  const setH = <K extends keyof Header>(patch: Pick<Header, K>): void => {
    setHeader((state) => ({ ...state, ...patch }));
    touch();
  };
  /** A new issue date moves the due date along, keeping the term (a number of days) the person has. */
  const setIssue = (text: string): void => {
    const before = parseDateText(latest.current.header.issueDate);
    const after = parseDateText(text);
    const due = parseDateText(latest.current.header.dueDate);
    if (before.ok && after.ok && due.ok) setH({ issueDate: text, dueDate: isoToInput(addDaysIso(after.iso, daysBetweenIso(before.iso, due.iso))), dueSource: 'date' });
    else setH({ issueDate: text });
  };
  /** The kind of the document: the person's choice while the draft has no number. An advance invoice starts without a date, so that the expected time of supply is a decision and not the date of today. */
  const setKind = (kind: Kind): void => {
    setHeader((state) => {
      if (state.kind === kind) return state;
      const next: Header = { ...state, kind, advanceIds: kind === 'final' ? state.advanceIds : [] };
      if (kind === 'advance') return { ...next, noSupply: false, serviceFrom: '', serviceTo: '' };
      if (state.kind === 'advance') return { ...next, noSupply: false, serviceFrom: state.serviceFrom.trim() === '' ? state.issueDate : state.serviceFrom };
      return next;
    });
    setPeriodOpen(false);
    touch();
  };
  const setRow = (index: number, patch: Partial<Row>): void => {
    setRows((current) => current.map((row, position) => (position === index ? { ...row, ...patch } : row)));
    touch();
  };
  const move = (from: number, to: number): void => {
    if (to < 0 || to >= rows.length || from === to) return;
    setRows((current) => {
      const next = [...current];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item as Row);
      return next;
    });
    touch();
    window.setTimeout(() => document.getElementById(`line-${to}-description`)?.focus(), 0);
  };

  // `p` shows or hides the preview (not while typing, not in a dialog).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'p' || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]') !== null) return;
      const target = event.target as HTMLElement | null;
      if (target !== null && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      event.preventDefault();
      setPreviewOn(!previewOn);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [previewOn, setPreviewOn]);

  const validation = useQuery({ ...commandQuery('invoice.validate', { id }, 0), enabled: saveState === 'saved' || saveState === 'dirty' || saveState === 'saving' || saveState === 'invalid' });
  const unsaved = version.current !== savedVersion.current;
  // A final invoice: the deductions an issue now would freeze and the amount still due (`advancePlan` of `invoice.get`, the server's own answer to the last save).
  const planQuery = useQuery({ ...commandQuery('invoice.get', { id }, 0), enabled: doc.kind === 'final' });
  const plan = planQuery.data?.advancePlan;
  const planStale = unsaved || planQuery.isFetching || header.kind !== doc.kind || saveState !== 'saved';
  const problemsByRow = rows.map((row) => readRow(row, defaultCode));
  // Rows the server cannot hold yet stay in the browser session of this draft, so that leaving the page loses nothing.
  const unfinishedKey = JSON.stringify(rows.filter((_, index) => problemsByRow[index]?.blank === false && (problemsByRow[index]?.problems.length ?? 0) > 0));
  useEffect(() => {
    writeSessionRows(id, JSON.parse(unfinishedKey) as Row[]);
  }, [id, unfinishedKey]);
  const goto = (target: IssueTarget): void => {
    let elementId: string | undefined;
    if (target.kind === 'field') elementId = target.id;
    if (target.kind === 'line') {
      const key = target.index < 0 ? sentKeys[0] : sentKeys[target.index];
      const position = rows.findIndex((row) => row.key === key);
      if (position >= 0) elementId = `line-${position}-${target.field}`;
    }
    const element = elementId === undefined ? null : document.getElementById(elementId);
    setPane('form');
    window.setTimeout(() => {
      element?.scrollIntoView({ block: 'center' });
      element?.focus();
    }, 0);
  };

  const errorCount = validation.data?.issues.filter((issue) => issue.severity === 'error').length ?? 0;
  const warnings = validation.data?.issues.filter((issue) => issue.severity === 'warning') ?? [];
  const unacknowledged = warnings.filter((issue) => !acknowledged.has(issue.id));
  // Acknowledgements of warnings that are gone are dropped: only what the server still raises can be acknowledged.
  const liveAcknowledged = useMemo(() => new Set([...acknowledged].filter((ack) => warnings.some((warning) => warning.id === ack))), [acknowledged, warnings]);
  const canOpenIssue = canIssue && canWrite && !unsaved && saveState === 'saved' && validation.data?.canIssue === true && unacknowledged.length === 0 && rows.length > 0;
  const reasonDisabled = !canIssue
    ? t('invoice.issue.noScope')
    : unsaved || saveState !== 'saved'
      ? t('invoice.issue.unsaved')
      : validation.data === undefined
        ? t('common.loading')
        : errorCount > 0
          ? t('invoice.issue.blocked', { count: errorCount })
          : unacknowledged.length > 0
            ? t('invoice.issue.unacknowledged', { count: unacknowledged.length })
            : rows.length === 0
              ? t('invoice.issue.noLines')
              : undefined;

  const discard = useMutation({
    mutationFn: () => callCommand('invoice.draft.discard', { id }),
    onSuccess: async () => {
      savedVersion.current = version.current;
      await client.invalidateQueries({ queryKey: ['command', 'invoice.list'] });
      await navigate({ to: '/invoices' });
    },
  });

  const stateText = saveState === 'saved' ? t('invoice.save.saved') : saveState === 'saving' ? t('invoice.save.saving') : saveState === 'error' ? t('invoice.save.error') : saveState === 'invalid' ? t('invoice.save.invalid') : t('invoice.save.dirty');
  const ratesCode = new Map((suggestion.data?.allowedCodes ?? []).map((code) => [code.key, localized(code.labels, locale) || code.key]));
  const warningCount = warnings.length;
  const gotoPanel = (): void => {
    const panel = document.getElementById('invoice-validation');
    setPane('form');
    window.setTimeout(() => {
      panel?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      document.getElementById('validation-title')?.focus();
    }, 0);
  };
  const recipient = recipientQuery.data?.contact;
  const issueIso = parseDateText(header.issueDate);
  const dueIso = parseDateText(header.dueDate);
  const dueDays = issueIso.ok && dueIso.ok ? String(daysBetweenIso(issueIso.iso, dueIso.iso)) : '';
  // The amount column takes the room the longest "USt … · brutto …" line needs, so that no amount is ever cut off or wrapped.
  const amountChars = Math.max(
    24,
    ...[...computed.values()].map((line) => t('invoice.line.result.vatGross', { tax: money(line.tax, doc.currency), gross: money(line.gross, doc.currency) }).length),
  );
  const hasPeriod = header.serviceTo.trim() !== '' || periodOpen;
  const kindHint = initial.number !== null ? t('invoice.kind.frozen') : header.kind === 'regular' ? undefined : t(`invoice.kind.hint.${header.kind}`);

  const form = (
    <div className={styles['sheet']}>
      {saveState === 'error' && (
        <div className="stack-sm">
          <Alert kind="error" title={t('invoice.save.error.title')}>
            <span>{t('invoice.save.error.body')}</span>
            <button type="button" className="btn" data-testid="save-retry" onClick={() => void save()}>
              {t('invoice.save.retry')}
            </button>
          </Alert>
          <ErrorNotice error={saveError} />
        </div>
      )}
      {restored > 0 && (
        <p className="muted" role="status" data-testid="restored-rows">
          {t('invoice.rows.restored', { count: restored })}
        </p>
      )}
      <div className={styles['kindRow']}>
        <fieldset className={styles['kindGroup']} data-testid="kind-group" aria-describedby={kindHint === undefined ? undefined : 'invoice-kind-hint'}>
          <legend>{t('invoice.kind.legend')}</legend>
          {KINDS.map((value) => (
            <label key={value} className={styles['segment']}>
              <input type="radio" name="invoiceKind" value={value} checked={header.kind === value} disabled={!canWrite || initial.number !== null} onChange={() => setKind(value)} />
              <span>{t(`invoice.kind.${value}`)}</span>
            </label>
          ))}
        </fieldset>
        {kindHint !== undefined && (
          <p className="hint" id="invoice-kind-hint" data-testid="kind-hint">
            {kindHint}
          </p>
        )}
      </div>
      <section className={styles['topRow']} aria-label={t('invoice.head')}>
        <div className={styles['recipient']} id="invoice-contact">
          <ContactPicker value={header.contactId} current={{ id: doc.contactId ?? '', name: doc.contactName }} onChange={(contactId) => setH({ contactId })} disabled={!canWrite} />
          {recipient !== undefined && (
            <address className={styles['address']} data-testid="recipient-address">
              {addressLines(recipient).map((line) => (
                <span key={line}>{line}</span>
              ))}
              {recipient.vatId !== null && <span className="mono">{recipient.vatId}</span>}
              <Link to="/contacts/$contactId" params={{ contactId: doc.contactId ?? '' }} className={styles['editContact']}>
                {t('invoice.recipient.edit')}
              </Link>
            </address>
          )}
        </div>
        <div className={styles['info']} aria-label={t('invoice.info')} role="group">
          <div className={styles['numberRow']}>
            <Field label={t('invoice.number')}>
              {(aria) => <input className="input" {...aria} aria-describedby={initial.reopened ? undefined : 'invoice-number-hint'} readOnly value={initial.reopened ? (initial.number ?? '') : (validation.data?.numberToBe ?? '–')} data-testid="number-to-be" />}
            </Field>
            <DateField id="invoice-issueDate" label={t('invoice.issueDate')} text={header.issueDate} onTextChange={(text) => setIssue(text)} required readOnly={!canWrite} />
            {!initial.reopened && (
              <div className="hint" id="invoice-number-hint">
                {t('invoice.number.hint')}
              </div>
            )}
          </div>
          {header.kind === 'advance' ? (
            <div className={styles['serviceBlock']} role="group" aria-labelledby="invoice-supply-title" data-testid="advance-supply">
              <p id="invoice-supply-title" className={styles['supplyTitle']}>
                {t('invoice.advance.supply')}
              </p>
              {!header.noSupply && (
                <>
                  <DateField id="invoice-serviceFrom" label={hasPeriod ? t('invoice.advance.serviceFromPeriod') : t('invoice.advance.serviceDate')} text={header.serviceFrom} onTextChange={(text) => setH({ serviceFrom: text })} required readOnly={!canWrite} />
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={hasPeriod}
                      disabled={!canWrite}
                      onChange={(event) => {
                        setPeriodOpen(event.target.checked);
                        if (!event.target.checked) setH({ serviceTo: '' });
                      }}
                    />
                    <span>{t('invoice.period')}</span>
                  </label>
                  {hasPeriod && <DateField id="invoice-serviceTo" label={t('invoice.advance.serviceTo')} text={header.serviceTo} onTextChange={(text) => setH({ serviceTo: text })} readOnly={!canWrite} />}
                </>
              )}
              <label className="check">
                <input type="checkbox" checked={header.noSupply} disabled={!canWrite} aria-describedby={header.noSupply ? 'invoice-noSupply-hint' : undefined} onChange={(event) => setH({ noSupply: event.target.checked })} data-testid="no-supply" />
                <span>{t('invoice.advance.noSupply')}</span>
              </label>
              {header.noSupply && (
                <div className="hint" id="invoice-noSupply-hint">
                  {t('invoice.advance.noSupply.hint')}
                </div>
              )}
            </div>
          ) : (
            <div className={styles['serviceBlock']}>
              <DateField id="invoice-serviceFrom" label={hasPeriod ? t('invoice.serviceFromPeriod') : t('invoice.serviceDate')} text={header.serviceFrom} onTextChange={(text) => setH({ serviceFrom: text })} required readOnly={!canWrite} />
              <label className="check">
                <input
                  type="checkbox"
                  checked={hasPeriod}
                  disabled={!canWrite}
                  onChange={(event) => {
                    setPeriodOpen(event.target.checked);
                    if (!event.target.checked) setH({ serviceTo: '' });
                  }}
                />
                <span>{t('invoice.period')}</span>
              </label>
              {hasPeriod && <DateField id="invoice-serviceTo" label={t('invoice.serviceTo')} text={header.serviceTo} onTextChange={(text) => setH({ serviceTo: text })} readOnly={!canWrite} />}
            </div>
          )}
          <div className={styles['dueBlock']}>
            <DateField id="invoice-dueDate" label={t('invoice.dueDate')} text={header.dueDate} onTextChange={(text) => setH({ dueDate: text, dueSource: 'date' })} readOnly={!canWrite} />
            <div className="field">
              <label htmlFor="invoice-paymentDays">
                <span className="visually-hidden">{t('invoice.paymentDays.prefix')} </span>
                {t('invoice.paymentDays.unit')}
              </label>
              <input
                id="invoice-paymentDays"
                className="input"
                inputMode="numeric"
                value={dueDays}
                disabled={!canWrite || !issueIso.ok}
                onChange={(event) => {
                  const days = Number(event.target.value);
                  if (/^\d{1,3}$/u.test(event.target.value.trim()) && issueIso.ok && days <= 365) setH({ dueDate: isoToInput(addDaysIso(issueIso.iso, days)), dueSource: 'date' });
                }}
              />
            </div>
          </div>
          <Field label={t('invoice.language')}>
            {(aria) => (
              <select className="select" {...aria} value={header.language} disabled={!canWrite} onChange={(event) => setH({ language: event.target.value as Header['language'] })}>
                <option value="de-AT">{t('invoice.language.de')}</option>
                <option value="en">{t('invoice.language.en')}</option>
              </select>
            )}
          </Field>
        </div>
      </section>

      <Field label={t('invoice.headerText')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.headerText} disabled={!canWrite} onChange={(event) => setH({ headerText: event.target.value })} maxLength={2000} />}</Field>

      <section className="stack" aria-labelledby="invoice-lines">
        <div className={styles['tableHead']}>
          <h2 id="invoice-lines" className="h3">
            {t('invoice.lines')}
          </h2>
          <fieldset className={styles['segmented']}>
            <legend className="visually-hidden">{t('invoice.priceMode')}</legend>
            {(['net', 'gross'] as const).map((value) => (
              <label key={value} className={styles['segment']}>
                <input type="radio" name="priceMode" checked={header.priceMode === value} disabled={!canWrite} onChange={() => setH({ priceMode: value })} />
                <span>{t(`invoice.priceMode.${value}.short`)}</span>
              </label>
            ))}
          </fieldset>
        </div>
        <p className="hint">{t(header.priceMode === 'net' ? 'invoice.priceMode.net.explain' : 'invoice.priceMode.gross.explain')}</p>
        <div className={styles['tableWrap']}>
          <table className={styles['lineTable']} data-testid="invoice-lines" style={{ '--amount-ch': amountChars } as CSSProperties}>
            <caption className="visually-hidden">{t('invoice.lines')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('invoice.view.pos')}</th>
                <th scope="col">{t('invoice.line.description')}</th>
                <th scope="col">{t('invoice.line.quantity')}</th>
                <th scope="col">{t('invoice.line.unit')}</th>
                <th scope="col">{t(header.priceMode === 'net' ? 'invoice.line.price.net.head' : 'invoice.line.price.gross.head')}</th>
                <th scope="col">{t('invoice.line.taxCode')}</th>
                <th scope="col">{t('invoice.line.discount')}</th>
                <th scope="col">{t('invoice.line.amount')}</th>
                <th scope="col">
                  <span className="visually-hidden">{t('invoice.line.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const entry = problemsByRow[index];
                const sent = sentKeys.includes(row.key);
                return (
                  <LineEditor
                    key={row.key}
                    row={row}
                    index={index}
                    count={rows.length}
                    computed={computed.get(row.key)}
                    problems={entry?.blank === true ? [] : (entry?.problems ?? [])}
                    unsaved={unsaved || !sent}
                    currency={doc.currency}
                    priceMode={header.priceMode}
                    suggestion={suggestion.data}
                    accounts={incomeAccounts}
                    disabled={!canWrite}
                    dragging={dragFrom === index}
                    onChange={(patch) => setRow(index, patch)}
                    onMove={(delta) => move(index, index + delta)}
                    onDuplicate={() => {
                      setRows((current) => {
                        const next = [...current];
                        next.splice(index + 1, 0, { ...row, key: blankRow().key });
                        return next;
                      });
                      touch();
                      window.setTimeout(() => document.getElementById(`line-${index + 1}-description`)?.focus(), 0);
                    }}
                    onRemove={() => {
                      setRows((current) => current.filter((_, position) => position !== index));
                      touch();
                    }}
                    onDragStart={() => setDragFrom(index)}
                    onDrop={() => {
                      if (dragFrom !== undefined) move(dragFrom, index);
                      setDragFrom(undefined);
                    }}
                  />
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted">
                    {t('invoice.lines.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <TaxSuggestionNote suggestion={suggestion.data} loading={suggestion.isPending && header.contactId !== ''} />
        <div className={styles['belowTable']}>
          <div>
            {canWrite && (
              <button
                type="button"
                className="btn"
                data-testid="add-line"
                onClick={() => {
                  setRows((current) => [...current, blankRow()]);
                  touch();
                  window.setTimeout(() => document.getElementById(`line-${rows.length}-description`)?.focus(), 0);
                }}
              >
                {t('invoice.line.add')}
              </button>
            )}
          </div>
          <section className={styles['totalsBox']} aria-labelledby="invoice-totals" data-testid="invoice-totals">
            <h3 id="invoice-totals" className="visually-hidden">
              {t('invoice.totals')}
            </h3>
            {unsaved ? (
              <p className="muted">{t('invoice.totals.pending')}</p>
            ) : (
              <dl className={styles['totals']}>
                {doc.totals.byRate.map((rate) => (
                  <div key={`${rate.taxCodeKey}`}>
                    <dt>{t('invoice.totals.rate', { rate: percentBp(rate.rateBp), code: ratesCode.get(rate.taxCodeKey) ?? rate.taxCodeKey })}</dt>
                    <dd>{t('invoice.totals.rateValue', { net: money(rate.net, doc.currency), tax: money(rate.tax, doc.currency) })}</dd>
                  </div>
                ))}
                <div>
                  <dt>{t('invoice.totals.net')}</dt>
                  <dd className="num">{money(doc.totals.net, doc.currency)}</dd>
                </div>
                <div>
                  <dt>{t('invoice.totals.tax')}</dt>
                  <dd className="num">{money(doc.totals.tax, doc.currency)}</dd>
                </div>
                <div className={styles['grand']}>
                  <dt>{t('invoice.totals.gross')}</dt>
                  <dd className="num" data-testid="total-gross">
                    {money(doc.totals.gross, doc.currency)}
                  </dd>
                </div>
              </dl>
            )}
          </section>
        </div>
      </section>

      {header.kind === 'final' && (
        <AdvanceSection
          finalId={id}
          contactId={header.contactId}
          selected={header.advanceIds}
          onChange={(advanceIds) => setH({ advanceIds })}
          plan={plan}
          planStale={planStale}
          grossTotal={doc.totals.gross}
          currency={doc.currency}
          disabled={!canWrite}
        />
      )}

      <Field label={t('invoice.footerText')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.footerText} disabled={!canWrite} onChange={(event) => setH({ footerText: event.target.value })} maxLength={2000} />}</Field>
      <Field label={t('invoice.paymentTerms')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.paymentTerms} disabled={!canWrite} onChange={(event) => setH({ paymentTerms: event.target.value })} maxLength={500} />}</Field>

      <div id="invoice-validation">
        <ValidationPanel
          validation={validation.data}
          stale={unsaved || validation.isFetching}
          acknowledged={liveAcknowledged}
          onToggle={(issueId) =>
            setAcknowledged((current) => {
              const next = new Set(current);
              if (!next.delete(issueId)) next.add(issueId);
              return next;
            })
          }
          onGo={goto}
          contactId={doc.contactId ?? ''}
          language={header.language}
          disabled={!canIssue}
        />
        {validation.isError && <ErrorNotice error={validation.error} />}
      </div>
    </div>
  );

  const bar = (
    <div className={styles['bar']} role="region" aria-label={t('invoice.bar')} data-testid="invoice-bar">
      <span className={styles['saveState']} role="status" data-testid="save-state" data-state={saveState}>
        {stateText}
      </span>
      <button type="button" className="btn btn-sm btn-quiet" onClick={gotoPanel} data-testid="bar-issues">
        {validation.data === undefined ? t('common.loading') : t('invoice.bar.issues', { errors: errorCount, warnings: warningCount })}
      </button>
      {reasonDisabled !== undefined && (
        <span id="issue-reason" className={`muted ${styles['reason']}`} data-testid="issue-reason">
          {reasonDisabled}
        </span>
      )}
      <span className={styles['spacer']} />
      {canWrite && !initial.reopened && (
        <button type="button" className="btn btn-sm" onClick={() => setDiscardOpen(true)}>
          {t('invoice.discard')}
        </button>
      )}
      <button type="button" className="btn btn-sm" aria-pressed={previewOn} aria-keyshortcuts="p" onClick={() => setPreviewOn(!previewOn)} data-testid="toggle-preview">
        {previewOn ? t('invoice.preview.hide') : t('invoice.preview.show')}
      </button>
      <button type="button" className="btn btn-primary" disabled={!canOpenIssue} onClick={() => setIssueOpen(true)} data-testid="open-issue" aria-describedby={reasonDisabled === undefined ? undefined : 'issue-reason'}>
        {initial.reopened ? t('reopen.issueAgain', { next: initial.revision + 1 }) : t('invoice.issue.button')}
      </button>
    </div>
  );

  return (
    <>
      {initial.reopened && detail !== undefined && (
        <div className={styles['bannerGap']}>
          <ReopenBanner detail={detail} doc={initial} />
        </div>
      )}
      <PageHeader title={initial.reopened ? (initial.number ?? t('invoice.edit.title')) : t('invoice.edit.title')} lead={<>{doc.contactName}<FromEstimate doc={doc} /></>} actions={<Link to="/invoices" className="btn btn-sm">{t('invoice.back')}</Link>} compact />
      <SplitView
        form={form}
        previewOn={previewOn}
        pane={pane}
        onPane={setPane}
        preview={<DocumentViewer fileId={`preview-${id}`} mimeType="application/pdf" fileName={t('invoice.preview.name')} url={`/api/invoices/${encodeURIComponent(id)}/preview.pdf`} version={previewVersion} defaultFit="width" />}
      />
      {bar}

      {issueOpen && validation.data !== undefined && (
        <IssueDialog
          doc={doc}
          plan={plan}
          validation={validation.data}
          acknowledged={[...liveAcknowledged]}
          onClose={() => setIssueOpen(false)}
          onIssued={async () => {
            savedVersion.current = version.current;
            await client.invalidateQueries({ queryKey: ['command', 'invoice.get'] });
            await client.invalidateQueries({ queryKey: ['command', 'invoice.list'] });
            await client.invalidateQueries({ queryKey: ['command', 'number_sequence.list'] });
            setIssueOpen(false);
          }}
        />
      )}
      <Dialog
        open={discardOpen}
        onClose={() => setDiscardOpen(false)}
        labelledBy="discard-title"
        footer={
          <div className="cluster">
            <button type="button" className="btn btn-danger" disabled={discard.isPending} onClick={() => discard.mutate()}>
              {t('invoice.discard.confirm')}
            </button>
            <button type="button" className="btn" onClick={() => setDiscardOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        }
      >
        <div className="stack">
          <h2 id="discard-title">{t('invoice.discard.title')}</h2>
          <p>{t('invoice.discard.body')}</p>
          {discard.error !== null && <ErrorNotice error={discard.error} />}
        </div>
      </Dialog>
    </>
  );
}

/** The resolver's suggestion with its reason, or - where the country module has no verified rule - the plain statement that the person must choose. */
export function TaxSuggestionNote({ suggestion, loading }: { suggestion: Suggestion | undefined; loading: boolean }) {
  const { t, locale } = useI18n();
  if (loading || suggestion === undefined) return null;
  const best = suggestion.suggestions.find((entry) => entry.isDefault) ?? suggestion.suggestions[0];
  if (best === undefined) {
    return (
      <Alert kind="warn" live={false} title={t('invoice.tax.none.title')}>
        <div className="stack-sm" data-testid="tax-none">
          <span>{suggestion.noSuggestionReason === null ? '' : localized(suggestion.noSuggestionReason, locale)}</span>
          <span>{t('invoice.tax.none.body')}</span>
        </div>
      </Alert>
    );
  }
  const label = suggestion.allowedCodes.find((code) => code.key === best.taxCodeKey);
  const labelText = label === undefined ? best.taxCodeKey : localized(label.labels, locale) || best.taxCodeKey;
  // The common case (a taxable domestic supply, nothing to note) is one calm line; anything else keeps the prominent notice.
  const common = best.isDefault && label?.category === 'taxable' && best.noteKeys.length === 0;
  const reasonText = localized(best.reason, locale);
  // The short form of the reason is what comes before the first colon ("Inlandsleistung"); all of it is behind "Warum?".
  const short = reasonText.includes(':') && reasonText.indexOf(':') < 48 ? reasonText.slice(0, reasonText.indexOf(':')) : reasonText;
  if (common) {
    return (
      <div className="tax-line" data-testid="tax-suggestion">
        <span>
          <strong>{t('invoice.tax.line.title')}</strong> {t('invoice.tax.line.text', { label: labelText })} · {short}
        </span>
        <details>
          <summary>{t('invoice.tax.line.why')}</summary>
          <p>{reasonText}</p>
          <p className="muted">{t('invoice.tax.suggested.note')}</p>
          <p className="muted">
            {best.source.citation}
            {best.source.reviewedByTaxAdvisor ? '' : ` · ${t('invoice.tax.line.unreviewed')}`}
          </p>
        </details>
      </div>
    );
  }
  return (
    <Alert kind="info" live={false} title={t('invoice.tax.suggested.title')}>
      <div className="stack-sm" data-testid="tax-suggestion">
        <span>
          <strong>{labelText}</strong>: {localized(best.reason, locale)}
        </span>
        <span className="muted">{t('invoice.tax.suggested.note')}</span>
      </div>
    </Alert>
  );
}

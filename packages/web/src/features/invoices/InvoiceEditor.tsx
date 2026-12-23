import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { addDaysIso, daysBetweenIso } from '../../lib/dates';
import { parseMoneyText } from '../../lib/moneyInput';
import { readStored, writeStored } from '../../lib/storage';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { FromEstimate } from '../estimates/FromEstimate';
import { localized } from '../contacts/model';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { AdvanceSection, PartDeductionSection } from './AdvanceSection';
import { InvoiceHeaderSection } from './InvoiceHeaderSection';
import { LayoutChoice } from '../layouts/LayoutChoice';
import { ScanToPayChoice } from './ScanToPayChoice';
import { useItemChoices } from '../items/model';
import { InvoiceLinesSection } from './InvoiceLinesSection';
import { headerOf, orNull, PREVIEW_KEY, readSessionRows, writeSessionRows, type Header, type SaveState } from './invoiceEditorState';
import { IssueDialog } from './IssueDialog';
import { ReopenBanner, type Detail } from './reopen';
import { SplitView } from './SplitView';
import { blankRow, readDocumentDiscount, readRow, rowFromLine, type Doc, type DocLine, type IssueTarget, type Kind, type Row } from './model';
import { ValidationPanel } from './ValidationPanel';
import styles from './Invoices.module.css';

export { TaxSuggestionNote } from './TaxSuggestionNote';

/**
 * The draft editor: the form on the left, the PDF as the server draws it on the right (fetched again, debounced, after each
 * successful save). Every change is saved by itself (the state is always visible); all arithmetic is the server's: the save
 * returns the computed lines and totals, and what is shown for a line or a total is that answer, never a calculation here.
 * A row the server cannot take yet (no description, an unreadable price, a tax code nobody chose where the country module has
 * no verified rule) stays on the screen, marked, and is kept out of the save until it is complete.
 */
export function InvoiceEditor({ doc: initial, detail }: { doc: Doc; detail?: Detail }) {
  const i18n = useI18n();
  const { t, money, locale } = i18n;
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('invoices:write');
  const canIssue = useCan('invoices:issue');
  const id = initial.id;

  const [doc, setDoc] = useState<Doc>(initial);
  const [header, setHeader] = useState<Header>(() => headerOf(initial, locale));
  const accounts = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const organizationProfile = useQuery(commandQuery('organization_profile.get', {}, 60_000));
  const itemChoices = useItemChoices();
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
  // The customer just chosen, until their reference is known (ADR-0071), and what may be replaced by it: nothing typed, or the reference of the customer before.
  const referenceFor = useRef<{ contactId: string; replaces: string } | null>(null);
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

  const latest = useRef({ header, rows, defaultCode, suggestionKnown, expectedSupply: doc.expectedSupply, layoutRef: doc.layoutRef ?? null });
  latest.current = { header, rows, defaultCode, suggestionKnown, expectedSupply: doc.expectedSupply, layoutRef: doc.layoutRef ?? null };
  const saving = useRef(false);
  const again = useRef(false);

  const save = useCallback(async (): Promise<void> => {
    if (saving.current) {
      again.current = true;
      return;
    }
    const { header: h, rows: current, defaultCode: code, suggestionKnown: known, expectedSupply, layoutRef: storedLayout } = latest.current;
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
    // A discount on the whole document belongs to ordinary invoices (ADR-0037): another kind sends none, which takes a stored one away.
    const discount = h.kind === 'regular' ? readDocumentDiscount(h.discountMode, h.discountText) : null;
    if (discount === undefined) {
      setSaveState('invalid');
      return;
    }
    // An ordinary invoice deducts advance invoices in parts (ADR-0047): the amounts as typed; with a discount on the whole document none are sent (the server refuses both).
    const deductionAmounts = h.advanceDeductions.map((choice) => (choice.amountText.trim() === '' ? ({ ok: true, minor: undefined } as const) : parseMoneyText(choice.amountText)));
    if (h.kind === 'regular' && h.discountText.trim() === '' && deductionAmounts.some((amount) => !amount.ok || (amount.minor !== undefined && amount.minor <= 0))) {
      setSaveState('invalid');
      return;
    }
    const advanceDeductions = h.advanceDeductions.map((choice, index) => {
      const amount = deductionAmounts[index];
      return { advanceInvoiceId: choice.advanceInvoiceId, ...(amount?.ok === true && amount.minor !== undefined && { amount: amount.minor }) };
    });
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
        contactPersonId: h.contactPersonId || null,
        buyerReference: orNull(h.buyerReference),
        issueDate: issue.iso,
        kind: h.kind,
        ...supply,
        ...(h.kind === 'final' && { advanceInvoiceIds: h.advanceIds }),
        ...(h.kind === 'regular' && { advanceDeductions: h.discountText.trim() === '' ? advanceDeductions : [] }),
        ...(h.dueSource === 'date' && { dueDate: h.dueDate.trim() === '' ? null : due.ok ? due.iso : null }),
        language: h.language,
        priceMode: h.priceMode,
        title: orNull(h.title),
        headerText: orNull(h.headerText),
        footerText: orNull(h.footerText),
        paymentTerms: orNull(h.paymentTerms),
        scanToPay: h.scanToPay,
        // Only a change is sent: a layout that was deleted since stays as it is until the person chooses another.
        ...(h.layoutRef !== storedLayout && { layoutRef: h.layoutRef }),
        discount,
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
      if (result.kind === 'final' || result.advanceDeductions.length > 0) await client.invalidateQueries({ queryKey: ['command', 'invoice.get'] });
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

  const setH = (patch: Partial<Header>): void => {
    setHeader((state) => ({ ...state, ...patch }));
    touch();
  };
  /** A new issue date moves the due date along, keeping the term (a number of days) the person has. */
  const setContact = (contactId: string): void => {
    if (contactId === latest.current.header.contactId) return;
    referenceFor.current = { contactId, replaces: recipientQuery.data?.contact.buyerReference ?? '' };
    setH({ contactId, contactPersonId: '' });
  };
  const chosenContact = recipientQuery.data?.contact;
  useEffect(() => {
    const wanted = referenceFor.current;
    if (wanted === null || chosenContact === undefined || chosenContact.id !== wanted.contactId) return;
    referenceFor.current = null;
    const typed = latest.current.header.buyerReference.trim();
    const next = chosenContact.buyerReference ?? '';
    if ((typed === '' || typed === wanted.replaces) && next !== typed) setH({ buyerReference: next });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenContact]);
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
      const next: Header = { ...state, kind, advanceIds: kind === 'final' ? state.advanceIds : [], advanceDeductions: kind === 'regular' ? state.advanceDeductions : [] };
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
    window.setTimeout(() => document.getElementById(`line-${to}-name`)?.focus(), 0);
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
  // An ordinary invoice that deducts advance invoices in parts has the same plan.
  const deducting = doc.kind === 'regular' && (doc.advanceDeductions.length > 0 || header.advanceDeductions.length > 0);
  const planQuery = useQuery({ ...commandQuery('invoice.get', { id }, 0), enabled: doc.kind === 'final' || deducting });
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
    const element = elementId === undefined ? null : (document.getElementById(elementId) ?? document.querySelector<HTMLElement>(`[data-field="${elementId}"]`));
    setPane('form');
    window.setTimeout(() => {
      element?.scrollIntoView({ block: 'center' });
      element?.focus();
    }, 0);
  };

  const errorCount = validation.data?.issues.filter((issue) => issue.severity === 'error').length ?? 0;
  // An advisory warning is shown and not acknowledged.
  const warnings = validation.data?.issues.filter((issue) => issue.severity === 'warning' && issue.advisory !== true) ?? [];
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
      <InvoiceHeaderSection
        doc={doc}
        initialNumber={initial.number}
        reopened={initial.reopened}
        header={header}
        canWrite={canWrite}
        hasPeriod={hasPeriod}
        kindHint={kindHint}
        recipient={recipient}
        numberToBe={validation.data?.numberToBe}
        issueDateOk={issueIso.ok}
        issueDateIso={issueIso.ok ? issueIso.iso : ''}
        dueDays={dueDays}
        setH={setH}
        setContact={setContact}
        setIssue={setIssue}
        setKind={setKind}
        setPeriodOpen={setPeriodOpen}
      />

      <TextField label={t('doc.title')} hint={t('doc.title.hint')} value={header.title} disabled={!canWrite} maxLength={200} onChange={(event) => setH({ title: event.target.value })} />

      <Field label={t('invoice.headerText')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.headerText} disabled={!canWrite} onChange={(event) => setH({ headerText: event.target.value })} maxLength={2000} />}</Field>

      <InvoiceLinesSection
        doc={doc}
        priceMode={header.priceMode}
        onPriceMode={(priceMode) => setH({ priceMode })}
        rows={rows}
        problemsByRow={problemsByRow}
        sentKeys={sentKeys}
        computed={computed}
        unsaved={unsaved}
        amountChars={amountChars}
        suggestion={suggestion.data}
        suggestionLoading={suggestion.isPending && header.contactId !== ''}
        incomeAccounts={incomeAccounts}
        items={itemChoices.items}
        itemsLoading={itemChoices.loading}
        canWrite={canWrite}
        dragFrom={dragFrom}
        ratesCode={ratesCode}
        discount={{
          show: header.kind === 'regular',
          mode: header.discountMode,
          text: header.discountText,
          invalid: readDocumentDiscount(header.discountMode, header.discountText) === undefined,
          onChange: (patch) => setH(patch),
        }}
        onRowChange={setRow}
        onMoveRow={move}
        onDuplicateRow={(index, duplicated) => {
          setRows((current) => {
            const next = [...current];
            next.splice(index + 1, 0, duplicated);
            return next;
          });
          touch();
          window.setTimeout(() => document.getElementById(`line-${index + 1}-name`)?.focus(), 0);
        }}
        onRemoveRow={(index) => {
          setRows((current) => current.filter((_, position) => position !== index));
          touch();
        }}
        onAddRow={() => {
          setRows((current) => [...current, blankRow()]);
          touch();
          window.setTimeout(() => document.getElementById(`line-${rows.length}-name`)?.focus(), 0);
        }}
        onDragStart={setDragFrom}
        onDropRow={(index) => {
          if (dragFrom !== undefined) move(dragFrom, index);
          setDragFrom(undefined);
        }}
      />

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

      {header.kind === 'regular' && (
        <PartDeductionSection
          contactId={header.contactId}
          invoiceId={id}
          choices={header.advanceDeductions}
          onChange={(advanceDeductions) => setH({ advanceDeductions })}
          plan={plan}
          planStale={planStale}
          grossTotal={doc.totals.gross}
          currency={doc.currency}
          discountSet={header.discountText.trim() !== ''}
          disabled={!canWrite}
        />
      )}

      <Field label={t('invoice.footerText')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.footerText} disabled={!canWrite} onChange={(event) => setH({ footerText: event.target.value })} maxLength={2000} />}</Field>
      <Field label={t('invoice.paymentTerms')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.paymentTerms} disabled={!canWrite} onChange={(event) => setH({ paymentTerms: event.target.value })} maxLength={500} />}</Field>
      {organizationProfile.data !== undefined && (
        <ScanToPayChoice
          choice={header.scanToPay}
          setting={organizationProfile.data.current?.scanToPay === true}
          hasIban={(organizationProfile.data.current?.iban ?? '') !== ''}
          currency={doc.currency}
          disabled={!canWrite}
          onChange={(scanToPay) => setH({ scanToPay })}
        />
      )}

      <LayoutChoice value={header.layoutRef} effectiveName={doc.effectiveLayout?.name ?? ''} source={doc.effectiveLayout?.source} reopened={initial.reopened} disabled={!canWrite} onChange={(layoutRef) => setH({ layoutRef })} />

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

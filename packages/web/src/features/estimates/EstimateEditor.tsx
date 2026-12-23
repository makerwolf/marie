import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type Locale } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { addDaysIso, daysBetweenIso } from '../../lib/dates';
import { readStored, writeStored } from '../../lib/storage';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { Field, TextField } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { ContactPersonChoice } from '../contacts/ContactPersonChoice';
import { ContactPicker } from '../contacts/ContactPicker';
import { addressLines, localized } from '../contacts/model';
import { TaxSuggestionNote } from '../invoices/InvoiceEditor';
import { useItemChoices } from '../items/model';
import { LineEditor } from '../invoices/LineEditor';
import { SplitView } from '../invoices/SplitView';
import { ValidationPanel } from '../invoices/ValidationPanel';
import { DiscountTotalsRows, DocumentDiscountField } from '../invoices/DocumentDiscount';
import { blankRow, discountFieldOf, readDocumentDiscount, readRow, restoreRows, rowFromLine, type DiscountMode, type Doc, type DocLine, type IssueTarget, type Row, type Validation } from '../invoices/model';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { LayoutChoice } from '../layouts/LayoutChoice';
import { EstimateIssueDialog } from './EstimateIssueDialog';
import { FromEstimate } from './FromEstimate';
import styles from '../invoices/Invoices.module.css';

type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'invalid';

interface Header {
  contactId: string;
  /** The contact person (ADR-0071); empty: none. */
  contactPersonId: string;
  issueDate: string;
  validUntil: string;
  /** `date`: the person set the validity (or changed the estimate date, which moves it): it goes to the server as it is; otherwise the server keeps the length. */
  validSource: 'date' | 'stored';
  language: 'de-AT' | 'en';
  priceMode: 'net' | 'gross';
  /** The title (ADR-0068): one line; empty is none. */
  title: string;
  headerText: string;
  footerText: string;
  paymentTerms: string;
  /** The discount on the whole document (ADR-0037): the unit and the text; an empty text is none. */
  discountMode: DiscountMode;
  discountText: string;
  /** The layout of the draft (ADR-0050 slice 5): null the standard, `marie_standard` or a layout id. */
  layoutRef: string | null;
}

function headerOf(doc: Doc, locale: Locale): Header {
  return {
    ...discountFieldOf(doc, locale),
    contactId: doc.contactId ?? '',
    contactPersonId: doc.contactPersonId ?? '',
    issueDate: isoToInput(doc.issueDate),
    validUntil: doc.validUntil === null ? '' : isoToInput(doc.validUntil),
    validSource: 'stored',
    language: doc.language,
    priceMode: doc.priceMode,
    title: doc.title ?? '',
    headerText: doc.headerText ?? '',
    footerText: doc.footerText ?? '',
    paymentTerms: doc.paymentTerms ?? '',
    layoutRef: doc.layoutRef ?? null,
  };
}

const PREVIEW_KEY = 'marie.estimate.preview';
const rowsKey = (estimateId: string): string => `marie.estimate.rows.${estimateId}`;

function readSessionRows(estimateId: string): Row[] {
  try {
    return restoreRows(JSON.parse(globalThis.sessionStorage.getItem(rowsKey(estimateId)) ?? '[]'));
  } catch {
    return [];
  }
}

function writeSessionRows(estimateId: string, rows: readonly Row[]): void {
  try {
    if (rows.length === 0) globalThis.sessionStorage.removeItem(rowsKey(estimateId));
    else globalThis.sessionStorage.setItem(rowsKey(estimateId), JSON.stringify(rows));
  } catch {
    // Session storage can be missing or full: the rows are then only on the screen.
  }
}

const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/**
 * The estimate draft editor, on the building blocks of the invoice editor: the form on the left, the PDF as the server draws it
 * on the right, every change saved by itself, all arithmetic the server's. An estimate has no service period and no due date,
 * but a validity ("Gültig bis") that may be empty.
 */
export function EstimateEditor({ doc: initial }: { doc: Doc }) {
  const i18n = useI18n();
  const { t, money, locale, percentBp } = i18n;
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('estimates:write');
  const canIssue = useCan('estimates:issue');
  const id = initial.id;

  const [doc, setDoc] = useState<Doc>(initial);
  const [header, setHeader] = useState<Header>(() => headerOf(initial, locale));
  const accounts = useQuery(commandQuery('account.list', { activeOnly: true }, 5 * 60_000));
  const itemChoices = useItemChoices();
  const incomeAccounts = useMemo(() => (accounts.data?.accounts ?? []).filter((account) => account.kind === 'income').map((account) => ({ id: account.id, name: account.name })), [accounts.data]);

  const issueParsed = parseDateText(header.issueDate);
  const suggestion = useQuery({
    ...commandQuery('invoice.tax_suggestion', { contactId: header.contactId, serviceTo: issueParsed.ok ? issueParsed.iso : initial.issueDate }, 0),
    enabled: header.contactId !== '',
  });
  const defaultCode = suggestion.data?.suggestions.find((entry) => entry.isDefault)?.taxCodeKey;
  const suggestionKnown = suggestion.data !== undefined;

  const [rows, setRows] = useState<Row[]>(() => {
    const first = initial.lines[0];
    const stored = initial.lines.map((line) => rowFromLine(line, locale, { taxCodeKey: first?.taxCodeKey, accountId: first?.accountId }));
    return [...stored, ...readSessionRows(initial.id)];
  });
  const [restored, setRestored] = useState(0);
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
  const [previewOn, setPreviewOnState] = useState<boolean>(() => {
    const stored = readStored(PREVIEW_KEY);
    return stored === 'on' ? true : stored === 'off' ? false : window.innerWidth >= 1500;
  });
  const setPreviewOn = useCallback((on: boolean) => {
    setPreviewOnState(on);
    writeStored(PREVIEW_KEY, on ? 'on' : 'off');
  }, []);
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

  useEffect(() => {
    const map = new Map<string, DocLine>();
    rows.forEach((row, index) => {
      const line = initial.lines[index];
      if (line !== undefined) map.set(row.key, line);
    });
    setComputed(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const latest = useRef({ header, rows, defaultCode, suggestionKnown, layoutRef: doc.layoutRef ?? null });
  latest.current = { header, rows, defaultCode, suggestionKnown, layoutRef: doc.layoutRef ?? null };
  const saving = useRef(false);
  const again = useRef(false);

  const save = useCallback(async (): Promise<void> => {
    if (saving.current) {
      again.current = true;
      return;
    }
    const { header: h, rows: current, defaultCode: code, suggestionKnown: known, layoutRef: storedLayout } = latest.current;
    const issue = parseDateText(h.issueDate);
    const until = parseDateText(h.validUntil);
    if (!issue.ok || h.contactId === '' || !known) {
      setSaveState('invalid');
      return;
    }
    if (h.validUntil.trim() !== '' && (!until.ok || until.iso < issue.iso)) {
      setSaveState('invalid');
      return;
    }
    const discount = readDocumentDiscount(h.discountMode, h.discountText);
    if (discount === undefined) {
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
      const result = await callCommand('estimate.draft.update', {
        id,
        contactId: h.contactId,
        contactPersonId: h.contactPersonId || null,
        issueDate: issue.iso,
        ...(h.validSource === 'date' && { validUntil: h.validUntil.trim() === '' ? null : until.ok ? until.iso : null }),
        language: h.language,
        priceMode: h.priceMode,
        title: orNull(h.title),
        headerText: orNull(h.headerText),
        footerText: orNull(h.footerText),
        paymentTerms: orNull(h.paymentTerms),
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
      await client.invalidateQueries({ queryKey: ['command', 'estimate.get'] });
      await client.invalidateQueries({ queryKey: ['command', 'estimate.list'] });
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
  /** A new estimate date moves the validity along, keeping its length. */
  const setIssue = (text: string): void => {
    const before = parseDateText(latest.current.header.issueDate);
    const after = parseDateText(text);
    const until = parseDateText(latest.current.header.validUntil);
    if (before.ok && after.ok && until.ok) setH({ issueDate: text, validUntil: isoToInput(addDaysIso(after.iso, daysBetweenIso(before.iso, until.iso))), validSource: 'date' });
    else setH({ issueDate: text });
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

  // What the server says about issuing: the estimate with its issues and the number to be, read again after each save.
  const check = useQuery({ ...commandQuery('estimate.get', { id }, 0), enabled: saveState === 'saved' || saveState === 'dirty' || saveState === 'saving' || saveState === 'invalid' });
  const validation = useMemo<Validation | undefined>(
    () =>
      check.data === undefined
        ? undefined
        : {
            issues: check.data.issues,
            canIssue: !check.data.issues.some((issue) => issue.severity === 'error'),
            requiredNotes: [],
            simplified: false,
            numberToBe: check.data.numberToBe ?? '',
            embeddedXml: true,
            xmlSkippedReason: null,
          },
    [check.data],
  );
  const unsaved = version.current !== savedVersion.current;
  const problemsByRow = rows.map((row) => readRow(row, defaultCode));
  const unfinishedKey = JSON.stringify(rows.filter((_, index) => problemsByRow[index]?.blank === false && (problemsByRow[index]?.problems.length ?? 0) > 0));
  useEffect(() => {
    writeSessionRows(id, JSON.parse(unfinishedKey) as Row[]);
  }, [id, unfinishedKey]);
  const goto = (target: IssueTarget): void => {
    let elementId: string | undefined;
    if (target.kind === 'field') elementId = target.id.replace('invoice-', 'estimate-');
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

  const errorCount = validation?.issues.filter((issue) => issue.severity === 'error').length ?? 0;
  const warnings = validation?.issues.filter((issue) => issue.severity === 'warning') ?? [];
  const unacknowledged = warnings.filter((issue) => !acknowledged.has(issue.id));
  const liveAcknowledged = useMemo(() => new Set([...acknowledged].filter((ack) => warnings.some((warning) => warning.id === ack))), [acknowledged, warnings]);
  const canOpenIssue = canIssue && canWrite && !unsaved && saveState === 'saved' && validation?.canIssue === true && unacknowledged.length === 0 && rows.length > 0;
  const reasonDisabled = !canIssue
    ? t('invoice.issue.noScope')
    : unsaved || saveState !== 'saved'
      ? t('invoice.issue.unsaved')
      : validation === undefined
        ? t('common.loading')
        : errorCount > 0
          ? t('invoice.issue.blocked', { count: errorCount })
          : unacknowledged.length > 0
            ? t('invoice.issue.unacknowledged', { count: unacknowledged.length })
            : rows.length === 0
              ? t('estimate.issue.noLines')
              : undefined;

  const discard = useMutation({
    mutationFn: () => callCommand('estimate.draft.discard', { id }),
    onSuccess: async () => {
      savedVersion.current = version.current;
      await client.invalidateQueries({ queryKey: ['command', 'estimate.list'] });
      await navigate({ to: '/estimates' });
    },
  });

  const stateText = saveState === 'saved' ? t('invoice.save.saved') : saveState === 'saving' ? t('invoice.save.saving') : saveState === 'error' ? t('invoice.save.error') : saveState === 'invalid' ? t('invoice.save.invalid') : t('invoice.save.dirty');
  const ratesCode = new Map((suggestion.data?.allowedCodes ?? []).map((code) => [code.key, localized(code.labels, locale) || code.key]));
  const gotoPanel = (): void => {
    const panel = document.getElementById('estimate-validation');
    setPane('form');
    window.setTimeout(() => {
      panel?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      document.getElementById('validation-title')?.focus();
    }, 0);
  };
  const recipient = recipientQuery.data?.contact;
  const amountChars = Math.max(24, ...[...computed.values()].map((line) => t('invoice.line.result.vatGross', { tax: money(line.tax, doc.currency), gross: money(line.gross, doc.currency) }).length));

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
      <section className={styles['topRow']} aria-label={t('estimate.head')}>
        <div className={styles['recipient']} id="estimate-contact">
          <ContactPicker value={header.contactId} current={{ id: doc.contactId ?? '', name: doc.contactName }} onChange={(contactId) => contactId !== header.contactId && setH({ contactId, contactPersonId: '' })} disabled={!canWrite} />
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
          <ContactPersonChoice contactId={header.contactId} value={header.contactPersonId} onChange={(contactPersonId) => setH({ contactPersonId })} disabled={!canWrite} />
        </div>
        <div className={styles['info']} aria-label={t('estimate.info')} role="group">
          <Field label={t('estimate.number')} hint={t('estimate.number.hint')}>
            {(aria) => <input className="input" {...aria} readOnly value={validation?.numberToBe ?? '–'} data-testid="number-to-be" />}
          </Field>
          <DateField id="estimate-issueDate" label={t('estimate.issueDate')} text={header.issueDate} onTextChange={(text) => setIssue(text)} required readOnly={!canWrite} />
          <div className={styles['dueBlock']}>
            <DateField
              id="estimate-validUntil"
              label={t('estimate.validUntil')}
              text={header.validUntil}
              onTextChange={(text) => setH({ validUntil: text, validSource: 'date' })}
              hint={t('estimate.validUntil.hint')}
              {...(issueParsed.ok && { min: issueParsed.iso })}
              readOnly={!canWrite}
            />
            {canWrite && header.validUntil.trim() !== '' && (
              <div>
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => setH({ validUntil: '', validSource: 'date' })} data-testid="clear-valid-until">
                  {t('estimate.validUntil.clear')}
                </button>
              </div>
            )}
          </div>
          <Field label={t('estimate.language')}>
            {(aria) => (
              <select className="select" {...aria} value={header.language} disabled={!canWrite} onChange={(event) => setH({ language: event.target.value as Header['language'] })}>
                <option value="de-AT">{t('invoice.language.de')}</option>
                <option value="en">{t('invoice.language.en')}</option>
              </select>
            )}
          </Field>
        </div>
      </section>

      <TextField label={t('doc.title')} hint={t('doc.title.hint')} value={header.title} disabled={!canWrite} maxLength={200} onChange={(event) => setH({ title: event.target.value })} />

      <Field label={t('invoice.headerText')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.headerText} disabled={!canWrite} onChange={(event) => setH({ headerText: event.target.value })} maxLength={2000} />}</Field>

      <section className="stack" aria-labelledby="estimate-lines">
        <div className={styles['tableHead']}>
          <h2 id="estimate-lines" className="h3">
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
          <table className={styles['lineTable']} data-testid="estimate-lines" style={{ '--amount-ch': amountChars } as CSSProperties}>
            <caption className="visually-hidden">{t('invoice.lines')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('invoice.view.pos')}</th>
                <th scope="col">{t('invoice.line.name')}</th>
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
                    items={itemChoices.items}
                    itemsLoading={itemChoices.loading}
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
                      window.setTimeout(() => document.getElementById(`line-${index + 1}-name`)?.focus(), 0);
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
                  window.setTimeout(() => document.getElementById(`line-${rows.length}-name`)?.focus(), 0);
                }}
              >
                {t('invoice.line.add')}
              </button>
            )}
            {(canWrite || header.discountText.trim() !== '') && (
              <DocumentDiscountField
                idPrefix="estimate"
                mode={header.discountMode}
                text={header.discountText}
                currency={doc.currency}
                priceMode={header.priceMode}
                disabled={!canWrite}
                invalid={readDocumentDiscount(header.discountMode, header.discountText) === undefined}
                onChange={(patch) => setH(patch)}
              />
            )}
          </div>
          <section className={styles['totalsBox']} aria-labelledby="estimate-totals" data-testid="estimate-totals">
            <h3 id="estimate-totals" className="visually-hidden">
              {t('invoice.totals')}
            </h3>
            {unsaved ? (
              <p className="muted">{t('invoice.totals.pending')}</p>
            ) : (
              <dl className={styles['totals']}>
                <DiscountTotalsRows doc={doc} />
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

      <Field label={t('invoice.footerText')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.footerText} disabled={!canWrite} onChange={(event) => setH({ footerText: event.target.value })} maxLength={2000} />}</Field>
      <Field label={t('invoice.paymentTerms')}>{(aria) => <textarea className={`input ${styles['grow']}`} rows={1} {...aria} value={header.paymentTerms} disabled={!canWrite} onChange={(event) => setH({ paymentTerms: event.target.value })} maxLength={500} />}</Field>
      <LayoutChoice value={header.layoutRef} effectiveName={doc.effectiveLayout?.name ?? ''} source={doc.effectiveLayout?.source} reopened={false} disabled={!canWrite} onChange={(layoutRef) => setH({ layoutRef })} />

      <div id="estimate-validation">
        <ValidationPanel
          validation={validation}
          stale={unsaved || check.isFetching}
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
        {check.isError && <ErrorNotice error={check.error} />}
      </div>
    </div>
  );

  const bar = (
    <div className={styles['bar']} role="region" aria-label={t('estimate.bar')} data-testid="estimate-bar">
      <span className={styles['saveState']} role="status" data-testid="save-state" data-state={saveState}>
        {stateText}
      </span>
      <button type="button" className="btn btn-sm btn-quiet" onClick={gotoPanel} data-testid="bar-issues">
        {validation === undefined ? t('common.loading') : t('invoice.bar.issues', { errors: errorCount, warnings: warnings.length })}
      </button>
      {reasonDisabled !== undefined && (
        <span id="issue-reason" className={`muted ${styles['reason']}`} data-testid="issue-reason">
          {reasonDisabled}
        </span>
      )}
      <span className={styles['spacer']} />
      {canWrite && (
        <button type="button" className="btn btn-sm" onClick={() => setDiscardOpen(true)}>
          {t('invoice.discard')}
        </button>
      )}
      <button type="button" className="btn btn-sm" aria-pressed={previewOn} aria-keyshortcuts="p" onClick={() => setPreviewOn(!previewOn)} data-testid="toggle-preview">
        {previewOn ? t('invoice.preview.hide') : t('invoice.preview.show')}
      </button>
      <button type="button" className="btn btn-primary" disabled={!canOpenIssue} onClick={() => setIssueOpen(true)} data-testid="open-issue" aria-describedby={reasonDisabled === undefined ? undefined : 'issue-reason'}>
        {t('estimate.issue.button')}
      </button>
    </div>
  );

  return (
    <>
      <PageHeader
        title={t('estimate.edit.title')}
        lead={
          <>
            {doc.contactName}
            <FromEstimate doc={doc} />
          </>
        }
        actions={<Link to="/estimates" className="btn btn-sm">{t('estimate.back')}</Link>}
        compact
      />
      <SplitView
        form={form}
        previewOn={previewOn}
        pane={pane}
        onPane={setPane}
        preview={<DocumentViewer fileId={`preview-${id}`} mimeType="application/pdf" fileName={t('estimate.preview.name')} url={`/api/estimates/${encodeURIComponent(id)}/preview.pdf`} version={previewVersion} defaultFit="width" />}
      />
      {bar}

      {issueOpen && validation !== undefined && (
        <EstimateIssueDialog
          doc={doc}
          numberToBe={validation.numberToBe ?? ''}
          issues={validation.issues}
          acknowledged={[...liveAcknowledged]}
          onClose={() => setIssueOpen(false)}
          onIssued={async () => {
            savedVersion.current = version.current;
            await client.invalidateQueries({ queryKey: ['command', 'estimate.get'] });
            await client.invalidateQueries({ queryKey: ['command', 'estimate.list'] });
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

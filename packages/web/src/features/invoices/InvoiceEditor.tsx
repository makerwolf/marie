import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n } from '../../i18n';
import { isoToInput, parseDateText } from '../../lib/dateInput';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { DateField } from '../../ui/DateField';
import { Dialog } from '../../ui/Dialog';
import { Field } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { ContactPicker } from '../contacts/ContactPicker';
import { localized } from '../contacts/model';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { IssueDialog } from './IssueDialog';
import { LineEditor } from './LineEditor';
import { blankRow, readRow, rowFromLine, type Doc, type DocLine, type IssueTarget, type Row, type Suggestion } from './model';
import { ValidationPanel } from './ValidationPanel';
import styles from './Invoices.module.css';

type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'invalid';

interface Header {
  contactId: string;
  issueDate: string;
  serviceFrom: string;
  serviceTo: string;
  dueDate: string;
  paymentDays: string;
  /** Which of the two the person edited last: the server follows the term, or takes the date as it is. */
  dueSource: 'days' | 'date' | 'stored';
  language: 'de-AT' | 'en';
  priceMode: 'net' | 'gross';
  headerText: string;
  footerText: string;
  paymentTerms: string;
}

function headerOf(doc: Doc): Header {
  return {
    contactId: doc.contactId,
    issueDate: isoToInput(doc.issueDate),
    serviceFrom: isoToInput(doc.serviceFrom),
    serviceTo: doc.serviceTo === doc.serviceFrom ? '' : isoToInput(doc.serviceTo),
    dueDate: doc.dueDate === null ? '' : isoToInput(doc.dueDate),
    paymentDays: '',
    dueSource: 'stored',
    language: doc.language,
    priceMode: doc.priceMode,
    headerText: doc.headerText ?? '',
    footerText: doc.footerText ?? '',
    paymentTerms: doc.paymentTerms ?? '',
  };
}

const orNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

/**
 * The draft editor: the form on the left, the PDF as the server draws it on the right (fetched again, debounced, after each
 * successful save). Every change is saved by itself (the state is always visible); all arithmetic is the server's: the save
 * returns the computed lines and totals, and what is shown for a line or a total is that answer, never a calculation here.
 * A row the server cannot take yet (no description, an unreadable price, a tax code nobody chose where the country module has
 * no verified rule) stays on the screen, marked, and is kept out of the save until it is complete.
 */
export function InvoiceEditor({ doc: initial }: { doc: Doc }) {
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
    return initial.lines.map((line) => rowFromLine(line, locale, { taxCodeKey: first?.taxCodeKey, accountId: first?.accountId }));
  });
  const [computed, setComputed] = useState<ReadonlyMap<string, DocLine>>(() => new Map());
  const [sentKeys, setSentKeys] = useState<readonly string[]>(() => rows.map((row) => row.key));
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [saveError, setSaveError] = useState<unknown>(undefined);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [pane, setPane] = useState<'form' | 'preview'>('form');
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  const [issueOpen, setIssueOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | undefined>(undefined);
  const version = useRef(0);
  const savedVersion = useRef(0);
  const [, force] = useState(0);
  const touch = useCallback(() => {
    version.current += 1;
    force((n) => n + 1);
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

  const latest = useRef({ header, rows, defaultCode, suggestionKnown });
  latest.current = { header, rows, defaultCode, suggestionKnown };
  const saving = useRef(false);
  const again = useRef(false);

  const save = useCallback(async (): Promise<void> => {
    if (saving.current) {
      again.current = true;
      return;
    }
    const { header: h, rows: current, defaultCode: code, suggestionKnown: known } = latest.current;
    const issue = parseDateText(h.issueDate);
    const from = parseDateText(h.serviceFrom);
    const to = h.serviceTo.trim() === '' ? from : parseDateText(h.serviceTo);
    const due = parseDateText(h.dueDate);
    if (!issue.ok || !from.ok || !to.ok || h.contactId === '' || !known) {
      setSaveState('invalid');
      return;
    }
    const days = h.paymentDays.trim() === '' ? undefined : Number(h.paymentDays);
    if (h.dueSource === 'days' && (days === undefined || !Number.isInteger(days) || days < 0 || days > 365)) {
      setSaveState('invalid');
      return;
    }
    if (h.dueSource === 'date' && h.dueDate.trim() !== '' && !due.ok) {
      setSaveState('invalid');
      return;
    }
    const read = current.map((row) => ({ row, read: readRow(row, code) }));
    const sendable = read.filter((entry) => entry.read.input !== undefined);
    const started = version.current;
    saving.current = true;
    setSaveState('saving');
    try {
      const result = await callCommand('invoice.draft.update', {
        id,
        contactId: h.contactId,
        issueDate: issue.iso,
        serviceFrom: from.iso,
        serviceTo: to.iso,
        ...(h.dueSource === 'days' && days !== undefined && { paymentDays: days }),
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
      if (h.dueSource === 'days') setHeader((state) => ({ ...state, dueDate: result.dueDate === null ? '' : isoToInput(result.dueDate) }));
      savedVersion.current = started;
      setSaveError(undefined);
      setSaveState(version.current === started ? 'saved' : 'dirty');
      setPreviewVersion((value) => value + 1);
      await client.invalidateQueries({ queryKey: ['command', 'invoice.validate'] });
      await client.invalidateQueries({ queryKey: ['command', 'invoice.list'] });
    } catch (error) {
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

  // Autosave: shortly after the last change.
  useEffect(() => {
    if (version.current === savedVersion.current || !canWrite) return;
    const timer = setTimeout(() => void save(), 800);
    return () => clearTimeout(timer);
  });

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

  const validation = useQuery({ ...commandQuery('invoice.validate', { id }, 0), enabled: saveState === 'saved' || saveState === 'dirty' || saveState === 'saving' || saveState === 'invalid' });
  const unsaved = version.current !== savedVersion.current;
  const problemsByRow = rows.map((row) => readRow(row, defaultCode));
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

  return (
    <>
      <PageHeader
        title={t('invoice.edit.title')}
        lead={doc.contactName}
        actions={
          <>
            <span className={styles['saveState']} role="status" data-testid="save-state" data-state={saveState}>
              {stateText}
            </span>
            <Link to="/invoices" className="btn btn-sm">
              {t('invoice.back')}
            </Link>
          </>
        }
      />
      <div role="tablist" aria-label={t('invoice.panes')} className={styles['paneTabs']}>
        {(['form', 'preview'] as const).map((value) => (
          <button key={value} type="button" role="tab" id={`invoice-tab-${value}`} aria-selected={pane === value} aria-controls={`invoice-pane-${value}`} tabIndex={pane === value ? 0 : -1} className={styles['paneTab']} data-active={pane === value} onClick={() => setPane(value)}>
            {t(`invoice.pane.${value}`)}
          </button>
        ))}
      </div>
      <div className={styles['editor']}>
        <div id="invoice-pane-form" role="tabpanel" aria-labelledby="invoice-tab-form" className={styles['formPane']} data-active={pane === 'form'}>
          <div className="stack-lg">
            {saveState === 'error' && (
              <div className="stack-sm">
                <Alert kind="error" title={t('invoice.save.error.title')}>
                  <span>{t('invoice.save.error.body')}</span>
                </Alert>
                <ErrorNotice error={saveError} />
              </div>
            )}
            <section className="card stack" aria-labelledby="invoice-head">
              <h2 id="invoice-head" className="h3">
                {t('invoice.head')}
              </h2>
              <div id="invoice-contact">
                <ContactPicker value={header.contactId} current={{ id: doc.contactId, name: doc.contactName }} onChange={(contactId) => setH({ contactId })} disabled={!canWrite} />
              </div>
              <div className="cluster">
                <DateField id="invoice-issueDate" label={t('invoice.issueDate')} text={header.issueDate} onTextChange={(text) => setH({ issueDate: text })} required readOnly={!canWrite} />
                <DateField id="invoice-serviceFrom" label={t('invoice.serviceFrom')} text={header.serviceFrom} onTextChange={(text) => setH({ serviceFrom: text })} required readOnly={!canWrite} hint={t('invoice.service.hint')} />
                <DateField label={t('invoice.serviceTo')} text={header.serviceTo} onTextChange={(text) => setH({ serviceTo: text })} readOnly={!canWrite} />
              </div>
              <div className="cluster">
                <DateField id="invoice-dueDate" label={t('invoice.dueDate')} text={header.dueDate} onTextChange={(text) => setH({ dueDate: text, dueSource: 'date', paymentDays: '' })} readOnly={!canWrite} hint={t('invoice.dueDate.hint')} />
                <div className="field">
                  <label htmlFor="invoice-paymentDays">{t('invoice.paymentDays')}</label>
                  <input id="invoice-paymentDays" className="input" inputMode="numeric" value={header.paymentDays} disabled={!canWrite} onChange={(event) => setH({ paymentDays: event.target.value, dueSource: 'days' })} style={{ maxWidth: '7rem' }} />
                  <div className="hint">{t('invoice.paymentDays.hint')}</div>
                </div>
              </div>
              <div className="cluster">
                <Field label={t('invoice.language')} hint={t('invoice.language.hint')}>
                  {(aria) => (
                    <select className="select" {...aria} value={header.language} disabled={!canWrite} onChange={(event) => setH({ language: event.target.value as Header['language'] })}>
                      <option value="de-AT">{t('invoice.language.de')}</option>
                      <option value="en">{t('invoice.language.en')}</option>
                    </select>
                  )}
                </Field>
                <fieldset>
                  <legend>{t('invoice.priceMode')}</legend>
                  <div className="stack-sm">
                    {(['net', 'gross'] as const).map((value) => (
                      <label key={value} className="choice">
                        <input type="radio" name="priceMode" checked={header.priceMode === value} disabled={!canWrite} onChange={() => setH({ priceMode: value })} />
                        <span>{t(`invoice.priceMode.${value}`)}</span>
                      </label>
                    ))}
                  </div>
                  <p className="hint">{t(header.priceMode === 'net' ? 'invoice.priceMode.net.explain' : 'invoice.priceMode.gross.explain')}</p>
                </fieldset>
              </div>
              <Field label={t('invoice.headerText')} hint={t('invoice.headerText.hint')}>
                {(aria) => <textarea className="input" rows={3} {...aria} value={header.headerText} disabled={!canWrite} onChange={(event) => setH({ headerText: event.target.value })} maxLength={2000} />}
              </Field>
              <Field label={t('invoice.footerText')}>
                {(aria) => <textarea className="input" rows={3} {...aria} value={header.footerText} disabled={!canWrite} onChange={(event) => setH({ footerText: event.target.value })} maxLength={2000} />}
              </Field>
              <Field label={t('invoice.paymentTerms')} hint={t('invoice.paymentTerms.hint')}>
                {(aria) => <textarea className="input" rows={2} {...aria} value={header.paymentTerms} disabled={!canWrite} onChange={(event) => setH({ paymentTerms: event.target.value })} maxLength={500} />}
              </Field>
            </section>

            <section className="stack" aria-labelledby="invoice-lines">
              <h2 id="invoice-lines" className="h3">
                {t('invoice.lines')}
              </h2>
              <TaxSuggestionNote suggestion={suggestion.data} loading={suggestion.isPending && header.contactId !== ''} />
              {rows.length === 0 && <p className="muted">{t('invoice.lines.empty')}</p>}
              <ol className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }} data-testid="invoice-lines">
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
              </ol>
              {canWrite && (
                <div>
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
                </div>
              )}
              <section className="card stack-sm" aria-labelledby="invoice-totals" data-testid="invoice-totals">
                <h3 id="invoice-totals" className="h3">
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
            </section>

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
              contactId={doc.contactId}
              language={header.language}
              disabled={!canIssue}
            />
            {validation.isError && <ErrorNotice error={validation.error} />}

            <div className="cluster">
              <button type="button" className="btn btn-primary" disabled={!canOpenIssue} onClick={() => setIssueOpen(true)} data-testid="open-issue" aria-describedby={reasonDisabled === undefined ? undefined : 'issue-reason'}>
                {t('invoice.issue.button')}
              </button>
              {canWrite && (
                <button type="button" className="btn" onClick={() => setDiscardOpen(true)}>
                  {t('invoice.discard')}
                </button>
              )}
              {reasonDisabled !== undefined && (
                <span id="issue-reason" className="muted" data-testid="issue-reason">
                  {reasonDisabled}
                </span>
              )}
            </div>
          </div>
        </div>

        <div id="invoice-pane-preview" role="tabpanel" aria-labelledby="invoice-tab-preview" className={styles['previewPane']} data-active={pane === 'preview'} aria-label={t('invoice.pane.preview')}>
          <DocumentViewer fileId={`preview-${id}`} mimeType="application/pdf" fileName={t('invoice.preview.name')} url={`/api/invoices/${encodeURIComponent(id)}/preview.pdf`} version={previewVersion} />
        </div>
      </div>

      {issueOpen && validation.data !== undefined && (
        <IssueDialog
          doc={doc}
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
  return (
    <Alert kind="info" live={false} title={t('invoice.tax.suggested.title')}>
      <div className="stack-sm" data-testid="tax-suggestion">
        <span>
          <strong>{label === undefined ? best.taxCodeKey : localized(label.labels, locale) || best.taxCodeKey}</strong>: {localized(best.reason, locale)}
        </span>
        <span className="muted">{t('invoice.tax.suggested.note')}</span>
      </div>
    </Alert>
  );
}

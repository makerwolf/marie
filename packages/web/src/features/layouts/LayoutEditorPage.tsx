import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { readStored, writeStored } from '../../lib/storage';
import { callCommand } from '../../api/client';
import { ApiError } from '../../api/errors';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type MessageKey } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { PageHeader } from '../../ui/PageHeader';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { AccordionContext, CheckInput, Group } from './controls';
import { RULER_PX } from './GuideLayer';
import { LayoutFrames } from './LayoutFrames';
import { LayoutPanel } from './LayoutPanel';
import { deviationColumns, errorsOf, extrasOf, guidesOf, layoutData, problemWords, sameWorking, warningsOf, workingOf, type LayoutDetail, type LayoutOptions, type Working } from './model';
import { headingIdOf, marksOf, sectionOfFrame, sectionOfPath, type FrameRef, type SectionId, type Selection } from './sections';
import { useLayoutPreview } from './useLayoutPreview';
import styles from './Layouts.module.css';

const SAMPLE_KEY = 'short';
/** Whether the preview is the real PDF (per browser); off is the fast preview. */
export const PDF_PREVIEW_KEY = 'marie.layouts.pdfPreview';
/** From this width the panel and the preview stand side by side (as in Layouts.module.css); below it there is no dragging. */
const WIDE_QUERY = '(min-width: 56rem)';

function useWide(): boolean {
  const read = (): boolean => typeof globalThis.matchMedia !== 'function' || globalThis.matchMedia(WIDE_QUERY).matches;
  const [wide, setWide] = useState(read);
  useEffect(() => {
    if (typeof globalThis.matchMedia !== 'function') return;
    const query = globalThis.matchMedia(WIDE_QUERY);
    const on = (): void => setWide(query.matches);
    on();
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, []);
  return wide;
}

/** Whether a point of the preview is a free spot: not a frame, not a control of the viewer. */
const onFreeSpot = (target: EventTarget): boolean => target instanceof Element && target.closest('[data-element], [data-guide-ui], button, a, input, select, textarea') === null;

/** Asks before a layout with changes that are not applied is left (another page, closing the tab). */
function LeaveGuard({ dirty }: { dirty: boolean }) {
  const { t } = useI18n();
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useBlocker({ shouldBlockFn: () => dirtyRef.current, enableBeforeUnload: () => dirtyRef.current, withResolver: true });
  return (
    <Dialog open={blocker.status === 'blocked'} onClose={() => blocker.reset?.()} labelledBy="layout-leave-title">
      <div className="stack">
        <h2 id="layout-leave-title">{t('layouts.leave.title')}</h2>
        <p>{t('layouts.leave.body')}</p>
        <div className="cluster">
          <button type="button" className="btn btn-primary" onClick={() => blocker.reset?.()}>
            {t('layouts.leave.stay')}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => blocker.proceed?.()} data-testid="layout-leave-discard">
            {t('layouts.leave.discard')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function LayoutEditorPage({ layoutId }: { layoutId: string }) {
  const { t } = useI18n();
  const detail = useQuery(commandQuery('layout.get', { id: layoutId }, 0));
  const options = useQuery(commandQuery('layout.options', {}, 5 * 60_000));
  const back = (
    <Link to="/settings/layouts" className="btn btn-sm">
      {t('layouts.backToList')}
    </Link>
  );
  if (detail.isError) {
    return (
      <>
        <PageHeader title={t('layouts.title')} actions={back} />
        <ErrorNotice error={detail.error} />
      </>
    );
  }
  if (options.isError) {
    return (
      <>
        <PageHeader title={t('layouts.title')} actions={back} />
        <ErrorNotice error={options.error} />
      </>
    );
  }
  if (detail.data === undefined || options.data === undefined) {
    return (
      <>
        <PageHeader title={t('layouts.title')} actions={back} />
        <p role="status" className="muted">
          {t('layouts.editor.loading')}
        </p>
      </>
    );
  }
  return <Editor key={layoutId} detail={detail.data} options={options.data} back={back} />;
}

function Editor({ detail, options, back }: { detail: LayoutDetail; options: LayoutOptions; back: ReactNode }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const client = useQueryClient();
  const navigate = useNavigate();
  const canWrite = useCan('invoices:write');
  const layoutId = detail.id ?? detail.key ?? '';
  const baseline: Working = workingOf(detail);
  const [edits, setEdits] = useState<Working | undefined>(undefined);
  const [sample, setSample] = useState<string>(options.samples.includes(SAMPLE_KEY) ? SAMPLE_KEY : (options.samples[0] ?? SAMPLE_KEY));
  const [savedNo, setSavedNo] = useState<number | undefined>(undefined);
  const wide = useWide();
  const [showFrames, setShowFrames] = useState(true);
  const [pdfPreview, setPdfPreviewState] = useState<boolean>(() => readStored(PDF_PREVIEW_KEY) === 'on');
  const setPdfPreview = (on: boolean): void => {
    setPdfPreviewState(on);
    writeStored(PDF_PREVIEW_KEY, on ? 'on' : 'off');
  };
  // Whether the guides show on the page (a view setting of the editor, not saved; it is also what they snap by).
  const [showGuides, setShowGuides] = useState(true);
  const [live, setLive] = useState(false);
  const [kind, setKind] = useState('');
  // One selection for the page and the panel: the open section (at most one) and, when a frame was chosen, that frame.
  const [selection, setSelection] = useState<Selection | undefined>(undefined);
  const focusAfter = useRef<SectionId | undefined>(undefined);
  const pressedOnBlank = useRef(false);
  const reveal = useCallback((section: SectionId, frame?: FrameRef, focus = false): void => {
    focusAfter.current = focus ? section : undefined;
    setSelection({ section, ...(frame !== undefined && { frame }) });
  }, []);
  const clear = useCallback((): void => {
    focusAfter.current = undefined;
    setSelection(undefined);
  }, []);
  const toggle = useCallback((section: SectionId): void => {
    focusAfter.current = undefined;
    setSelection((current) => (current?.section === section ? undefined : { section }));
  }, []);
  // A guide chosen on the page (or in the list): the section opens and its row is highlighted; `undefined` takes the choice back and leaves the section open.
  const selectGuide = useCallback((index: number | undefined, focus: boolean): void => {
    focusAfter.current = focus && index !== undefined ? 'guides' : undefined;
    setSelection((current) => (index === undefined ? (current?.guide === undefined ? current : { section: 'guides' }) : { section: 'guides', guide: index }));
  }, []);
  const chooseKind = (next: string): void => {
    setKind(next);
    // A kind has its own table columns only: that section opens.
    if (next !== '') reveal('table');
  };
  const working = edits ?? baseline;
  const dirty = edits !== undefined && !sameWorking(edits, baseline);
  const readOnly = detail.builtIn || !canWrite;
  const change = (next: Working): void => {
    setSavedNo(undefined);
    setEdits(sameWorking(next, baseline) ? undefined : next);
  };

  const preview = useLayoutPreview({ layout: working.layout, logoFileId: working.logoFileId, letterPaperFileId: working.letterPaperFileId, letterPaperFollowingFileId: working.letterPaperFollowingFileId, extraImageFileIds: working.extraImageFileIds, sample, language: locale === 'en' ? 'en' : 'de', documentKind: kind, enabled: true, immediate: live, fast: !pdfPreview });
  const problems = preview.problems;
  const errors = errorsOf(problems);
  const hints = warningsOf(problems);
  const extraIds = extrasOf(working.layout).map((extra) => extra.id);
  const marks = useMemo(() => marksOf(problems, extraIds), [problems, extraIds.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const accordion = useMemo(() => ({ open: selection?.section, onToggle: toggle, marks }), [selection?.section, toggle, marks]);

  // The open section comes into view in the panel, and a choice made by a click or from a list also takes the focus to its heading.
  const openSection = selection?.section;
  const shownSection = useRef<SectionId | undefined>(undefined);
  useEffect(() => {
    const opened = shownSection.current;
    shownSection.current = openSection;
    if (openSection === undefined) return;
    // Choosing another guide in a section that is open already (a row got the focus) does not take the panel to its heading.
    if (selection?.guide !== undefined && opened === openSection && focusAfter.current !== openSection) return;
    const heading = document.getElementById(headingIdOf(openSection));
    // Only the panel scrolls (never the page: the preview would move under the pointer while a frame is clicked). Where the panel does not scroll by itself (a narrow window), the focus brings the heading into view.
    const scroller = heading?.closest<HTMLElement>('[data-panel-scroll]');
    const inner = scroller !== null && scroller !== undefined && scroller.scrollHeight > scroller.clientHeight;
    if (heading !== null && heading !== undefined && inner) scroller.scrollTop += heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (focusAfter.current === openSection) heading?.focus({ preventScroll: inner });
    focusAfter.current = undefined;
  }, [openSection, selection]);
  // Escape clears the selection and closes the panel's section (not while a drag or a dialog has its own Escape).
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[data-dragging="true"], dialog[open]') !== null) return;
      clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clear]);
  const problemOpener = (path: string): (() => void) | undefined => {
    const section = sectionOfPath(path, extraIds);
    return section === undefined ? undefined : () => reveal(section, undefined, true);
  };

  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'layout.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'layout.list'] });
  };
  // What the person typed while a request ran stays: the edits are dropped only when they are still what the request was made with.
  const dropEdits = (sent: Working | undefined): void => setEdits((current) => (current === undefined || (sent !== undefined && sameWorking(current, sent)) ? undefined : current));
  const save = useMutation({
    mutationFn: (sent: Working) => callCommand('layout.update', { id: layoutId, layout: layoutData(sent.layout), logoFileId: sent.logoFileId, letterPaperFileId: sent.letterPaperFileId, letterPaperFollowingFileId: sent.letterPaperFollowingFileId, extraImageFileIds: sent.extraImageFileIds, expectedVersion: detail.versionNo ?? 0 }),
    onSuccess: async (summary, sent) => {
      await refresh();
      dropEdits(sent);
      setSavedNo(summary.versionNo ?? undefined);
    },
  });
  const restore = useMutation({
    mutationFn: ({ versionNo }: { versionNo: number; sent: Working | undefined }) => callCommand('layout.restore_version', { id: layoutId, versionNo, expectedVersion: detail.versionNo ?? 0 }),
    onSuccess: async (summary, { sent }) => {
      await refresh();
      dropEdits(sent);
      setSavedNo(summary.versionNo ?? undefined);
    },
  });
  const copy = useMutation({
    mutationFn: () => callCommand('layout.create', { name: t('layouts.editor.copyName', { name: detail.name }), copyFrom: layoutId }),
    onSuccess: async (summary) => {
      await client.invalidateQueries({ queryKey: ['command', 'layout.list'] });
      if (summary.id !== null) await navigate({ to: '/settings/layouts/$layoutId', params: { layoutId: summary.id } });
    },
  });
  const conflict = (save.error instanceof ApiError || restore.error instanceof ApiError) && [save.error, restore.error].some((error) => error instanceof ApiError && error.code === 'layout_version_conflict');
  const reload = async (): Promise<void> => {
    save.reset();
    restore.reset();
    setEdits(undefined);
    await refresh();
  };

  // The server checks again when the layout is applied (and refuses what is wrong), so a check that is still running does not hold the button back.
  const canApply = !readOnly && dirty && errors.length === 0 && !save.isPending;
  const state = dirty ? t('layouts.editor.dirty') : savedNo !== undefined ? t('layouts.editor.saved', { n: savedNo }) : t('layouts.editor.unchanged');
  const sampleChoices = options.samples.map((id) => ({ id, label: i18n.has(`layouts.sample.${id}`) ? t(`layouts.sample.${id}` as MessageKey) : id }));

  // It floats over the lower corner of the preview and takes no room anywhere, so nothing moves when it comes and goes. While the page is drawn again it is a small turning circle
  // (it shows only when drawing takes longer than a moment); the sentence stays in it for a screen reader.
  const hasPage = preview.bytes !== undefined || preview.drawing !== undefined;
  const stale = errors.length > 0 && hasPage;
  const previewState = (
    <p className={`hint ${styles['previewState']}`} role="status" data-testid="layout-preview-state" data-busy={preview.checking && !stale ? 'true' : undefined}>
      {/* The sentence about the last valid page stays while the next one is checked: it would blink with every change. */}
      {stale ? (
        t('layouts.preview.stale')
      ) : preview.checking ? (
        <>
          <span className={styles['spinner']} aria-hidden="true" />
          <span className="visually-hidden">{t('layouts.preview.updating')}</span>
        </>
      ) : !hasPage ? (
        t('layouts.preview.none')
      ) : (
        ''
      )}
    </p>
  );

  return (
    <div className={styles['page']} data-wide={wide ? 'true' : undefined}>
      <PageHeader title={t('layouts.editor.title', { name: detail.name })} mark={detail.isStandard && <span className="status status-posted">{t('layouts.standard')}</span>} actions={back} compact />
      <LeaveGuard dirty={dirty} />
      <div className={styles['notes']}>
        {detail.builtIn && (
          <Alert kind="info" live={false}>
            <span>{t('layouts.editor.builtIn')}</span>
            {canWrite && (
              <span>
                <button type="button" className="btn btn-primary" disabled={copy.isPending} onClick={() => copy.mutate()} data-testid="layout-make-copy">
                  {t('layouts.editor.makeCopy')}
                </button>
              </span>
            )}
          </Alert>
        )}
        {!detail.builtIn && !canWrite && <Alert kind="info" live={false}>{t('layouts.editor.readOnly')}</Alert>}
        {copy.error !== null && <ErrorNotice error={copy.error} />}
        {errors.length > 0 && (
          <Alert kind="error" title={t('layouts.editor.problems.title')}>
            <span>{t('layouts.editor.problems.lead')}</span>
            <ul className={styles['problems']} data-testid="layout-problems">
              {errors.map((problem, index) => (
                <li key={`${problem.code}-${problem.path}-${index}`}>
                  <ProblemEntry text={problemWords(problem, i18n)} onOpen={problemOpener(problem.path)} />
                </li>
              ))}
            </ul>
          </Alert>
        )}
        {hints.length > 0 && (
          <Alert kind="warn" live={false} title={t('layouts.editor.hints.title')}>
            <span>{t('layouts.editor.hints.lead')}</span>
            <ul className={styles['problems']} data-testid="layout-hints">
              {hints.map((problem, index) => (
                <li key={`${problem.code}-${problem.path}-${index}`}>
                  <ProblemEntry text={problemWords(problem, i18n)} onOpen={problemOpener(problem.path)} />
                </li>
              ))}
            </ul>
          </Alert>
        )}
        {conflict && (
          <Alert kind="warn">
            <span>{t('layouts.editor.conflict')}</span>
            <span>
              <button type="button" className="btn" onClick={() => void reload()}>
                {t('layouts.editor.reload')}
              </button>
            </span>
          </Alert>
        )}
        {!conflict && save.error !== null && <ErrorNotice error={save.error} />}
        {!conflict && restore.error !== null && <ErrorNotice error={restore.error} />}
      </div>
      <div className={styles['editor']}>
        <div className={styles['panelPane']}>
          <div className={styles['panelScroll']} data-panel-scroll>
            <AccordionContext.Provider value={accordion}>
              <LayoutPanel
                kind={kind}
                working={working}
                options={options}
                problems={problems}
                frames={preview.frames}
                {...(preview.pageMm !== undefined && { pageWidthMm: preview.pageMm.width })}
                disabled={readOnly}
                selection={selection}
                wide={wide}
                showGuides={showGuides}
                onShowGuides={setShowGuides}
                onSelectGuide={selectGuide}
                onChange={change}
                tail={<Versions detail={detail} dirty={dirty} canRestore={!detail.builtIn && canWrite && !restore.isPending} onRestore={(versionNo) => restore.mutate({ versionNo, sent: edits })} />}
              />
            </AccordionContext.Provider>
          </div>
          {!readOnly && (
            <div className={styles['bar']} role="region" aria-label={t('layouts.editor.bar')}>
              <span className={styles['barState']} role="status" data-testid="layout-state">
                {state}
              </span>
              <button type="button" className="btn" disabled={!dirty || save.isPending} onClick={() => { save.reset(); setEdits(undefined); }} data-testid="layout-discard">
                {t('layouts.editor.discard')}
              </button>
              <button type="button" className="btn btn-primary" disabled={!canApply} onClick={() => save.mutate(working)} data-testid="layout-apply">
                {t('layouts.editor.apply')}
              </button>
            </div>
          )}
        </div>
        <div className={styles['previewPane']} role="region" aria-label={t('layouts.preview.region')}>
          <div className={styles['toolbar']} role="group" aria-label={t('layouts.editor.toolbar')} data-testid="layout-toolbar">
            <div className={`field ${styles['toolbarField']}`}>
              <label htmlFor="layout-sample">{t('layouts.preview.sample')}</label>
              <select id="layout-sample" className="select" value={sample} onChange={(event) => setSample(event.target.value)} data-testid="layout-sample">
                {sampleChoices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </div>
            <KindChoice kinds={options.documentKinds} layout={working.layout} value={kind} onChange={chooseKind} />
            <div className={styles['switches']}>
              <div title={t('layouts.preview.pdf.lead')}>
                <CheckInput label={t('layouts.preview.pdf')} checked={pdfPreview} onChange={setPdfPreview} />
                <span className="visually-hidden">{t('layouts.preview.pdf.lead')}</span>
              </div>
              {wide && (
                <div title={t('layouts.frames.lead')}>
                  <CheckInput label={t('layouts.frames.show')} checked={showFrames} onChange={setShowFrames} />
                  {showFrames && <span className="visually-hidden">{t('layouts.frames.lead')}</span>}
                </div>
              )}
            </div>
          </div>
          {preview.error !== undefined && <ErrorNotice error={preview.error} />}
          <div
            className={styles['viewer']}
            data-testid="layout-preview"
            onPointerDown={(event) => {
              pressedOnBlank.current = onFreeSpot(event.target);
            }}
            onClick={(event) => {
              // A click on a free spot of the page clears the selection. The click that ends a drag lands on a common ancestor of where it began and ended: it began on a frame, so it is no click on a free spot.
              if (pressedOnBlank.current && onFreeSpot(event.target)) clear();
              pressedOnBlank.current = false;
            }}
          >
            {hasPage && (
              <DocumentViewer
                fileId="layout-preview"
                mimeType="application/pdf"
                fileName={t('layouts.preview.name')}
                {...(preview.shown === 'drawing' && preview.drawing !== undefined ? { drawn: { ...preview.drawing, savePdf: preview.loadPdf, noPdf: t('layouts.preview.noPdf') } } : preview.bytes !== undefined ? { bytes: preview.bytes } : {})}
                defaultFit="width"
                {...(wide && showFrames && { gutter: RULER_PX })}
                {...(wide && showFrames && preview.pageMm !== undefined && {
                  overlay: ({ page, width, height }: { page: number; width: number; height: number }) => (
                    <LayoutFrames
                      page={page}
                      width={width}
                      height={height}
                      frames={preview.frames}
                      pageMm={preview.pageMm!}
                      working={working}
                      options={options}
                      disabled={readOnly || kind !== ''}
                      selection={selection}
                      showGuides={showGuides}
                      onSelectGuide={selectGuide}
                      onChange={(next, isLive) => {
                        setLive(isLive);
                        change(next);
                        // A guide made on a ruler shows at once.
                        if (guidesOf(next.layout).length > guidesOf(working.layout).length) setShowGuides(true);
                      }}
                      onSelect={(frame, focus) => {
                        const section = sectionOfFrame(frame);
                        if (section !== undefined) reveal(section, frame, focus);
                      }}
                    />
                  ),
                })}
              />
            )}
            {previewState}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A line of the problem list: a button that opens the section the problem lies in and selects its frame (plain text for a path no section holds). */
function ProblemEntry({ text, onOpen }: { text: string; onOpen: (() => void) | undefined }) {
  if (onOpen === undefined) return <>{text}</>;
  return (
    <button type="button" className={styles['problemLink']} onClick={onOpen}>
      {text}
    </button>
  );
}

/** The choice of the document kind: "all" is the base layout; a kind with its own columns is marked. */
function KindChoice({ kinds, layout, value, onChange }: { kinds: readonly string[]; layout: Working['layout']; value: string; onChange: (kind: string) => void }) {
  const { t, has } = useI18n();
  const name = (kind: string): string => (has(`layouts.kind.${kind}`) ? t(`layouts.kind.${kind}` as MessageKey) : kind);
  return (
    <div className={`field ${styles['toolbarField']}`} data-testid="layout-kind-choice">
      <label htmlFor="layout-kind">{t('layouts.kind.label')}</label>
      <select id="layout-kind" className="select" value={value} onChange={(event) => onChange(event.target.value)} data-testid="layout-kind" aria-describedby="layout-kind-hint" title={t('layouts.kind.hint')}>
        <option value="">{t('layouts.kind.all')}</option>
        {kinds.map((kind) => (
          <option key={kind} value={kind}>
            {deviationColumns(layout, kind) === undefined ? name(kind) : t('layouts.kind.marked', { name: name(kind) })}
          </option>
        ))}
      </select>
      <div className="visually-hidden" id="layout-kind-hint">
        {t('layouts.kind.hint')}
      </div>
    </div>
  );
}

function Versions({ detail, dirty, canRestore, onRestore }: { detail: LayoutDetail; dirty: boolean; canRestore: boolean; onRestore: (versionNo: number) => void }) {
  const { t, dateTime } = useI18n();
  if (detail.builtIn || detail.versions.length === 0) return null;
  return (
    <Group section="versions" title={t('layouts.group.versions')}>
      <p className="muted">{t('layouts.versions.lead')}</p>
      {dirty && canRestore && <p className="hint">{t('layouts.versions.restoreUnsaved')}</p>}
      <ol className={styles['versions']} aria-label={t('layouts.versions.caption')} data-testid="layout-versions">
        {detail.versions.map((version) => {
          const current = version.versionNo === detail.versionNo;
          const by = version.createdBy.type === 'user' ? t('layouts.versions.user') : version.createdBy.type === 'agent' ? t('layouts.versions.agent') : t('layouts.versions.system');
          return (
            <li key={version.versionNo} className={styles['versionRow']} data-version={version.versionNo}>
              <span className={styles['versionMeta']}>
                <strong>{t('layouts.version', { n: version.versionNo })}</strong>
                {current && <> ({t('layouts.versions.current')})</>}
                <br />
                <span className="muted">
                  {dateTime(version.createdAt)} · {by}
                </span>
              </span>
              {!current && canRestore && (
                <button type="button" className="btn btn-sm" aria-label={t('layouts.versions.restoreAria', { n: version.versionNo })} onClick={() => onRestore(version.versionNo)}>
                  {t('layouts.versions.restore')}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </Group>
  );
}

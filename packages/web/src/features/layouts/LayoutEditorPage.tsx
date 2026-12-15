import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { callCommand } from '../../api/client';
import { ApiError } from '../../api/errors';
import { commandQuery, useCan } from '../../api/hooks';
import { useI18n, type MessageKey } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { PageHeader } from '../../ui/PageHeader';
import { DocumentViewer } from '../receipts/viewer/DocumentViewer';
import { CheckInput } from './controls';
import { LayoutFrames } from './LayoutFrames';
import { LayoutPanel } from './LayoutPanel';
import { deviationColumns, errorsOf, layoutData, problemWords, sameWorking, warningsOf, workingOf, type LayoutDetail, type LayoutOptions, type Working } from './model';
import { useLayoutPreview } from './useLayoutPreview';
import styles from './Layouts.module.css';

const SAMPLE_KEY = 'short';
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

/** Scrolls to a group of the panel and puts the focus on its heading. */
function jumpToGroup(id: string): void {
  const heading = document.getElementById(id);
  if (heading === null) return;
  heading.scrollIntoView?.({ block: 'start', behavior: 'auto' });
  heading.focus({ preventScroll: true });
}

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
  const [live, setLive] = useState(false);
  const [kind, setKind] = useState('');
  const working = edits ?? baseline;
  const dirty = edits !== undefined && !sameWorking(edits, baseline);
  const readOnly = detail.builtIn || !canWrite;
  const change = (next: Working): void => {
    setSavedNo(undefined);
    setEdits(sameWorking(next, baseline) ? undefined : next);
  };

  const preview = useLayoutPreview({ layout: working.layout, logoFileId: working.logoFileId, letterPaperFileId: working.letterPaperFileId, letterPaperFollowingFileId: working.letterPaperFollowingFileId, extraImageFileIds: working.extraImageFileIds, sample, language: locale === 'en' ? 'en' : 'de', documentKind: kind, enabled: true, immediate: live });
  const problems = preview.problems;
  const errors = errorsOf(problems);
  const hints = warningsOf(problems);

  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: ['command', 'layout.get'] });
    await client.invalidateQueries({ queryKey: ['command', 'layout.list'] });
  };
  const save = useMutation({
    mutationFn: () => callCommand('layout.update', { id: layoutId, layout: layoutData(working.layout), logoFileId: working.logoFileId, letterPaperFileId: working.letterPaperFileId, letterPaperFollowingFileId: working.letterPaperFollowingFileId, extraImageFileIds: working.extraImageFileIds, expectedVersion: detail.versionNo ?? 0 }),
    onSuccess: async (summary) => {
      await refresh();
      setEdits(undefined);
      setSavedNo(summary.versionNo ?? undefined);
    },
  });
  const restore = useMutation({
    mutationFn: (versionNo: number) => callCommand('layout.restore_version', { id: layoutId, versionNo, expectedVersion: detail.versionNo ?? 0 }),
    onSuccess: async (summary) => {
      await refresh();
      setEdits(undefined);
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

  const canApply = !readOnly && dirty && errors.length === 0 && !preview.checking && !save.isPending;
  const state = preview.checking ? t('layouts.editor.checking') : dirty ? t('layouts.editor.dirty') : savedNo !== undefined ? t('layouts.editor.saved', { n: savedNo }) : t('layouts.editor.unchanged');
  const sampleChoices = options.samples.map((id) => ({ id, label: i18n.has(`layouts.sample.${id}`) ? t(`layouts.sample.${id}` as MessageKey) : id }));

  return (
    <>
      <PageHeader title={t('layouts.editor.title', { name: detail.name })} lead={t('layouts.editor.lead')} actions={back} />
      <LeaveGuard dirty={dirty} />
      <div className="stack">
        {detail.isStandard && <Alert kind="info" live={false}>{t('layouts.editor.isStandard')}</Alert>}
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
                <li key={`${problem.code}-${problem.path}-${index}`}>{problemWords(problem, i18n)}</li>
              ))}
            </ul>
          </Alert>
        )}
        {hints.length > 0 && (
          <Alert kind="warn" live={false} title={t('layouts.editor.hints.title')}>
            <span>{t('layouts.editor.hints.lead')}</span>
            <ul className={styles['problems']} data-testid="layout-hints">
              {hints.map((problem, index) => (
                <li key={`${problem.code}-${problem.path}-${index}`}>{problemWords(problem, i18n)}</li>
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
        <div className={styles['editor']}>
          <div className={styles['panelPane']}>
            <KindChoice kinds={options.documentKinds} layout={working.layout} value={kind} onChange={setKind} />
            <LayoutPanel kind={kind} working={working} options={options} problems={problems} frames={preview.frames} {...(preview.pageMm !== undefined && { pageWidthMm: preview.pageMm.width })} disabled={readOnly} onChange={change} />
            <Versions detail={detail} dirty={dirty} canRestore={!detail.builtIn && canWrite && !restore.isPending} onRestore={(versionNo) => restore.mutate(versionNo)} />
            {!readOnly && (
              <div className={styles['bar']} role="region" aria-label={t('layouts.editor.bar')}>
                <span className={styles['barState']} role="status" data-testid="layout-state">
                  {state}
                </span>
                <button type="button" className="btn" disabled={!dirty || save.isPending} onClick={() => { save.reset(); setEdits(undefined); }} data-testid="layout-discard">
                  {t('layouts.editor.discard')}
                </button>
                <button type="button" className="btn btn-primary" disabled={!canApply} onClick={() => save.mutate()} data-testid="layout-apply">
                  {t('layouts.editor.apply')}
                </button>
              </div>
            )}
          </div>
          <div className={styles['previewPane']} role="region" aria-label={t('layouts.preview.region')}>
            <div className={styles['sampleRow']}>
              <div className="field">
                <label htmlFor="layout-sample">{t('layouts.preview.sample')}</label>
                <select id="layout-sample" className="select" value={sample} onChange={(event) => setSample(event.target.value)} data-testid="layout-sample">
                  {sampleChoices.map((choice) => (
                    <option key={choice.id} value={choice.id}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <p className="hint" role="status" data-testid="layout-preview-state">
              {preview.checking ? t('layouts.preview.updating') : errors.length > 0 && preview.bytes !== undefined ? t('layouts.preview.stale') : preview.bytes === undefined ? t('layouts.preview.none') : ''}
            </p>
            {preview.error !== undefined && <ErrorNotice error={preview.error} />}
            {wide && (
              <div className={styles['framesSwitch']}>
                <CheckInput label={t('layouts.frames.show')} checked={showFrames} onChange={setShowFrames} />
                {showFrames && <span className="hint">{t('layouts.frames.lead')}</span>}
              </div>
            )}
            <div className={styles['viewer']} data-testid="layout-preview">
              {preview.bytes !== undefined && (
                <DocumentViewer
                  fileId="layout-preview"
                  mimeType="application/pdf"
                  fileName={t('layouts.preview.name')}
                  bytes={preview.bytes}
                  defaultFit="width"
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
                        onChange={(next, isLive) => {
                          setLive(isLive);
                          change(next);
                        }}
                        onJump={jumpToGroup}
                      />
                    ),
                  })}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/** The choice of the document kind: "all" is the base layout; a kind with its own columns is marked. */
function KindChoice({ kinds, layout, value, onChange }: { kinds: readonly string[]; layout: Working['layout']; value: string; onChange: (kind: string) => void }) {
  const { t, has } = useI18n();
  const name = (kind: string): string => (has(`layouts.kind.${kind}`) ? t(`layouts.kind.${kind}` as MessageKey) : kind);
  return (
    <div className="field" style={{ marginBottom: 'var(--space-4)' }} data-testid="layout-kind-choice">
      <label htmlFor="layout-kind">{t('layouts.kind.label')}</label>
      <select id="layout-kind" className="select" value={value} onChange={(event) => onChange(event.target.value)} data-testid="layout-kind" aria-describedby="layout-kind-hint">
        <option value="">{t('layouts.kind.all')}</option>
        {kinds.map((kind) => (
          <option key={kind} value={kind}>
            {deviationColumns(layout, kind) === undefined ? name(kind) : t('layouts.kind.marked', { name: name(kind) })}
          </option>
        ))}
      </select>
      <div className="hint" id="layout-kind-hint">
        {t('layouts.kind.hint')}
      </div>
    </div>
  );
}

function Versions({ detail, dirty, canRestore, onRestore }: { detail: LayoutDetail; dirty: boolean; canRestore: boolean; onRestore: (versionNo: number) => void }) {
  const { t, dateTime } = useI18n();
  if (detail.builtIn || detail.versions.length === 0) return null;
  return (
    <section className="card stack" aria-labelledby="layout-g-versions" style={{ marginTop: 'var(--space-4)' }}>
      <h3 id="layout-g-versions" className="h3">
        {t('layouts.group.versions')}
      </h3>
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
    </section>
  );
}

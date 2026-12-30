import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchBytes, fetchFileBytes } from '../../../api/files';
import { useI18n } from '../../../i18n';
import { downloadBlob } from '../../../lib/hooks';
import { Alert, ErrorNotice } from '../../../ui/Alert';
import { Icon } from '../../../ui/Icon';
import {
  MAX_PDF_SCALE,
  ZOOM_STEP,
  clamp,
  fitScale,
  maxImageScale,
  nextRotation,
  outputScale,
  rotated,
  type FitMode,
  type Rotation,
  type Size,
} from './fit';
import { paintDrawing, type DrawnDocument } from './drawing';
import { openPdf, type OpenPdf, type RenderTask } from './pdf';
import styles from './DocumentViewer.module.css';

type Kind = 'pdf' | 'image' | 'xml' | 'other';

/** What `source` holds while a draw list is shown: no file. */
const NO_BYTES = new ArrayBuffer(0);
/** `saveError` when a draw list has no PDF to save: the viewer then shows `drawn.noPdf`. */
const NO_PDF = Symbol('no PDF');

function kindOf(mimeType: string): Kind {
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === 'image/png' || mimeType === 'image/jpeg') return 'image';
  if (mimeType === 'application/xml' || mimeType === 'text/xml') return 'xml';
  return 'other';
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/**
 * The document next to the fields, fitted to the height of its pane. The bytes come through the API (so every view is in the
 * file access log) and are held only by this component: they are dropped when it unmounts. PDFs are drawn by pdf.js onto a
 * canvas, because the server's sandboxing policy keeps the browser's own PDF viewer from working; images are shown from a
 * blob. XML (e-invoices) is stored, not displayed.
 *
 * Keys (when the focus is not in a field): `h` fit height, `w` fit width, `+` and `-` zoom, `0` fit height, `r` rotate,
 * Page Up and Page Down turn the pages.
 */
export function DocumentViewer({
  fileId,
  mimeType,
  fileName,
  url,
  bytes: given,
  version = 0,
  defaultFit = 'height',
  overlay,
  gutter = 0,
  drawn,
  neighbours,
  pageRange,
  onPageCount,
  keysWithin = false,
}: {
  fileId: string;
  mimeType: string;
  fileName: string;
  /** Where the bytes come from, when not the stored file `fileId` (the preview of an invoice draft). */
  url?: string;
  /** The bytes, already fetched by the caller (a file that is no stored file of MARIE, such as one of an import export): nothing is fetched here, and the download saves them as they are. */
  bytes?: ArrayBuffer;
  /** Changes when the bytes behind `url` changed: the document is fetched again, the page and the zoom stay. */
  version?: number;
  /** How a new document is fitted first: the receipt review fits the height, the invoice preview the width. */
  defaultFit?: 'height' | 'width';
  /**
   * Something drawn over the shown page of a PDF (the layout editor's frames): it gets the page number and the size the page has on the
   * screen in pixels, and sits in a box of exactly that size on top of the page. It is not drawn while the page is rotated.
   */
  overlay?: (page: { page: number; width: number; height: number }) => ReactNode;
  /** Room (px) the overlay needs outside the page, at the top and on the left (the rulers of the layout editor): the page is fitted and placed without it. */
  gutter?: number;
  /**
   * A draw list shown in place of a PDF (the fast preview of the layout editor): painted on the same canvas, in one go, with the same page turning, zoom, fit and rotation;
   * nothing is fetched or opened. The download button gives the real PDF that `drawn.savePdf` makes.
   */
  drawn?: DrawnDocument;
  /**
   * The document is one file of several (a receipt with pages, ADR-0065): after the last page Page Down (and the "next page" button) goes on with the first page of the next
   * file, before the first page Page Up (and the "previous page" button) goes back to the last page of the previous one. Absent or empty: the page turning stops at the ends, as before.
   */
  /** Only these pages of the PDF (ADR-0066, 1-based, inclusive): the page turning, the counter and the download label follow them; the file itself stays whole. */
  pageRange?: { from: number; to: number } | undefined;
  /** The keys work only while the focus is inside the viewer: for a viewer inside a page that scrolls and has keys of its own (an approval card). */
  keysWithin?: boolean;
  /** Told once a PDF is open: how many pages the whole file has. */
  onPageCount?: (count: number) => void;
  neighbours?: { next?: () => void; previous?: () => void; /** The page the new file opens at: the first, or the last (after going back). */ landOn?: 'first' | 'last' };
}) {
  const { t } = useI18n();
  const kind = drawn !== undefined ? 'pdf' : kindOf(mimeType);
  const [source, setSource] = useState<{ status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; bytes: ArrayBuffer }>(drawn !== undefined ? { status: 'ready', bytes: NO_BYTES } : { status: 'loading' });
  const [mode, setMode] = useState<FitMode>(defaultFit);
  const [custom, setCustom] = useState(1);
  const [rotation, setRotation] = useState<Rotation>(0);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [natural, setNatural] = useState<Size | undefined>(undefined);
  const [stage, setStage] = useState<Size>({ width: 0, height: 0 });
  const [renderError, setRenderError] = useState<unknown>(undefined);
  const stageRef = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const doc = useRef<OpenPdf | undefined>(undefined);
  const [docVersion, setDocVersion] = useState(0);
  const [imageUrl, setImageUrl] = useState<string | undefined>(undefined);
  const dpr = globalThis.devicePixelRatio || 1;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(undefined);
  // The file that was opened by going back from the next one shows its last page once it is open.
  const wantLast = useRef(false);
  // The first and last page the viewer turns to; without a range the whole file.
  const lo = pageRange?.from ?? 1;
  const hi = pageRange?.to ?? pageCount;
  const onCount = useRef(onPageCount);
  onCount.current = onPageCount;

  // A new document starts at the first page, fitted; a new version of the same one (a refreshed preview) keeps the view.
  useEffect(() => {
    setNatural(undefined);
    setPage(lo);
    setRotation(0);
    setMode(defaultFit);
    wantLast.current = neighbours?.landOn === 'last';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);

  // The bytes: asked for once per file (and version), dropped with the viewer.
  useEffect(() => {
    if (drawn !== undefined) {
      // A draw list needs no bytes.
      setRenderError(undefined);
      setSource((current) => (current.status === 'ready' ? current : { status: 'ready', bytes: NO_BYTES }));
      return;
    }
    if (given !== undefined) {
      setRenderError(undefined);
      setSource({ status: 'ready', bytes: given });
      return;
    }
    const controller = new AbortController();
    setRenderError(undefined);
    setSource((current) => (current.status === 'ready' && url !== undefined ? current : { status: 'loading' }));
    fetchBytes(url ?? `/api/files/${encodeURIComponent(fileId)}`, controller.signal).then(
      ({ bytes }) => setSource({ status: 'ready', bytes }),
      (error: unknown) => {
        if (!controller.signal.aborted) setSource({ status: 'error', error });
      },
    );
    return () => controller.abort();
  }, [fileId, url, version, given, drawn !== undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  // A PDF document, or a blob URL for an image.
  useEffect(() => {
    if (source.status !== 'ready') return;
    let cancelled = false;
    if (drawn !== undefined || source.bytes === NO_BYTES) return;
    if (kind === 'pdf') {
      void (async () => {
        try {
          const opened = await openPdf(source.bytes);
          if (cancelled) {
            void opened.destroy().catch(() => undefined);
            return;
          }
          doc.current = opened;
          setPageCount(opened.doc.numPages);
          onCount.current?.(opened.doc.numPages);
          const top = Math.min(pageRange?.to ?? opened.doc.numPages, opened.doc.numPages);
          // A new version of the same document (a refreshed preview) keeps its page; the page only has to lie inside the range.
          const last = wantLast.current;
          setPage((value) => (last ? top : Math.min(Math.max(value, lo), top)));
          wantLast.current = false;
          const first = await opened.doc.getPage(1);
          if (cancelled) return;
          const viewport = first.getViewport({ scale: 1, rotation: first.rotate });
          setNatural({ width: viewport.width, height: viewport.height });
          setDocVersion((value) => value + 1);
        } catch (error: unknown) {
          if (!cancelled) setRenderError(error);
        }
      })();
    } else if (kind === 'image') {
      setPageCount(1);
      const url = URL.createObjectURL(new Blob([source.bytes], { type: mimeType }));
      setImageUrl(url);
      return () => {
        cancelled = true;
        URL.revokeObjectURL(url);
        setImageUrl(undefined);
      };
    }
    return () => {
      cancelled = true;
      const opened = doc.current;
      doc.current = undefined;
      if (opened !== undefined) void opened.destroy().catch(() => undefined);
    };
  }, [source, kind, mimeType, drawn !== undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  // A draw list knows its page size and count at once.
  useEffect(() => {
    if (drawn === undefined) return;
    setPageCount(drawn.drawing.pages.length);
    setNatural((current) => (current !== undefined && current.width === drawn.drawing.widthPt && current.height === drawn.drawing.heightPt ? current : { width: drawn.drawing.widthPt, height: drawn.drawing.heightPt }));
  }, [drawn?.drawing]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new document with fewer pages keeps the view on its last page.
  useEffect(() => {
    setPage((value) => Math.min(value, Math.max(pageCount, 1)));
  }, [pageCount]);
  // The range of the same file changed (a split kept the first part): the shown page stays inside it.
  useEffect(() => {
    if (pageRange === undefined || doc.current === undefined) return;
    setPage((value) => Math.min(Math.max(value, pageRange.from), pageRange.to));
  }, [pageRange?.from, pageRange?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const element = stageRef.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setStage({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    setStage({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, [source.status]);

  const room = overlay !== undefined ? gutter : 0;
  const maxScale = kind === 'image' ? maxImageScale(dpr) : MAX_PDF_SCALE;
  const scale = useMemo(() => {
    if (natural === undefined) return 1;
    if (mode === 'custom') return clamp(custom, maxScale);
    return clamp(fitScale(mode, natural, rotation, stage, 16 + room), maxScale);
  }, [natural, mode, custom, rotation, stage, maxScale, room]);
  const shown = natural === undefined ? { width: 0, height: 0 } : rotated({ width: natural.width * scale, height: natural.height * scale }, rotation);

  // Draw the page of a PDF. The page is drawn on a canvas that is not shown and copied to the visible one when it is finished (its bitmap size is set only then):
  // the picture that is shown never goes blank while a page is drawn again (a changed document, a zoom, a window that resized).
  useEffect(() => {
    if (drawn !== undefined || kind !== 'pdf' || natural === undefined || doc.current === undefined || canvas.current === null || stage.width === 0) return;
    let task: RenderTask | undefined;
    let cancelled = false;
    const target = canvas.current;
    void (async () => {
      try {
        const current = doc.current;
        if (current === undefined) return;
        const pdfPage = await current.doc.getPage(page);
        // Pages of one document can differ in size: the fit follows the page that is shown.
        const base = pdfPage.getViewport({ scale: 1, rotation: pdfPage.rotate });
        if (Math.abs(base.width - natural.width) > 0.5 || Math.abs(base.height - natural.height) > 0.5) {
          setNatural({ width: base.width, height: base.height });
          return;
        }
        const viewport = pdfPage.getViewport({ scale, rotation: (pdfPage.rotate + rotation) % 360 });
        const factor = outputScale(dpr, { width: viewport.width, height: viewport.height });
        // The shown size follows at once (the old picture is stretched until the new one is copied in); the bitmap itself is replaced only when the new page is finished.
        target.style.width = `${Math.floor(viewport.width)}px`;
        target.style.height = `${Math.floor(viewport.height)}px`;
        const buffer = document.createElement('canvas');
        buffer.width = Math.floor(viewport.width * factor);
        buffer.height = Math.floor(viewport.height * factor);
        const context = buffer.getContext('2d');
        if (context === null || cancelled) return;
        task = pdfPage.render({ canvas: buffer, canvasContext: context, viewport, transform: factor === 1 ? [1, 0, 0, 1, 0, 0] : [factor, 0, 0, factor, 0, 0] });
        await task.promise;
        if (cancelled) return;
        const visible = target.getContext('2d');
        if (visible === null) return;
        if (target.width !== buffer.width || target.height !== buffer.height) {
          target.width = buffer.width;
          target.height = buffer.height;
        }
        // The context of a canvas that showed a draw list keeps its transform: the copy is made without one.
        visible.setTransform(1, 0, 0, 1, 0, 0);
        visible.clearRect(0, 0, target.width, target.height);
        visible.drawImage(buffer, 0, 0);
      } catch (error) {
        // A render that was cancelled by a newer one is not an error.
        if (!cancelled && (error as { name?: string }).name !== 'RenderingCancelledException') setRenderError(error);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [kind, natural, page, scale, rotation, stage.width, dpr, docVersion, drawn !== undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  // Paint a draw list: synchronously, before the browser shows the frame, with the size of the canvas set in the same step, so the page is never seen empty.
  useLayoutEffect(() => {
    const target = canvas.current;
    if (drawn === undefined || natural === undefined || target === null || stage.width === 0) return;
    const size = rotated({ width: natural.width * scale, height: natural.height * scale }, rotation);
    const factor = outputScale(dpr, size);
    const width = Math.floor(size.width * factor);
    const height = Math.floor(size.height * factor);
    if (target.width !== width || target.height !== height) {
      target.width = width;
      target.height = height;
    }
    target.style.width = `${Math.floor(size.width)}px`;
    target.style.height = `${Math.floor(size.height)}px`;
    const context = target.getContext('2d');
    if (context === null) return;
    paintDrawing(context, drawn, Math.min(page, drawn.drawing.pages.length) - 1, scale * factor, rotation);
    // The list stands for `drawn`: the object around it is new with every render of the caller, and nothing is to be painted again then.
  }, [drawn?.drawing, natural, page, scale, rotation, stage.width, dpr]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoom = (direction: 1 | -1): void => {
    setCustom(clamp(scale * (direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP), maxScale));
    setMode('custom');
  };
  // At the end of a file the next page is the first of the next file (when the caller has one).
  const turn = (delta: 1 | -1): void => {
    const past = delta === 1 ? neighbours?.next : neighbours?.previous;
    if (past !== undefined && page + delta > hi) past();
    else if (past !== undefined && page + delta < lo) past();
    else setPage((value) => Math.min(Math.max(value + delta, lo), hi));
  };

  // Keys, while the focus is not in something one types into and no dialog is open. A layout effect: the keys count from the page that is shown, also
  // for a key pressed right after it appeared.
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target) || document.querySelector('dialog[open]') !== null) return;
      if (keysWithin && !root.current?.contains(event.target as Node)) return;
      const handled = ((): boolean => {
        switch (event.key) {
          case 'h':
          case '0':
            setMode('height');
            return true;
          case 'w':
            setMode('width');
            return true;
          case '+':
          case '=':
            zoom(1);
            return true;
          case '-':
            zoom(-1);
            return true;
          case 'r':
            setRotation(nextRotation);
            return true;
          case 'PageDown':
            turn(1);
            return true;
          case 'PageUp':
            turn(-1);
            return true;
          default:
            return false;
        }
      })();
      if (handled) event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  if (source.status === 'loading') {
    return (
      <div className={styles['viewer']}>
        <p role="status" className={styles['message']}>
          {t('viewer.loading')}
        </p>
      </div>
    );
  }
  if (source.status === 'error') {
    return (
      <div className={styles['viewer']}>
        <div className={styles['message']}>
          <ErrorNotice error={source.error} />
        </div>
      </div>
    );
  }
  // The download button asks the server for the file again as a download (`?download=1`): that is what the file access log records
  // as the file leaving MARIE, apart from the views of this viewer. The preview of a draft (`url`) is no stored file: saved as is.
  const download = (): void => {
    if (drawn !== undefined) {
      setSaving(true);
      setSaveError(undefined);
      drawn.savePdf().then(
        (bytes) => {
          if (bytes === undefined) setSaveError(NO_PDF);
          else downloadBlob(fileName, new Blob([bytes], { type: mimeType }));
        },
        (error: unknown) => setSaveError(error),
      ).finally(() => setSaving(false));
      return;
    }
    if (url !== undefined || given !== undefined) {
      downloadBlob(fileName, new Blob([source.bytes], { type: mimeType }));
      return;
    }
    setSaving(true);
    setSaveError(undefined);
    fetchFileBytes(fileId, undefined, { download: true }).then(
      ({ bytes }) => downloadBlob(fileName, new Blob([bytes], { type: mimeType })),
      (error: unknown) => setSaveError(error),
    ).finally(() => setSaving(false));
  };
  if (kind === 'xml' || kind === 'other') {
    return (
      <div className={styles['viewer']}>
        <div className={styles['message']}>
          <Alert kind="info" live={false}>
            <span>{kind === 'xml' ? t('viewer.xml') : t('viewer.other')}</span>
          </Alert>
          <button type="button" className="btn" onClick={download} disabled={saving}>
            <Icon name="download" />
            <span>{t('viewer.download')}</span>
          </button>
          {saveError !== undefined && <ErrorNotice error={saveError} />}
        </div>
      </div>
    );
  }

  const percent = Math.round(scale * 100);
  const downloadLabel = t(pageRange !== undefined ? 'viewer.downloadWhole' : 'viewer.download');
  return (
    <div ref={root} className={styles['viewer']}>
      <div className={styles['toolbar']} role="toolbar" aria-label={t('viewer.toolbar')}>
        <button type="button" className="btn btn-sm" aria-pressed={mode === 'height'} onClick={() => setMode('height')} title={t('viewer.fitHeight.key')}>
          {t('viewer.fitHeight')}
        </button>
        <button type="button" className="btn btn-sm" aria-pressed={mode === 'width'} onClick={() => setMode('width')} title={t('viewer.fitWidth.key')}>
          {t('viewer.fitWidth')}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => zoom(-1)} aria-label={t('viewer.zoomOut')} title="-">
          −
        </button>
        <output className={styles['percent']} aria-label={t('viewer.zoomLevel')}>
          {percent} %
        </output>
        <button type="button" className="btn btn-sm" onClick={() => zoom(1)} aria-label={t('viewer.zoomIn')} title="+">
          +
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setRotation(nextRotation)} aria-label={t('viewer.rotate')} title="r">
          ⟳
        </button>
        {kind === 'pdf' && (
          <span className={styles['pages']}>
            <button type="button" className="btn btn-sm" onClick={() => turn(-1)} disabled={page <= lo && neighbours?.previous === undefined} aria-label={t('viewer.pagePrev')}>
              ‹
            </button>
            <span role="status">{t('viewer.page', { page: page - lo + 1, count: hi - lo + 1 })}</span>
            <button type="button" className="btn btn-sm" onClick={() => turn(1)} disabled={page >= hi && neighbours?.next === undefined} aria-label={t('viewer.pageNext')}>
              ›
            </button>
          </span>
        )}
        <button type="button" className="btn btn-sm btn-quiet" onClick={download} disabled={saving} aria-label={downloadLabel} title={downloadLabel}>
          <Icon name="download" size={16} />
        </button>
      </div>
      <div ref={stageRef} className={styles['stage']} style={room > 0 ? { paddingTop: `calc(var(--space-2) + ${room}px)`, paddingLeft: `calc(var(--space-2) + ${room}px)` } : undefined} tabIndex={0} role="region" aria-label={t('viewer.region', { name: fileName })}>
        {saveError !== undefined && (
          <div className={styles['message']}>
            {saveError === NO_PDF ? <Alert kind="error">{drawn?.noPdf}</Alert> : <ErrorNotice error={saveError} />}
          </div>
        )}
        {renderError !== undefined && (
          <div className={styles['message']}>
            <ErrorNotice error={renderError} />
          </div>
        )}
        {kind === 'pdf' && overlay === undefined && <canvas ref={canvas} className={styles['page']} role="img" aria-label={t('viewer.pageLabel', { page: page - lo + 1, count: hi - lo + 1, name: fileName })} />}
        {kind === 'pdf' && overlay !== undefined && (
          <div className={styles['frame']} style={natural === undefined ? undefined : { width: Math.floor(shown.width), height: Math.floor(shown.height) }}>
            <canvas ref={canvas} className={styles['canvas']} role="img" aria-label={t('viewer.pageLabel', { page: page - lo + 1, count: hi - lo + 1, name: fileName })} />
            {natural !== undefined && rotation === 0 && <div className={styles['overlay']}>{overlay({ page, width: Math.floor(shown.width), height: Math.floor(shown.height) })}</div>}
          </div>
        )}
        {kind === 'image' && imageUrl !== undefined && (
          <div className={styles['frame']} style={natural === undefined ? undefined : { width: shown.width, height: shown.height }}>
            <img
              className={styles['image']}
              src={imageUrl}
              alt={t('viewer.imageLabel', { name: fileName })}
              onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
              style={natural === undefined ? undefined : { width: natural.width * scale, height: natural.height * scale, transform: `translate(-50%, -50%) rotate(${rotation}deg)` }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

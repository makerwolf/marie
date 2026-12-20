import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { fetchFileBytes } from '../../api/files';
import { useI18n } from '../../i18n';
import { Alert, ErrorNotice } from '../../ui/Alert';
import { Dialog } from '../../ui/Dialog';
import { pageRangeOf, refreshAfterFiles } from './receiptFilesModel';
import type { ReceiptDetail } from './receiptModel';
import { pagesText, proposalFileOf, rangesOf, splitsAnything, splittableFiles, stateFromRanges, toggleCut, toggleLeft, type PageRange, type SplitState } from './splitModel';
import { openPdf, type OpenPdf } from './viewer/pdf';
import styles from './ReceiptFiles.module.css';

/** "Seiten 1–2, Seite 3": the ranges in words, for the notice and the summary. */
export function useRangesText(): (ranges: readonly PageRange[]) => string {
  const { t } = useI18n();
  return (ranges) => ranges.map((range) => t(range.pageFrom === range.pageTo ? 'split.ranges.page' : 'split.ranges.pages', { range: pagesText(range) })).join(', ');
}

/** One small page, drawn when the dialog shows it. The canvas stays empty where a canvas cannot draw (tests). */
function PageThumb({ doc, number }: { doc: OpenPdf['doc']; number: number }) {
  const { t } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const target = canvas.current;
    if (target === null) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | undefined;
    void (async () => {
      try {
        const page = await doc.getPage(number);
        const base = page.getViewport({ scale: 1, rotation: page.rotate });
        const width = 112;
        const scale = width / base.width;
        const factor = globalThis.devicePixelRatio || 1;
        const viewport = page.getViewport({
          scale: scale * factor,
          rotation: page.rotate,
        });
        const context = target.getContext('2d');
        if (context === null || cancelled) return;
        target.width = Math.floor(viewport.width);
        target.height = Math.floor(viewport.height);
        target.style.width = `${width}px`;
        target.style.height = `${Math.floor(base.height * scale)}px`;
        task = page.render({
          canvas: target,
          canvasContext: context,
          viewport,
        });
        await task.promise;
      } catch {
        // A page that cannot be drawn stays a blank frame; the cuts still work.
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, number]);
  return <canvas ref={canvas} className={styles['splitThumb']} role="img" aria-label={t('split.thumb', { number })} />;
}

type Loaded = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; pdf: OpenPdf };

/**
 * "Beleg teilen" (ADR-0066 section 2): the pages of a PDF file in order, a cut between two neighbours that starts a new receipt, and pages that belong to no receipt. A proposal of the
 * first reading is the starting point; without one every page is one document. The file itself is not changed; the command gives the receipt the first range and makes a receipt of
 * every further one. The dialog does not split while the form of the receipt holds unsaved input, since the values are read again.
 */
export function SplitDialog({
  receipt,
  open,
  onClose,
  unsaved = false,
  proposal,
}: {
  receipt: ReceiptDetail;
  open: boolean;
  onClose: () => void;
  unsaved?: boolean;
  proposal?: readonly PageRange[] | undefined;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const titleId = useId();
  const textOf = useRangesText();
  const candidates = splittableFiles(receipt.files);
  const [fileId, setFileId] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [state, setState] = useState<SplitState | undefined>(undefined);
  const [done, setDone] = useState<
    | {
        kept: PageRange;
        others: { id: string; pageFrom: number; pageTo: number }[];
      }
    | undefined
  >(undefined);
  const heading = useRef<HTMLHeadingElement>(null);

  const proposalFile = proposalFileOf(receipt);
  const chosen = candidates.find((file) => file.id === fileId) ?? proposalFile;

  useEffect(() => {
    if (!open) return;
    setFileId(proposalFileOf(receipt)?.id);
    setDone(undefined);
    const timer = setTimeout(() => heading.current?.focus(), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const chosenId = chosen?.id;
  useEffect(() => {
    if (!open || chosenId === undefined) return;
    const controller = new AbortController();
    let opened: OpenPdf | undefined;
    let ended = false;
    setLoaded({ status: 'loading' });
    setState(undefined);
    void (async () => {
      try {
        const { bytes } = await fetchFileBytes(chosenId, controller.signal);
        opened = await openPdf(bytes);
        if (ended) {
          void opened.destroy().catch(() => undefined);
          return;
        }
        const file = receipt.files.find((candidate) => candidate.id === chosenId);
        const held = file === undefined ? undefined : pageRangeOf(file);
        const first = held?.from ?? 1;
        const last = Math.min(held?.to ?? opened.doc.numPages, opened.doc.numPages);
        setState(stateFromRanges(first, last, chosenId === proposalFile?.id ? proposal : undefined));
        setLoaded({ status: 'ready', pdf: opened });
      } catch (error) {
        if (!ended) setLoaded({ status: 'error', error });
      }
    })();
    return () => {
      ended = true;
      controller.abort();
      if (opened !== undefined) void opened.destroy().catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chosenId]);

  const split = useMutation({
    mutationFn: (ranges: PageRange[]) =>
      callCommand('receipt.split', {
        receiptId: receipt.id,
        fileId: chosenId ?? '',
        ranges,
      }),
    onSuccess: async (result, ranges) => {
      setDone({ kept: ranges[0] as PageRange, others: result.newReceipts });
      await refreshAfterFiles(
        client,
        receipt.id,
        result.receipt as ReceiptDetail,
        result.newReceipts.map((entry) => entry.id),
      );
    },
  });

  const ranges = state === undefined ? [] : rangesOf(state);
  const valid = state !== undefined && splitsAnything(state);
  const pageCount = state === undefined ? 0 : state.last - state.first + 1;
  const belongs = (page: number): number => ranges.findIndex((range) => page >= range.pageFrom && page <= range.pageTo) + 1;

  const footer =
    done !== undefined ? (
      <div className="cluster">
        <button type="button" className="btn btn-primary" onClick={onClose} data-testid="split-continue">
          {t('split.done.continue')}
        </button>
      </div>
    ) : (
      <div className="cluster">
        <button type="button" className="btn btn-primary" disabled={!valid || unsaved || split.isPending} onClick={() => split.mutate(ranges)} data-testid="split-submit">
          {split.isPending ? t('split.busy') : t('split.submit')}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onClose} data-testid="split-cancel">
          {t('split.cancel')}
        </button>
      </div>
    );

  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} footer={footer} wide backdropCloses={false}>
      <div className="stack" data-testid="split-dialog">
        <h2 id={titleId} ref={heading} tabIndex={-1}>
          {done !== undefined ? t('split.done.title') : t('split.title')}
        </h2>
        {done !== undefined ? (
          <>
            <p>{t('split.done.lead', { range: textOf([done.kept]) })}</p>
            <ul className="stack-sm" data-testid="split-new">
              {done.others.map((entry) => (
                <li key={entry.id}>
                  <Link to="/receipts/$receiptId" params={{ receiptId: entry.id }}>
                    {t('split.done.link', {
                      range: textOf([{ pageFrom: entry.pageFrom, pageTo: entry.pageTo }]),
                    })}
                  </Link>
                </li>
              ))}
            </ul>
            <p className="muted">{t('split.done.undo')}</p>
          </>
        ) : (
          <>
            <p>{t('split.lead')}</p>
            {unsaved && (
              <Alert kind="info" live={false}>
                <span>{t('split.unsaved')}</span>
              </Alert>
            )}
            {candidates.length > 1 && (
              <label className="field">
                <span>{t('split.file')}</span>
                <select value={chosenId ?? ''} onChange={(event) => setFileId(event.target.value)} data-testid="split-file">
                  {candidates.map((file) => (
                    <option key={file.id} value={file.id}>
                      {file.originalName}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {loaded.status === 'loading' && <p className="muted">{t('split.loading')}</p>}
            {loaded.status === 'error' && <ErrorNotice error={loaded.error} />}
            {loaded.status === 'ready' && state !== undefined && pageCount < 2 && <p>{t('split.onePage')}</p>}
            {loaded.status === 'ready' && state !== undefined && pageCount >= 2 && (
              <>
                <ol className={styles['splitPages']} aria-label={t('split.pages')} data-testid="split-pages">
                  {Array.from({ length: pageCount }, (_, index) => state.first + index).map((page) => {
                    const left = state.left.has(page);
                    const number = belongs(page);
                    return (
                      <li key={page} data-testid="split-page">
                        <div className={styles['splitPage']} data-left={left}>
                          <PageThumb doc={loaded.pdf.doc} number={page} />
                          <div className={styles['splitInfo']}>
                            <strong>{t('split.page', { number: page })}</strong>
                            <span className="muted" data-testid="split-belongs">
                              {left ? t('split.none') : t('split.belongs', { number })}
                            </span>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={left}
                                onChange={() => setState(toggleLeft(state, page))}
                                aria-label={t('split.leave.for', {
                                  number: page,
                                })}
                                data-testid="split-leave"
                              />
                              <span>{t('split.leave')}</span>
                            </label>
                          </div>
                        </div>
                        {page < state.last && (
                          <div className={styles['splitCut']}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              aria-pressed={state.cuts.has(page)}
                              aria-label={t('split.cut.for', {
                                before: page,
                                after: page + 1,
                              })}
                              onClick={() => setState(toggleCut(state, page))}
                              data-testid="split-cut"
                            >
                              ✂ {t('split.cut')}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
                <div className="stack-sm" data-testid="split-summary" role="status">
                  {valid ? (
                    <>
                      <p>
                        {t('split.summary', {
                          count: ranges.length,
                          ranges: textOf(ranges),
                        })}
                      </p>
                      {ranges.length > 1 && (
                        <p>
                          {t('split.summary.new', {
                            count: ranges.length - 1,
                          })}
                        </p>
                      )}
                    </>
                  ) : (
                    <p>{t('split.summary.none')}</p>
                  )}
                  <p className="muted">{t('split.summary.replace')}</p>
                </div>
              </>
            )}
            {split.isError && <ErrorNotice error={split.error} />}
          </>
        )}
      </div>
    </Dialog>
  );
}

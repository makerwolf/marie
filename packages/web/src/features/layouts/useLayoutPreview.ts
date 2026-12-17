import { useCallback, useEffect, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { decodeDrawingImage, type Drawing, type DrawingImages } from '../receipts/viewer/drawing';
import { bytesOfBase64, layoutData, withGuides, type Layout, type PageFrame, type Problem } from './model';

/** The wait after the last change before the page is drawn again as a PDF. */
export const PREVIEW_DELAY_MS = 400;
/** The same for the fast preview: the answer is cheap (about 10 ms on the server), so the wait is short. */
export const FAST_PREVIEW_DELAY_MS = 80;

export interface LayoutPreview {
  /** The last PDF the server drew; it stays while a new one loads and while the layout has problems. */
  readonly bytes: ArrayBuffer | undefined;
  /** The last draw list of the fast preview, with its images decoded; it stays like `bytes`. */
  readonly drawing: { readonly drawing: Drawing; readonly images: DrawingImages } | undefined;
  /** Which of the two the newest answer was: that is the picture to show (the other one is older). */
  readonly shown: 'pdf' | 'drawing' | undefined;
  /** What the newest finished check found; empty when the layout is fine. */
  readonly problems: readonly Problem[];
  /** True from a change until the answer to it (or a newer one) has arrived. */
  readonly checking: boolean;
  /** The request failed (network, server): the last page stays. */
  readonly error: unknown;
  /** Where the renderer drew each element on the page shown (mm from the top left); stays with the page. */
  readonly frames: readonly PageFrame[];
  /** The page size in mm of the page shown, or undefined before the first page. */
  readonly pageMm: { readonly width: number; readonly height: number } | undefined;
  /** The real PDF of the layout as it is now (the download of the fast preview); undefined when the layout has problems. */
  readonly loadPdf: () => Promise<ArrayBuffer | undefined>;
}

export interface LayoutPreviewInput {
  layout: Layout;
  logoFileId: string | null;
  letterPaperFileId?: string | null;
  letterPaperFollowingFileId?: string | null;
  extraImageFileIds?: Readonly<Record<string, string>>;
  sample: string;
  language: 'de' | 'en';
  documentKind?: string;
  enabled: boolean;
  immediate?: boolean;
  /** The fast preview (a draw list painted in the browser) in place of the real PDF. */
  fast?: boolean;
}

const requestOf = (wanted: LayoutPreviewInput) =>
  ({
    layout: layoutData(withGuides(wanted.layout, [])),
    logoFileId: wanted.logoFileId,
    letterPaperFileId: wanted.letterPaperFileId ?? null,
    letterPaperFollowingFileId: wanted.letterPaperFollowingFileId ?? null,
    extraImageFileIds: { ...(wanted.extraImageFileIds ?? {}) },
    sample: wanted.sample as 'short',
    language: wanted.language,
    ...(wanted.documentKind !== undefined && wanted.documentKind !== '' && { documentKind: wanted.documentKind as 'invoice' }),
  }) as const;

/**
 * The preview of a layout that is not saved (`layout.preview`), drawn again after the input stopped changing: `PREVIEW_DELAY_MS` for the real PDF,
 * `FAST_PREVIEW_DELAY_MS` for the fast preview (a draw list, ADR-0050 "As built (fast preview, 2026-12-16)"). Choosing the other kind asks at once.
 * An answer counts only if no newer request was started since: a slow old answer never replaces a newer one. The picture of the other kind stays until
 * the first answer of the new kind has arrived, so switching never shows an empty page.
 */
export function useLayoutPreview(input: LayoutPreviewInput): LayoutPreview {
  const fast = input.fast === true;
  const [state, setState] = useState<Omit<LayoutPreview, 'loadPdf'>>({ bytes: undefined, drawing: undefined, shown: undefined, problems: [], checking: true, error: undefined, frames: [], pageMm: undefined });
  const latest = useRef(0);
  const first = useRef(true);
  const lastFast = useRef(fast);
  // The decoded images of the drawing shown, by sha256: the server leaves out the bytes of the ones the browser lists as known.
  const images = useRef(new Map<string, CanvasImageSource>());
  // Guides are never printed: the request leaves them out, so moving one renders nothing anew.
  const key = JSON.stringify([withGuides(input.layout, []), input.logoFileId, input.letterPaperFileId ?? null, input.letterPaperFollowingFileId ?? null, input.extraImageFileIds ?? {}, input.sample, input.language, input.documentKind ?? '', fast]);
  const current = useRef(input);
  current.current = input;
  useEffect(() => {
    if (!input.enabled) return;
    latest.current += 1;
    const mine = latest.current;
    const controller = new AbortController();
    setState((previous) => (previous.checking ? previous : { ...previous, checking: true }));
    const switched = lastFast.current !== fast;
    lastFast.current = fast;
    const timer = setTimeout(
      () => {
        const wanted = current.current;
        const failed = (error: unknown): void => {
          if (mine !== latest.current || controller.signal.aborted) return;
          setState((previous) => ({ ...previous, checking: false, error }));
        };
        if (fast) {
          callCommand('layout.preview', { ...requestOf(wanted), output: 'drawing', knownImages: [...images.current.keys()] }, { signal: controller.signal }).then(async (answer) => {
            if (mine !== latest.current) return;
            const drawing = answer.drawing;
            if (drawing === null) {
              setState((previous) => ({ ...previous, problems: answer.problems, checking: false, error: undefined }));
              return;
            }
            // The images are decoded before the picture is swapped, so painting never waits for one.
            const used = new Map<string, CanvasImageSource>();
            const fresh: CanvasImageSource[] = [];
            for (const [hash, image] of Object.entries(drawing.images)) {
              const known = images.current.get(hash);
              if (known !== undefined) used.set(hash, known);
              else if (image.contentBase64 !== null) {
                const decoded = await decodeDrawingImage(image.mimeType, image.contentBase64);
                if (decoded !== undefined) {
                  used.set(hash, decoded);
                  fresh.push(decoded);
                }
              }
            }
            if (mine !== latest.current) {
              for (const image of fresh) (image as { close?: () => void }).close?.();
              return;
            }
            for (const [hash, image] of images.current) if (!used.has(hash)) (image as { close?: () => void }).close?.();
            images.current = used;
            setState((previous) => ({
              ...previous,
              drawing: { drawing, images: used },
              shown: 'drawing',
              problems: answer.problems,
              checking: false,
              error: undefined,
              frames: answer.frames ?? [],
              pageMm: answer.pageWidthMm == null || answer.pageHeightMm == null ? undefined : { width: answer.pageWidthMm, height: answer.pageHeightMm },
            }));
          }, failed);
          return;
        }
        callCommand('layout.preview', requestOf(wanted), { signal: controller.signal }).then((answer) => {
          if (mine !== latest.current) return;
          setState((previous) =>
            answer.contentBase64 === null
              ? { ...previous, problems: answer.problems, checking: false, error: undefined }
              : {
                  ...previous,
                  bytes: bytesOfBase64(answer.contentBase64),
                  shown: 'pdf',
                  problems: answer.problems,
                  checking: false,
                  error: undefined,
                  frames: answer.frames ?? [],
                  pageMm: answer.pageWidthMm == null || answer.pageHeightMm == null ? undefined : { width: answer.pageWidthMm, height: answer.pageHeightMm },
                },
          );
        }, failed);
      },
      first.current || switched || current.current.immediate === true ? 0 : fast ? FAST_PREVIEW_DELAY_MS : PREVIEW_DELAY_MS,
    );
    first.current = false;
    return () => {
      clearTimeout(timer);
      controller.abort();
      // A newer run (or leaving) makes this one stale.
      latest.current += 1;
    };
    // The key stands for the input: the layout object itself changes identity without changing content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, input.enabled]);
  useEffect(
    () => () => {
      for (const image of images.current.values()) (image as { close?: () => void }).close?.();
      images.current.clear();
    },
    [],
  );
  const loadPdf = useCallback(async (): Promise<ArrayBuffer | undefined> => {
    const answer = await callCommand('layout.preview', requestOf(current.current));
    return answer.contentBase64 === null ? undefined : bytesOfBase64(answer.contentBase64);
  }, []);
  return { ...state, loadPdf };
}

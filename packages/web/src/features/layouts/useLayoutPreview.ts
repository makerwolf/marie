import { useEffect, useRef, useState } from 'react';
import { callCommand } from '../../api/client';
import { bytesOfBase64, layoutData, withGuides, type Layout, type PageFrame, type Problem } from './model';

/** The wait after the last change before the page is drawn again. */
export const PREVIEW_DELAY_MS = 400;

export interface LayoutPreview {
  /** The last page the server drew; it stays while a new one loads and while the layout has problems. */
  readonly bytes: ArrayBuffer | undefined;
  /** What the newest finished check found; empty when the layout is fine. */
  readonly problems: readonly Problem[];
  /** True from a change until the answer to it (or a newer one) has arrived. */
  readonly checking: boolean;
  /** The request failed (network, server): the last page stays. */
  readonly error: unknown;
  /** Where the renderer drew each element on the page `bytes` shows (mm from the top left); stays with the page. */
  readonly frames: readonly PageFrame[];
  /** The page size in mm of the page `bytes` shows, or undefined before the first page. */
  readonly pageMm: { readonly width: number; readonly height: number } | undefined;
}

/**
 * The real PDF of a layout that is not saved (`layout.preview`), drawn again `PREVIEW_DELAY_MS` after the input stopped changing.
 * An answer counts only if no newer request was started since: a slow old answer never replaces a newer one.
 */
export function useLayoutPreview(input: { layout: Layout; logoFileId: string | null; letterPaperFileId?: string | null; letterPaperFollowingFileId?: string | null; extraImageFileIds?: Readonly<Record<string, string>>; sample: string; language: 'de' | 'en'; documentKind?: string; enabled: boolean; immediate?: boolean }): LayoutPreview {
  const [state, setState] = useState<LayoutPreview>({ bytes: undefined, problems: [], checking: true, error: undefined, frames: [], pageMm: undefined });
  const latest = useRef(0);
  const first = useRef(true);
  // Guides are never printed: the request leaves them out, so moving one renders nothing anew.
  const key = JSON.stringify([withGuides(input.layout, []), input.logoFileId, input.letterPaperFileId ?? null, input.letterPaperFollowingFileId ?? null, input.extraImageFileIds ?? {}, input.sample, input.language, input.documentKind ?? '']);
  const current = useRef(input);
  current.current = input;
  useEffect(() => {
    if (!input.enabled) return;
    latest.current += 1;
    const mine = latest.current;
    const controller = new AbortController();
    setState((previous) => ({ ...previous, checking: true }));
    const timer = setTimeout(
      () => {
        const wanted = current.current;
        callCommand(
          'layout.preview',
          { layout: layoutData(withGuides(wanted.layout, [])), logoFileId: wanted.logoFileId, letterPaperFileId: wanted.letterPaperFileId ?? null, letterPaperFollowingFileId: wanted.letterPaperFollowingFileId ?? null, extraImageFileIds: { ...(wanted.extraImageFileIds ?? {}) }, sample: wanted.sample as 'short', language: wanted.language, ...(wanted.documentKind !== undefined && wanted.documentKind !== '' && { documentKind: wanted.documentKind as 'invoice' }) },
          { signal: controller.signal },
        ).then(
          (answer) => {
            if (mine !== latest.current) return;
            setState((previous) =>
              answer.contentBase64 === null
                ? { ...previous, problems: answer.problems, checking: false, error: undefined }
                : {
                    bytes: bytesOfBase64(answer.contentBase64),
                    problems: answer.problems,
                    checking: false,
                    error: undefined,
                    frames: answer.frames ?? [],
                    pageMm: answer.pageWidthMm == null || answer.pageHeightMm == null ? undefined : { width: answer.pageWidthMm, height: answer.pageHeightMm },
                  },
            );
          },
          (error: unknown) => {
            if (mine !== latest.current || controller.signal.aborted) return;
            setState((previous) => ({ ...previous, checking: false, error }));
          },
        );
      },
      first.current || current.current.immediate === true ? 0 : PREVIEW_DELAY_MS,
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
  return state;
}

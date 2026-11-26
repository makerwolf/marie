import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** Counts down whole seconds from `seconds` (undefined: not running). Restarts when `seconds` or `token` changes. */
export function useCountdown(seconds: number | undefined, token?: unknown): number {
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    if (seconds === undefined || seconds <= 0) {
      setRemaining(0);
      return;
    }
    const end = Date.now() + seconds * 1000;
    setRemaining(Math.ceil(seconds));
    const timer = setInterval(() => {
      const left = Math.ceil((end - Date.now()) / 1000);
      setRemaining(Math.max(0, left));
      if (left <= 0) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [seconds, token]);
  return remaining;
}

/** Copies text with the Clipboard API. `copied` is true for two seconds after a success; `failed` if the browser refused. */
export function useCopy(): { copy: (text: string) => Promise<void>; copied: boolean; failed: boolean } {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2000);
  }, []);
  return { copy, copied: state === 'copied', failed: state === 'failed' };
}

/** Calls `onDismiss` on Escape and on a pointer press outside `ref` while `active`. */
export function useDismiss(ref: RefObject<HTMLElement | null>, active: boolean, onDismiss: () => void): void {
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDismiss();
    };
    const onPointer = (event: PointerEvent): void => {
      if (ref.current !== null && event.target instanceof Node && !ref.current.contains(event.target)) onDismiss();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [ref, active, onDismiss]);
}

/** Saves a blob as a file in the browser: nothing leaves the page. */
export function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves text as a file in the browser. */
export function downloadText(fileName: string, text: string): void {
  downloadBlob(fileName, new Blob([text], { type: 'text/plain;charset=utf-8' }));
}

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * Moves the focus to something the current event is about to render (a new line, an opened menu): the function runs once, as soon as
 * React has put the change into the document, still before the browser handles the next key or click.
 *
 * Never a timer for this: a browser runs `setTimeout(…, 0)` only after it has painted, and handles input before it. The focus then
 * jumped back from a field the person had already gone to, and what was typed next landed in the wrong one.
 */
export function useFocusAfterRender(): (focus: () => void) => void {
  const pending = useRef<(() => void) | undefined>(undefined);
  const [, rendered] = useState(0);
  useLayoutEffect(() => {
    const focus = pending.current;
    pending.current = undefined;
    focus?.();
  });
  return useCallback((focus) => {
    pending.current = focus;
    rendered((n) => n + 1);
  }, []);
}

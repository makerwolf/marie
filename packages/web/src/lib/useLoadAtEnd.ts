import { useEffect, useRef, type RefObject } from 'react';

/** How far before the end of the list the next rows are fetched, so that a person who scrolls rarely sees the end. */
const AHEAD = '600px';

/**
 * Calls `load` when the element of the returned ref comes near the window's lower edge (a list that loads its
 * next rows by itself). `token` changes whenever rows arrived: the element is then looked at anew, because one
 * that is still in view after a load reports nothing by itself. Without IntersectionObserver nothing happens,
 * so the element should be a button that does the same.
 */
export function useLoadAtEnd<T extends Element>(enabled: boolean, load: () => void, token: unknown): RefObject<T | null> {
  const ref = useRef<T>(null);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const element = ref.current;
    if (!enabled || element === null || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { rootMargin: `0px 0px ${AHEAD} 0px` },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, token]);
  return ref;
}

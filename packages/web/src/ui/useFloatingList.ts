import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

const GAP = 2;
const EDGE = 8;
/** 16rem, the height of a list in its place (Combobox.module.css). */
const MAX_HEIGHT = 256;
/** Below this much room under the field the list opens above it, if there is more room there. */
const MIN_BELOW = 140;

/**
 * Where a suggestion list hangs when it must not be cut by a scrolling box around its field (the body of a dialog): fixed to the window, under the
 * field and as wide as it, above the field when the room below is small. It follows the field while anything scrolls or the window changes size.
 * Null while the list is not shown or not measured yet; the list is then in its place under the field as the style sheet says.
 */
export function useFloatingList(anchor: RefObject<HTMLElement | null>, shown: boolean): CSSProperties | null {
  const [style, setStyle] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!shown) {
      setStyle(null);
      return;
    }
    const place = (): void => {
      const element = anchor.current;
      if (element === null) return;
      const box = element.getBoundingClientRect();
      const below = window.innerHeight - box.bottom - GAP - EDGE;
      const above = box.top - GAP - EDGE;
      const up = below < MIN_BELOW && above > below;
      setStyle({
        position: 'fixed',
        left: box.left,
        width: box.width,
        right: 'auto',
        ...(up ? { top: 'auto', bottom: window.innerHeight - box.top + GAP } : { top: box.bottom + GAP, bottom: 'auto' }),
        maxHeight: Math.max(64, Math.min(MAX_HEIGHT, up ? above : below)),
      });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [anchor, shown]);
  return shown ? style : null;
}

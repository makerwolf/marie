/** The pure geometry of dragging over the preview page: millimetres and pixels, the nearest place, a clamped resize, the place of a footer column. No React here. */

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Extent {
  readonly width: number;
  readonly height: number;
}

/** Pixels per millimetre of the page as it is shown now (it follows zoom and resize). */
export const pxPerMm = (pageMm: number, pagePx: number): number => (pageMm > 0 ? pagePx / pageMm : 0);

export const mmToPx = (mm: number, pageMm: number, pagePx: number): number => mm * pxPerMm(pageMm, pagePx);

export const pxToMm = (px: number, pageMm: number, pagePx: number): number => {
  const factor = pxPerMm(pageMm, pagePx);
  return factor === 0 ? 0 : px / factor;
};

/** A frame of the renderer (millimetres from the top left of the page) as a box in pixels of the shown page. */
export function frameToBox(frame: { xMm: number; yMm: number; widthMm: number; heightMm: number }, pageMm: Extent, pagePx: Extent): Box {
  return {
    x: mmToPx(frame.xMm, pageMm.width, pagePx.width),
    y: mmToPx(frame.yMm, pageMm.height, pagePx.height),
    w: mmToPx(frame.widthMm, pageMm.width, pagePx.width),
    h: mmToPx(frame.heightMm, pageMm.height, pagePx.height),
  };
}

/** The left edge (mm) a block of `widthMm` has at a place: inside the margins, or in the middle. */
export function placeLeftMm(place: string, widthMm: number, pageWidthMm: number, marginMm: number): number {
  if (place === 'left') return marginMm;
  if (place === 'right') return pageWidthMm - marginMm - widthMm;
  return (pageWidthMm - widthMm) / 2;
}

/** The allowed place whose left edge is nearest to where the dragged block's left edge is now. The first of the list wins a tie. */
export function nearestPlace<P extends string>(leftMm: number, widthMm: number, pageWidthMm: number, marginMm: number, places: readonly P[]): P | undefined {
  let best: P | undefined;
  let distance = Number.POSITIVE_INFINITY;
  for (const place of places) {
    const away = Math.abs(placeLeftMm(place, widthMm, pageWidthMm, marginMm) - leftMm);
    if (away < distance) {
      best = place;
      distance = away;
    }
  }
  return best;
}

export interface SizeRange {
  readonly min: number;
  readonly max: number;
}

const clampTo = (value: number, range: SizeRange): number => Math.min(Math.max(value, range.min), range.max);
const tenth = (value: number): number => Math.round(value * 10) / 10;

/**
 * The size of a resized block: the start size plus the pointer's move (mm), each side kept inside its range. With `keepAspect` the one
 * ratio stays, the larger relative change leads, and the factor is kept inside what both ranges allow. Values are rounded to 0.1 mm
 * (and kept inside the range after that).
 */
export function clampResize(input: { width: number; height: number; dxMm: number; dyMm: number; keepAspect: boolean; widthRange: SizeRange; heightRange: SizeRange }): { width: number; height: number } {
  const { width, height, dxMm, dyMm, keepAspect, widthRange, heightRange } = input;
  if (!keepAspect || width <= 0 || height <= 0) {
    return { width: clampTo(tenth(clampTo(width + dxMm, widthRange)), widthRange), height: clampTo(tenth(clampTo(height + dyMm, heightRange)), heightRange) };
  }
  const byWidth = Math.abs(dxMm / width) >= Math.abs(dyMm / height);
  const wanted = byWidth ? (width + dxMm) / width : (height + dyMm) / height;
  const low = Math.max(widthRange.min / width, heightRange.min / height);
  const high = Math.min(widthRange.max / width, heightRange.max / height);
  const factor = low > high ? high : Math.min(Math.max(wanted, low), high);
  return { width: clampTo(tenth(width * factor), widthRange), height: clampTo(tenth(height * factor), heightRange) };
}

/**
 * Where a dragged footer column goes: among the other columns (their centres, left to right, mm), the index it takes when its centre is
 * at `xMm`. The result is the new index in the whole list (the dragged column included).
 */
export function columnTargetIndex(centersMm: readonly number[], from: number, xMm: number): number {
  let target = 0;
  centersMm.forEach((centre, index) => {
    if (index !== from && centre < xMm) target += 1;
  });
  return target;
}

/** A copy of the list with the item at `from` moved to `to`; the list itself when nothing moves. */
export function reordered<T>(list: readonly T[], from: number, to: number): readonly T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}

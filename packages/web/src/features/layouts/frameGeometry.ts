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

// --- free positions (ADR-0050 slice 4) ---------------------------------------------------------------------------------------------

export type Anchor = 'left' | 'right';

/** A rectangle in millimetres from the top left of the page. */
export interface RectMm {
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

/** A free position as the layout stores it: x is the distance of the anchor-side edge from that page edge, y the distance of the top from the top of the page. */
export interface FreePoint {
  readonly anchor: Anchor;
  readonly xMm: number;
  readonly yMm: number;
}

/** Positions are kept in steps of this many millimetres when dragged or moved with the keys. */
export const FREE_STEP_MM = 0.5;
export const FREE_STEP_BIG_MM = 5;

const half = (value: number): number => Math.round(value * 2) / 2;
const tenthOf = (value: number): number => Math.round(value * 10) / 10;

/** The left edge (mm from the page's left edge) of a free box. */
export const freeLeftMm = (point: FreePoint, widthMm: number, pageWidthMm: number): number => (point.anchor === 'left' ? point.xMm : pageWidthMm - point.xMm - widthMm);

/** The free position that puts a box (as drawn now) where it is: the anchor is the page side its centre is nearer to. Rounded to 0.1 mm. */
export function freeFromRect(rect: RectMm, pageWidthMm: number): FreePoint {
  const anchor: Anchor = rect.xMm + rect.widthMm / 2 < pageWidthMm / 2 ? 'left' : 'right';
  const x = anchor === 'left' ? rect.xMm : pageWidthMm - (rect.xMm + rect.widthMm);
  return { anchor, xMm: tenthOf(x), yMm: tenthOf(rect.yMm) };
}

/**
 * A free box moved by `dxMm`/`dyMm` (the pointer's move, or a key's step) from where it stands, kept entirely inside `area`. The anchor stays;
 * the new x and y are relative to it and rounded to 0.5 mm (inwards, so rounding never leaves the area).
 */
export function moveFree(input: { point: FreePoint; widthMm: number; heightMm: number; dxMm: number; dyMm: number; area: RectMm; pageWidthMm: number }): FreePoint {
  const { point, widthMm, heightMm, dxMm, dyMm, area, pageWidthMm } = input;
  const left = freeLeftMm(point, widthMm, pageWidthMm) + dxMm;
  const top = point.yMm + dyMm;
  // The anchor-side distance range that keeps the box in the area.
  const loX = point.anchor === 'left' ? area.xMm : pageWidthMm - (area.xMm + area.widthMm);
  const hiX = point.anchor === 'left' ? area.xMm + area.widthMm - widthMm : pageWidthMm - area.xMm - widthMm;
  const x = point.anchor === 'left' ? left : pageWidthMm - left - widthMm;
  const within = (value: number, lo: number, hi: number): number => {
    const low = Math.ceil(lo * 2) / 2;
    const high = Math.floor(hi * 2) / 2;
    return high < low ? low : Math.min(Math.max(half(value), low), high);
  };
  return { anchor: point.anchor, xMm: within(x, loX, hiX), yMm: within(top, area.yMm, area.yMm + area.heightMm - heightMm) };
}

export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];

/**
 * A rectangle resized by dragging one corner by (`dxMm`, `dyMm`): that corner follows the pointer, the opposite corner stays where it is.
 * Width and height each stay inside their range and inside the room the area leaves between the fixed edge and the area's edge. Without
 * `keepAspect` the sizes are rounded to 0.5 mm; with it one ratio stays (`clampResize`, 0.1 mm steps, the maxima limited to that room).
 */
export function resizeRect(input: { rect: RectMm; corner: Corner; dxMm: number; dyMm: number; area: RectMm; widthRange: SizeRange; heightRange: SizeRange; keepAspect?: boolean }): RectMm {
  const { rect, corner, dxMm, dyMm, area, widthRange, heightRange } = input;
  const east = corner === 'ne' || corner === 'se';
  const south = corner === 'sw' || corner === 'se';
  const right = rect.xMm + rect.widthMm;
  const bottom = rect.yMm + rect.heightMm;
  const roomWidth = east ? area.xMm + area.widthMm - rect.xMm : right - area.xMm;
  const roomHeight = south ? area.yMm + area.heightMm - rect.yMm : bottom - area.yMm;
  const growX = east ? dxMm : -dxMm;
  const growY = south ? dyMm : -dyMm;
  let widthMm: number;
  let heightMm: number;
  if (input.keepAspect === true) {
    const limited = (range: SizeRange, room: number): SizeRange => ({ min: range.min, max: Math.max(range.min, Math.min(range.max, Math.floor(room * 10) / 10)) });
    const size = clampResize({ width: rect.widthMm, height: rect.heightMm, dxMm: growX, dyMm: growY, keepAspect: true, widthRange: limited(widthRange, roomWidth), heightRange: limited(heightRange, roomHeight) });
    widthMm = size.width;
    heightMm = size.height;
  } else {
    const bound = (value: number, range: SizeRange, space: number): number => {
      const high = Math.min(range.max, Math.floor(space * 2) / 2);
      return Math.min(Math.max(half(value), range.min), Math.max(high, range.min));
    };
    widthMm = bound(rect.widthMm + growX, widthRange, roomWidth);
    heightMm = bound(rect.heightMm + growY, heightRange, roomHeight);
  }
  return { xMm: east ? rect.xMm : right - widthMm, yMm: south ? rect.yMm : bottom - heightMm, widthMm, heightMm };
}

/** A rectangle as a free position that keeps the given anchor (the distance from that page side and from the top, rounded to 0.1 mm). */
export function pointOfRect(rect: RectMm, anchor: Anchor, pageWidthMm: number): FreePoint {
  const x = anchor === 'left' ? rect.xMm : pageWidthMm - (rect.xMm + rect.widthMm);
  return { anchor, xMm: tenthOf(x), yMm: tenthOf(rect.yMm) };
}

/** The rectangle of a free box as drawn now. */
export const rectOfFree = (point: FreePoint, widthMm: number, heightMm: number, pageWidthMm: number): RectMm => ({ xMm: freeLeftMm(point, widthMm, pageWidthMm), yMm: point.yMm, widthMm, heightMm });

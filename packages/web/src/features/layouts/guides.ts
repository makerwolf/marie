/**
 * Guides of the layout editor (ADR-0050, "As built (guides)"): where a guide goes while it is dragged, and how an element that is moved or resized
 * snaps to them. Pure, so that the picture while dragging and the change on release are the same. Millimetres are from the top left of the page,
 * pixels from the top left of the page as shown; thresholds are pixels, so they feel the same at every zoom.
 */
import { freeLeftMm, pxPerMm, type Corner, type Extent, type FreePoint, type RectMm, type SizeRange } from './frameGeometry';
import type { Guide } from './model';

/** A dragged guide takes the corner of an element's frame when the pointer is this near it (px), in both directions. */
export const CORNER_SNAP_PX = 12;
/** An element that is moved or resized takes a guide when its edge is this near it (px). */
export const EDGE_SNAP_PX = 6;
/** Free positions of a guide are kept in steps of this many millimetres; a corner or a key gives finer ones (0.1). */
export const GUIDE_STEP_MM = 0.5;
export const GUIDE_STEP_BIG_MM = 5;

const half = (value: number): number => Math.round(value * 2) / 2;
const tenth = (value: number): number => Math.round(value * 10) / 10;
const EPS = 1e-6;

/** The extent of the page along the axis a guide measures (a vertical guide is measured along the width). */
export const extentOf = (axis: Guide['axis'], pageMm: Extent): number => (axis === 'vertical' ? pageMm.width : pageMm.height);

export interface GuideAt {
  /** The place in mm, or undefined when the pointer is not over the page (dropping there removes the guide). */
  readonly atMm: number | undefined;
  /** The corner of a frame the guide snapped to, in mm. */
  readonly corner?: { readonly xMm: number; readonly yMm: number };
}

/** The corner of one of the frames that lies within `CORNER_SNAP_PX` of the pointer in both directions; the nearest wins. */
export function nearestCorner(pointer: { x: number; y: number }, frames: readonly RectMm[], pxPerMillimetre: number): { xMm: number; yMm: number } | undefined {
  let best: { xMm: number; yMm: number } | undefined;
  let distance = Number.POSITIVE_INFINITY;
  for (const frame of frames) {
    for (const xMm of [frame.xMm, frame.xMm + frame.widthMm]) {
      for (const yMm of [frame.yMm, frame.yMm + frame.heightMm]) {
        const dx = Math.abs(xMm * pxPerMillimetre - pointer.x);
        const dy = Math.abs(yMm * pxPerMillimetre - pointer.y);
        if (dx > CORNER_SNAP_PX || dy > CORNER_SNAP_PX) continue;
        const away = Math.hypot(dx, dy);
        if (away < distance) {
          best = { xMm, yMm };
          distance = away;
        }
      }
    }
  }
  return best;
}

/**
 * Where a guide stands while its pointer is at `pointer` (px from the top left of the page): off the page it has no place; near a corner of a frame
 * it takes that corner's x (a vertical guide) or y (a horizontal one), rounded to 0.1 mm; anywhere else it follows the pointer in steps of 0.5 mm.
 */
export function guideAtPointer(input: { axis: Guide['axis']; pointer: { x: number; y: number }; frames: readonly RectMm[]; pageMm: Extent; pagePx: Extent }): GuideAt {
  const { axis, pointer, frames, pageMm, pagePx } = input;
  if (pointer.x < 0 || pointer.y < 0 || pointer.x > pagePx.width || pointer.y > pagePx.height) return { atMm: undefined };
  const factor = pxPerMm(pageMm.width, pagePx.width);
  const corner = factor === 0 ? undefined : nearestCorner(pointer, frames, factor);
  if (corner !== undefined) return { atMm: tenth(axis === 'vertical' ? corner.xMm : corner.yMm), corner };
  const raw = factor === 0 ? 0 : (axis === 'vertical' ? pointer.x : pointer.y) / factor;
  return { atMm: Math.min(Math.max(half(raw), 0), extentOf(axis, pageMm)) };
}

/** The guide of a layout's list moved to `atMm` (kept inside the page, 0.1 mm), or the list itself when nothing changes. */
export function movedGuide(guides: readonly Guide[], index: number, atMm: number, pageMm: Extent): readonly Guide[] {
  const guide = guides[index];
  if (guide === undefined) return guides;
  const at = tenth(Math.min(Math.max(atMm, 0), extentOf(guide.axis, pageMm)));
  if (at === guide.atMm) return guides;
  return guides.map((entry, position) => (position === index ? { ...entry, atMm: at } : entry));
}

/** The place of a guide the panel adds: the middle of the page, moved on by 5 mm while a guide of that direction stands there. */
export function addedAt(guides: readonly Guide[], axis: Guide['axis'], pageMm: Extent): number {
  const extent = extentOf(axis, pageMm);
  let at = tenth(extent / 2);
  while (guides.some((guide) => guide.axis === axis && Math.abs(guide.atMm - at) < EPS) && at + GUIDE_STEP_BIG_MM <= extent) at = tenth(at + GUIDE_STEP_BIG_MM);
  return at;
}

/** The position (mm) of an element's edge or of a guide that is nearest to `value`, within `threshold`. */
function nearestGuide(guides: readonly Guide[], axis: Guide['axis'], value: number, threshold: number): { index: number; at: number; away: number } | undefined {
  let best: { index: number; at: number; away: number } | undefined;
  guides.forEach((guide, index) => {
    if (guide.axis !== axis) return;
    const away = Math.abs(guide.atMm - value);
    if (away <= threshold + EPS && (best === undefined || away < best.away)) best = { index, at: guide.atMm, away };
  });
  return best;
}

export interface Thresholds {
  /** The snap distance in mm along x and along y (`EDGE_SNAP_PX` at the zoom shown now). */
  readonly xMm: number;
  readonly yMm: number;
}

/** The snap distances for the page as shown now. */
export const thresholdsOf = (pageMm: Extent, pagePx: Extent): Thresholds => ({
  xMm: pagePx.width <= 0 ? 0 : (EDGE_SNAP_PX * pageMm.width) / pagePx.width,
  yMm: pagePx.height <= 0 ? 0 : (EDGE_SNAP_PX * pageMm.height) / pagePx.height,
});

export interface Snapped {
  readonly point: FreePoint;
  /** The guides the element sits on now (indexes of the list), for the highlight. */
  readonly hit: readonly number[];
}

/**
 * A free element that was moved (`point`, already inside `area`): its left or right edge snaps to a vertical guide and its top or bottom edge to a
 * horizontal one, each axis by itself, the nearest wins. The result sits exactly on the guide (0.1 mm), inside the area, with the same anchor.
 */
export function snapMoved(input: { point: FreePoint; widthMm: number; heightMm: number; area: RectMm; pageWidthMm: number; guides: readonly Guide[]; threshold: Thresholds }): Snapped {
  const { point, widthMm, heightMm, area, pageWidthMm, guides, threshold } = input;
  const left = freeLeftMm(point, widthMm, pageWidthMm);
  const hit: number[] = [];
  let xMm = point.xMm;
  let yMm = point.yMm;
  const insideX = (edgeLeft: number): boolean => edgeLeft >= area.xMm - EPS && edgeLeft + widthMm <= area.xMm + area.widthMm + EPS;
  const insideY = (top: number): boolean => top >= area.yMm - EPS && top + heightMm <= area.yMm + area.heightMm + EPS;

  const byX = [nearestGuide(guides, 'vertical', left, threshold.xMm), nearestGuide(guides, 'vertical', left + widthMm, threshold.xMm)];
  const candidatesX = [
    byX[0] === undefined ? undefined : { ...byX[0], left: byX[0].at },
    byX[1] === undefined ? undefined : { ...byX[1], left: byX[1].at - widthMm },
  ].filter((entry): entry is NonNullable<typeof entry> => entry !== undefined && insideX(entry.left)).sort((a, b) => a.away - b.away);
  const chosenX = candidatesX[0];
  if (chosenX !== undefined) {
    xMm = tenth(point.anchor === 'left' ? chosenX.left : pageWidthMm - chosenX.left - widthMm);
    hit.push(chosenX.index);
  }
  const byY = [nearestGuide(guides, 'horizontal', point.yMm, threshold.yMm), nearestGuide(guides, 'horizontal', point.yMm + heightMm, threshold.yMm)];
  const candidatesY = [
    byY[0] === undefined ? undefined : { ...byY[0], top: byY[0].at },
    byY[1] === undefined ? undefined : { ...byY[1], top: byY[1].at - heightMm },
  ].filter((entry): entry is NonNullable<typeof entry> => entry !== undefined && insideY(entry.top)).sort((a, b) => a.away - b.away);
  const chosenY = candidatesY[0];
  if (chosenY !== undefined) {
    yMm = tenth(chosenY.top);
    hit.push(chosenY.index);
  }
  return { point: { anchor: point.anchor, xMm, yMm }, hit };
}

/** How one edge of a box grows with its size: the corner is at `at + sign * size / factor` (factor 2: the box grows to both sides from `at`). */
export interface GrowEdge {
  readonly at: number;
  readonly sign: 1 | -1;
  readonly factor: 1 | 2;
}

export interface SnappedSize {
  readonly width: number;
  readonly height: number;
  readonly hit: readonly number[];
}

/**
 * The size of a box whose corner is dragged: the corner snaps to a vertical guide along x and to a horizontal one along y, each axis by itself, within
 * the range of the size (a range wins over snapping). `width`/`height` are the size the drag gives without snapping; `growX`/`growY` how much the
 * pointer added to them. With `keepAspect` the axis nearer to its guide leads and the other size follows from the ratio. The snapped size is exact
 * to 0.1 mm; without a snap the given size comes back.
 */
export function snapSize(input: { width: number; height: number; growX: number; growY: number; edgeX: GrowEdge; edgeY: GrowEdge; startWidth: number; startHeight: number; widthRange: SizeRange; heightRange: SizeRange; keepAspect: boolean; guides: readonly Guide[]; threshold: Thresholds }): SnappedSize {
  const { width, height, edgeX, edgeY, widthRange, heightRange, guides, threshold } = input;
  const unsnapped: SnappedSize = { width, height, hit: [] };
  const rawX = edgeX.at + (edgeX.sign * (input.startWidth + input.growX)) / edgeX.factor;
  const rawY = edgeY.at + (edgeY.sign * (input.startHeight + input.growY)) / edgeY.factor;
  const gx = nearestGuide(guides, 'vertical', rawX, threshold.xMm);
  const gy = nearestGuide(guides, 'horizontal', rawY, threshold.yMm);
  const inRange = (value: number, range: SizeRange): boolean => value >= range.min - EPS && value <= range.max + EPS;
  const wantedWidth = gx === undefined ? undefined : tenth((edgeX.sign * (gx.at - edgeX.at) * edgeX.factor));
  const wantedHeight = gy === undefined ? undefined : tenth((edgeY.sign * (gy.at - edgeY.at) * edgeY.factor));
  const okX = gx !== undefined && wantedWidth !== undefined && inRange(wantedWidth, widthRange);
  const okY = gy !== undefined && wantedHeight !== undefined && inRange(wantedHeight, heightRange);
  if (!input.keepAspect) {
    return { width: okX ? wantedWidth! : width, height: okY ? wantedHeight! : height, hit: [...(okX ? [gx!.index] : []), ...(okY ? [gy!.index] : [])] };
  }
  const ratio = input.startWidth > 0 ? input.startHeight / input.startWidth : 1;
  const options: { away: number; width: number; height: number; index: number }[] = [];
  if (okX) options.push({ away: gx!.away, width: wantedWidth!, height: tenth(wantedWidth! * ratio), index: gx!.index });
  if (okY) options.push({ away: gy!.away, width: ratio > 0 ? tenth(wantedHeight! / ratio) : width, height: wantedHeight!, index: gy!.index });
  const usable = options.filter((option) => inRange(option.width, widthRange) && inRange(option.height, heightRange)).sort((a, b) => a.away - b.away)[0];
  return usable === undefined ? unsnapped : { width: usable.width, height: usable.height, hit: [usable.index] };
}

/** The edges of a rectangle's corner for `snapSize`: the dragged corner follows the pointer, the opposite one is `at`. */
export function growEdgesOf(rect: RectMm, corner: Corner): { edgeX: GrowEdge; edgeY: GrowEdge } {
  const east = corner === 'ne' || corner === 'se';
  const south = corner === 'sw' || corner === 'se';
  return {
    edgeX: east ? { at: rect.xMm, sign: 1, factor: 1 } : { at: rect.xMm + rect.widthMm, sign: -1, factor: 1 },
    edgeY: south ? { at: rect.yMm, sign: 1, factor: 1 } : { at: rect.yMm + rect.heightMm, sign: -1, factor: 1 },
  };
}

/** The rectangle with a new size and the same fixed (opposite) corner as `rect` has for `corner`. */
export function resizedTo(rect: RectMm, corner: Corner, widthMm: number, heightMm: number): RectMm {
  const east = corner === 'ne' || corner === 'se';
  const south = corner === 'sw' || corner === 'se';
  const clean = (value: number): number => Math.round(value * 1000) / 1000;
  return { xMm: clean(east ? rect.xMm : rect.xMm + rect.widthMm - widthMm), yMm: clean(south ? rect.yMm : rect.yMm + rect.heightMm - heightMm), widthMm, heightMm };
}

export interface Tick {
  readonly atMm: number;
  readonly major: boolean;
}

/** The marks of a ruler of `extentMm`: a labelled mark every `step` mm (at least 40 px apart), small ones in between when they are at least 4 px apart. */
export function rulerTicks(extentMm: number, pxPerMillimetre: number): { readonly step: number; readonly ticks: readonly Tick[] } {
  if (extentMm <= 0 || pxPerMillimetre <= 0) return { step: 10, ticks: [] };
  const step = [1, 2, 5, 10, 20, 50, 100].find((candidate) => candidate * pxPerMillimetre >= 40) ?? 100;
  const minor = ({ 1: 0, 2: 1, 5: 1, 10: 1, 20: 5, 50: 10, 100: 10 } as Record<number, number>)[step] ?? 0;
  const minorShown = minor > 0 && minor * pxPerMillimetre >= 4 ? minor : step;
  const ticks: Tick[] = [];
  for (let at = 0; at <= extentMm + EPS; at += minorShown) {
    const value = tenth(at);
    ticks.push({ atMm: value, major: Math.abs(value / step - Math.round(value / step)) < EPS });
  }
  return { step, ticks };
}

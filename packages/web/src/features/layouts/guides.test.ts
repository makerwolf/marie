import { describe, expect, it } from 'vitest';
import { addedAt, CORNER_SNAP_PX, growEdgesOf, guideAtPointer, movedGuide, nearestCorner, resizedTo, rulerTicks, snapMoved, snapSize, thresholdsOf } from './guides';

const pageMm = { width: 210, height: 297 };
// 4 px per mm: a page of 840 x 1188 px.
const pagePx = { width: 840, height: 1188 };
const frame = { xMm: 20, yMm: 50, widthMm: 60, heightMm: 20 };
const threshold = thresholdsOf(pageMm, pagePx);

describe('the thresholds', () => {
  it('are pixels, so they are fewer millimetres at a larger zoom', () => {
    expect(threshold.xMm).toBeCloseTo(1.5, 5);
    expect(thresholdsOf(pageMm, { width: 420, height: 594 }).xMm).toBeCloseTo(3, 5);
  });
});

describe('a guide that is dragged', () => {
  const at = (axis: 'vertical' | 'horizontal', x: number, y: number, frames = [frame]) => guideAtPointer({ axis, pointer: { x, y }, frames, pageMm, pagePx });

  it('follows the pointer in steps of 0.5 mm', () => {
    expect(at('vertical', 413, 300).atMm).toBe(103.5);
    expect(at('horizontal', 300, 410).atMm).toBe(102.5);
  });
  it('has no place off the page', () => {
    expect(at('vertical', -1, 300).atMm).toBeUndefined();
    expect(at('horizontal', 300, -5).atMm).toBeUndefined();
    expect(at('horizontal', 841, 300).atMm).toBeUndefined();
    expect(at('vertical', 300, 1189).atMm).toBeUndefined();
  });
  it('snaps to a corner of a frame only near it, in both directions', () => {
    // The corner (80, 50) mm is at (320, 200) px.
    expect(at('vertical', 320 + CORNER_SNAP_PX, 200 - CORNER_SNAP_PX)).toMatchObject({ atMm: 80, corner: { xMm: 80, yMm: 50 } });
    expect(at('horizontal', 320 + 2, 200 + 3)).toMatchObject({ atMm: 50, corner: { xMm: 80, yMm: 50 } });
    // Level with the corner in one direction only: free.
    expect(at('vertical', 322, 200 + CORNER_SNAP_PX + 1)).toEqual({ atMm: 80.5 });
    expect(at('vertical', 320 + CORNER_SNAP_PX + 1, 200).corner).toBeUndefined();
  });
  it('does not snap at the middle of an edge', () => {
    // Middle of the top edge: x 50 mm, y 50 mm.
    expect(at('vertical', 203, 200).corner).toBeUndefined();
    expect(at('horizontal', 203, 201).corner).toBeUndefined();
  });
  it('takes the nearest of several corners', () => {
    const other = { xMm: 83, yMm: 50, widthMm: 10, heightMm: 10 };
    // Pointer at (82.5 mm, 50 mm): the corner (83, 50) is nearer than (80, 50).
    expect(nearestCorner({ x: 82.5 * 4, y: 200 }, [frame, other], 4)).toEqual({ xMm: 83, yMm: 50 });
  });
  it('rounds a corner to 0.1 mm', () => {
    const odd = { xMm: 20.04, yMm: 50, widthMm: 60, heightMm: 20 };
    expect(at('vertical', 20.04 * 4, 200, [odd]).atMm).toBe(20);
  });
});

describe('guides of a list', () => {
  it('a guide is moved inside the page, in tenths, and the list stays when nothing changes', () => {
    const list = [{ axis: 'vertical', atMm: 10 }, { axis: 'horizontal', atMm: 20 }] as const;
    expect(movedGuide(list, 0, 12.34, pageMm)).toEqual([{ axis: 'vertical', atMm: 12.3 }, list[1]]);
    expect(movedGuide(list, 1, 400, pageMm)[1]).toEqual({ axis: 'horizontal', atMm: 297 });
    expect(movedGuide(list, 0, -3, pageMm)[0]).toEqual({ axis: 'vertical', atMm: 0 });
    expect(movedGuide(list, 0, 10, pageMm)).toBe(list);
  });
  it('a new one stands in the middle, and moves on by 5 mm while a guide is there', () => {
    expect(addedAt([], 'vertical', pageMm)).toBe(105);
    expect(addedAt([], 'horizontal', pageMm)).toBe(148.5);
    expect(addedAt([{ axis: 'vertical', atMm: 105 }], 'vertical', pageMm)).toBe(110);
    expect(addedAt([{ axis: 'vertical', atMm: 105 }, { axis: 'vertical', atMm: 110 }], 'vertical', pageMm)).toBe(115);
    expect(addedAt([{ axis: 'vertical', atMm: 105 }], 'horizontal', pageMm)).toBe(148.5);
  });
});

describe('an element that is moved', () => {
  const area = { xMm: 0, yMm: 0, widthMm: 210, heightMm: 100 };
  const point = { anchor: 'left' as const, xMm: 31, yMm: 20 };
  const base = { point, widthMm: 60, heightMm: 20, area, pageWidthMm: 210, threshold };

  it('takes a vertical guide with its left edge, exactly', () => {
    const result = snapMoved({ ...base, guides: [{ axis: 'vertical', atMm: 30.3 }] });
    expect(result.point).toEqual({ anchor: 'left', xMm: 30.3, yMm: 20 });
    expect(result.hit).toEqual([0]);
  });
  it('takes a vertical guide with its right edge, and keeps the anchor', () => {
    // Left 31, right 91; the guide at 90.2 is within 1.5 mm of the right edge.
    const right = { anchor: 'right' as const, xMm: 210 - 91, yMm: 20 };
    const result = snapMoved({ ...base, point: right, guides: [{ axis: 'vertical', atMm: 90.2 }] });
    expect(result.point.anchor).toBe('right');
    expect(result.point.xMm).toBe(119.8);
  });
  it('takes a horizontal guide with its top or bottom edge', () => {
    expect(snapMoved({ ...base, guides: [{ axis: 'horizontal', atMm: 19.5 }] }).point.yMm).toBe(19.5);
    expect(snapMoved({ ...base, guides: [{ axis: 'horizontal', atMm: 40.8 }] }).point.yMm).toBe(20.8);
  });
  it('snaps each axis by itself and the nearest guide wins', () => {
    const result = snapMoved({ ...base, guides: [{ axis: 'vertical', atMm: 32 }, { axis: 'vertical', atMm: 31.4 }, { axis: 'horizontal', atMm: 21 }] });
    expect(result.point).toEqual({ anchor: 'left', xMm: 31.4, yMm: 21 });
    expect([...result.hit].sort()).toEqual([1, 2]);
  });
  it('does not snap beyond the threshold, and takes no guide that would leave the area', () => {
    expect(snapMoved({ ...base, guides: [{ axis: 'vertical', atMm: 33 }] }).point).toEqual(point);
    expect(snapMoved({ ...base, point: { anchor: 'left', xMm: 0.5, yMm: 20 }, guides: [{ axis: 'vertical', atMm: 0 }] }).point.xMm).toBe(0);
    // A guide at 29.5 would take the left edge out of an area that starts at 30: it is not taken.
    const narrow = { ...base, area: { xMm: 30, yMm: 0, widthMm: 100, heightMm: 100 }, guides: [{ axis: 'vertical' as const, atMm: 29.5 }] };
    expect(snapMoved(narrow).point.xMm).toBe(31);
  });
  it('does nothing without guides', () => {
    expect(snapMoved({ ...base, guides: [] })).toEqual({ point, hit: [] });
  });
});

describe('an element that is resized', () => {
  const rect = { xMm: 20, yMm: 30, widthMm: 60, heightMm: 20 };
  const range = { min: 20, max: 190 };
  const heightRange = { min: 5, max: 100 };
  const common = { startWidth: 60, startHeight: 20, widthRange: range, heightRange, threshold };

  it('takes the dragged corner to a guide per axis and leaves the opposite corner', () => {
    const edges = growEdgesOf(rect, 'se');
    // The corner is dragged by (+9.5, +3) mm: it is at (89.5, 53); the guides are at 90.4 and 52.
    const snapped = snapSize({ ...common, ...edges, width: 69.5, height: 23, growX: 9.5, growY: 3, keepAspect: false, guides: [{ axis: 'vertical', atMm: 90.4 }, { axis: 'horizontal', atMm: 52 }] });
    expect(snapped).toMatchObject({ width: 70.4, height: 22 });
    expect(resizedTo(rect, 'se', snapped.width, snapped.height)).toEqual({ xMm: 20, yMm: 30, widthMm: 70.4, heightMm: 22 });
  });
  it('lets the corner at the left or top edge grow away from the fixed one', () => {
    const edges = growEdgesOf(rect, 'nw');
    // The nw corner is dragged by (-5, -4): it is at (15, 26); guides at 14.2 and 27.
    const snapped = snapSize({ ...common, ...edges, width: 65, height: 24, growX: 5, growY: 4, keepAspect: false, guides: [{ axis: 'vertical', atMm: 14.2 }, { axis: 'horizontal', atMm: 27 }] });
    expect(snapped).toMatchObject({ width: 65.8, height: 23 });
    expect(resizedTo(rect, 'nw', 65.8, 23)).toEqual({ xMm: 14.2, yMm: 27, widthMm: 65.8, heightMm: 23 });
  });
  it('a range wins over snapping', () => {
    const edges = growEdgesOf(rect, 'se');
    // The guide at 195 asks for a width of 175 which the range allows; one at 215 asks for 195 which it does not.
    expect(snapSize({ ...common, ...edges, width: 170, height: 20, growX: 109.5, growY: 0, keepAspect: false, guides: [{ axis: 'vertical', atMm: 195 }] }).width).toBe(170);
    expect(snapSize({ ...common, ...edges, width: 170, height: 20, growX: 109.5, growY: 0, keepAspect: false, guides: [{ axis: 'vertical', atMm: 190 }] }).width).toBe(170);
    expect(snapSize({ ...common, ...edges, width: 21, height: 20, growX: -39.5, growY: 0, keepAspect: false, guides: [{ axis: 'vertical', atMm: 39.5 }] }).width).toBe(21);
  });
  it('with a kept ratio the axis nearer to its guide leads and the other follows', () => {
    const edges = growEdgesOf(rect, 'se');
    // Ratio 1:3. Corner raw (89.5, 53): guide x at 90 (0.5 away) asks width 70 and height 23.3; the horizontal one at 52.5 (0.5 away too).
    const byX = snapSize({ ...common, ...edges, width: 69.5, height: 23.2, growX: 9.5, growY: 3, keepAspect: true, guides: [{ axis: 'vertical', atMm: 90 }, { axis: 'horizontal', atMm: 52.4 }] });
    expect(byX).toMatchObject({ width: 70, height: 23.3, hit: [0] });
    const byY = snapSize({ ...common, ...edges, width: 69.5, height: 23.2, growX: 9.5, growY: 3, keepAspect: true, guides: [{ axis: 'vertical', atMm: 90.9 }, { axis: 'horizontal', atMm: 53.1 }] });
    expect(byY).toEqual({ width: 69.3, height: 23.1, hit: [1] });
  });
  it('with a kept ratio a guide whose other size leaves its range is not taken', () => {
    const edges = growEdgesOf(rect, 'se');
    const tight = { ...common, heightRange: { min: 5, max: 23 } };
    const result = snapSize({ ...tight, ...edges, width: 69.5, height: 23, growX: 9.5, growY: 3, keepAspect: true, guides: [{ axis: 'vertical', atMm: 90.4 }] });
    // Width 70.4 needs height 23.5 > 23: no snap.
    expect(result).toEqual({ width: 69.5, height: 23, hit: [] });
  });
  it('knows a box that grows to both sides (a centred logo)', () => {
    // Centre at 105; the se corner is at 105 + width / 2.
    const result = snapSize({ ...common, startWidth: 60, startHeight: 20, edgeX: { at: 105, sign: 1, factor: 2 }, edgeY: { at: 10, sign: 1, factor: 1 }, width: 62, height: 20, growX: 2, growY: 0, keepAspect: false, guides: [{ axis: 'vertical', atMm: 136.4 }] });
    expect(result.width).toBe(62.8);
  });
  it('does nothing without guides', () => {
    expect(snapSize({ ...common, ...growEdgesOf(rect, 'se'), width: 61, height: 21, growX: 1, growY: 1, keepAspect: false, guides: [] })).toEqual({ width: 61, height: 21, hit: [] });
  });
});

describe('the ruler', () => {
  it('labels a mark at least 40 px apart and adds small marks when there is room', () => {
    const near = rulerTicks(210, 4);
    expect(near.step).toBe(10);
    expect(near.ticks.filter((tick) => tick.major).map((tick) => tick.atMm).slice(0, 3)).toEqual([0, 10, 20]);
    expect(near.ticks.some((tick) => tick.atMm === 1 && !tick.major)).toBe(true);
    const far = rulerTicks(210, 1);
    expect(far.step).toBe(50);
    expect(far.ticks.every((tick) => tick.atMm % 10 === 0)).toBe(true);
  });
  it('has no marks before the page is known', () => {
    expect(rulerTicks(0, 4).ticks).toEqual([]);
  });
});

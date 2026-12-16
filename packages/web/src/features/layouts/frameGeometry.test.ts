import { describe, expect, it } from 'vitest';
import { FREE_STEP_BIG_MM, FREE_STEP_MM, clampResize, freeFromRect, freeLeftMm, moveFree, pointOfRect, rectOfFree, resizeRect, CORNERS, columnTargetIndex, frameToBox, mmToPx, nearestPlace, placeLeftMm, pxToMm, reordered } from './frameGeometry';

describe('mm and px', () => {
  it('converts both ways at the shown size of an A4 page', () => {
    expect(mmToPx(105, 210, 420)).toBe(210);
    expect(pxToMm(210, 210, 420)).toBe(105);
    expect(frameToBox({ xMm: 20, yMm: 10, widthMm: 60, heightMm: 20 }, { width: 210, height: 297 }, { width: 630, height: 891 })).toEqual({ x: 60, y: 30, w: 180, h: 60 });
  });
  it('does not divide by zero before the page is known', () => {
    expect(pxToMm(10, 0, 100)).toBe(0);
    expect(mmToPx(10, 210, 0)).toBe(0);
  });
});

describe('places', () => {
  it('puts a block inside the margins or in the middle', () => {
    expect(placeLeftMm('left', 60, 210, 20)).toBe(20);
    expect(placeLeftMm('right', 60, 210, 20)).toBe(130);
    expect(placeLeftMm('center', 60, 210, 20)).toBe(75);
  });
  it('takes the nearest allowed place', () => {
    expect(nearestPlace(25, 60, 210, 20, ['left', 'center', 'right'])).toBe('left');
    expect(nearestPlace(100, 60, 210, 20, ['left', 'center', 'right'])).toBe('center');
    expect(nearestPlace(140, 60, 210, 20, ['left', 'center', 'right'])).toBe('right');
    expect(nearestPlace(-40, 60, 210, 20, ['left', 'center', 'right'])).toBe('left');
    expect(nearestPlace(300, 60, 210, 20, ['left', 'center', 'right'])).toBe('right');
  });
  it('knows only the places it is given', () => {
    expect(nearestPlace(75, 60, 210, 20, ['left', 'right'])).toBe('left');
    expect(nearestPlace(80, 60, 210, 20, ['left', 'right'])).toBe('right');
    expect(nearestPlace(76, 60, 210, 20, [])).toBeUndefined();
  });
});

describe('resize', () => {
  const widthRange = { min: 10, max: 100 };
  const heightRange = { min: 5, max: 30 };
  it('keeps the ratio and follows the larger change', () => {
    expect(clampResize({ width: 60, height: 20, dxMm: 30, dyMm: 0, keepAspect: true, widthRange, heightRange })).toEqual({ width: 90, height: 30 });
    expect(clampResize({ width: 60, height: 20, dxMm: 0, dyMm: -10, keepAspect: true, widthRange, heightRange })).toEqual({ width: 30, height: 10 });
  });
  it('stays inside both ranges with the ratio kept', () => {
    expect(clampResize({ width: 60, height: 20, dxMm: 500, dyMm: 0, keepAspect: true, widthRange, heightRange })).toEqual({ width: 90, height: 30 });
    expect(clampResize({ width: 60, height: 20, dxMm: -500, dyMm: 0, keepAspect: true, widthRange, heightRange })).toEqual({ width: 15, height: 5 });
  });
  it('changes each side alone without the ratio, and clamps it', () => {
    expect(clampResize({ width: 60, height: 20, dxMm: 10, dyMm: -3.04, keepAspect: false, widthRange, heightRange })).toEqual({ width: 70, height: 17 });
    expect(clampResize({ width: 60, height: 20, dxMm: 100, dyMm: 100, keepAspect: false, widthRange, heightRange })).toEqual({ width: 100, height: 30 });
    expect(clampResize({ width: 60, height: 20, dxMm: -100, dyMm: -100, keepAspect: false, widthRange, heightRange })).toEqual({ width: 10, height: 5 });
  });
  it('honours a lower maximum height (form A)', () => {
    expect(clampResize({ width: 60, height: 10, dxMm: 100, dyMm: 100, keepAspect: false, widthRange, heightRange: { min: 5, max: 12 } })).toEqual({ width: 100, height: 12 });
  });
});

describe('footer columns', () => {
  const centres = [40, 105, 170];
  it('finds the index the dragged column takes', () => {
    expect(columnTargetIndex(centres, 0, 120)).toBe(1);
    expect(columnTargetIndex(centres, 0, 190)).toBe(2);
    expect(columnTargetIndex(centres, 2, 20)).toBe(0);
    expect(columnTargetIndex(centres, 1, 105)).toBe(1);
  });
  it('reorders the list', () => {
    expect(reordered(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(reordered(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    const list = ['a', 'b'];
    expect(reordered(list, 1, 1)).toBe(list);
    expect(reordered(list, 0, 5)).toBe(list);
  });
});

describe('free positions', () => {
  const area = { xMm: 0, yMm: 0, widthMm: 210, heightMm: 45 };
  const input = (point: { anchor: 'left' | 'right'; xMm: number; yMm: number }, dxMm: number, dyMm: number) => ({ point, widthMm: 60, heightMm: 20, dxMm, dyMm, area, pageWidthMm: 210 });

  it('takes the anchor from the side the box is nearer to and measures from that edge', () => {
    expect(freeFromRect({ xMm: 20, yMm: 10, widthMm: 60, heightMm: 20 }, 210)).toEqual({ anchor: 'left', xMm: 20, yMm: 10 });
    expect(freeFromRect({ xMm: 130, yMm: 10.04, widthMm: 60, heightMm: 20 }, 210)).toEqual({ anchor: 'right', xMm: 20, yMm: 10 });
    expect(freeLeftMm({ anchor: 'right', xMm: 20, yMm: 10 }, 60, 210)).toBe(130);
    expect(freeLeftMm({ anchor: 'left', xMm: 20, yMm: 10 }, 60, 210)).toBe(20);
  });
  it('moves a left-anchored box by the pointer and rounds to half a millimetre', () => {
    expect(moveFree(input({ anchor: 'left', xMm: 20, yMm: 10 }, 10.3, 5.2))).toEqual({ anchor: 'left', xMm: 30.5, yMm: 15 });
  });
  it('measures x from the right edge for a right anchor: moving right makes the distance smaller', () => {
    expect(moveFree(input({ anchor: 'right', xMm: 20, yMm: 10 }, 10, 0))).toEqual({ anchor: 'right', xMm: 10, yMm: 10 });
    expect(moveFree(input({ anchor: 'right', xMm: 20, yMm: 10 }, -15, 0))).toEqual({ anchor: 'right', xMm: 35, yMm: 10 });
  });
  it('keeps the box inside the area on every side, for both anchors', () => {
    expect(moveFree(input({ anchor: 'left', xMm: 20, yMm: 10 }, 500, 500))).toEqual({ anchor: 'left', xMm: 150, yMm: 25 });
    expect(moveFree(input({ anchor: 'left', xMm: 20, yMm: 10 }, -500, -500))).toEqual({ anchor: 'left', xMm: 0, yMm: 0 });
    expect(moveFree(input({ anchor: 'right', xMm: 20, yMm: 10 }, -500, 0))).toEqual({ anchor: 'right', xMm: 150, yMm: 10 });
    expect(moveFree(input({ anchor: 'right', xMm: 20, yMm: 10 }, 500, 0))).toEqual({ anchor: 'right', xMm: 0, yMm: 10 });
  });
  it('rounds inwards, so a rounded value is never outside an area with fractional edges', () => {
    const odd = { xMm: 0.3, yMm: 0.3, widthMm: 100.2, heightMm: 40.2 };
    const moved = moveFree({ point: { anchor: 'left', xMm: 5, yMm: 5 }, widthMm: 50, heightMm: 20, dxMm: -500, dyMm: -500, area: odd, pageWidthMm: 210 });
    expect(moved).toEqual({ anchor: 'left', xMm: 0.5, yMm: 0.5 });
  });
  it('steps by 0.5 mm, and by 5 mm with Shift', () => {
    expect(moveFree(input({ anchor: 'left', xMm: 20, yMm: 10 }, FREE_STEP_MM, 0)).xMm).toBe(20.5);
    expect(moveFree(input({ anchor: 'left', xMm: 20, yMm: 10 }, 0, FREE_STEP_BIG_MM)).yMm).toBe(15);
    expect(moveFree(input({ anchor: 'right', xMm: 20, yMm: 10 }, -FREE_STEP_MM, 0)).xMm).toBe(20.5);
  });
  describe('resizes at any of the four corners', () => {
    const base = { area: { xMm: 10, yMm: 10, widthMm: 190, heightMm: 80 }, widthRange: { min: 20, max: 100 }, heightRange: { min: 5, max: 40 } };
    const rect = { xMm: 50, yMm: 30, widthMm: 60, heightMm: 20 };
    it('lets the dragged corner follow and keeps the opposite one', () => {
      expect(resizeRect({ ...base, rect, corner: 'se', dxMm: 10.2, dyMm: 4 })).toEqual({ xMm: 50, yMm: 30, widthMm: 70, heightMm: 24 });
      expect(resizeRect({ ...base, rect, corner: 'nw', dxMm: -10, dyMm: -4 })).toEqual({ xMm: 40, yMm: 26, widthMm: 70, heightMm: 24 });
      expect(resizeRect({ ...base, rect, corner: 'ne', dxMm: 10, dyMm: -4 })).toEqual({ xMm: 50, yMm: 26, widthMm: 70, heightMm: 24 });
      expect(resizeRect({ ...base, rect, corner: 'sw', dxMm: -10, dyMm: 4 })).toEqual({ xMm: 40, yMm: 30, widthMm: 70, heightMm: 24 });
      for (const corner of CORNERS) {
        const out = resizeRect({ ...base, rect, corner, dxMm: 3, dyMm: -2 });
        // The opposite corner stays.
        const fixedX = corner === 'nw' || corner === 'sw' ? out.xMm + out.widthMm : out.xMm;
        const fixedY = corner === 'nw' || corner === 'ne' ? out.yMm + out.heightMm : out.yMm;
        expect([fixedX, fixedY]).toEqual([corner === 'nw' || corner === 'sw' ? 110 : 50, corner === 'nw' || corner === 'ne' ? 50 : 30]);
      }
    });
    it('stays inside the range and the room the area leaves', () => {
      expect(resizeRect({ ...base, rect, corner: 'se', dxMm: 500, dyMm: 500 })).toEqual({ xMm: 50, yMm: 30, widthMm: 100, heightMm: 40 });
      expect(resizeRect({ ...base, rect: { ...rect, xMm: 150 }, corner: 'se', dxMm: 500, dyMm: 0 }).widthMm).toBe(50);
      // Left of the fixed right edge there are 50 - 10 = 40 mm to the area's left edge.
      expect(resizeRect({ ...base, rect, corner: 'nw', dxMm: -500, dyMm: -500 })).toEqual({ xMm: 10, yMm: 10, widthMm: 100, heightMm: 40 });
      expect(resizeRect({ ...base, rect, corner: 'sw', dxMm: 500, dyMm: 0 }).widthMm).toBe(20);
      expect(resizeRect({ ...base, rect, corner: 'ne', dxMm: -500, dyMm: 500 })).toMatchObject({ yMm: 45, heightMm: 5, widthMm: 20 });
    });
    it('keeps the aspect ratio when asked, in steps of 0.1 mm, inside the room', () => {
      const out = resizeRect({ ...base, rect, corner: 'se', dxMm: 15, dyMm: 0, keepAspect: true });
      expect(out).toEqual({ xMm: 50, yMm: 30, widthMm: 75, heightMm: 25 });
      const nw = resizeRect({ ...base, rect, corner: 'nw', dxMm: -15, dyMm: 0, keepAspect: true });
      expect(nw).toEqual({ xMm: 35, yMm: 25, widthMm: 75, heightMm: 25 });
      const room = resizeRect({ ...base, rect: { xMm: 100, yMm: 30, widthMm: 60, heightMm: 20 }, corner: 'se', dxMm: 100, dyMm: 100, keepAspect: true });
      expect(room.xMm + room.widthMm).toBeLessThanOrEqual(200);
      expect(room.widthMm / room.heightMm).toBeCloseTo(3, 0);
    });
    it('turns a rectangle back into a point that keeps the anchor', () => {
      expect(pointOfRect({ xMm: 40, yMm: 26.04, widthMm: 70, heightMm: 24 }, 'left', 210)).toEqual({ anchor: 'left', xMm: 40, yMm: 26 });
      expect(pointOfRect({ xMm: 40, yMm: 26, widthMm: 70, heightMm: 24 }, 'right', 210)).toEqual({ anchor: 'right', xMm: 100, yMm: 26 });
      const point = { anchor: 'right' as const, xMm: 20, yMm: 10 };
      expect(pointOfRect(rectOfFree(point, 60, 20, 210), 'right', 210)).toEqual(point);
    });
  });
});

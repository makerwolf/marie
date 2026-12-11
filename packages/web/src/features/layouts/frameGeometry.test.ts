import { describe, expect, it } from 'vitest';
import { clampResize, columnTargetIndex, frameToBox, mmToPx, nearestPlace, placeLeftMm, pxToMm, reordered } from './frameGeometry';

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

import { describe, expect, it } from 'vitest';
import { clamp, fitScale, maxImageScale, nextRotation, outputScale, rotated } from './fit';

const A4 = { width: 595, height: 842 };

describe('document viewer geometry', () => {
  it('fits the height of a portrait page into a tall stage, and the width into a narrow one', () => {
    expect(fitScale('height', A4, 0, { width: 800, height: 700 }, 0)).toBeCloseTo(700 / 842);
    expect(fitScale('width', A4, 0, { width: 400, height: 900 }, 0)).toBeCloseTo(400 / 595);
  });

  it('a rotated page swaps its sides', () => {
    expect(rotated(A4, 90)).toEqual({ width: 842, height: 595 });
    expect(fitScale('height', A4, 90, { width: 900, height: 600 }, 0)).toBeCloseTo(600 / 595);
    expect(nextRotation(270)).toBe(0);
    expect(nextRotation(0)).toBe(90);
  });

  it('never enlarges an image beyond two device pixels per image pixel', () => {
    expect(maxImageScale(1)).toBe(2);
    expect(maxImageScale(2)).toBe(1);
    expect(maxImageScale(3)).toBeCloseTo(2 / 3);
    expect(clamp(5, maxImageScale(2))).toBe(1);
    expect(clamp(0.001, 2)).toBeGreaterThan(0);
  });

  it('draws a page at the device resolution, at most twice, less when it would need too many pixels', () => {
    expect(outputScale(1, { width: 600, height: 800 })).toBe(1);
    expect(outputScale(3, { width: 600, height: 800 })).toBe(2);
    expect(outputScale(2, { width: 6000, height: 8000 })).toBeLessThan(2);
  });

  it('a stage of no size gives a scale of 1, not NaN', () => {
    expect(fitScale('height', A4, 0, { width: 0, height: 0 })).toBe(1);
  });
});

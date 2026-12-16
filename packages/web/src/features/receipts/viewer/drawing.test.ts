import { describe, expect, it, vi } from 'vitest';
import { pageMatrix, paintDrawing, type Drawing } from './drawing';

class FakePath {
  constructor(readonly d: string) {}
}

function fakeContext() {
  const calls: string[] = [];
  const context = {
    canvas: { width: 600, height: 850 },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    setTransform: (...m: number[]) => calls.push(`setTransform ${m.join(',')}`),
    transform: (...m: number[]) => calls.push(`transform ${m.join(',')}`),
    translate: (x: number, y: number) => calls.push(`translate ${x},${y}`),
    scale: (x: number, y: number) => calls.push(`scale ${x},${y}`),
    fillRect: () => calls.push('fillRect'),
    fill: (path: FakePath) => calls.push(`fill ${path.d} ${String(context.fillStyle)}`),
    stroke: (path: FakePath) => calls.push(`stroke ${path.d} ${String(context.strokeStyle)} ${context.lineWidth}`),
    drawImage: (_image: unknown, ...rest: number[]) => calls.push(`drawImage ${rest.join(',')}`),
  };
  return { context: context as unknown as CanvasRenderingContext2D, calls };
}

const drawing: Drawing = {
  widthPt: 100,
  heightPt: 200,
  glyphs: { '1': 'M0 0L10 0Z', '2': 'M0 0L5 0Z' },
  images: {},
  pages: [
    {
      ops: [
        { t: 'q' },
        { t: 'm', m: [0.5, 0, 0, 0.5, 10, 10] },
        { t: 'f', d: 'M0 0h5v5h-5Z', c: '#ececec' },
        { t: 's', d: 'M0 0L9 0', c: '#bbbbbb', w: 0.5 },
        { t: 'x', x: 20, y: 30, s: 10, c: '#111111', g: [1, 2, 1], d: [0, 6, 9] },
        { t: 'i', k: 'abc' },
        { t: 'Q' },
      ],
    },
  ],
};

describe('paintDrawing', () => {
  it('replays the operations in order: glyphs once per id and place, an image upside down, saves and restores balanced', () => {
    vi.stubGlobal('Path2D', FakePath);
    const { context, calls } = fakeContext();
    paintDrawing(context, { drawing, images: new Map([['abc', {} as CanvasImageSource]]) }, 0, 2);
    expect(calls[0]).toBe('setTransform 1,0,0,1,0,0');
    expect(calls).toContain('fillRect');
    expect(calls).toContain('setTransform 2,0,0,2,0,0');
    expect(calls).toContain('transform 0.5,0,0,0.5,10,10');
    expect(calls).toContain('fill M0 0h5v5h-5Z #ececec');
    expect(calls).toContain('stroke M0 0L9 0 #bbbbbb 0.5');
    expect(calls.filter((call) => call.startsWith('fill M0 0L'))).toEqual(['fill M0 0L10 0Z #111111', 'fill M0 0L5 0Z #111111', 'fill M0 0L10 0Z #111111']);
    // the glyph at x 6 pt (size 10: 0.01 per unit) is 600 units to the right of the one before it
    expect(calls).toContain('translate 600,0');
    expect(calls).toContain('translate 300,0');
    expect(calls).toContain('drawImage 0,0,1,1');
    expect(calls.filter((call) => call === 'save').length).toBe(calls.filter((call) => call === 'restore').length);
    vi.unstubAllGlobals();
  });

  it('turns the page by 90, 180 and 270 degrees clockwise', () => {
    expect(pageMatrix(drawing, 2, 0)).toEqual([2, 0, 0, 2, 0, 0]);
    expect(pageMatrix(drawing, 2, 90)).toEqual([0, 2, -2, 0, 400, 0]);
    expect(pageMatrix(drawing, 2, 180)).toEqual([-2, 0, 0, -2, 200, 400]);
    expect(pageMatrix(drawing, 2, 270)).toEqual([0, -2, 2, 0, 0, 200]);
    // a point at the top left of the page (0,0) lands at the top right after 90 degrees
    const [a, b, c, d, e, f] = pageMatrix(drawing, 1, 90);
    expect([a * 0 + c * 0 + e, b * 0 + d * 0 + f]).toEqual([200, 0]);
  });
});

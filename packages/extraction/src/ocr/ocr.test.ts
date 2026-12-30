/** The arithmetic around the two networks, with networks made up for the test. The real ones: packages/server/src/ocr-isolation.test.ts. */
import { describe, expect, it } from 'vitest';
import { charactersOf, decodeCtc } from './decode.js';
import { boxesFromMap, foldAngle, median, minAreaBox } from './geometry.js';
import { cutBox, turn, type Planes, type Raster } from './raster.js';
import { findBoxes, itemsOf, readPage, turnBox, type Networks } from './read-page.js';

const white = (width: number, height: number): { width: number; height: number; data: Uint8ClampedArray } => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });
const ink = (image: { width: number; data: Uint8ClampedArray }, x: number, y: number): void => {
  image.data.set([0, 0, 0, 255], 4 * (y * image.width + x));
};

describe('boxes from the probability map', () => {
  it('finds each region, grows it, and drops weak and tiny ones', () => {
    const width = 100;
    const map = new Float32Array(width * 60);
    const fill = (x0: number, y0: number, x1: number, y1: number, p: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) map[y * width + x] = p;
    };
    fill(10, 10, 50, 18, 0.9);
    fill(60, 10, 90, 18, 0.5); // text pixels, but not sure enough as a region
    fill(10, 40, 40, 42, 0.9); // two pixels high
    const boxes = boxesFromMap(map, width, 60);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.cx).toBeCloseTo(30);
    expect(boxes[0]?.cy).toBeCloseTo(14);
    // 40 x 8 grown by 320 * 1.5 / 96 = 5 on every side
    expect(boxes[0]?.width).toBeCloseTo(50);
    expect(boxes[0]?.height).toBeCloseTo(18);
    expect(boxes[0]?.angle).toBeCloseTo(0);
  });

  it('gives a slanted line its slope', () => {
    const a = 0.2;
    const corner = (u: number, v: number) => ({ x: 50 + u * Math.cos(a) - v * Math.sin(a), y: 50 + u * Math.sin(a) + v * Math.cos(a) });
    const box = minAreaBox([corner(-30, -4), corner(30, -4), corner(30, 4), corner(-30, 4), corner(0, 0)]);
    expect(box?.angle).toBeCloseTo(a);
    expect(box?.width).toBeCloseTo(60);
    expect(box?.height).toBeCloseTo(8);
  });

  it('folds angles and takes the middle value', () => {
    expect(foldAngle(Math.PI)).toBeCloseTo(0);
    expect(foldAngle(-Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(median([5, 1, 9])).toBe(5);
    expect(median([])).toBe(0);
  });
});

describe('pixels', () => {
  it('turns by quarter turns clockwise, and a box with the page', () => {
    const image = white(3, 2);
    ink(image, 0, 0);
    for (const [quarters, x, y] of [[1, 1, 0], [2, 2, 1], [3, 0, 2]] as const) {
      const turned = turn(image, quarters);
      expect([turned.width, turned.height]).toEqual(quarters === 2 ? [3, 2] : [2, 3]);
      expect(turned.data[4 * (y * turned.width + x)]).toBe(0);
      expect(turnBox({ cx: 0.5, cy: 0.5, width: 1, height: 1, angle: 0 }, image, quarters)).toMatchObject({ cx: x + 0.5, cy: y + 0.5 });
    }
  });

  it('cuts a box out upright; outside the page is white', () => {
    const image = white(20, 20);
    for (let x = 5; x < 15; x++) ink(image, x, 10);
    const cut = cutBox(image, { cx: 10, cy: 10.5, width: 20, height: 3, angle: 0 }, 3, 100);
    expect([cut.width, cut.height]).toEqual([20, 3]);
    expect([...Array(20).keys()].filter((x) => (cut.data[4 * (20 + x)] as number) < 128)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(cutBox(image, { cx: -50, cy: -50, width: 10, height: 10, angle: 0 }, 2, 100).data.every((v) => v === 255)).toBe(true);
  });
});

describe('characters', () => {
  it('reads the list of the configuration file, quotes included', () => {
    expect(charactersOf("PostProcess:\n  name: CTCLabelDecode\n  character_dict:\n  - '0'\n  - A\n  - ''''\n  - '\"'\n  - €\n")).toEqual(['0', 'A', "'", '"', '€']);
    expect(() => charactersOf('PostProcess:\n')).toThrow();
  });

  it('joins repeats, drops the empty class, knows the space as the last class', () => {
    // classes: nothing, a, b, space
    const steps = [1, 1, 0, 1, 3, 2];
    const scores = new Float32Array(steps.length * 4);
    steps.forEach((best, t) => (scores[t * 4 + best] = 0.8));
    const line = decodeCtc(scores, steps.length, 4, ['a', 'b']);
    expect(line.text).toBe('aa b');
    expect(line.confidence).toBeCloseTo(0.8);
    expect(line.centres).toHaveLength(4);
    expect(() => decodeCtc(scores, steps.length, 4, ['a'])).toThrow();
  });

  it('splits a box that spans two columns', () => {
    const line = { text: 'ab 12', confidence: 1, centres: [0.02, 0.05, 0.07, 0.9, 0.95] };
    expect(itemsOf(line, 100, 50, 200, 10).map((item) => [item.str, Math.round(item.x)])).toEqual([['ab', 100], ['12', 280]]);
  });
});

describe('reading a page', () => {
  /** A page whose ink is one wide bar; the made-up recognition is sure only when the bar's thicker end is on the left (the page is upright). */
  function pageWithBar(): Raster {
    const image = white(320, 160);
    for (let x = 60; x < 260; x++) for (let y = x < 100 ? 70 : 76; y < (x < 100 ? 90 : 84); y++) ink(image, x, y);
    return image;
  }
  const networks: Networks = {
    characters: ['X'],
    detect: async (input: Planes) => {
      const size = input.width * input.height;
      const data = new Float32Array(size);
      for (let i = 0; i < size; i++) data[i] = (input.data[i] as number) < 0 ? 0.95 : 0;
      return { data, dims: [1, 1, input.height, input.width] };
    },
    recognise: async (input: Planes) => {
      const dark = (from: number, to: number) => {
        let n = 0;
        for (let y = 0; y < input.height; y++) for (let x = from; x < to; x++) if ((input.data[y * input.width + x] as number) < 0) n += 1;
        return n;
      };
      const half = Math.floor(input.width / 2);
      const sure = dark(0, half) > dark(half, input.width) ? 0.99 : 0.6;
      return { data: new Float32Array([0, sure, 0]), dims: [1, 1, 3] };
    },
  };

  it.each([0, 1, 2, 3] as const)('finds the way up of a page lying %i quarter turns over', async (quarters) => {
    const page = await readPage(networks, turn(pageWithBar(), quarters), 2);
    expect(page.turned).toBe((4 - quarters) % 4);
    expect(page.layout).toHaveLength(1);
    expect(page.layout[0]).toMatchObject({ page: 2, text: 'X' });
    expect(page.confidence).toBeCloseTo(0.99);
  });

  it('stops before the next line when the call is given up', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readPage(networks, pageWithBar(), 1, controller.signal)).rejects.toThrow('aborted');
  });

  it('answers with nothing for an empty page', async () => {
    expect(await readPage(networks, white(200, 100), 1)).toMatchObject({ layout: [], confidence: 0, turned: 0 });
  });
});

describe('the text finder on a page whose sides are no multiple of 32', () => {
  const darkIsText: Networks = {
    characters: ['X'],
    detect: async (input: Planes) => {
      const size = input.width * input.height;
      const data = new Float32Array(size);
      for (let i = 0; i < size; i++) data[i] = (input.data[i] as number) < 0 ? 0.95 : 0;
      return { data, dims: [1, 1, input.height, input.width] };
    },
    recognise: async () => ({ data: new Float32Array([0, 0.9, 0]), dims: [1, 1, 3] }),
  };
  /** A dark bar of the given size, turned by `angle` around its centre. */
  function bar(image: Raster & { data: Uint8ClampedArray }, cx: number, cy: number, width: number, height: number, angle: number): void {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const u = (x + 0.5 - cx) * cos + (y + 0.5 - cy) * sin;
        const v = -(x + 0.5 - cx) * sin + (y + 0.5 - cy) * cos;
        if (Math.abs(u) <= width / 2 && Math.abs(v) <= height / 2) ink(image, x, y);
      }
    }
  }
  /** The model finds the core of a line; the box is grown by area * ratio / perimeter on every side. */
  const grown = (width: number, height: number): [number, number] => {
    const d = (width * height * 1.5) / (2 * (width + height));
    return [width + 2 * d, height + 2 * d];
  };

  it('puts a slanted and an upright box at the right place, size and angle', async () => {
    // 330 x 170 becomes 352 x 192: with a stretch, x and y would be scaled by 1.07 and 1.13 and the angles would change
    const page = white(330, 170);
    const slant = (30 * Math.PI) / 180;
    bar(page, 120, 60, 160, 14, slant);
    bar(page, 290, 100, 12, 90, 0);
    const boxes = (await findBoxes(darkIsText, page)).sort((a, b) => a.cx - b.cx);
    expect(boxes).toHaveLength(2);
    const [slanted, upright] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
    const [w1, h1] = grown(160, 14);
    expect([slanted.cx, slanted.cy]).toEqual([expect.closeTo(120, 0), expect.closeTo(60, 0)]);
    expect(slanted.width).toBeCloseTo(w1, -1);
    expect(slanted.height).toBeCloseTo(h1, -1);
    expect(Math.abs(slanted.angle - slant)).toBeLessThan((0.5 * Math.PI) / 180);
    const [w2, h2] = grown(90, 12);
    expect([upright.cx, upright.cy]).toEqual([expect.closeTo(290, 0), expect.closeTo(100, 0)]);
    expect(upright.width).toBeCloseTo(w2, -1);
    expect(upright.height).toBeCloseTo(h2, -1);
    expect(Math.abs(Math.abs(upright.angle) - Math.PI / 2)).toBeLessThan((0.5 * Math.PI) / 180);
  });

  it('gives no box for what the model sees in the white padding', async () => {
    const padded: Networks = {
      ...darkIsText,
      detect: async (input: Planes) => {
        const data = new Float32Array(input.width * input.height);
        // beyond the 330 x 170 of the page
        for (let y = 100; y < 116; y++) for (let x = 335; x < 350; x++) data[y * input.width + x] = 0.95;
        return { data, dims: [1, 1, input.height, input.width] };
      },
    };
    expect(await findBoxes(padded, white(330, 170))).toEqual([]);
  });
});

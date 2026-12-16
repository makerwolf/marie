/**
 * The geometry of the text finder: from the probability map of the detection model to rotated boxes around text lines
 * (the "DB" post-processing of PaddleOCR, written anew for this purpose). Pure functions, no image library.
 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A rotated rectangle: centre, size along its own axes, and the angle of its long axis in radians (-PI/2, PI/2], y grows downwards. */
export interface Box {
  readonly cx: number;
  readonly cy: number;
  /** Along the reading direction (the longer side). */
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

/** Convex hull (Andrew's monotone chain), counter-clockwise, without repeated points. */
export function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const cross = (o: Point, a: Point, b: Point): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (input: readonly Point[]): Point[] => {
    const chain: Point[] = [];
    for (const p of input) {
      while (chain.length >= 2 && cross(chain[chain.length - 2] as Point, chain[chain.length - 1] as Point, p) <= 0) chain.pop();
      chain.push(p);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** The angle folded into (-PI/2, PI/2]: a line of text has no front and back here. */
export function foldAngle(angle: number): number {
  let a = angle % Math.PI;
  if (a > Math.PI / 2) a -= Math.PI;
  if (a <= -Math.PI / 2) a += Math.PI;
  return a;
}

/** The rectangle of the smallest area around the points: one side lies on an edge of the hull. */
export function minAreaBox(points: readonly Point[]): Box | null {
  const hull = convexHull(points);
  if (hull.length === 0) return null;
  let best: { area: number; box: Box } | undefined;
  const tryAngle = (angle: number): void => {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const p of hull) {
      const u = p.x * cos + p.y * sin;
      const v = -p.x * sin + p.y * cos;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (best !== undefined && area >= best.area - 1e-9) return;
    const u = (u0 + u1) / 2;
    const v = (v0 + v1) / 2;
    const long = u1 - u0 >= v1 - v0;
    best = {
      area,
      box: {
        cx: u * cos - v * sin,
        cy: u * sin + v * cos,
        width: long ? u1 - u0 : v1 - v0,
        height: long ? v1 - v0 : u1 - u0,
        angle: foldAngle(long ? angle : angle + Math.PI / 2),
      },
    };
  };
  tryAngle(0);
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i] as Point;
    const b = hull[(i + 1) % hull.length] as Point;
    tryAngle(Math.atan2(b.y - a.y, b.x - a.x));
  }
  return best?.box ?? null;
}

export interface DetectionRules {
  /** A pixel above this probability is text. */
  readonly pixelThreshold: number;
  /** A region whose mean probability is below this is dropped. */
  readonly boxThreshold: number;
  /** The model finds the core of a line; the box grows by area * ratio / perimeter on every side. */
  readonly unclipRatio: number;
  /** Boxes at most; a page with more is cut off. */
  readonly maxBoxes: number;
  /** Boxes lower than this (pixels of the map) are noise. */
  readonly minHeight: number;
}

/** The values of the model's own configuration file (`PostProcess` in its inference.yml). */
export const DETECTION_RULES: DetectionRules = { pixelThreshold: 0.3, boxThreshold: 0.6, unclipRatio: 1.5, maxBoxes: 1000, minHeight: 3 };

/** Text boxes in pixels of the probability map. */
export function boxesFromMap(map: Float32Array, width: number, height: number, rules: DetectionRules = DETECTION_RULES): Box[] {
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const boxes: Box[] = [];
  for (let start = 0; start < map.length && boxes.length < rules.maxBoxes; start++) {
    if (seen[start] === 1 || (map[start] as number) <= rules.pixelThreshold) continue;
    // one connected region (8 neighbours); per row only its ends matter for the hull
    const rows = new Map<number, [number, number]>();
    let sum = 0;
    let count = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const at = stack.pop() as number;
      const x = at % width;
      const y = (at - x) / width;
      sum += map[at] as number;
      count += 1;
      const row = rows.get(y);
      if (row === undefined) rows.set(y, [x, x]);
      else {
        if (x < row[0]) row[0] = x;
        if (x > row[1]) row[1] = x;
      }
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const next = ny * width + nx;
          if (seen[next] === 1 || (map[next] as number) <= rules.pixelThreshold) continue;
          seen[next] = 1;
          stack.push(next);
        }
      }
    }
    if (sum / count < rules.boxThreshold) continue;
    const ends: Point[] = [];
    // pixels are squares: take their outer corners, so a region one pixel high still has a height
    for (const [y, [x0, x1]] of rows) ends.push({ x: x0, y }, { x: x0, y: y + 1 }, { x: x1 + 1, y }, { x: x1 + 1, y: y + 1 });
    const box = minAreaBox(ends);
    if (box === null || box.height < rules.minHeight) continue;
    const grow = (box.width * box.height * rules.unclipRatio) / (2 * (box.width + box.height));
    boxes.push({ ...box, width: box.width + 2 * grow, height: box.height + 2 * grow });
  }
  return boxes;
}

/** The middle value; 0 for an empty list. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
}

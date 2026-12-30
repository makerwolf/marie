/**
 * Reads one page image: find the lines, turn the page upright, cut each line out, read it, and put the result into the positioned lines the
 * confidence rules work on (`LayoutLine`). The two neural networks are behind a port, so this file is plain arithmetic.
 */
import { buildLines, type LayoutLine, type TextItem } from '../ollama-vision/layout.js';
import { decodeCtc, type ReadLine } from './decode.js';
import { boxesFromMap, foldAngle, median, type Box } from './geometry.js';
import { cutBox, DETECTION_NORMALISATION, RECOGNITION_NORMALISATION, toPlanes, turn, type Planes, type Raster } from './raster.js';

export interface Tensor {
  readonly data: Float32Array;
  readonly dims: readonly number[];
}

/** The two networks: `detect` gives one probability per pixel, `recognise` one row of class scores per step. */
export interface Networks {
  detect(input: Planes): Promise<Tensor>;
  recognise(input: Planes): Promise<Tensor>;
  readonly characters: readonly string[];
}

export interface PageText {
  readonly layout: LayoutLine[];
  /** Mean confidence of the kept lines by length, 0 when there are none. */
  readonly confidence: number;
  /** Quarter turns clockwise that made the page upright. */
  readonly turned: 0 | 1 | 2 | 3;
}

/** The longer side of the page the text finder sees, a multiple of 32. Text of an A4 page needs more than the 960 of the model's configuration. */
export const DETECTION_LONG_SIDE = 1600;
/** Height of a line for the recognition model (its fixed input height). */
const LINE_HEIGHT = 48;
const MAX_LINE_WIDTH = 2400;
/** A line the model is less sure of is not text (a logo, a stain, handwriting). */
export const MIN_LINE_CONFIDENCE = 0.5;
/** Lines looked at to find out which way is up. */
const SAMPLE = 8;
/** Above this the sample reads well: the page is upright. */
const UPRIGHT_CONFIDENCE = 0.85;
/** The boxes are grown around the text; the text itself has about this share of their height. */
const TEXT_SHARE = 0.65;
/** Height of a page in the units of the layout (points of an A4 page); the rules use distances relative to the line only. */
const PAGE_UNITS = 842;
/** A gap inside one box wider than this many line heights separates two columns. */
const COLUMN_GAP = 1.5;

const up32 = (value: number): number => Math.max(32, Math.ceil(value / 32) * 32);

/**
 * The text boxes of a page in its pixels. The page is scaled by one factor for both axes (a stretch would skew slanted boxes) and padded with
 * white on the right and at the bottom to sides of a multiple of 32. A box whose centre lies in the padding is no text of the page.
 */
export async function findBoxes(networks: Networks, page: Raster): Promise<Box[]> {
  const scale = Math.min(1, DETECTION_LONG_SIDE / Math.max(page.width, page.height));
  const width = up32(page.width * scale);
  const height = up32(page.height * scale);
  // the page occupies the top left corner of the input; what lies beyond it is white
  const input = cutBox(page, { cx: width / (2 * scale), cy: height / (2 * scale), width: width / scale, height: height / scale, angle: 0 }, height, width, width);
  const map = await networks.detect(toPlanes(input, DETECTION_NORMALISATION));
  return boxesFromMap(map.data, width, height)
    .map((box) => ({ cx: box.cx / scale, cy: box.cy / scale, width: box.width / scale, height: box.height / scale, angle: box.angle }))
    .filter((box) => box.cx < page.width && box.cy < page.height);
}

async function readBox(networks: Networks, page: Raster, box: Box): Promise<ReadLine> {
  const out = await networks.recognise(toPlanes(cutBox(page, box, LINE_HEIGHT, MAX_LINE_WIDTH), RECOGNITION_NORMALISATION));
  const [, steps, classes] = out.dims as [number, number, number];
  return decodeCtc(out.data, steps, classes, networks.characters);
}

/** The box after the page was turned clockwise by quarter turns. */
export function turnBox(box: Box, page: { readonly width: number; readonly height: number }, quarters: 0 | 1 | 2 | 3): Box {
  if (quarters === 0) return box;
  const [cx, cy] = quarters === 1 ? [page.height - box.cy, box.cx] : quarters === 2 ? [page.width - box.cx, page.height - box.cy] : [box.cy, page.width - box.cx];
  return { ...box, cx, cy, angle: foldAngle(box.angle + (quarters * Math.PI) / 2) };
}

const isVertical = (box: Box): boolean => Math.abs(box.angle) > Math.PI / 4;

/** The quarter turns after which the sample of long lines reads best. One try when the page is upright, as nearly always. */
async function quartersToUpright(networks: Networks, page: Raster, boxes: readonly Box[], signal?: AbortSignal): Promise<0 | 1 | 2 | 3> {
  const sample = [...boxes].filter((box) => box.width > 3 * box.height).sort((a, b) => b.width - a.width).slice(0, SAMPLE);
  if (sample.length === 0) return 0;
  const vertical = sample.filter(isVertical).length > sample.length / 2;
  let best: { quarters: 0 | 1 | 2 | 3; confidence: number } | undefined;
  for (const quarters of vertical ? ([1, 3] as const) : ([0, 2] as const)) {
    const turned = turn(page, quarters);
    const read: number[] = [];
    for (const box of sample) {
      if (signal?.aborted) throw new Error('aborted');
      read.push((await readBox(networks, turned, turnBox(box, page, quarters))).confidence);
    }
    const confidence = median(read);
    if (best === undefined || confidence > best.confidence) best = { quarters, confidence };
    if (confidence >= UPRIGHT_CONFIDENCE) break;
  }
  return best?.quarters ?? 0;
}

/** The text of one box as items of the layout: one, or several when the box spans columns. `x`, `bottom` and sizes are page pixels after levelling. */
export function itemsOf(line: ReadLine, x: number, bottom: number, width: number, height: number): TextItem[] {
  const items: TextItem[] = [];
  const characters = [...line.text].length === line.centres.length ? [...line.text] : line.text.split('');
  let start = 0;
  const flush = (end: number): void => {
    const str = characters.slice(start, end).join('').trim();
    if (str === '') return;
    const first = start === 0 ? 0 : (line.centres[start] as number);
    const last = end === characters.length ? 1 : (line.centres[end - 1] as number);
    items.push({ str, x: x + first * width, y: bottom, width: Math.max(1, (last - first) * width), height });
  };
  for (let i = 1; i < characters.length; i++) {
    const gap = ((line.centres[i] as number) - (line.centres[i - 1] as number)) * width;
    if (gap <= COLUMN_GAP * height) continue;
    flush(i);
    start = i;
  }
  flush(characters.length);
  return items;
}

/** Reads a page. `pageNumber` counts from 1 and goes into the layout. An aborted `signal` ends it before the next line, with an error. */
export async function readPage(networks: Networks, original: Raster, pageNumber: number, signal?: AbortSignal): Promise<PageText> {
  const found = await findBoxes(networks, original);
  const turned = await quartersToUpright(networks, original, found, signal);
  const page = turn(original, turned);
  const boxes = found.map((box) => turnBox(box, original, turned));

  const read: { box: Box; line: ReadLine }[] = [];
  for (const box of boxes) {
    // a single character has no direction: its box may be higher than wide
    const upright = isVertical(box) ? { ...box, width: box.height, height: box.width, angle: foldAngle(box.angle + Math.PI / 2) } : box;
    if (upright.height > 4 * upright.width) continue;
    if (signal?.aborted) throw new Error('aborted');
    const line = await readBox(networks, page, upright);
    if (line.text.trim() !== '' && line.confidence >= MIN_LINE_CONFIDENCE) read.push({ box: upright, line });
  }

  // A photo is rarely level: the rows of the layout are found after turning the positions back by the common slope of the long lines.
  const long = read.filter(({ box }) => box.width > 4 * box.height);
  const slope = median((long.length > 0 ? long : read).map(({ box }) => box.angle));
  const cos = Math.cos(slope);
  const sin = Math.sin(slope);
  const unit = PAGE_UNITS / Math.max(page.width, page.height);
  const items: TextItem[] = [];
  let sum = 0;
  let weight = 0;
  for (const { box, line } of read) {
    const x = (box.cx * cos + box.cy * sin) * unit;
    const y = (-box.cx * sin + box.cy * cos) * unit;
    const height = box.height * TEXT_SHARE * unit;
    // the padding around the text is the same on every side
    const width = Math.max(1, box.width * unit - (box.height * unit - height));
    items.push(...itemsOf(line, x - width / 2, PAGE_UNITS - (y + height / 2), width, height));
    sum += line.confidence * line.text.length;
    weight += line.text.length;
  }
  return { layout: buildLines(items, pageNumber), confidence: weight === 0 ? 0 : sum / weight, turned };
}

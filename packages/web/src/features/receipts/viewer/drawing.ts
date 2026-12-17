/**
 * Paints a draw list (`layout.preview` with `output: drawing`, ADR-0050 "As built (fast preview, 2026-12-16)") on a canvas, in one go.
 *
 * The server's renderer made the list from the very code that draws the PDF: every position, line break and glyph advance is its own. This file
 * only replays it. Text is a run of glyph ids with x offsets; each glyph is a path (1000 units to the em, y pointing down) that is built once per
 * drawing and filled where the run puts it. Images are decoded by the caller before the drawing is shown, so painting never waits.
 */
import type { CommandOutput } from '../../../api/client';
import type { Rotation } from './fit';

export type Drawing = NonNullable<CommandOutput<'layout.preview'>['drawing']>;
export type DrawOp = Drawing['pages'][number]['ops'][number];

/** A decoded image, by the sha256 of its bytes. */
export type DrawingImages = ReadonlyMap<string, CanvasImageSource>;

/** What the viewer needs to show a drawing in place of a PDF. */
export interface DrawnDocument {
  readonly drawing: Drawing;
  readonly images: DrawingImages;
  /** The real PDF of the same page (the download button of the viewer gives that, not a picture). */
  readonly savePdf: () => Promise<ArrayBuffer | undefined>;
  /** What the viewer says when `savePdf` made none (the layout has problems). */
  readonly noPdf: string;
}

const glyphPaths = new WeakMap<Drawing, Map<number, Path2D>>();
const opPaths = new WeakMap<object, Path2D>();

function glyphPath(drawing: Drawing, id: number): Path2D | undefined {
  let paths = glyphPaths.get(drawing);
  if (paths === undefined) {
    paths = new Map();
    glyphPaths.set(drawing, paths);
  }
  let path = paths.get(id);
  if (path === undefined) {
    const outline = drawing.glyphs[String(id)];
    if (outline === undefined) return undefined;
    path = new Path2D(outline);
    paths.set(id, path);
  }
  return path;
}

function pathOf(op: { d: string }): Path2D {
  let path = opPaths.get(op);
  if (path === undefined) {
    path = new Path2D(op.d);
    opPaths.set(op, path);
  }
  return path;
}

/** The matrix that maps a point of the page (points, from the top left) to the canvas for a rotation (clockwise) at `scale` canvas pixels per point. */
export function pageMatrix(drawing: Drawing, scale: number, rotation: Rotation): [number, number, number, number, number, number] {
  const w = drawing.widthPt * scale;
  const h = drawing.heightPt * scale;
  switch (rotation) {
    case 90:
      return [0, scale, -scale, 0, h, 0];
    case 180:
      return [-scale, 0, 0, -scale, w, h];
    case 270:
      return [0, -scale, scale, 0, 0, w];
    default:
      return [scale, 0, 0, scale, 0, 0];
  }
}

/** Paints page `pageIndex` (from 0): the canvas is cleared to white first. `scale` is canvas pixels per point. */
export function paintDrawing(context: CanvasRenderingContext2D, drawn: { drawing: Drawing; images: DrawingImages }, pageIndex: number, scale: number, rotation: Rotation = 0): void {
  const { drawing, images } = drawn;
  const canvas = context.canvas;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const base = pageMatrix(drawing, scale, rotation);
  context.setTransform(...base);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  const page = drawing.pages[pageIndex];
  if (page === undefined) {
    context.setTransform(1, 0, 0, 1, 0, 0);
    return;
  }
  let depth = 0;
  for (const op of page.ops) {
    switch (op.t) {
      case 'q':
        context.save();
        depth += 1;
        break;
      case 'Q':
        if (depth > 0) {
          context.restore();
          depth -= 1;
        }
        break;
      case 'm':
        context.transform(op.m[0] ?? 1, op.m[1] ?? 0, op.m[2] ?? 0, op.m[3] ?? 1, op.m[4] ?? 0, op.m[5] ?? 0);
        break;
      case 'f':
        context.fillStyle = op.c;
        context.fill(pathOf(op));
        break;
      case 's':
        context.strokeStyle = op.c;
        context.lineWidth = op.w;
        context.stroke(pathOf(op));
        break;
      case 'x': {
        const k = op.s / 1000;
        context.save();
        context.translate(op.x, op.y);
        context.scale(k, k);
        context.fillStyle = op.c;
        let atX = 0;
        let atY = 0;
        op.g.forEach((id, index) => {
          const x = (op.d[index] ?? 0) / k;
          const y = (op.dy?.[index] ?? 0) / k;
          context.translate(x - atX, y - atY);
          atX = x;
          atY = y;
          const glyph = glyphPath(drawing, id);
          if (glyph !== undefined) context.fill(glyph);
        });
        context.restore();
        break;
      }
      case 'i': {
        const image = images.get(op.k);
        if (image === undefined) break;
        // PDF draws an image into the unit square with its bottom edge on y = 0 and y pointing up: the matrices before this call expect that.
        context.save();
        context.translate(0, 1);
        context.scale(1, -1);
        context.drawImage(image, 0, 0, 1, 1);
        context.restore();
        break;
      }
    }
  }
  while (depth > 0) {
    context.restore();
    depth -= 1;
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
}

/** Decodes an image of a drawing (PNG or JPEG) so that painting needs no waiting; undefined where the browser cannot decode it. */
export async function decodeDrawingImage(mimeType: string, base64: string): Promise<CanvasImageSource | undefined> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const blob = new Blob([bytes], { type: mimeType });
  try {
    if (typeof createImageBitmap === 'function') return await createImageBitmap(blob);
    if (typeof Image === 'function' && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(blob);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  } catch {
    // Not decodable here: the image is left out of the picture, the PDF has it.
  }
  return undefined;
}

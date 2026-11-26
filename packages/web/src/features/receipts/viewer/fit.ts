/** How a page or an image is scaled into the viewer. Display geometry only (no accounting): pure, so it can be tested. */

export interface Size {
  readonly width: number;
  readonly height: number;
}

export type FitMode = 'height' | 'width' | 'custom';
export type Rotation = 0 | 90 | 180 | 270;

export const ZOOM_STEP = 1.25;
export const MIN_SCALE = 0.1;
/** A PDF page is vector: it can be drawn sharp at any size; this only keeps the canvas from growing without end. */
export const MAX_PDF_SCALE = 8;
/** Canvas pixels beyond which a page is drawn at a lower resolution (memory). */
export const MAX_CANVAS_PIXELS = 24_000_000;

/** The size of a page or image as shown after the rotation. */
export function rotated(size: Size, rotation: Rotation): Size {
  return rotation === 90 || rotation === 270 ? { width: size.height, height: size.width } : size;
}

/** The scale (CSS pixels per unit of `natural`) at which the whole height, or the whole width, of the rotated page fits the stage. */
export function fitScale(mode: 'height' | 'width', natural: Size, rotation: Rotation, stage: Size, padding = 16): number {
  const shown = rotated(natural, rotation);
  const available = mode === 'height' ? stage.height - padding : stage.width - padding;
  const needed = mode === 'height' ? shown.height : shown.width;
  return needed <= 0 || available <= 0 ? 1 : available / needed;
}

/**
 * A raster image is never enlarged beyond twice its own pixels on the screen: at a device pixel ratio of 2, one image pixel
 * is at most one CSS pixel (two device pixels per side); at 1, two CSS pixels. Past that it is only blur.
 */
export function maxImageScale(devicePixelRatio: number): number {
  return 2 / Math.max(devicePixelRatio, 1);
}

export function clamp(scale: number, max: number): number {
  return Math.min(Math.max(scale, MIN_SCALE), max);
}

/** The factor for the canvas of a PDF page: the device pixel ratio, at most 2, and lower when the page would need too many pixels. */
export function outputScale(devicePixelRatio: number, cssSize: Size): number {
  let factor = Math.min(Math.max(devicePixelRatio, 1), 2);
  const pixels = cssSize.width * cssSize.height * factor * factor;
  if (pixels > MAX_CANVAS_PIXELS) factor = Math.max(1, Math.sqrt(MAX_CANVAS_PIXELS / (cssSize.width * cssSize.height)));
  return factor;
}

export function nextRotation(rotation: Rotation): Rotation {
  return ((rotation + 90) % 360) as Rotation;
}

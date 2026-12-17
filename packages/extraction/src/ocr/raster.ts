/** Pixels in and out of the two models: resizing, cutting a rotated box upright, quarter turns. Pure functions over RGBA bytes. */
import type { Box } from './geometry.js';

export interface Raster {
  readonly width: number;
  readonly height: number;
  /** RGBA, row by row. */
  readonly data: Uint8ClampedArray | Uint8Array;
}

/** A model input, planes blue, green, red (both models were trained on BGR). */
export interface Planes {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

export interface Normalisation {
  /** Per plane, blue, green, red: value = (pixel / 255 - mean) / std. */
  readonly mean: readonly [number, number, number];
  readonly std: readonly [number, number, number];
}

/** From the configuration files of the models. The detection model lists its values in this order and is fed BGR. */
export const DETECTION_NORMALISATION: Normalisation = { mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] };
export const RECOGNITION_NORMALISATION: Normalisation = { mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] };

export function toPlanes(image: Raster, n: Normalisation): Planes {
  const size = image.width * image.height;
  const data = new Float32Array(3 * size);
  for (let i = 0; i < size; i++) {
    for (let plane = 0; plane < 3; plane++) {
      const value = image.data[4 * i + (2 - plane)] as number;
      data[plane * size + i] = (value / 255 - (n.mean[plane] as number)) / (n.std[plane] as number);
    }
  }
  return { width: image.width, height: image.height, data };
}

/** The content of a rotated box as an upright image of the given height (and width, else by its proportions), bilinear; outside the page is white. */
export function cutBox(image: Raster, box: Box, height: number, maxWidth: number, exactWidth?: number): Raster {
  const width = exactWidth ?? Math.max(1, Math.min(maxWidth, Math.round((box.width / box.height) * height)));
  const out = new Uint8ClampedArray(width * height * 4);
  const cos = Math.cos(box.angle);
  const sin = Math.sin(box.angle);
  const stepU = box.width / width;
  const stepV = box.height / height;
  // a box much larger than the output is averaged over several samples, so thin strokes do not vanish
  const samples = Math.max(1, Math.min(4, Math.round(stepV)));
  const at = (x: number, y: number, channel: number): number =>
    x < 0 || y < 0 || x >= image.width || y >= image.height ? 255 : (image.data[4 * (y * image.width + x) + channel] as number);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sv = 0; sv < samples; sv++) {
        for (let su = 0; su < samples; su++) {
          const u = (column + (su + 0.5) / samples) * stepU - box.width / 2;
          const v = (row + (sv + 0.5) / samples) * stepV - box.height / 2;
          const x = box.cx + u * cos - v * sin - 0.5;
          const y = box.cy + u * sin + v * cos - 0.5;
          const x0 = Math.floor(x);
          const y0 = Math.floor(y);
          const fx = x - x0;
          const fy = y - y0;
          const mix = (channel: number): number =>
            (at(x0, y0, channel) * (1 - fx) + at(x0 + 1, y0, channel) * fx) * (1 - fy) + (at(x0, y0 + 1, channel) * (1 - fx) + at(x0 + 1, y0 + 1, channel) * fx) * fy;
          r += mix(0);
          g += mix(1);
          b += mix(2);
        }
      }
      const n = samples * samples;
      const to = 4 * (row * width + column);
      out[to] = r / n;
      out[to + 1] = g / n;
      out[to + 2] = b / n;
      out[to + 3] = 255;
    }
  }
  return { width, height, data: out };
}

/** The image turned clockwise by quarter turns. */
export function turn(image: Raster, quarters: 0 | 1 | 2 | 3): Raster {
  if (quarters === 0) return image;
  const { width: w, height: h } = image;
  // a view over a buffer needs an offset that is a multiple of 4 bytes; a raster that starts elsewhere is copied first
  const source =
    image.data.byteOffset % 4 === 0
      ? new Uint32Array(image.data.buffer, image.data.byteOffset, w * h)
      : new Uint32Array(Uint8Array.from(image.data.subarray(0, 4 * w * h)).buffer);
  const out = new Uint32Array(w * h);
  const width = quarters === 2 ? w : h;
  const height = quarters === 2 ? h : w;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [nx, ny] = quarters === 1 ? [h - 1 - y, x] : quarters === 2 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x];
      out[ny * width + nx] = source[y * w + x] as number;
    }
  }
  return { width, height, data: new Uint8ClampedArray(out.buffer) };
}

import { mkdir, mkdtemp, rm, writeFile, cp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import manifest from '../../ocr-models.json' with { type: 'json' };
import { inProcessOcr } from './index.js';
import { ocrModelsPresent } from './models.js';
import { turn } from './raster.js';

const REAL = join(import.meta.dirname, '..', '..', '..', '..', '.tools', 'ocr');
const real = await ocrModelsPresent(REAL);
const made: string[] = [];
const scratch = async () => {
  const folder = await mkdtemp(join(tmpdir(), 'marie-ocr-'));
  made.push(folder);
  return folder;
};
afterAll(async () => {
  await Promise.all(made.map((folder) => rm(folder, { recursive: true, force: true })));
});

describe('ocrModelsPresent', () => {
  it('refuses files of the right size with other content, and a directory under a file name', async () => {
    const wrong = await scratch();
    for (const file of manifest.files) await writeFile(join(wrong, file.name), Buffer.alloc(file.bytes));
    expect(await ocrModelsPresent(wrong)).toBe(false);
    const directory = await scratch();
    for (const file of manifest.files) await mkdir(join(directory, file.name));
    expect(await ocrModelsPresent(directory)).toBe(false);
    expect(await ocrModelsPresent(join(wrong, 'nowhere'))).toBe(false);
  });

  it('answers once per folder and process', async () => {
    const folder = await scratch();
    const first = ocrModelsPresent(folder);
    expect(ocrModelsPresent(folder)).toBe(first);
    expect(await first).toBe(false);
  });

  it.skipIf(!real)('accepts the real files', async () => {
    expect(real).toBe(true);
  });
});

describe('inProcessOcr', () => {
  it.skipIf(!real)('does not keep a failed load of the networks', async () => {
    const folder = await scratch();
    const port = inProcessOcr(folder, 'test');
    const canvas = createCanvas(40, 20);
    const bytes = new Uint8Array(canvas.toBuffer('image/png'));
    const document = { bytes, mimeType: 'image/png', maxPages: 1 };
    await expect(port.read(document)).rejects.toThrow();
    for (const file of manifest.files) await cp(join(REAL, file.name), join(folder, file.name));
    expect((await stat(join(folder, 'det.onnx'))).isFile()).toBe(true);
    await expect(port.read(document)).resolves.toMatchObject({ lines: [] });
  }, 60_000);
});

describe('turn', () => {
  it('turns a raster whose data does not start at a multiple of four bytes', () => {
    const buffer = new ArrayBuffer(2 * 2 * 4 + 1);
    const data = new Uint8ClampedArray(buffer, 1, 16);
    for (let i = 0; i < 4; i++) data.set([i, 0, 0, 255], 4 * i);
    const turned = turn({ width: 2, height: 2, data }, 1);
    expect([...turned.data].filter((_, i) => i % 4 === 0)).toEqual([2, 0, 3, 1]);
  });
});

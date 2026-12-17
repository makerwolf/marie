/** The model files of the text recognition: which ones, whether they are there, and reading them checked (ADR-0059). */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import manifest from '../../ocr-models.json' with { type: 'json' };

export type OcrModelFile = 'det.onnx' | 'rec.onnx' | 'rec.yml';

/** Part of the pipeline version of a run: another model or another way to read gives another name. */
export const OCR_VERSION = `${manifest.version}-2`;

/** True when every file is there with the right size. The checksum is checked when a file is loaded. */
export async function ocrModelsPresent(folder: string): Promise<boolean> {
  const sizes = await Promise.all(manifest.files.map((file) => stat(join(folder, file.name)).then((s) => s.size === file.bytes, () => false)));
  return sizes.every(Boolean);
}

/** The bytes of a model file; throws when it is missing or is not the file of the manifest. */
export async function loadOcrModel(folder: string, name: OcrModelFile): Promise<Uint8Array> {
  const file = manifest.files.find((entry) => entry.name === name);
  const bytes = await readFile(join(folder, name));
  if (file === undefined || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error(`the model file ${name} is not the expected one`);
  return bytes;
}

/** The model files of the text recognition: which ones, whether they are there, and reading them checked (ADR-0059). */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import manifest from '../../ocr-models.json' with { type: 'json' };

export type OcrModelFile = 'det.onnx' | 'rec.onnx' | 'rec.yml';

/** Part of the pipeline version of a run: another model or another way to read gives another name. */
export const OCR_VERSION = `${manifest.version}-1`;

/**
 * True when every file is a regular file with the right size and SHA-256 (about 13 MB are read and hashed). The answer is kept per folder for the life of the
 * process, so a caller that asks per request hashes once; a file that appears or changes later needs a restart.
 */
export function ocrModelsPresent(folder: string): Promise<boolean> {
  let answer = presence.get(folder);
  if (answer === undefined) {
    answer = checkModels(folder);
    presence.set(folder, answer);
  }
  return answer;
}

const presence = new Map<string, Promise<boolean>>();

async function checkModels(folder: string): Promise<boolean> {
  const right = await Promise.all(
    manifest.files.map(async (file) => {
      try {
        const path = join(folder, file.name);
        const info = await stat(path);
        if (!info.isFile() || info.size !== file.bytes) return false;
        return createHash('sha256').update(await readFile(path)).digest('hex') === file.sha256;
      } catch {
        return false;
      }
    }),
  );
  return right.every(Boolean);
}

/** The bytes of a model file; throws when it is missing or is not the file of the manifest. */
export async function loadOcrModel(folder: string, name: OcrModelFile): Promise<Uint8Array> {
  const file = manifest.files.find((entry) => entry.name === name);
  const bytes = await readFile(join(folder, name));
  if (file === undefined || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error(`the model file ${name} is not the expected one`);
  return bytes;
}

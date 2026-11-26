import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SYNTHETIC = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic');

/**
 * Copies the synthetic set into a temporary directory. With `private` the
 * manifest says `privacy: private, labelStatus: unverified`, like the converter's output.
 * `plain-2` (an invoice with all fields) additionally gets `unlabelled` fields.
 */
export async function copySyntheticSet(options: { privateSet?: boolean } = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bench-review-'));
  await cp(SYNTHETIC, dir, { recursive: true });
  if (options.privateSet === true) {
    const path = join(dir, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    await writeFile(path, JSON.stringify({ ...manifest, privacy: 'private', labelStatus: 'unverified' }, null, 2));
    const truthPath = join(dir, 'truth', 'plain-2.json');
    const truth = JSON.parse(await readFile(truthPath, 'utf8')) as Record<string, unknown>;
    await writeFile(truthPath, JSON.stringify({ ...truth, unlabelled: ['supplierAddress', 'dueDate', 'lines'] }, null, 2));
  }
  return dir;
}

import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { buildQueue, readFlaggedIds, stratifiedSample } from './queue.js';
import { copySyntheticSet } from './test-support.js';

describe('queue', () => {
  it('draws a deterministic stratified sample of at most N per tag', async () => {
    const dataset = await loadDataset(await copySyntheticSet());
    const docs = dataset.manifest.documents;
    const a = stratifiedSample(docs, 2, 'seed');
    expect(stratifiedSample(docs, 2, 'seed')).toEqual(a);
    expect(stratifiedSample(docs, 2, 'other')).not.toEqual(a);
    expect(new Set(a).size).toBe(a.length);
    for (const tag of new Set(docs.flatMap((d) => d.tags))) {
      const inTag = docs.filter((d) => d.tags.includes(tag)).map((d) => d.id);
      expect(a.filter((id) => inTag.includes(id)).length).toBeGreaterThanOrEqual(Math.min(2, inTag.length));
    }
    expect(stratifiedSample(docs, 100, 's')).toHaveLength(docs.length);
  });
  it('orders flagged first, then the sample without duplicates; respects the kind and the split', async () => {
    const dataset = await loadDataset(await copySyntheticSet());
    const ids = dataset.manifest.documents.map((d) => d.id);
    const flagged = [ids[5] as string, ids[2] as string, 'not-in-set'];
    const queue = buildQueue(dataset, { flagged, perTag: 1 });
    expect(queue.slice(0, 2)).toEqual([ids[5], ids[2]]);
    expect(new Set(queue).size).toBe(queue.length);
    expect(queue.slice(2)).toEqual(stratifiedSample(dataset.manifest.documents, 1, 'marie-review-1').filter((id) => !flagged.includes(id)));
    expect(buildQueue(dataset, { kind: 'flagged', flagged })).toEqual([ids[5], ids[2]]);
    expect(buildQueue(dataset, { kind: 'all' })).toEqual(ids);
    const dev = dataset.manifest.documents.filter((d) => d.split === 'dev').map((d) => d.id);
    expect(buildQueue(dataset, { kind: 'all', split: 'dev' })).toEqual(dev);
    expect(buildQueue(dataset, { kind: 'flagged', flagged: ids, split: 'heldout' }).every((id) => !dev.includes(id))).toBe(true);
    expect(buildQueue(dataset, { flagged, perTag: 1 })).toEqual(queue);
  });
  it('reads the flagged ids from import-report.json, none without it, an error for a broken one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bench-queue-'));
    expect(await readFlaggedIds(dir)).toEqual([]);
    await writeFile(join(dir, 'import-report.json'), JSON.stringify({ included: 3, suspicious: [{ id: 'a', voucherId: '1', reasons: ['zero_gross'] }, { id: 'b' }] }));
    expect(await readFlaggedIds(dir)).toEqual(['a', 'b']);
    await writeFile(join(dir, 'import-report.json'), JSON.stringify({ included: 3 }));
    await expect(readFlaggedIds(dir)).rejects.toThrow(/unexpected structure/);
  });
});

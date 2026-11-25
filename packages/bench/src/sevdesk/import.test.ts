import { mkdir, mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDataset } from '../dataset.js';
import { runBenchmark } from '../run.js';
import { createPdfTextBaseline } from '../extractors/pdf-text-baseline.js';
import { assertOutputIgnored, OutputNotIgnoredError } from './guard.js';
import { runImport } from './import.js';

// Hand-made export in the sevdesk shape; nothing real.
async function makeExport(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sevdesk-fixture-'));
  await mkdir(join(dir, 'files'));
  const row = (id: string, o: Record<string, unknown> = {}) => ({
    id,
    voucherDate: '2025-03-14T00:00:00+01:00',
    supplierName: `Lieferant ${id}`,
    description: `R-${id}`,
    document: { id: `d${id}` },
    status: '1000',
    currency: 'EUR',
    creditDebit: 'C',
    voucherType: 'VOU',
    iban: null,
    vatNumber: null,
    sumNet: '10',
    sumTax: '2',
    sumGross: '12',
    ...o,
  });
  const pos = (id: string) => ({ voucher: { id }, taxRate: '20', sumNet: '10', sumTax: '2', sumGross: '12', isAsset: '0' });
  const ids = ['11', '12', '13', '14'];
  await writeFile(join(dir, 'vouchers.json'), JSON.stringify({ total: 5, objects: [...ids.map((i) => row(i)), row('15', { status: '50' }), row('11')] }));
  await writeFile(join(dir, 'voucherPositions.json'), JSON.stringify({ total: 5, objects: [...ids, '15'].map(pos) }));
  await writeFile(join(dir, 'files', 'voucher-11.pdf'), '%PDF-1.4 fake A');
  await writeFile(join(dir, 'files', 'voucher-12.pdf'), '%PDF-1.4 fake B');
  await writeFile(join(dir, 'files', 'voucher-13.jpg'), 'fake image');
  await writeFile(join(dir, 'files', 'voucher-15.pdf'), '%PDF-1.4 fake C');
  return dir;
}

describe('runImport', () => {
  it('writes a loadable private data set with hard-linked files, a manifest and a local report', async () => {
    const exportDir = await makeExport();
    const outDir = await mkdtemp(join(tmpdir(), 'sevdesk-out-'));
    const report = await runImport({ exportDir, outDir, isIgnored: () => true, today: '2026-11-25', textLayerLength: async (b) => (b.length > 14 && b[14] === 0x41 ? 500 : 3) });
    expect(report.included).toBe(3);
    expect(report.excluded.draft).toBe(1);
    expect(report.excluded.file_missing).toBe(1); // voucher 14 has no file
    expect(report.mergedDuplicateRows).toBe(1);
    expect(report.tags).toMatchObject({ pdf: 2, image: 1, digital_pdf: 1, scanned_pdf: 1 });
    expect(report.labelCoverage.supplierName).toBe(1);
    expect(report.labelCoverage.iban).toBe(0);
    expect(report.labelCoverage.documentNumber).toBe(1);

    const dataset = await loadDataset(outDir);
    expect(dataset.manifest).toMatchObject({ privacy: 'private', labelStatus: 'unverified' });
    expect(dataset.documents).toHaveLength(3);
    expect(dataset.documents[0]?.unlabelled).toContain('lines');
    expect((await readdir(join(outDir, 'documents'))).every((f) => /^s[0-9a-f]{16}\.(pdf|jpg)$/.test(f))).toBe(true);
    expect(JSON.parse(await readFile(join(outDir, 'import-report.json'), 'utf8')).included).toBe(3);

    // the private set can be benchmarked with a local extractor; images give no prediction
    const result = await runBenchmark({ dataset, extractor: createPdfTextBaseline(), date: '2026-11-25T00:00:00.000Z' });
    expect(JSON.stringify(result)).not.toContain('Lieferant');
    expect(result.dataset.labelStatus).toBe('unverified');
    expect(result.metrics.overall.documentAccuracyPartial).toBe(false); // booking-critical fields are all labelled
    expect(result.metrics.overall.fields.lines.total).toBe(0);
  });

  it('refuses a path that git does not ignore, before writing anything', async () => {
    const exportDir = await makeExport();
    const outDir = await mkdtemp(join(tmpdir(), 'sevdesk-out-'));
    await expect(runImport({ exportDir, outDir, isIgnored: () => false })).rejects.toThrow(OutputNotIgnoredError);
    expect(await readdir(outDir)).toEqual([]);
  });

  it('asks the check with a probe path inside the output directory', () => {
    const seen: string[] = [];
    assertOutputIgnored('/some/where/out', (p) => (seen.push(p), true));
    expect(seen).toEqual(['/some/where/out/manifest.json']);
  });
});

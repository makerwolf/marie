/** The asset register of the old system (ADR-0028 slice 4) in the reader, the plan and the run; all rows invented. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assetRegisterOf } from './asset-details.js';
import { loadExport, type ExportData, type ExportExtras } from './export-reader.js';
import { buildPlan, type ImportPlan } from './plan.js';
import { assetDetailTargets, fillAssetDetails } from './runner-assets.js';
import { ExportBuilder, fileChecksOf, syntheticExport, toExportData, writeExport, type SyntheticExport } from './testing.js';

const OPTIONS = { cutover: '2026-01-01', closedThroughYear: 2025, today: '2026-11-26' };

const asset = (id: string, position: string, extra: Record<string, unknown> = {}) => ({
  id,
  objectName: 'Asset',
  name: ' Kamera  Zzyzx ',
  assetNumber: 'A-7',
  acquisitionDate: '2024-03-05T00:00:00+01:00',
  purchasePrice: '1200.00',
  usefulLife: '5',
  status: '100',
  saleDate: null,
  voucherPos: { id: position, objectName: 'VoucherPos' },
  ...extra,
});
const row = (assetId: string, year: number, month: number, residualValue: string) => ({ asset: { id: assetId }, year: String(year), month: String(month), depreciationAmount: '20.00', residualValue });
const detailsAt = (assets: unknown[], positions: unknown[], cutover = '2026-01-01') => assetRegisterOf(assets, positions, cutover)('70001');

describe('the remaining value on the cut-over date', () => {
  const rows = [row('1', 2024, 12, '960.00'), row('1', 2025, 12, '720.00'), row('1', 2025, 11, '740.00'), row('1', 2026, 1, '700.00'), row('1', 2026, 12, '480.00'), row('2', 2025, 12, '1.00')];

  it('is that of the latest month before the month of the cut-over date', () => {
    expect(detailsAt([asset('1', '70001')], rows)).toMatchObject({ designation: 'Kamera Zzyzx', assetNumber: 'A-7', acquisitionDate: '2024-03-05', cost: 120_000, usefulLifeYears: 5, saleDate: null, remainingValue: 72_000 });
    // a cut-over within a month: that month is not over yet
    expect(detailsAt([asset('1', '70001')], rows, '2026-01-15')).toMatchObject({ remainingValue: 72_000 });
    expect(detailsAt([asset('1', '70001')], rows, '2026-02-01')).toMatchObject({ remainingValue: 70_000 });
  });

  it('is the cost when no row lies before, never above the cost and never negative', () => {
    expect(detailsAt([asset('1', '70001')], [row('1', 2026, 1, '700.00')])).toMatchObject({ remainingValue: 120_000 });
    expect(detailsAt([asset('1', '70001')], [row('1', 2025, 1, '9999.00')])).toMatchObject({ remainingValue: 120_000 });
    expect(detailsAt([asset('1', '70001')], [row('1', 2025, 1, '-3.00')])).toMatchObject({ remainingValue: 0 });
  });

  it('is left empty when the row that counts does not read', () => {
    expect(detailsAt([asset('1', '70001')], [row('1', 2024, 1, '900.00'), row('1', 2025, 1, 'x')])).toMatchObject({ remainingValue: null });
  });

  it('leaves out a row without a year of four digits', () => {
    const bad = [null, '', '25', 'x'].map((year) => ({ ...row('1', 2025, 1, '1.00'), year }));
    expect(detailsAt([asset('1', '70001')], bad)).toMatchObject({ remainingValue: 120_000 });
  });

  it('keeps a useful life of 0 (written off at once) and the date of a sale', () => {
    expect(detailsAt([asset('1', '70001', { usefulLife: '0', saleDate: '2025-07-01T00:00:00+02:00' })], [row('1', 2024, 3, '0.00')])).toMatchObject({ usefulLifeYears: 0, saleDate: '2025-07-01', remainingValue: 0 });
  });

  it('is nothing without exactly one asset for the position; an identical repeat is one', () => {
    expect(detailsAt([], [])).toBe('missing');
    expect(detailsAt([asset('1', '70001'), asset('2', '70001')], [])).toBe('ambiguous');
    expect(detailsAt([asset('1', '70001'), asset('1', '70001')], [])).toMatchObject({ cost: 120_000 });
  });
});

/** One closed year, one voucher with a plain position and two positions marked as assets (ids 70002 and 70003). */
function withAssets(): SyntheticExport {
  const b = new ExportBuilder();
  b.accountingType(101, 'Zzyzx Papier', '6000').checkAccount(201, 'Fixture Bank Alpha').transaction(301, 201, '2024-03-10', { amount: -36000 });
  b.voucher({ id: 5000, date: '2024-03-05', positions: [1000, 20000, 9000].map((net) => ({ account: 101, rate: 20, net })) });
  b.link({ object: 'Voucher', documentId: 5000, transaction: 301, amount: 36000, date: '2024-03-10' });
  const exported = b.build();
  for (const position of exported.resources.voucherPositions.slice(1)) (position as { isAsset: string }).isAsset = '1';
  return exported;
}
const planWith = (extras?: ExportExtras): ImportPlan => {
  const exported = withAssets();
  const data: ExportData = { ...toExportData(exported), ...(extras !== undefined && { extras }) };
  return buildPlan(data, fileChecksOf(exported), OPTIONS);
};
const count = (plan: ImportPlan, reason: string): number => plan.problems.filter((problem) => problem.reason === reason).reduce((sum, problem) => sum + problem.count, 0);

describe('the plan', () => {
  it('attaches the details to the line of the position and counts a position without them', () => {
    const plan = planWith({ keptOnly: {}, assets: { assets: [asset('1', '70002')], positions: [row('1', 2025, 12, '100.00')] } });
    const lines = plan.receipts[0]?.lines ?? [];
    expect(lines.map((line) => line.oldSystem?.remainingValue)).toEqual([undefined, 10_000, undefined]);
    expect(count(plan, 'asset_details_missing')).toBe(1);
    expect(assetDetailTargets(plan, new Map([['5000', 'r-1']])).map((target) => target.key)).toEqual(['sevdesk:5000:2']);
    expect(assetDetailTargets(plan, new Map())).toEqual([]);
  });

  it('counts a position that several assets point at and attaches nothing', () => {
    const plan = planWith({ keptOnly: {}, assets: { assets: [asset('1', '70002'), asset('2', '70002'), asset('3', '70003')], positions: [] } });
    expect(plan.receipts[0]?.lines.map((line) => line.oldSystem !== undefined)).toEqual([false, false, true]);
    expect(count(plan, 'asset_details_ambiguous')).toBe(1);
  });

  it('is the same as before for an export without the lists', () => {
    const exported = withAssets();
    const before = buildPlan(toExportData(exported), fileChecksOf(exported), OPTIONS);
    expect(planWith({ keptOnly: {} })).toEqual(before);
    expect(before.receipts[0]?.lines.some((line) => 'oldSystem' in line)).toBe(false);
    expect(before.problems.some((problem) => /^(asset_details|kept_only)/.test(problem.reason))).toBe(false);
  });

  it('names what is kept and not taken over, with its count, as information', () => {
    const plan = planWith({ keptOnly: { Reminder: 2, VatReport: 1 } });
    expect(plan.problems.filter((problem) => problem.reason.startsWith('kept_only'))).toEqual([
      { reason: 'kept_only_reminder', kind: 'resource', count: 2 },
      { reason: 'kept_only_vat_report', kind: 'resource', count: 1 },
    ]);
    expect(plan.blockingResources).toEqual([]);
  });
});

describe('reading the export', () => {
  it('reads the lists when they are there and reports nothing missing when they are not', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'marie-assets-'));
    try {
      await writeExport(directory, syntheticExport());
      const without = await loadExport(directory);
      expect(without.extras).toEqual({ keptOnly: {} });
      expect(without.missing).toEqual([]);
      await writeFile(join(directory, 'undocumented_Asset.json'), JSON.stringify({ total: 1, objects: [asset('1', '70001')] }));
      await writeFile(join(directory, 'undocumented_Letter.json'), JSON.stringify({ total: 2, objects: [{}, {}] }));
      await writeFile(join(directory, 'undocumented_Project.json'), JSON.stringify({ total: 0, objects: [] }));
      const data = await loadExport(directory);
      expect(data.extras?.assets?.assets).toHaveLength(1);
      expect(data.extras?.assets?.positions).toEqual([]);
      expect(data.extras?.keptOnly).toEqual({ Letter: 2 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('the run', () => {
  const plan = planWith({ keptOnly: {}, assets: { assets: [asset('1', '70002'), asset('2', '70003')], positions: [] } });

  it('writes only what the read says is pending', async () => {
    const calls: Array<[string, any]> = [];
    const call = async (name: string, input: any): Promise<Record<string, any>> => {
      calls.push([name, input]);
      return name === 'import.asset_details_pending' ? { keys: ['sevdesk:5000:3'] } : { added: 1, updated: 0, unchanged: 0, takenOver: 0 };
    };
    expect(await fillAssetDetails(plan, call, new Map([['5000', 'r-1']]))).toEqual({ added: 1, updated: 0, unchanged: 1 });
    expect(calls[1]?.[1].items.map((item: { key: string }) => item.key)).toEqual(['sevdesk:5000:3']);
  });

  it('calls nothing without a receipt', async () => {
    expect(await fillAssetDetails(plan, () => Promise.reject(new Error('no call expected')), new Map())).toBeUndefined();
  });
});

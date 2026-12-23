/**
 * What the old system's asset register says about the imported receipts is stored beside the proposals of ADR-0028 slice 4, by the key of the proposal. The run
 * does it for the receipts it made or finds, and the catch-up of the import step for those of an earlier run. A read (not audited) says which keys need writing,
 * so that nothing is written when nothing changes; the details of an asset that was taken over stay as they are.
 */
import type { PlannedAssetDetails } from './asset-details.js';
import { SOURCE_SYSTEM } from './plan.js';
import type { ImportPlan } from './plan.js';
import type { AppliedAssetDetails } from './report.js';

export interface PlannedAssetTarget extends PlannedAssetDetails {
  /** The key of the proposal (`asset.take_over_candidates`): source system, voucher id, position of the receipt line. */
  readonly key: string;
}

/** The planned details of the receipts that exist. `receipts`: source id of the voucher to the id of the receipt. */
export function assetDetailTargets(plan: ImportPlan, receipts: ReadonlyMap<string, string>): PlannedAssetTarget[] {
  const targets: PlannedAssetTarget[] = [];
  for (const receipt of plan.receipts) {
    if (!receipts.has(receipt.sourceId)) continue;
    receipt.lines.forEach((line, index) => {
      if (line.oldSystem !== undefined) targets.push({ key: `${SOURCE_SYSTEM}:${receipt.sourceId}:${index + 1}`, ...line.oldSystem });
    });
  }
  return targets;
}

const BATCH = 500;

export async function fillAssetDetails(
  plan: ImportPlan,
  call: (name: string, input: unknown) => Promise<Record<string, any>>,
  receipts: ReadonlyMap<string, string>,
): Promise<AppliedAssetDetails | undefined> {
  const targets = assetDetailTargets(plan, receipts);
  if (targets.length === 0) return undefined;
  const sum = { added: 0, updated: 0, unchanged: 0 };
  for (let offset = 0; offset < targets.length; offset += BATCH) {
    const items = targets.slice(offset, offset + BATCH);
    const pending = new Set(((await call('import.asset_details_pending', { items })) as { keys: string[] }).keys);
    const write = items.filter((item) => pending.has(item.key));
    sum.unchanged += items.length - write.length;
    if (write.length === 0) continue;
    const output = await call('import.set_asset_details', { items: write });
    sum.added += output['added'] as number;
    sum.updated += output['updated'] as number;
    sum.unchanged += (output['unchanged'] as number) + (output['takenOver'] as number);
  }
  return sum;
}

/**
 * What the old system's asset register said about the proposals of ADR-0028 slice 4, stored beside them by their key. The import writes it (and the catch-up
 * of the import step for receipts an earlier run made); the audit log gets the keys and counts only, never a name or an amount.
 */
import { defineCommand, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { ASSET_STORE, type AssetOldSystemDetails } from './assets-repository.js';
import { takenOverKeys } from './assets-plans.js';

const isoDate = z.iso.date();
const item = z.object({
  key: z.string().min(1).max(300),
  designation: z.string().min(1).max(200).nullable(),
  assetNumber: z.string().min(1).max(100).nullable(),
  acquisitionDate: isoDate.nullable(),
  cost: z.int().min(0).nullable(),
  usefulLifeYears: z.int().min(0).max(100).nullable(),
  saleDate: isoDate.nullable(),
  remainingValue: z.int().min(0).nullable(),
});
const items = z.array(item).max(500);

const sameDetails = (a: AssetOldSystemDetails, b: AssetOldSystemDetails): boolean =>
  a.designation === b.designation &&
  a.assetNumber === b.assetNumber &&
  a.acquisitionDate === b.acquisitionDate &&
  a.cost === b.cost &&
  a.usefulLifeYears === b.usefulLifeYears &&
  a.saleDate === b.saleDate &&
  a.remainingValue === b.remainingValue;

/**
 * Of the given details those that would change something: nothing is stored for the key yet, or something else is, and no asset was taken over with it.
 * The same key twice counts once, with the last value.
 */
export async function pendingAssetDetails<T extends AssetOldSystemDetails & { readonly key: string }>(context: HandlerContext, given: readonly T[]): Promise<{ missing: T[]; changed: T[]; unchanged: number; takenOver: number }> {
  const byKey = new Map(given.map((entry) => [entry.key, entry]));
  const stored = await context.tx.get(ASSET_STORE).candidateDetails([...byKey.keys()]);
  const taken = await takenOverKeys(context);
  const result = { missing: [] as T[], changed: [] as T[], unchanged: 0, takenOver: 0 };
  for (const entry of byKey.values()) {
    const before = stored.get(entry.key);
    if (before !== undefined && sameDetails(before, entry)) result.unchanged += 1;
    else if (taken.has(entry.key)) result.takenOver += 1;
    else if (before === undefined) result.missing.push(entry);
    else result.changed.push(entry);
  }
  return result;
}

export function registerAssetImportCommands(registry: CommandRegistry): void {
  registry.register(
    defineCommand({
      name: 'import.asset_details_pending',
      description:
        'Of the given details of the old asset register, the keys that import.set_asset_details would store: nothing is stored for them yet or something else is, and no asset was taken over with the key. Read-only.',
      input: z.object({ items }),
      output: z.object({ keys: z.array(z.string()) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (input, context) => {
        const { missing, changed } = await pendingAssetDetails(context, input.items);
        return { keys: [...missing, ...changed].map((entry) => entry.key) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'import.set_asset_details',
      description:
        "Store what the old system's asset register said about proposals of asset.take_over_candidates, by their key: designation, asset number, acquisition date, cost, useful life, sale date and the remaining value on the cut-over date. " +
        'A stored value is replaced by a different one while no asset was taken over with the key. The same input twice changes nothing. Posts nothing. At most 500 per call.',
      input: z.object({ items }),
      output: z.object({ added: z.int(), updated: z.int(), unchanged: z.int(), takenOver: z.int() }),
      scope: 'import:write',
      risk: 'irreversible',
      auditInput: (input) => ({ count: input.items.length, keys: input.items.map((entry) => entry.key) }),
      handler: async (input, context) => {
        const { missing, changed, unchanged, takenOver } = await pendingAssetDetails(context, input.items);
        for (const { key, ...details } of [...missing, ...changed]) await context.tx.get(ASSET_STORE).saveCandidateDetails(key, details);
        return { added: missing.length, updated: changed.length, unchanged, takenOver };
      },
    }),
  );
}

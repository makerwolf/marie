import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ImportDraft } from '@marie/ledger';
import { syntheticExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORT_DRAFT_CACHE_MAX_ENTRIES, IMPORT_DRAFT_CACHE_TTL_MS, ImportDraftService } from './import-draft-service.js';

const ORG_A = '00000000-0000-7000-8000-00000000000a';
const ORG_B = '00000000-0000-7000-8000-00000000000b';
const ORG_C = '00000000-0000-7000-8000-00000000000c';

function makeDraft(manifestSha256: string | null): ImportDraft {
  return {
    id: '00000000-0000-7000-8000-000000000099',
    sourceSystem: 'sevdesk',
    exportName: 'plain',
    manifestSha256,
    cutoverDate: '2026-01-01',
    closedThroughYear: 2025,
    closedThroughChosen: true,
    assumeBaseCurrency: false, foreignCurrencyOpenYears: null,
    bankMapping: null,
    accountMapping: null,
    invoiceMapping: null,
    version: 1,
    updatedAt: '2026-11-29T10:00:00Z',
  };
}

describe('ImportDraftService cache bounds (LRU and TTL)', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  async function setup(orgs: readonly string[]): Promise<{ root: string; manifests: Map<string, string | null> }> {
    const root = await mkdtemp(join(tmpdir(), 'marie-draft-cache-'));
    dirs.push(root);
    const manifests = new Map<string, string | null>();
    for (const org of orgs) {
      await mkdir(join(root, org), { recursive: true });
      await writeExport(join(root, org, 'plain'), syntheticExport());
    }
    const helper = new ImportDraftService({ root, today: () => '2026-11-29' });
    for (const org of orgs) {
      const seal = await helper.verifySeal(org, 'plain');
      manifests.set(org, seal.manifestSha256);
    }
    return { root, manifests };
  }

  it('exposes positive default LRU and TTL bounds', () => {
    expect(IMPORT_DRAFT_CACHE_MAX_ENTRIES).toBeGreaterThan(0);
    expect(IMPORT_DRAFT_CACHE_TTL_MS).toBeGreaterThan(0);
  });

  it('evicts the least recently used entry when maxCacheEntries is reached', async () => {
    const { root, manifests } = await setup([ORG_A, ORG_B, ORG_C]);
    const service = new ImportDraftService({ root, today: () => '2026-11-29', maxCacheEntries: 2, cacheTtlMs: 60_000, nowMs: () => 1_000 });
    const draftA = makeDraft(manifests.get(ORG_A) ?? null);
    const draftB = makeDraft(manifests.get(ORG_B) ?? null);
    const draftC = makeDraft(manifests.get(ORG_C) ?? null);

    const planA1 = await service.planFor(ORG_A, draftA, []);
    const planB1 = await service.planFor(ORG_B, draftB, []);
    // Touch ORG_A so ORG_B becomes least recently used.
    const planA2 = await service.planFor(ORG_A, draftA, []);
    expect(planA2).toBe(planA1);

    // Inserting ORG_C evicts ORG_B, keeping ORG_A cached.
    await service.planFor(ORG_C, draftC, []);
    const planA3 = await service.planFor(ORG_A, draftA, []);
    expect(planA3).toBe(planA1);

    // ORG_B must be rebuilt (new DraftPlan instance).
    const planB2 = await service.planFor(ORG_B, draftB, []);
    expect(planB2).not.toBe(planB1);
  });

  it('expires cached entries once cacheTtlMs has elapsed', async () => {
    const { root, manifests } = await setup([ORG_A]);
    let now = 10_000;
    const service = new ImportDraftService({ root, today: () => '2026-11-29', maxCacheEntries: 4, cacheTtlMs: 5_000, nowMs: () => now });
    const draftA = makeDraft(manifests.get(ORG_A) ?? null);

    const plan1 = await service.planFor(ORG_A, draftA, []);
    now = 14_999;
    const plan2 = await service.planFor(ORG_A, draftA, []);
    expect(plan2).toBe(plan1);

    // At exactly TTL boundary (now >= expiresAt), the entry is expired and rebuilt.
    now = 15_000;
    const plan3 = await service.planFor(ORG_A, draftA, []);
    expect(plan3).not.toBe(plan1);
  });
});

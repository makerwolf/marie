/**
 * Migration 0031 and `PgImportDraftRepository`: the draft of an import and the decisions about documents that fall out
 * (ADR-0024, sections 1 and 5). The repository is used through a transaction bound to a tenant, as the unit of work does.
 */
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgImportDraftRepository } from './import-draft-repository.js';
import type { Database } from './schema.js';
import { createTestDatabase, databaseTestsEnabled, seedOrganization, type TestDatabase } from './testing.js';
import { bindTransaction } from './unit-of-work.js';

describe.skipIf(!databaseTestsEnabled)('import draft storage (0031)', () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  beforeAll(async () => {
    t = await createTestDatabase();
    orgA = await seedOrganization(t.admin, 'A');
    orgB = await seedOrganization(t.admin, 'B');
  });
  afterAll(async () => {
    await t.drop();
  });

  async function inOrg<T>(organizationId: string, work: (repo: PgImportDraftRepository, db: Kysely<Database>) => Promise<T>): Promise<T> {
    return t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, organizationId, { type: 'user', id: 'tester', scopes: new Set<string>() });
      return work(new PgImportDraftRepository(trx, organizationId), trx);
    });
  }

  it('creates a draft with open choices, patches only the given fields and lets null clear one', async () => {
    expect(await inOrg(orgA, (repo) => repo.find('sevdesk'))).toBeUndefined();
    const created = await inOrg(orgA, (repo) => repo.save('sevdesk', { exportName: 'export-1', cutoverDate: '2026-01-01' }));
    expect(created).toMatchObject({
      sourceSystem: 'sevdesk',
      exportName: 'export-1',
      cutoverDate: '2026-01-01',
      manifestSha256: null,
      closedThroughYear: null,
      closedThroughChosen: false,
      assumeBaseCurrency: false,
      bankMapping: null,
      version: 1,
    });

    const sha = 'a'.repeat(64);
    const patched = await inOrg(orgA, (repo) =>
      repo.save('sevdesk', { manifestSha256: sha, closedThroughYear: 2025, closedThroughChosen: true, bankMapping: { accounts: [{ id: 'x' }] } }),
    );
    expect(patched).toMatchObject({ id: created.id, exportName: 'export-1', cutoverDate: '2026-01-01', manifestSha256: sha, closedThroughYear: 2025, closedThroughChosen: true, version: 2 });
    expect(patched.bankMapping).toEqual({ accounts: [{ id: 'x' }] });

    // null clears; "no year is closed" is chosen with no year
    const cleared = await inOrg(orgA, (repo) => repo.save('sevdesk', { exportName: null, closedThroughYear: null, bankMapping: null, accountMapping: {}, assumeBaseCurrency: true }));
    expect(cleared).toMatchObject({ exportName: null, closedThroughYear: null, closedThroughChosen: true, bankMapping: null, accountMapping: {}, assumeBaseCurrency: true, cutoverDate: '2026-01-01', version: 3 });

    // the answer about foreign-currency vouchers (ADR-0041): null by default, one of two values, back to null
    expect(cleared.foreignCurrencyOpenYears).toBeNull();
    expect((await inOrg(orgA, (repo) => repo.save('sevdesk', { foreignCurrencyOpenYears: 'as_booked' }))).foreignCurrencyOpenYears).toBe('as_booked');
    expect((await inOrg(orgA, (repo) => repo.save('sevdesk', { foreignCurrencyOpenYears: null }))).foreignCurrencyOpenYears).toBeNull();
    await expect(inOrg(orgA, (repo) => repo.save('sevdesk', { foreignCurrencyOpenYears: 'other' as never }))).rejects.toThrow();

    // an empty patch still counts as a change
    expect((await inOrg(orgA, (repo) => repo.save('sevdesk', {}))).version).toBe(6);
    expect((await inOrg(orgA, (repo) => repo.find('sevdesk')))?.version).toBe(6);
    // one draft per source system
    const other = await inOrg(orgA, (repo) => repo.save('other_system', {}));
    expect(other.id).not.toBe(created.id);
  });

  it('puts, replaces, lists in order and removes decisions in batches, and counts every change as a version', async () => {
    const draft = (await inOrg(orgA, (repo) => repo.find('sevdesk')))!;
    const before = draft.version;
    await inOrg(orgA, (repo) =>
      repo.putDecisions(draft.id, [
        { sourceKind: 'voucher', sourceId: 'v2', reason: 'payment_hold', choice: 'leave_out' },
        { sourceKind: 'invoice', sourceId: 'i1', reason: 'unsupported_state', choice: 'leave_out' },
        { sourceKind: 'voucher', sourceId: 'v1', reason: 'payment_hold', choice: 'as_receipt_for_review' },
      ]),
    );
    let list = await inOrg(orgA, (repo) => repo.listDecisions(draft.id));
    expect(list.map((d) => `${d.sourceKind}:${d.sourceId}:${d.choice}`)).toEqual(['invoice:i1:leave_out', 'voucher:v1:as_receipt_for_review', 'voucher:v2:leave_out']);
    expect(list[0]?.decidedBy).toEqual({ type: 'user', id: 'tester' });
    expect((await inOrg(orgA, (repo) => repo.find('sevdesk')))?.version).toBe(before + 1);

    // replace by (kind, id); a document twice in one batch: the last wins
    await inOrg(orgA, (repo) =>
      repo.putDecisions(draft.id, [
        { sourceKind: 'voucher', sourceId: 'v2', reason: 'payment_hold', choice: 'as_receipt_for_review' },
        { sourceKind: 'voucher', sourceId: 'v2', reason: 'other_reason', choice: 'leave_out' },
      ]),
    );
    list = await inOrg(orgA, (repo) => repo.listDecisions(draft.id));
    expect(list).toHaveLength(3);
    expect(list.find((d) => d.sourceId === 'v2')).toMatchObject({ reason: 'other_reason', choice: 'leave_out' });

    await inOrg(orgA, (repo) => repo.removeDecisions(draft.id, [{ sourceKind: 'voucher', sourceId: 'v1' }, { sourceKind: 'invoice', sourceId: 'nope' }]));
    list = await inOrg(orgA, (repo) => repo.listDecisions(draft.id));
    expect(list.map((d) => d.sourceId)).toEqual(['i1', 'v2']);
    expect((await inOrg(orgA, (repo) => repo.find('sevdesk')))?.version).toBe(before + 3);
  });

  it('writes thousands of decisions without one statement per row', async () => {
    const draft = await inOrg(orgA, (repo) => repo.save('bulk', {}));
    const many = Array.from({ length: 5000 }, (_, i) => ({ sourceKind: 'voucher' as const, sourceId: `v${String(i).padStart(5, '0')}`, reason: 'payment_hold', choice: 'leave_out' as const }));
    await inOrg(orgA, (repo) => repo.putDecisions(draft.id, many));
    expect(await inOrg(orgA, (repo) => repo.listDecisions(draft.id))).toHaveLength(5000);
    await inOrg(orgA, (repo) => repo.removeDecisions(draft.id, many.map(({ sourceKind, sourceId }) => ({ sourceKind, sourceId }))));
    expect(await inOrg(orgA, (repo) => repo.listDecisions(draft.id))).toHaveLength(0);
  });

  it('keeps organizations apart', async () => {
    const draft = (await inOrg(orgA, (repo) => repo.find('sevdesk')))!;
    expect(await inOrg(orgB, (repo) => repo.find('sevdesk'))).toBeUndefined();
    expect(await inOrg(orgB, (repo) => repo.listDecisions(draft.id))).toEqual([]);
    await expect(inOrg(orgB, (repo) => repo.putDecisions(draft.id, [{ sourceKind: 'voucher', sourceId: 'x', reason: 'r', choice: 'leave_out' }]))).rejects.toMatchObject({ code: 'unknown_import_draft' });
    // another organization has its own draft for the same system
    const own = await inOrg(orgB, (repo) => repo.save('sevdesk', { exportName: 'mine' }));
    expect(own.id).not.toBe(draft.id);
    expect((await inOrg(orgA, (repo) => repo.find('sevdesk')))?.exportName).toBeNull();
    // a row of another organization cannot be written, whatever the stamp says
    await expect(
      t.db.transaction().execute(async (trx) => {
        await bindTransaction(trx, orgB, { type: 'user', id: 'tester', scopes: new Set<string>() });
        await new PgImportDraftRepository(trx, orgA).save('sevdesk', {});
      }),
    ).rejects.toThrow();
  });

  it('refuses values the rules do not allow', async () => {
    const bad = (patch: Parameters<PgImportDraftRepository['save']>[1]) => inOrg(orgA, (repo) => repo.save('checks', patch));
    await expect(bad({ exportName: '../private' })).rejects.toThrow(/import_draft_export_name_check/);
    await expect(bad({ exportName: 'a/b' })).rejects.toThrow(/export_name/);
    await expect(bad({ manifestSha256: 'ABC' })).rejects.toThrow(/manifest_sha256/);
    await expect(bad({ closedThroughYear: 1999, closedThroughChosen: true })).rejects.toThrow(/closed_through_year/);
    await expect(bad({ closedThroughYear: 2025 })).rejects.toThrow(/import_draft_year_is_chosen/);
    await expect(bad({ bankMapping: [1] })).rejects.toThrow(/bank_mapping/);
    await expect(bad({ invoiceMapping: 'text' })).rejects.toThrow(/invoice_mapping/);

    const draft = await inOrg(orgA, (repo) => repo.save('checks', {}));
    const put = (d: { sourceKind: 'voucher' | 'invoice'; sourceId: string; reason: string; choice: 'leave_out' | 'as_receipt_for_review' }) => inOrg(orgA, (repo) => repo.putDecisions(draft.id, [d]));
    await expect(put({ sourceKind: 'voucher', sourceId: '', reason: 'ok', choice: 'leave_out' })).rejects.toThrow(/source_id/);
    await expect(put({ sourceKind: 'voucher', sourceId: 'x'.repeat(201), reason: 'ok', choice: 'leave_out' })).rejects.toThrow(/source_id/);
    await expect(put({ sourceKind: 'voucher', sourceId: '1', reason: 'Not A Code', choice: 'leave_out' })).rejects.toThrow(/reason/);
    await expect(put({ sourceKind: 'bank' as 'voucher', sourceId: '1', reason: 'ok', choice: 'leave_out' })).rejects.toThrow(/source_kind/);
    await expect(put({ sourceKind: 'voucher', sourceId: '1', reason: 'ok', choice: 'book' as 'leave_out' })).rejects.toThrow(/choice/);
  });
});

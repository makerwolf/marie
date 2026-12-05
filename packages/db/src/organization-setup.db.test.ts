/**
 * The set-up state of an organization on PostgreSQL (migration 0052, ADR-0033): the table with its default row, the stamps of who changed it, and
 * row-level security. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { ORGANIZATION_SETUP_STORE } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';
import type { CommandContext } from '@marie/core';

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('the set-up state of an organization on PostgreSQL', () => {
  let t: TestDatabase;
  let unitOfWork: PgUnitOfWork;
  const orgs = {} as Record<'main' | 'other', Org>;

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes: new Set(['ledger:read', 'ledger:write']) }, channel: 'api', organizationId: org.id, now: new Date('2026-12-05T09:00:00Z') });
  const withStore = <T>(org: Org, work: (store: import('@marie/ledger').OrganizationSetupRepository) => Promise<T>) => unitOfWork.run(ctx(org), (scope) => work(scope.tx.get(ORGANIZATION_SETUP_STORE)));
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;

  beforeAll(async () => {
    t = await createTestDatabase();
    unitOfWork = new PgUnitOfWork(t.db);
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  it('reads as no answer and a list that is shown while no row exists', async () => {
    expect(await withStore(orgs.main, (store) => store.get())).toEqual({ origin: null, listDismissed: false });
    expect(await rows(`SELECT 1 FROM organization_setup WHERE organization_id = $1`, [orgs.main.id])).toEqual([]);
  });

  it('keeps one row per organization, changes each value on its own and stamps who did it', async () => {
    expect(await withStore(orgs.main, (store) => store.setListDismissed(true))).toEqual({ origin: null, listDismissed: true });
    expect(await withStore(orgs.main, (store) => store.setOrigin('sevdesk'))).toEqual({ origin: 'sevdesk', listDismissed: true });
    expect(await withStore(orgs.main, (store) => store.setOrigin('new'))).toEqual({ origin: 'new', listDismissed: true });
    expect(await withStore(orgs.main, (store) => store.setListDismissed(false))).toEqual({ origin: 'new', listDismissed: false });
    expect(await rows(`SELECT origin, list_dismissed, updated_by_actor_type, updated_by_actor_id FROM organization_setup WHERE organization_id = $1`, [orgs.main.id])).toEqual([
      { origin: 'new', list_dismissed: false, updated_by_actor_type: 'user', updated_by_actor_id: orgs.main.user },
    ]);
  });

  it('refuses an answer the table does not know', async () => {
    await expect(
      inOrganization(t.app, orgs.main.id, (client) => client.query(`UPDATE organization_setup SET origin = 'other' WHERE organization_id = $1`, [orgs.main.id]), { type: 'user', id: orgs.main.user }),
    ).rejects.toThrow(/check constraint/);
  });

  it('is isolated by row-level security', async () => {
    expect(await withStore(orgs.other, (store) => store.get())).toEqual({ origin: null, listDismissed: false });
    const seen = await inOrganization(t.app, orgs.other.id, async (client) => (await client.query(`SELECT organization_id FROM organization_setup`)).rows, { type: 'user', id: orgs.other.user });
    expect(seen).toEqual([]);
    await expect(
      inOrganization(t.app, orgs.other.id, (client) => client.query(`INSERT INTO organization_setup (organization_id, origin) VALUES ($1, 'new')`, [orgs.main.id]), { type: 'user', id: orgs.other.user }),
    ).rejects.toThrow(/row-level security/);
    await expect(t.admin.query(`TRUNCATE organization_setup`)).rejects.toThrow();
  });
});

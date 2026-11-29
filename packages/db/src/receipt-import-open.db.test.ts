/**
 * Migration 0025 (ADR-0022, section 3, part 2): a receipt of an open year comes in from another system with origin `import` and
 * is an ordinary receipt from then on, while the receipts imported as booked stay frozen for good and a captured receipt can
 * never become one. The guards are tested with plain SQL, as the other trigger tests are; the commands are tested on top of this
 * in `packages/server/src/import-sevdesk.db.test.ts`.
 */
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, seedOrganization, type TestDatabase } from './testing.js';

async function session(t: TestDatabase): Promise<pg.PoolClient> {
  const client = await t.admin.connect();
  await client.query(`SELECT set_config('app.actor_type', 'user', false), set_config('app.actor_id', 'tester', false)`);
  return client;
}
const insertReceipt = async (client: pg.PoolClient, orgId: string, origin: 'capture' | 'import'): Promise<string> => {
  const receipt = (await client.query(`INSERT INTO receipt (organization_id, origin, supplier_name) VALUES ($1, $2, 'Zzyzx') RETURNING id`, [orgId, origin])).rows[0].id as string;
  await client.query(`INSERT INTO receipt_line (organization_id, receipt_id, position, description, net, tax) VALUES ($1, $2, 1, 'x', 100, 20)`, [orgId, receipt]);
  return receipt;
};
const statusOf = async (client: pg.PoolClient, id: string) => (await client.query(`SELECT status, origin FROM receipt WHERE id = $1`, [id])).rows[0] as { status: string; origin: string };
const READY = `status = 'ready', reviewed_at = now(), reviewed_by_actor_type = 'user', reviewed_by_actor_id = 'tester'`;

describe.skipIf(!databaseTestsEnabled)('0025: receipts of an import that are ordinary, and those that stay frozen', () => {
  let t: TestDatabase;
  let orgId: string;
  beforeAll(async () => {
    t = await createTestDatabase();
    orgId = await seedOrganization(t.admin);
  });
  afterAll(async () => {
    await t.drop();
  });

  it('lets a receipt of an import leave the inbox as needs_review and live like any receipt', async () => {
    const client = await session(t);
    try {
      const id = await insertReceipt(client, orgId, 'import');
      await client.query(`UPDATE receipt SET status = 'needs_review' WHERE id = $1`, [id]);
      // header and lines are open to change, as for every receipt that is not booked
      await client.query(`UPDATE receipt SET supplier_name = 'changed' WHERE id = $1`, [id]);
      await client.query(`UPDATE receipt_line SET description = 'changed' WHERE receipt_id = $1`, [id]);
      await client.query(`INSERT INTO receipt_line (organization_id, receipt_id, position, description, net, tax) VALUES ($1, $2, 2, 'y', 1, 0)`, [orgId, id]);
      await client.query(`UPDATE receipt SET ${READY} WHERE id = $1`, [id]);
      await client.query(`UPDATE receipt SET status = 'needs_review', reviewed_at = NULL, reviewed_by_actor_type = NULL, reviewed_by_actor_id = NULL WHERE id = $1`, [id]);
      await client.query(`UPDATE receipt SET status = 'rejected', rejected_reason = 'no' WHERE id = $1`, [id]);
      await client.query(`UPDATE receipt SET status = 'needs_review', rejected_reason = NULL WHERE id = $1`, [id]);
      expect(await statusOf(client, id)).toEqual({ status: 'needs_review', origin: 'import' });
      // but the origin is written once, and a receipt never becomes imported later
      await expect(client.query(`UPDATE receipt SET origin = 'capture' WHERE id = $1`, [id])).rejects.toThrow(/receipt_frozen/);
      await expect(client.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [id])).rejects.toThrow(/receipt_transition/);
      // and it is never deleted
      await expect(client.query(`DELETE FROM receipt WHERE id = $1`, [id])).rejects.toThrow(/receipt_kept/);
    } finally {
      client.release();
    }
  });

  it('keeps the way into the frozen state as it was: only from the inbox of an import, and then for good', async () => {
    const client = await session(t);
    try {
      const id = await insertReceipt(client, orgId, 'import');
      // from the inbox an import goes to imported or needs_review, nowhere else
      await expect(client.query(`UPDATE receipt SET status = 'rejected', rejected_reason = 'no' WHERE id = $1`, [id])).rejects.toThrow(/receipt_transition/);
      await expect(client.query(`UPDATE receipt SET supplier_name = 'other' WHERE id = $1`, [id])).rejects.toThrow(/receipt_transition/);
      await client.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [id]);
      expect(await statusOf(client, id)).toEqual({ status: 'imported', origin: 'import' });
      for (const sql of [`UPDATE receipt SET supplier_name = 'x'`, `UPDATE receipt SET status = 'ready', reviewed_at = now(), reviewed_by_actor_type = 'user', reviewed_by_actor_id = 't'`, `UPDATE receipt SET status = 'needs_review'`]) {
        await expect(client.query(`${sql} WHERE id = $1`, [id]), sql).rejects.toThrow(/receipt_frozen/);
      }
      await expect(client.query(`INSERT INTO receipt_line (organization_id, receipt_id, position, description, net) VALUES ($1, $2, 99, 'x', 1)`, [orgId, id])).rejects.toThrow(/receipt_frozen/);
      await expect(client.query(`UPDATE receipt_line SET description = 'x' WHERE receipt_id = $1`, [id])).rejects.toThrow(/receipt_frozen/);
      await expect(client.query(`DELETE FROM receipt_line WHERE receipt_id = $1`, [id])).rejects.toThrow(/receipt_frozen/);
    } finally {
      client.release();
    }
  });

  it('keeps the rule that status imported belongs to origin import, for a captured receipt in every way', async () => {
    const client = await session(t);
    try {
      const captured = await insertReceipt(client, orgId, 'capture');
      await expect(client.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [captured])).rejects.toThrow(/receipt_transition|receipt_origin_status/);
      await client.query(`UPDATE receipt SET status = 'needs_review' WHERE id = $1`, [captured]);
      await expect(client.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [captured])).rejects.toThrow(/receipt_transition|receipt_origin_status/);
      await expect(client.query(`UPDATE receipt SET origin = 'import' WHERE id = $1`, [captured])).rejects.toThrow(/receipt_frozen/);
      await expect(client.query(`INSERT INTO receipt (organization_id, status, origin) VALUES ($1, 'imported', 'capture')`, [orgId])).rejects.toThrow(/receipt_origin_status|receipt_transition/);
      await expect(client.query(`INSERT INTO receipt (organization_id, status, origin) VALUES ($1, 'imported', 'import')`, [orgId])).rejects.toThrow(/receipt_transition/);
      await expect(client.query(`INSERT INTO receipt (organization_id, status, origin) VALUES ($1, 'ready', 'import')`, [orgId])).rejects.toThrow(/receipt_transition/);
      // the constraint itself, with the guards out of the way
      await client.query('BEGIN');
      await client.query(`ALTER TABLE receipt DISABLE TRIGGER USER`);
      await expect(client.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [captured])).rejects.toThrow(/receipt_origin_status/);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});

describe.skipIf(!databaseTestsEnabled)('migration 0025 on a database with data in place', () => {
  let t: TestDatabase;
  let directory: string;

  beforeAll(async () => {
    t = await createTestDatabase({ migrations: false });
    directory = await mkdtemp(join(tmpdir(), 'marie-migrations-0024-'));
    for (const name of (await readdir(MIGRATIONS_DIRECTORY)).filter((file) => file.endsWith('.sql') && file < '0025')) await copyFile(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
    await t.drop();
  });

  it('keeps the receipts as they are (imported and frozen, captured in every state) and then applies the new rules to them', async () => {
    expect((await migrate({ connectionString: t.ownerUrl, directory })).applied.at(-1)).toBe('0024_import_bank_account_reference.sql');
    const orgId = await seedOrganization(t.admin);
    const client = await session(t);
    try {
      const frozen = await insertReceipt(client, orgId, 'import');
      await client.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [frozen]);
      const inReview = await insertReceipt(client, orgId, 'capture');
      await client.query(`UPDATE receipt SET status = 'needs_review' WHERE id = $1`, [inReview]);
      const ready = await insertReceipt(client, orgId, 'capture');
      await client.query(`UPDATE receipt SET status = 'needs_review' WHERE id = $1`, [ready]);
      await client.query(`UPDATE receipt SET ${READY} WHERE id = $1`, [ready]);
      const rejected = await insertReceipt(client, orgId, 'capture');
      await client.query(`UPDATE receipt SET status = 'rejected', rejected_reason = 'no' WHERE id = $1`, [rejected]);
      // before: an origin import receipt can only be imported
      await expect(client.query(`UPDATE receipt SET status = 'needs_review' WHERE id = $1`, [(await insertReceipt(client, orgId, 'import'))])).rejects.toThrow(/receipt_frozen/);

      // Later migrations may follow; the one under test is the first to apply.
      expect((await migrate({ connectionString: t.ownerUrl })).applied[0]).toBe('0025_import_open_receipts.sql');

      const states = (await t.admin.query(`SELECT id, status, origin FROM receipt WHERE id = ANY($1) ORDER BY id`, [[frozen, inReview, ready, rejected]])).rows;
      const byId = Object.fromEntries(states.map((row) => [row.id, row]));
      expect(byId[frozen]).toMatchObject({ status: 'imported', origin: 'import' });
      expect(byId[inReview]).toMatchObject({ status: 'needs_review', origin: 'capture' });
      expect(byId[ready]).toMatchObject({ status: 'ready', origin: 'capture' });
      expect(byId[rejected]).toMatchObject({ status: 'rejected', origin: 'capture' });
      expect((await t.admin.query(`SELECT count(*)::int AS n FROM receipt_line`)).rows).toEqual([{ n: 5 }]);

      // the rules of 0008 still hold for what was there ...
      await expect(client.query(`UPDATE receipt SET supplier_name = 'x' WHERE id = $1`, [frozen])).rejects.toThrow(/receipt_frozen/);
      await expect(client.query(`UPDATE receipt SET status = 'imported' WHERE id = $1`, [inReview])).rejects.toThrow(/receipt_transition|receipt_origin_status/);
      // ... and the new one works for what comes in now
      const open = await insertReceipt(client, orgId, 'import');
      await client.query(`UPDATE receipt SET status = 'needs_review' WHERE id = $1`, [open]);
      await client.query(`UPDATE receipt SET ${READY} WHERE id = $1`, [open]);
      expect(await statusOf(client, open)).toEqual({ status: 'ready', origin: 'import' });
    } finally {
      client.release();
    }
  });
});

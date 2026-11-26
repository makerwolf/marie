import { findBrokenLink, type AuditEntry } from '@marie/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAuditLog } from './audit-log.js';
import { bindTransaction } from './unit-of-work.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';

const actor = { type: 'user' as const, id: 'u1', scopes: new Set<string>() };

function entryFor(organizationId: string, n: number): AuditEntry {
  return {
    organizationId,
    occurredAt: new Date(Date.UTC(2026, 10, 26, 10, 0, n)).toISOString(),
    actorType: 'user',
    actorId: 'u1',
    channel: 'api',
    command: 'test.write',
    input: { n, nested: { b: 2, a: [1, 'x', null] } },
    output: { ok: true },
  };
}

describe.skipIf(!databaseTestsEnabled)('audit log in PostgreSQL', () => {
  let t: TestDatabase;

  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t.drop();
  });

  /** One append in its own transaction, as one command would do. */
  const append = (organizationId: string, n: number) =>
    t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, organizationId, actor);
      return new PgAuditLog(trx).append(entryFor(organizationId, n));
    });

  const verify = (organizationId: string) =>
    t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, organizationId, actor);
      return new PgAuditLog(trx).verifyChain();
    });

  it('appends a chain that the core verifier accepts', async () => {
    const org = await seedOrganization(t.admin);
    const events = [];
    for (let n = 1; n <= 4; n++) events.push(await append(org, n));
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
    expect(events[0]?.prevHash).toBe('0'.repeat(64));
    expect(events[1]?.prevHash).toBe(events[0]?.hash);
    expect(await verify(org)).toEqual({ eventCount: 4, firstBrokenSeq: null });
    const stored = await t.admin.query(`SELECT command, actor_type, actor_id FROM audit_event WHERE organization_id = $1 AND seq = 1`, [org]);
    expect(stored.rows[0]).toEqual({ command: 'test.write', actor_type: 'user', actor_id: 'u1' });
    const linkage = await inOrganization(t.app, org, (client) => client.query('SELECT audit_verify_linkage($1) AS broken', [org]));
    expect(linkage.rows[0]).toEqual({ broken: null });
  });

  it('rejects UPDATE, DELETE and TRUNCATE for the application role, the owner and a superuser', async () => {
    const org = await seedOrganization(t.admin);
    await append(org, 1);
    const owner = t.ownerPool();
    const statements = [
      `UPDATE audit_event SET hash = repeat('a', 64)`,
      `UPDATE audit_event SET entry = '{}'::jsonb`,
      `DELETE FROM audit_event`,
    ];
    for (const sql of statements) {
      // The application role lacks the privilege altogether.
      await expect(inOrganization(t.app, org, (client) => client.query(sql))).rejects.toThrow(/permission denied/);
      // The owner has the privilege; the trigger refuses.
      await expect(inOrganization(owner, org, (client) => client.query(sql))).rejects.toThrow(/marie:audit_append_only/);
      // A superuser skips RLS and privileges; the trigger still refuses.
      await expect(t.admin.query(sql)).rejects.toThrow(/marie:audit_append_only/);
    }
    await expect(inOrganization(owner, org, (client) => client.query('TRUNCATE audit_event'))).rejects.toThrow(/marie:audit_append_only/);
    await expect(t.admin.query('TRUNCATE audit_event')).rejects.toThrow(/marie:audit_append_only/);
    await expect(inOrganization(t.app, org, (client) => client.query('TRUNCATE audit_event'))).rejects.toThrow(/permission denied/);
    expect(await verify(org)).toEqual({ eventCount: 1, firstBrokenSeq: null });
  });

  it('rejects a raw insert that skips a seq or does not link to the previous hash', async () => {
    const org = await seedOrganization(t.admin);
    const first = await append(org, 1);
    const insert = (seq: number, prevHash: string) =>
      inOrganization(t.app, org, (client) =>
        client.query(`INSERT INTO audit_event (organization_id, seq, prev_hash, hash, entry) VALUES ($1, $2, $3, $4, $5)`, [
          org,
          seq,
          prevHash,
          'b'.repeat(64),
          JSON.stringify(entryFor(org, 9)),
        ]),
      );
    await expect(insert(3, first.hash)).rejects.toThrow(/marie:audit_seq_gap/);
    await expect(insert(1, first.hash)).rejects.toThrow(/marie:audit_seq_gap/);
    await expect(insert(2, 'c'.repeat(64))).rejects.toThrow(/marie:audit_chain_broken/);
    // An entry that names another organization is refused too.
    await expect(
      inOrganization(t.app, org, (client) =>
        client.query(`INSERT INTO audit_event (organization_id, seq, prev_hash, hash, entry) VALUES ($1, 2, $2, $3, $4)`, [
          org,
          first.hash,
          'b'.repeat(64),
          JSON.stringify({ ...entryFor(org, 9), organizationId: '00000000-0000-7000-8000-000000000000' }),
        ]),
      ),
    ).rejects.toThrow(/marie:audit_org_mismatch/);
    expect(await verify(org)).toEqual({ eventCount: 1, firstBrokenSeq: null });
  });

  it('keeps seq gapless and the chain intact under 20 concurrent appends', async () => {
    const org = await seedOrganization(t.admin);
    const events = await Promise.all(Array.from({ length: 20 }, (_, i) => append(org, i + 1)));
    expect(events.map((event) => event.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const stored = await t.admin.query<{ seq: number }>(`SELECT seq FROM audit_event WHERE organization_id = $1 ORDER BY seq`, [org]);
    expect(stored.rows.map((row) => row.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(await verify(org)).toEqual({ eventCount: 20, firstBrokenSeq: null });
  });

  it('keeps two organizations independent under interleaved appends', async () => {
    const [a, b] = [await seedOrganization(t.admin, 'A'), await seedOrganization(t.admin, 'B')] as [string, string];
    await Promise.all(Array.from({ length: 30 }, (_, i) => append(i % 2 === 0 ? a : b, i + 1)));
    for (const org of [a, b]) {
      const stored = await t.admin.query<{ seq: number }>(`SELECT seq FROM audit_event WHERE organization_id = $1 ORDER BY seq`, [org]);
      expect(stored.rows.map((row) => row.seq)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
      expect(await verify(org)).toEqual({ eventCount: 15, firstBrokenSeq: null });
    }
  });

  it('rolls a failed transaction back without leaving a gap', async () => {
    const org = await seedOrganization(t.admin);
    await append(org, 1);
    await expect(
      t.db.transaction().execute(async (trx) => {
        await bindTransaction(trx, org, actor);
        await new PgAuditLog(trx).append(entryFor(org, 2));
        throw new Error('handler failed after the audit append');
      }),
    ).rejects.toThrow('handler failed');
    const next = await append(org, 3);
    expect(next.seq).toBe(2);
    expect(await verify(org)).toEqual({ eventCount: 2, firstBrokenSeq: null });
  });

  /** Writes as a superuser with triggers disabled (session_replication_role = replica), like a hostile DBA. */
  async function tamper(sql: string, params: unknown[]): Promise<void> {
    const client = await t.admin.connect();
    try {
      await client.query(`SET session_replication_role = replica`);
      await client.query(sql, params);
      await client.query(`SET session_replication_role = DEFAULT`);
    } finally {
      client.release();
    }
  }

  it('detects a changed payload, a rewritten hash and a deleted tail', async () => {
    const changed = await seedOrganization(t.admin);
    for (let n = 1; n <= 5; n++) await append(changed, n);
    await tamper(`UPDATE audit_event SET entry = jsonb_set(entry, '{output,ok}', 'false') WHERE organization_id = $1 AND seq = 3`, [changed]);
    expect(await verify(changed)).toEqual({ eventCount: 5, firstBrokenSeq: 3 });

    const rehashed = await seedOrganization(t.admin);
    for (let n = 1; n <= 5; n++) await append(rehashed, n);
    await tamper(`UPDATE audit_event SET hash = repeat('d', 64) WHERE organization_id = $1 AND seq = 2`, [rehashed]);
    // The hash of seq 2 no longer matches its content (and seq 3 no longer links to it).
    expect(await verify(rehashed)).toEqual({ eventCount: 5, firstBrokenSeq: 2 });
    const linkage = await inOrganization(t.app, rehashed, (client) => client.query('SELECT audit_verify_linkage($1) AS broken', [rehashed]));
    expect(linkage.rows[0]).toEqual({ broken: 3 });

    const truncated = await seedOrganization(t.admin);
    for (let n = 1; n <= 5; n++) await append(truncated, n);
    await tamper(`DELETE FROM audit_event WHERE organization_id = $1 AND seq = 5`, [truncated]);
    expect(await verify(truncated)).toEqual({ eventCount: 4, firstBrokenSeq: 5 });
    const tail = await inOrganization(t.app, truncated, (client) => client.query('SELECT audit_verify_linkage($1) AS broken', [truncated]));
    expect(tail.rows[0]).toEqual({ broken: 5 });
  });

  it('agrees with the core findBrokenLink on what it reads back', async () => {
    const org = await seedOrganization(t.admin);
    for (let n = 1; n <= 3; n++) await append(org, n);
    const events = await t.db.transaction().execute(async (trx) => {
      await bindTransaction(trx, org, actor);
      return new PgAuditLog(trx).events(org);
    });
    expect(findBrokenLink(events)).toBeNull();
    expect(findBrokenLink([...events.slice(0, 1), ...events.slice(2)])).toBe(3);
  });
});

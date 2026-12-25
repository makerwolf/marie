/** Migration 0121 (ADR-0074): the maker of an entry, the backfill of existing drafts and the guards. */
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIRECTORY, migrate } from './migrate.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';

describe.skipIf(!databaseTestsEnabled)('drafts of an agent (migration 0121)', () => {
  let t: TestDatabase;
  let org: string;
  let directory: string;
  const users: string[] = [];
  const grants: Record<string, string> = {};
  const entries: Record<string, string> = {};

  const insertEntry = (actor: { type: string; id: string }, grantId?: string): Promise<string> =>
    inOrganization(
      t.app,
      org,
      async (client) => {
        if (grantId !== undefined) await client.query(`SELECT set_config('app.grant_id', $1, true)`, [grantId]);
        const result = await client.query<{ id: string }>(
          `INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, '2026-12-01', 'x') RETURNING id`,
          [org],
        );
        return result.rows[0]?.id as string;
      },
      actor,
    );

  const maker = async (id: string) =>
    (await t.admin.query(`SELECT created_by_actor_type AS type, created_by_grant_id AS grant FROM journal_entry WHERE id = $1`, [id])).rows[0];

  beforeAll(async () => {
    t = await createTestDatabase({ migrations: false });
    directory = await mkdtemp(join(tmpdir(), 'marie-0121-'));
    for (const name of await readdir(MIGRATIONS_DIRECTORY)) {
      if (name < '0121') await cp(join(MIGRATIONS_DIRECTORY, name), join(directory, name));
    }
    await migrate({ connectionString: t.ownerUrl, directory });
    org = await seedOrganization(t.admin);
    for (const email of ['one@example.test', 'two@example.test']) {
      users.push((await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).rows[0]?.id as string);
    }
    const addGrant = async (name: string, client: string, user: string, created: string) => {
      grants[name] = (
        await t.admin.query<{ id: string }>(
          `INSERT INTO agent_grant (organization_id, client_id, client_name, granted_by_user_id, oidc_grant_id, created_at) VALUES ($1, $2, $2, $3, $4, $5) RETURNING id`,
          [org, client, user, name, created],
        )
      ).rows[0]?.id as string;
    };
    await addGrant('old', 'solo', users[0] as string, '2026-01-01');
    await addGrant('new', 'solo', users[0] as string, '2026-06-01');
    await addGrant('a', 'shared', users[0] as string, '2026-01-01');
    await addGrant('b', 'shared', users[1] as string, '2026-02-01');
    entries['solo'] = await insertEntry({ type: 'agent', id: 'solo' });
    entries['shared'] = await insertEntry({ type: 'agent', id: 'shared' });
    entries['person'] = await insertEntry({ type: 'user', id: users[0] as string });
    await migrate({ connectionString: t.ownerUrl });
  });
  afterAll(async () => {
    await t?.drop();
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  });

  it('gives an existing draft the newest grant of a client all of whose grants come from one person', async () => {
    expect(await maker(entries['solo'] as string)).toEqual({ type: 'agent', grant: grants['new'] });
    expect(await maker(entries['shared'] as string)).toEqual({ type: null, grant: null });
    expect(await maker(entries['person'] as string)).toEqual({ type: null, grant: null });
  });

  it('takes the maker of a new entry from the transaction and freezes it', async () => {
    const byAgent = await insertEntry({ type: 'agent', id: 'solo' }, grants['old']);
    expect(await maker(byAgent)).toEqual({ type: 'agent', grant: grants['old'] });
    expect(await maker(await insertEntry({ type: 'user', id: 'u' }))).toEqual({ type: 'user', grant: null });
    await expect(
      inOrganization(t.app, org, (client) => client.query(`UPDATE journal_entry SET created_by_grant_id = NULL WHERE id = $1`, [byAgent])),
    ).rejects.toThrow(/journal_immutable/);
  });

  it('keeps the origin of a pending action', async () => {
    const id = (
      await t.admin.query<{ id: string }>(
        `INSERT INTO pending_action (id, organization_id, command, input, requested_by, channel, requested_at, status)
         VALUES (uuidv7(), $1, 'journal.post', '{}', '{"type":"agent","id":"solo","scopes":[]}', 'mcp', now(), 'pending') RETURNING id`,
        [org],
      )
    ).rows[0]?.id as string;
    expect((await t.admin.query(`SELECT origin FROM pending_action WHERE id = $1`, [id])).rows[0]).toEqual({ origin: 'request' });
    await expect(t.admin.query(`UPDATE pending_action SET origin = 'draft' WHERE id = $1`, [id])).rejects.toThrow(/pending_action_frozen/);
  });
});

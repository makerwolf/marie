import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { assertApplicationRole, createDatabase } from './connection.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, seedOrganization, type TestDatabase } from './testing.js';

describe.skipIf(!databaseTestsEnabled)('tenant isolation (row-level security)', () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let accountB: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    orgA = await seedOrganization(t.admin, 'A');
    orgB = await seedOrganization(t.admin, 'B');
    await t.admin.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'bank', 'Bank A', 'asset')`, [orgA]);
    accountB = (
      await t.admin.query<{ id: string }>(
        `INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'bank', 'Bank B', 'asset') RETURNING id`,
        [orgB],
      )
    ).rows[0]?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('connects as a role that is neither owner nor superuser nor BYPASSRLS', async () => {
    const role = await t.app.query<{ rolsuper: boolean; rolbypassrls: boolean; current_user: string }>(
      `SELECT rolsuper, rolbypassrls, current_user FROM pg_roles WHERE rolname = current_user`,
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, current_user: 'marie_app' });
    const owners = await t.admin.query<{ tableowner: string }>(
      `SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect(owners.rows).toEqual([{ tableowner: 'marie_owner' }]);
  });

  it('assertApplicationRole accepts marie_app and rejects marie_owner and superuser', async () => {
    await expect(assertApplicationRole(t.db)).resolves.toBeUndefined();
    await expect(assertApplicationRole(createDatabase(t.ownerPool()))).rejects.toThrow(/Connect as marie_app/);
    await expect(assertApplicationRole(createDatabase(t.admin))).rejects.toThrow(/Connect as marie_app/);
  });

  it('enables and forces row-level security on every table except the migration log', async () => {
    const tables = await t.admin.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname <> 'schema_migration'`,
    );
    expect(tables.rows.length).toBeGreaterThanOrEqual(13);
    for (const table of tables.rows) {
      expect(table, table.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });

  it('shows nothing and accepts nothing when no organization is set', async () => {
    await inOrganization(t.app, null, async (client) => {
      expect((await client.query('SELECT count(*)::int AS n FROM account')).rows[0]).toEqual({ n: 0 });
      expect((await client.query('SELECT count(*)::int AS n FROM organization')).rows[0]).toEqual({ n: 0 });
    });
    await expect(
      inOrganization(t.app, null, (client) =>
        client.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'x', 'X', 'asset')`, [orgA]),
      ),
    ).rejects.toThrow(/row-level security/);
    // An empty setting behaves like no setting.
    await inOrganization(t.app, '', async (client) => {
      expect((await client.query('SELECT count(*)::int AS n FROM account')).rows[0]).toEqual({ n: 0 });
    });
  });

  it('shows an organization only its own rows', async () => {
    const seen = await inOrganization(t.app, orgA, (client) => client.query('SELECT name FROM account'));
    expect(seen.rows).toEqual([{ name: 'Bank A' }]);
    const orgs = await inOrganization(t.app, orgA, (client) => client.query('SELECT name FROM organization'));
    expect(orgs.rows).toEqual([{ name: 'A' }]);
  });

  it('rejects a row with a forged organization_id, on insert and on update', async () => {
    await expect(
      inOrganization(t.app, orgA, (client) =>
        client.query(`INSERT INTO account (organization_id, key, name, kind) VALUES ($1, 'forged', 'F', 'asset')`, [orgB]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      inOrganization(t.app, orgA, (client) => client.query(`UPDATE account SET organization_id = $1`, [orgB])),
    ).rejects.toThrow(/row-level security/);
  });

  it('cannot update or delete another organization rows (they are invisible)', async () => {
    const updated = await inOrganization(t.app, orgA, (client) => client.query(`UPDATE account SET name = 'hacked' WHERE id = $1`, [accountB]));
    expect(updated.rowCount).toBe(0);
    const deleted = await inOrganization(t.app, orgA, (client) => client.query(`UPDATE membership SET created_at = created_at`));
    expect(deleted.rowCount).toBe(0);
    const row = await t.admin.query(`SELECT name FROM account WHERE id = $1`, [accountB]);
    expect(row.rows).toEqual([{ name: 'Bank B' }]);
  });

  it('prevents a cross-tenant reference with the composite foreign key', async () => {
    await expect(
      inOrganization(t.app, orgA, async (client) => {
        const entry = await client.query<{ id: string }>(
          `INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, '2026-01-05', 'x') RETURNING id`,
          [orgA],
        );
        await client.query(
          `INSERT INTO journal_line (organization_id, entry_id, position, account_id, amount, currency)
           VALUES ($1, $2, 1, $3, 100, 'EUR')`,
          [orgA, entry.rows[0]?.id, accountB],
        );
      }),
    ).rejects.toMatchObject({ code: '23503' });
    // The same holds for a reversal pointing at another tenant's entry.
    const entryB = (
      await t.admin.query<{ id: string }>(
        `INSERT INTO journal_entry (organization_id, entry_date, description) VALUES ($1, '2026-01-05', 'b') RETURNING id`,
        [orgB],
      )
    ).rows[0]?.id;
    await expect(
      inOrganization(t.app, orgA, (client) =>
        client.query(
          `INSERT INTO journal_entry (organization_id, entry_date, description, reverses_entry_id) VALUES ($1, '2026-01-05', 'r', $2)`,
          [orgA, entryB],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('applies to the table owner as well (FORCE ROW LEVEL SECURITY)', async () => {
    const owner = t.ownerPool();
    const none = await owner.query('SELECT count(*)::int AS n FROM account');
    expect(none.rows[0]).toEqual({ n: 0 });
    const own = await inOrganization(owner, orgA, (client) => client.query('SELECT name FROM account'));
    expect(own.rows).toEqual([{ name: 'Bank A' }]);
  });

  it('does not let the application role touch the head tables, the migration log (read only) or truncate', async () => {
    // It may read the log (the start-up schema check) but never change it.
    expect((await t.app.query('SELECT name FROM schema_migration')).rowCount).toBeGreaterThan(0);
    await expect(t.app.query(`DELETE FROM schema_migration`)).rejects.toThrow(/permission denied/);
    await expect(
      inOrganization(t.app, orgA, (client) => client.query(`UPDATE audit_head SET last_seq = 99`)),
    ).rejects.toThrow(/permission denied/);
    await expect(inOrganization(t.app, orgA, (client) => client.query(`UPDATE journal_head SET last_sequence_no = 99`))).rejects.toThrow(
      /permission denied/,
    );
    await expect(inOrganization(t.app, orgA, (client) => client.query('TRUNCATE account'))).rejects.toThrow(/permission denied/);
    await expect(t.app.query('SELECT * FROM audit_head_lock()')).rejects.toThrow(/app.organization_id is not set/);
  });

  it('bootstraps an organization with its first owner as the application role', async () => {
    const created = await createOrganization(t.db, {
      name: 'Fresh GmbH',
      country: 'XX',
      baseCurrency: 'EUR',
      ownerEmail: 'Owner@Example.Test',
      ownerName: 'Olivia Owner',
    });
    const inside = await inOrganization(t.app, created.organizationId, async (client) => ({
      users: (await client.query('SELECT email FROM app_user')).rows,
      members: (await client.query('SELECT role FROM membership')).rows,
      heads: (await client.query('SELECT last_seq FROM audit_head')).rows,
      journalHeads: (await client.query('SELECT last_sequence_no FROM journal_head')).rows,
    }));
    expect(inside).toEqual({
      users: [{ email: 'owner@example.test' }],
      members: [{ role: 'owner' }],
      heads: [{ last_seq: 0 }],
      journalHeads: [{ last_sequence_no: 0 }],
    });
    // The user is invisible from another organization and without a context.
    const elsewhere = await inOrganization(t.app, orgA, (client) => client.query('SELECT email FROM app_user'));
    expect(elsewhere.rows).toEqual([]);
    expect((await inOrganization(t.app, null, (client) => client.query('SELECT email FROM app_user'))).rows).toEqual([]);
  });

  it('keeps tax profile periods from overlapping within an organization only', async () => {
    const insert = (org: string, from: string, to: string | null) =>
      inOrganization(t.app, org, (client) =>
        client.query(
          `INSERT INTO tax_profile_period (organization_id, valid_from, valid_to, vat_scheme, vat_basis, vat_filing_frequency, profit_method, profit_vat_treatment)
           VALUES ($1, $2, $3, 'X:standard', 'cash', 'quarterly', 'cash_basis', 'net')`,
          [org, from, to],
        ),
      );
    await insert(orgA, '2026-01-01', '2027-01-01');
    await expect(insert(orgA, '2026-06-01', null)).rejects.toMatchObject({ constraint: 'tax_profile_period_no_overlap' });
    await insert(orgA, '2027-01-01', null); // adjacent: half-open ranges touch without overlapping
    await insert(orgB, '2026-06-01', null); // another organization is independent
    await expect(insert(orgB, '2026-12-01', '2026-11-01')).rejects.toThrow(/check constraint/);
  });
});

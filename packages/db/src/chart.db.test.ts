import { CommandExecutor, CommandRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { registerLedgerCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const user = (id: string): Actor => ({ type: 'user', id, scopes: new Set(['ledger:read', 'ledger:write', 'audit:read']) });

describe.skipIf(!databaseTestsEnabled)('chart template installation on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let orgA: string;
  let orgB: string;
  let ownerA: string;
  let ownerB: string;

  const ctx = (organizationId: string, actor: Actor): CommandContext => ({
    actor,
    channel: 'api',
    organizationId,
    now: new Date('2026-11-26T09:00:00Z'),
  });
  const run = async (organizationId: string, actor: Actor, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(organizationId, actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result;
  };
  type Installed = { created: Array<{ templateKey: string; id: string; parentId: string | null }>; existing: number };
  const install = async (organizationId: string, actor: Actor, schemeKey: string): Promise<Installed> =>
    (
      await run(organizationId, actor, 'chart.install_template', {
        locale: 'de-AT',
        accounts: austria.chart.template(schemeKey, '2026-03-15'),
        systemAccounts: austria.chart.systemAccounts(schemeKey),
      })
    ).output as Installed;
  const count = async (sql: string, params: unknown[] = []) => (await t.admin.query<{ n: number }>(sql, params)).rows[0]?.n as number;

  beforeAll(async () => {
    t = await createTestDatabase();
    const a = await createOrganization(t.db, { name: 'A', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'a@example.test', ownerName: 'A' });
    const b = await createOrganization(t.db, { name: 'B', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'b@example.test', ownerName: 'B' });
    [orgA, ownerA, orgB, ownerB] = [a.organizationId, a.ownerUserId, b.organizationId, b.ownerUserId];
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('installs the Austrian template with parents, roles and defaults, and one audit event', async () => {
    const result = await install(orgA, user(ownerA), 'AT:standard');
    const template = austria.chart.template('AT:standard', '2026-03-15');
    expect(result.created).toHaveLength(template.length);
    expect(result.existing).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1`, [orgA])).toBe(template.length);
    expect(await count(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND command = 'chart.install_template'`, [orgA])).toBe(1);

    const rows = await t.admin.query(
      `SELECT key, template_key, system_role, default_tax_code, deductible_bp, visible_in_simple_mode FROM account WHERE organization_id = $1 ORDER BY key`,
      [orgA],
    );
    const byTemplate = new Map(rows.rows.map((row) => [row.template_key as string, row]));
    expect(byTemplate.get('AT:sys.bank')).toMatchObject({ key: 'at:sys.bank', system_role: 'bank', visible_in_simple_mode: false, deductible_bp: 10000 });
    expect(byTemplate.get('AT:ea.hospitality')).toMatchObject({ deductible_bp: 5000, default_tax_code: null, visible_in_simple_mode: true });
    expect(byTemplate.get('AT:ea.revenue_services')).toMatchObject({ default_tax_code: 'AT:vat.standard' });
    expect([...byTemplate.values()].filter((row) => row.system_role !== null)).toHaveLength(Object.keys(austria.chart.systemAccounts('AT:standard')).length);
  });

  it('is idempotent: the second run creates nothing and adds no rows', async () => {
    const before = await count(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1`, [orgA]);
    const again = await install(orgA, user(ownerA), 'AT:standard');
    expect(again.created).toEqual([]);
    expect(again.existing).toBe(before);
    expect(await count(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1`, [orgA])).toBe(before);
  });

  it('does not rename or reactivate an account the user changed', async () => {
    await t.admin.query(`UPDATE account SET name = 'Mein Büromaterial', active = false WHERE organization_id = $1 AND template_key = 'AT:ea.office_supplies'`, [orgA]);
    await install(orgA, user(ownerA), 'AT:standard');
    const row = await t.admin.query(`SELECT name, active FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.office_supplies'`, [orgA]);
    expect(row.rows[0]).toEqual({ name: 'Mein Büromaterial', active: false });
  });

  it('gives an account installed earlier the default tax code the template gained, and leaves a default that is set', async () => {
    // an organization that installed the template before bank fees had a default; another default is set on wages
    await t.admin.query(`UPDATE account SET default_tax_code = NULL WHERE organization_id = $1 AND template_key = 'AT:ea.bank_fees'`, [orgA]);
    await t.admin.query(`UPDATE account SET default_tax_code = 'AT:vat.reduced_10' WHERE organization_id = $1 AND template_key = 'AT:ea.wages'`, [orgA]);
    const again = (await install(orgA, user(ownerA), 'AT:standard')) as Installed & { updated: Array<{ templateKey: string }> };
    expect(again.created).toEqual([]);
    expect(again.updated.map((account) => account.templateKey)).toEqual(['AT:ea.bank_fees']);
    const rows = await t.admin.query(`SELECT template_key, default_tax_code FROM account WHERE organization_id = $1 AND template_key IN ('AT:ea.bank_fees', 'AT:ea.wages')`, [orgA]);
    expect(Object.fromEntries(rows.rows.map((row) => [row.template_key, row.default_tax_code]))).toEqual({ 'AT:ea.bank_fees': 'AT:vat.input.none', 'AT:ea.wages': 'AT:vat.reduced_10' });
  });

  it('keeps tenants apart: the same template installs again in another organization', async () => {
    const result = await install(orgB, user(ownerB), 'AT:small_business');
    expect(result.created.length).toBe(austria.chart.template('AT:small_business', '2026-03-15').length);
    expect(await count(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1 AND system_role = 'vat_input'`, [orgB])).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1 AND system_role = 'vat_input'`, [orgA])).toBe(1);
  });

  it('enforces the template rules in the database as well', async () => {
    const parent = (await t.admin.query<{ id: string }>(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:sys.bank'`, [orgA])).rows[0]?.id as string;
    const insert = (organizationId: string, extra: string, values: unknown[]) =>
      inOrganization(t.app, organizationId, (client) =>
        client.query(`INSERT INTO account (organization_id, key, name, kind${extra.split('|')[0]}) VALUES ($1, 'k' || gen_random_uuid(), 'N', 'asset'${extra.split('|')[1]})`, [organizationId, ...values]),
      );
    // unique template key and system role per organization
    await expect(insert(orgA, ', template_key|, $2', ['AT:sys.bank'])).rejects.toMatchObject({ constraint: 'account_organization_id_template_key_key' });
    await expect(insert(orgA, ', system_role|, $2', ['bank'])).rejects.toMatchObject({ constraint: 'account_organization_id_system_role_key' });
    // several accounts without template key or role are fine
    await insert(orgA, '|', []);
    await insert(orgA, '|', []);
    // a parent from another organization is refused (the composite key carries the tenant)
    await expect(insert(orgB, ', parent_id|, $2', [parent])).rejects.toMatchObject({ code: '23503' });
    // value checks
    await expect(insert(orgA, ', deductible_bp|, $2', [10001])).rejects.toMatchObject({ constraint: 'account_deductible_bp_range' });
    await expect(insert(orgA, ', system_role|, $2', ['Bank'])).rejects.toMatchObject({ constraint: 'account_system_role_format' });
    await expect(insert(orgA, ', template_key|, $2', ['has space'])).rejects.toMatchObject({ constraint: 'account_template_key_format' });
    await expect(
      inOrganization(t.app, orgA, (client) => client.query(`UPDATE account SET parent_id = id WHERE organization_id = $1 AND template_key = 'AT:sys.bank'`, [orgA])),
    ).rejects.toMatchObject({ constraint: 'account_parent_not_self' });
  });

  it('rolls back the whole installation when one account clashes', async () => {
    const org = (await createOrganization(t.db, { name: 'C', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'c@example.test', ownerName: 'C' }));
    await run(org.organizationId, user(org.ownerUserId), 'account.create', { key: 'at:ea.travel', name: 'Mine', kind: 'expense' });
    expect(await executor.execute('chart.install_template', {
      locale: 'de-AT',
      accounts: austria.chart.template('AT:standard', '2026-03-15'),
      systemAccounts: austria.chart.systemAccounts('AT:standard'),
    }, ctx(org.organizationId, user(org.ownerUserId)))).toMatchObject({ reason: 'domain_error', code: 'duplicate_account_key' });
    expect(await count(`SELECT count(*)::int AS n FROM account WHERE organization_id = $1`, [org.organizationId])).toBe(1);
  });
});

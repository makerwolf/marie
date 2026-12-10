/**
 * The commands of the import draft on the real stack (ADR-0024, step 2b): PostgreSQL (a throw-away database), the real unit of work with
 * row-level security and the audit log of the database, the Austrian module and a synthetic export in a temp folder. The walk goes from the
 * source and the years through the three mappings, the preview and the list of the documents that fall out to decisions and taking them
 * back; a second organization sees nothing of it. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise. The data is invented.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { FIXTURE_SECRETS, openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';
import { ImportDraftService } from './import-draft-service.js';

interface Org {
  readonly id: string;
  readonly user: string;
}

describe.skipIf(!databaseTestsEnabled)('the commands of the import draft on PostgreSQL', () => {
  let t: TestDatabase;
  let work: string;
  let service: ImportDraftService;
  let orgA: Org;
  let orgB: Org;
  let executor: CommandExecutor;
  let scopes: ReadonlySet<string>;

  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'ui', organizationId: org.id, now: new Date('2026-11-29T10:00:00Z') });
  const attempt = (org: Org, name: string, input: unknown = {}) => executor.execute(name, input, ctx(org));
  const run = async (org: Org, name: string, input: unknown = {}): Promise<Record<string, any>> => {
    const result = await attempt(org, name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    work = await mkdtemp(join(tmpdir(), 'marie-import-draft-db-'));
    service = new ImportDraftService({ root: work, today: () => '2026-11-29' });
    const { registry } = createCommandRegistry({ importDraft: service });
    scopes = new Set(registry.list().map((command) => command.scope));
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const make = async (name: string): Promise<Org> => {
      const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name.toLowerCase()}@example.test`, ownerName: name });
      return { id: created.organizationId, user: created.ownerUserId };
    };
    orgA = await make('Alpha');
    orgB = await make('Beta');
    await writeExport(join(work, orgA.id, 'open-year'), openYearExport());
  });
  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
    await t?.drop();
  });

  it('goes from the source to the decisions and back, and keeps what a person saved', async () => {
    expect(await run(orgA, 'import_draft.get')).toMatchObject({ configured: true, draft: null, plan: { state: 'source_missing' } });
    expect((await run(orgA, 'import_draft.list_sources'))['sources']).toEqual([{ name: 'open-year', hasManifest: true }]);
    await run(orgA, 'import_draft.set_source', { exportName: 'open-year' });
    await run(orgA, 'import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
    expect(await run(orgA, 'import_draft.get', { checkSeal: true })).toMatchObject({ plan: { state: 'ready' }, source: { seal: 'ok' }, scope: { closedThroughYear: 2025, closedThroughChosen: true } });

    // the bank mapping
    const bank = (await run(orgA, 'import_draft.bank_mapping'))['mapping'];
    bank.checkAccounts[0].target = 'bank_account';
    bank.checkAccounts[1].target = 'cash';
    expect(await run(orgA, 'import_draft.set_bank_mapping', { mapping: bank })).toMatchObject({ state: 'ok' });

    // the account mapping, half and then whole
    const form = await run(orgA, 'import_draft.account_mapping');
    const rows = form['rows'].map((entry: any, index: number) => ({ ...entry['row'], ...(index === 0 ? {} : { category: entry['categories'][0].key, taxCodeKey: entry['taxCodes'][0]?.key ?? null }) }));
    const file = { version: 2, until: form['until'], closedThrough: form['closedThroughYear'], combinations: rows };
    expect(await run(orgA, 'import_draft.set_account_mapping', { mapping: file })).toMatchObject({ state: 'incomplete', problems: [{ code: 'account_mapping_undecided', count: 1 }] });
    file.combinations[0] = { ...file.combinations[0], category: form['rows'][0]['categories'][0].key, taxCodeKey: form['rows'][0]['taxCodes'][0]?.key ?? null };
    expect(await run(orgA, 'import_draft.set_account_mapping', { mapping: file })).toMatchObject({ state: 'ok' });
    expect(await run(orgA, 'import_draft.set_invoice_mapping', { mapping: { version: 1, until: '2026-11-30', closedThrough: 2025, combinations: [] } })).toMatchObject({ state: 'ok' });

    // the preview and the list
    const preview = await run(orgA, 'import_draft.preview');
    expect(preview).toMatchObject({ seal: 'ok', mappings: { bank: { state: 'ok' }, account: { state: 'ok' }, invoice: { state: 'ok' } }, decisions: { stored: 0 } });
    const listed = await run(orgA, 'import_draft.list_exceptions', { limit: 500 });
    expect(listed['total']).toBe(preview['undecided']);
    expect(listed['total']).toBeGreaterThan(3);

    // decide a single document, a group, take one back; the rows are in the database
    const first = listed['items'][0];
    await run(orgA, 'import_draft.decide', { decisions: [{ sourceKind: first.sourceKind, sourceId: first.sourceId, reason: first.reason, choice: 'leave_out' }] });
    const group = (listed['groups'] as any[]).find((entry) => entry.reason !== first.reason);
    await run(orgA, 'import_draft.decide', { reason: group.reason, choice: 'leave_out' });
    const stored = Number((await t.admin.query(`SELECT count(*)::int AS n FROM import_decision WHERE organization_id = $1`, [orgA.id])).rows[0]?.n);
    expect(stored).toBe(1 + group.undecided - group.waiting.undecided);
    expect((await run(orgA, 'import_draft.preview'))['undecided']).toBe(listed['total'] - stored);
    await run(orgA, 'import_draft.undecide', { keys: [{ sourceKind: first.sourceKind, sourceId: first.sourceId }] });
    expect(Number((await t.admin.query(`SELECT count(*)::int AS n FROM import_decision WHERE organization_id = $1`, [orgA.id])).rows[0]?.n)).toBe(group.undecided);
    expect((await run(orgA, 'import_draft.list_exceptions', { decided: true, limit: 500 }))['total']).toBe(group.undecided);

    // the decision says who decided
    const who = (await t.admin.query(`SELECT decided_by_actor_type, decided_by_actor_id FROM import_decision WHERE organization_id = $1 LIMIT 1`, [orgA.id])).rows[0];
    expect(who).toMatchObject({ decided_by_actor_type: 'user', decided_by_actor_id: orgA.user });
  });

  it('keeps one organization out of the other one\'s draft and exports', async () => {
    expect(await run(orgB, 'import_draft.get')).toMatchObject({ draft: null, plan: { state: 'source_missing' } });
    expect((await run(orgB, 'import_draft.list_sources'))['sources']).toEqual([]);
    expect(await attempt(orgB, 'import_draft.set_source', { exportName: 'open-year' })).toMatchObject({ status: 'rejected', code: 'import_source_unknown' });
    const result = await attempt(orgB, 'import_draft.list_exceptions');
    expect(result).toMatchObject({ status: 'rejected', code: 'import_source_missing' });
    // Organization B only sees exports placed in its own subfolder.
    await writeExport(join(work, orgB.id, 'open-year'), openYearExport());
    await run(orgB, 'import_draft.set_source', { exportName: 'open-year' });
    expect(await run(orgB, 'import_draft.get')).toMatchObject({ decisions: { stored: 0 }, mappings: { bank: { state: 'missing' } }, plan: { state: 'scope_missing' } });
    expect(Number((await t.admin.query(`SELECT count(*)::int AS n FROM import_draft`)).rows[0]?.n)).toBe(2);
  });

  it('writes no name, amount, IBAN or number of a document and no mapping body into the audit log', async () => {
    const rows = (await t.admin.query(`SELECT command, entry -> 'input' AS input, entry -> 'output' AS output FROM audit_event WHERE organization_id = $1 AND command LIKE 'import_draft.%' ORDER BY seq`, [orgA.id])).rows;
    expect(rows.length).toBeGreaterThan(8);
    const text = JSON.stringify(rows);
    for (const secret of FIXTURE_SECRETS) expect(text, secret).not.toContain(secret);
    expect(text).not.toContain('RN-70');
    expect(text).not.toContain('Fixture');
    const mapping = rows.find((row) => row.command === 'import_draft.set_bank_mapping');
    expect(mapping?.input).toEqual({ mapping: { rows: 2 } });
    // what the log does hold of a decision: kinds, ids, reason codes and choices
    const decide = rows.find((row) => row.command === 'import_draft.decide');
    expect(decide?.input.decisions[0]).toMatchObject({ sourceKind: expect.any(String), sourceId: expect.any(String), reason: expect.any(String), choice: 'leave_out' });
    // reads leave no trace in this chain
    expect(rows.some((row) => ['import_draft.get', 'import_draft.preview', 'import_draft.list_exceptions'].includes(row.command))).toBe(false);
  });

  it('lets an agent read the context (logged without a file) and propose, and keeps the counts only in the audit log (ADR-0038)', async () => {
    const agent: Actor = { type: 'agent', id: 'client-x', onBehalfOfUserId: orgB.user, scopes };
    const asAgent = async (name: string, input: unknown = {}): Promise<Record<string, any>> => {
      const result = await executor.execute(name, input, { ...ctx(orgB), actor: agent, channel: 'mcp' });
      if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
      return result.output as Record<string, any>;
    };
    await run(orgB, 'import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false });
    const context = await asAgent('import_draft.account_mapping_context');
    expect(context['rows'].length).toBeGreaterThan(0);
    const logged = (await t.admin.query(`SELECT kind, file_id, receipt_id, document_id, actor_type, channel FROM file_access_log WHERE organization_id = $1 AND kind = 'import_context'`, [orgB.id])).rows;
    expect(logged).toEqual([{ kind: 'import_context', file_id: null, receipt_id: null, document_id: null, actor_type: 'agent', channel: 'mcp' }]);
    // the log shows it through its command, without a file
    const listed = await run(orgB, 'file_access.list', { kind: 'import_context' });
    expect(listed['entries']).toMatchObject([{ kind: 'import_context', fileId: null, actorType: 'agent' }]);

    const form = await asAgent('import_draft.account_mapping');
    const target = form['rows'].find((entry: any) => entry['categories'].length > 0 && entry['taxCodes'].length > 0 && entry['state'] !== 'decided');
    const version = (await asAgent('import_draft.get'))['draft'].version;
    const row = target['row'];
    const out = await asAgent('import_draft.propose_account_mapping', {
      rows: [{ accountId: row.accountId, taxType: row.taxType, taxSetId: row.taxSetId, ratePercent: row.ratePercent, target: 'not_an_expense', reason: 'Privatentnahme laut Kontoname' }],
      expectedVersion: version,
    });
    expect(out).toMatchObject({ written: 1, version: version + 1 });
    expect((await asAgent('import_draft.account_mapping'))['rows'].find((entry: any) => entry['row'].accountId === row.accountId && entry['row'].ratePercent === row.ratePercent)).toMatchObject({ state: 'proposal', row: { origin: 'agent', confirmed: false } });
    const audit = (await t.admin.query(`SELECT entry -> 'input' AS input, entry -> 'output' AS output FROM audit_event WHERE organization_id = $1 AND command = 'import_draft.propose_account_mapping'`, [orgB.id])).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('Privatentnahme');
    expect(audit[0]?.input).toEqual({ rows: 1, expectedVersion: version });
  });
});

/**
 * The second provider of the Belegerkennung on PostgreSQL (migration 0103, ADR-0063): the state `openai_compatible` and its row checks, the consent on the
 * row, the sealed token with row-level security and the owner-only rotation functions, and the host and token counts on a stored run.
 * Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { createCipheriv, randomBytes } from 'node:crypto';
import { CommandExecutor, CommandRegistry, CountryRegistry, defineCommand, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { RECEIPT_STORE, registerReceiptCommands, type ExtractionTokenSealer } from '@marie/receipts';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createDatabase } from './connection.js';
import { listExtractionTokenSecrets, resealExtractionToken } from './extraction-token-repository.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const OWNER = new Set(['receipts:read', 'receipts:write', 'extraction_settings:write', 'extraction_provider:write']);
const TOKEN = 'hz-token-that-must-stay-secret';
const KEY = randomBytes(32);
const HETZNER = 'https://inference.hetzner.com/v1';

/** Stands in for the secret box of the server: a value with its layout (0x01, key id, nonce, ciphertext, tag). */
function seal(plaintext: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.of(1), randomBytes(4), nonce, body, cipher.getAuthTag()]);
}
const sealer: ExtractionTokenSealer = { seal: (token) => seal(token), open: () => TOKEN };

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('the OpenAI-compatible provider on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;

  const ctx = (org: Org, scopes: ReadonlySet<string> = OWNER): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-12-19T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown, scopes?: ReadonlySet<string>) => {
    const result = await executor.execute(name, input, ctx(org, scopes));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refusal = async (org: Org, name: string, input: unknown, scopes?: ReadonlySet<string>) => {
    const result = await executor.execute(name, input, ctx(org, scopes));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return JSON.stringify(result);
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
    }
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerReceiptCommands(registry, countries, { tokenSealer: sealer });
    registry.register(
      defineCommand({
        name: 'test.usage',
        description: 'test only',
        input: z.object({ since: z.string() }),
        output: z.object({ runs: z.int(), prompt: z.int(), cached: z.int(), completion: z.int(), reasoning: z.int() }),
        scope: 'receipts:read',
        risk: 'read',
        handler: async (input, context) => context.tx.get(RECEIPT_STORE).modelUsageSince(new Date(input.since)),
      }),
    );
    // a test-only command that stores a run through the repository, as the job does
    registry.register(
      defineCommand({
        name: 'test.add_run',
        description: 'test only',
        input: z.object({ receiptId: z.string(), fileId: z.string(), byRules: z.boolean().optional(), providerHost: z.string().nullable().optional(), tokens: z.object({ prompt: z.int(), cached: z.int(), completion: z.int(), reasoning: z.int().nullable() }).nullable().optional() }),
        output: z.object({}),
        scope: 'receipts:write',
        risk: 'read',
        handler: async (input, context) => {
          if (input.byRules === true) {
            await context.tx.get(RECEIPT_STORE).addModelRun({ method: 'rules', receiptId: input.receiptId, fileId: input.fileId, outcome: 'applied', providerHost: input.providerHost ?? null, tokens: input.tokens ?? null, pipelineVersion: 'rules-1', durationMs: 3, problems: [], fields: [] });
            return {};
          }
          await context.tx.get(RECEIPT_STORE).addModelRun({
            method: 'model',
            receiptId: input.receiptId,
            fileId: input.fileId,
            outcome: 'applied',
            provider: 'openai_compatible',
            model: 'zai-org/GLM-5.3-Flash',
            modelDigest: null,
            providerHost: input.providerHost ?? null,
            tokens: input.tokens ?? null,
            pipelineVersion: 'test-1',
            durationMs: 12,
            problems: [],
            fields: [],
          });
          return {};
        },
      }),
    );
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('stores the consent without a setting as a row in the state off, and the setting keeps it', async () => {
    const consent = await run(orgs.main, 'extraction_consent.give', { host: 'inference.hetzner.com', agreementConcluded: true });
    expect(consent).toMatchObject({ host: 'inference.hetzner.com', providerName: 'Hetzner Online GmbH', country: 'Germany, Finland', agreementConcluded: true, givenBy: orgs.main.user });
    const [row] = await rows(`SELECT state, url, model, external_consent, external_consent_at, external_consent_by FROM extraction_setting WHERE organization_id = $1`, [orgs.main.id]);
    expect(row).toMatchObject({ state: 'off', url: null, model: null, external_consent_by: orgs.main.user });
    expect(row.external_consent).toMatchObject({ host: 'inference.hetzner.com', agreementConcluded: true });
    expect(row.external_consent_at).toBeInstanceOf(Date);

    const set = await run(orgs.main, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'zai-org/GLM-5.3-Flash', reasoningEffort: 'low' });
    expect(set['current']).toEqual({ state: 'openai_compatible', url: HETZNER, model: 'zai-org/GLM-5.3-Flash', trustedNetwork: false, reasoningEffort: 'low' });
    expect(await run(orgs.main, 'extraction_settings.get', {}, new Set(['receipts:read']))).toMatchObject({ state: 'openai_compatible', reasoningEffort: 'low', externalConsent: { host: 'inference.hetzner.com' }, tokenConfigured: false });
    // a change to ollama or off keeps the consent
    await run(orgs.main, 'extraction_settings.set', { state: 'off' });
    expect(await rows(`SELECT external_consent IS NOT NULL AS has, reasoning_effort FROM extraction_setting WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ has: true, reasoning_effort: null }]);
  });

  it('refuses a public host without a consent for it, in the database too', async () => {
    expect(await refusal(orgs.other, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'm' })).toContain('extraction_consent_needed');
    expect(await rows(`SELECT 1 FROM extraction_setting WHERE organization_id = $1`, [orgs.other.id])).toEqual([]);
    expect(await refusal(orgs.other, 'extraction_consent.give', { host: 'inference.hetzner.com', agreementConcluded: true }, new Set(['receipts:read', 'extraction_settings:write']))).toContain('forbidden');
  });

  it('turns the state off in the same step when the consent is withdrawn and the setting points at its host', async () => {
    await run(orgs.main, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'Qwen/Qwen4-35B-A3B', reasoningEffort: 'none' });
    expect(await run(orgs.main, 'extraction_consent.withdraw', {})).toEqual({ withdrawn: true, current: { state: 'off', url: null, model: null, trustedNetwork: false, reasoningEffort: null } });
    expect(await rows(`SELECT state, url, model, reasoning_effort, external_consent, external_consent_at, external_consent_by FROM extraction_setting WHERE organization_id = $1`, [orgs.main.id])).toEqual([
      { state: 'off', url: null, model: null, reasoning_effort: null, external_consent: null, external_consent_at: null, external_consent_by: null },
    ]);
    // a setting that points to another host stays
    await run(orgs.main, 'extraction_consent.give', { host: 'inference.hetzner.com', agreementConcluded: true });
    await run(orgs.main, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://127.0.0.1:8000/v1', model: 'local' });
    expect(await run(orgs.main, 'extraction_consent.withdraw', {})).toMatchObject({ withdrawn: true, current: { state: 'openai_compatible', url: 'http://127.0.0.1:8000/v1' } });
  });

  it('refuses rows that contradict themselves', async () => {
    const insert = (sql: string, params: unknown[] = []) => asApp(orgs.other, (client) => client.query(sql, [orgs.other.id, ...params]));
    await expect(insert(`INSERT INTO extraction_setting (organization_id, state, url, model) VALUES ($1, 'openai_compatible', NULL, NULL)`)).rejects.toThrow(/check constraint/);
    await expect(insert(`INSERT INTO extraction_setting (organization_id, state, url, model, reasoning_effort) VALUES ($1, 'ollama', 'http://127.0.0.1:11434', 'm', 'low')`)).rejects.toThrow(/check constraint/);
    await expect(insert(`INSERT INTO extraction_setting (organization_id, state, reasoning_effort) VALUES ($1, 'off', 'low')`)).rejects.toThrow(/check constraint/);
    await expect(insert(`INSERT INTO extraction_setting (organization_id, state, url, model, reasoning_effort) VALUES ($1, 'openai_compatible', 'https://x.example/v1', 'm', 'Not Valid')`)).rejects.toThrow(/check constraint/);
    // the consent is all or nothing
    await expect(insert(`INSERT INTO extraction_setting (organization_id, state, external_consent) VALUES ($1, 'off', '{}'::jsonb)`)).rejects.toThrow(/check constraint/);
    await expect(insert(`INSERT INTO extraction_setting (organization_id, state, external_consent, external_consent_at, external_consent_by) VALUES ($1, 'off', '[]'::jsonb, now(), 'u')`)).rejects.toThrow(/check constraint/);
    await expect(insert(`INSERT INTO extraction_setting (organization_id, state) VALUES ($1, 'cloud')`)).rejects.toThrow(/check constraint/);
  });

  describe('the token', () => {
    it('is stored sealed with the person stamped, shown as configured only, and never written to the audit log', async () => {
      expect(await run(orgs.main, 'extraction_settings.get', {})).toMatchObject({ tokenConfigured: false, tokenSetAt: null });
      const out = await run(orgs.main, 'extraction_token.set', { token: TOKEN });
      expect(out).toMatchObject({ tokenConfigured: true });
      const [row] = await rows(`SELECT token_sealed, set_by_actor_type, set_by_actor_id FROM extraction_token WHERE organization_id = $1`, [orgs.main.id]);
      expect(row).toMatchObject({ set_by_actor_type: 'user', set_by_actor_id: orgs.main.user });
      expect((row.token_sealed as Buffer).includes(Buffer.from(TOKEN))).toBe(false);
      expect((row.token_sealed as Buffer)[0]).toBe(1);
      expect(await run(orgs.main, 'extraction_settings.get', {})).toMatchObject({ tokenConfigured: true, tokenSetAt: out['tokenSetAt'] });
      for (const event of await rows(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1`, [orgs.main.id])) expect(event.entry).not.toContain(TOKEN);
      expect(await rows(`SELECT entry->'input' AS input FROM audit_event WHERE organization_id = $1 AND command = 'extraction_token.set'`, [orgs.main.id])).toEqual([{ input: { token: '(not logged)' } }]);
    });

    it('is isolated by row-level security and refuses a value without the layout of a sealed one', async () => {
      expect(await run(orgs.other, 'extraction_settings.get', {})).toMatchObject({ tokenConfigured: false });
      expect(await asApp(orgs.other, async (client) => (await client.query(`SELECT organization_id FROM extraction_token`)).rows)).toEqual([]);
      await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO extraction_token (organization_id, token_sealed) VALUES ($1, $2)`, [orgs.main.id, seal('x')]))).rejects.toThrow(/row-level security/);
      await expect(asApp(orgs.other, (client) => client.query(`INSERT INTO extraction_token (organization_id, token_sealed) VALUES ($1, $2)`, [orgs.other.id, Buffer.from(TOKEN)]))).rejects.toThrow(/check constraint/);
      await expect(t.admin.query(`TRUNCATE extraction_token`)).rejects.toThrow();
    });

    it('has rotation functions for the owner role only, with compare-and-set that keeps who set the token', async () => {
      const calls = [`SELECT * FROM extraction_token_secrets()`, `SELECT extraction_token_reseal('${orgs.main.id}'::uuid, '\\x00'::bytea, '\\x01'::bytea)`];
      for (const statement of calls) {
        await expect(t.app.query(statement), statement).rejects.toThrow(/permission denied for function/);
        await t.ownerPool().query(statement);
      }
      const owner = createDatabase(t.ownerPool());
      const [secret, ...rest] = await listExtractionTokenSecrets(owner);
      expect(rest).toEqual([]);
      expect(secret?.organizationId).toBe(orgs.main.id);
      const before = (await rows(`SELECT set_at, set_by_actor_type, set_by_actor_id FROM extraction_token WHERE organization_id = $1`, [orgs.main.id]))[0];
      const fresh = seal('rotated');
      await resealExtractionToken(owner, orgs.main.id, seal('other'), fresh);
      expect((await listExtractionTokenSecrets(owner))[0]?.tokenSealed.equals(secret?.tokenSealed ?? Buffer.alloc(0))).toBe(true);
      await resealExtractionToken(owner, orgs.main.id, secret?.tokenSealed ?? Buffer.alloc(0), fresh);
      expect((await listExtractionTokenSecrets(owner))[0]?.tokenSealed.equals(fresh)).toBe(true);
      expect((await rows(`SELECT set_at, set_by_actor_type, set_by_actor_id FROM extraction_token WHERE organization_id = $1`, [orgs.main.id]))[0]).toEqual(before);
    });

    it('is removed by the command, and the row is gone', async () => {
      expect(await run(orgs.main, 'extraction_token.clear', {})).toEqual({ tokenConfigured: false, tokenSetAt: null });
      expect(await rows(`SELECT 1 FROM extraction_token WHERE organization_id = $1`, [orgs.main.id])).toEqual([]);
    });
  });

  it('stores the host and the token counts of a run, nullable, and reads them back', async () => {
    const captured = await run(orgs.main, 'receipt.capture', { fileName: 'a.pdf', contentBase64: encodeBase64(samplePdf('a')), direction: 'expense' });
    const receiptId = captured['receipt'].id as string;
    const fileId = (await rows(`SELECT file_id FROM receipt_file WHERE receipt_id = $1`, [receiptId]))[0].file_id as string;
    await run(orgs.main, 'test.add_run', { receiptId, fileId });
    expect((await run(orgs.main, 'receipt.get', { id: receiptId }))['extraction']).toMatchObject({ method: 'model' });
    expect(await rows(`SELECT provider_host, tokens_prompt, tokens_cached, tokens_completion, tokens_reasoning FROM extraction_run WHERE receipt_id = $1 ORDER BY id`, [receiptId])).toEqual([
      { provider_host: null, tokens_prompt: null, tokens_cached: null, tokens_completion: null, tokens_reasoning: null },
    ]);
    await run(orgs.main, 'test.add_run', { receiptId, fileId, providerHost: 'inference.hetzner.com', tokens: { prompt: 1200, cached: 0, completion: 300, reasoning: null } });
    expect(await rows(`SELECT provider_host, tokens_prompt, tokens_cached, tokens_completion, tokens_reasoning FROM extraction_run WHERE receipt_id = $1 ORDER BY id DESC LIMIT 1`, [receiptId])).toEqual([
      { provider_host: 'inference.hetzner.com', tokens_prompt: 1200, tokens_cached: 0, tokens_completion: 300, tokens_reasoning: null },
    ]);
    await expect(t.admin.query(`UPDATE extraction_run SET tokens_prompt = -1 WHERE receipt_id = $1`, [receiptId])).rejects.toThrow();
  });

  it('sums the runs that named a host since a time, per organization, counting a missing count as nothing', async () => {
    const receiptOf = async (org: Org, name: string) => {
      const captured = await run(org, 'receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(samplePdf(name)), direction: 'expense' });
      const receiptId = captured['receipt'].id as string;
      const fileId = (await rows(`SELECT file_id FROM receipt_file WHERE receipt_id = $1`, [receiptId]))[0].file_id as string;
      return { receiptId, fileId };
    };
    const usage = async (org: Org, since: Date) => (await run(org, 'test.usage', { since: since.toISOString() })) as Record<string, number>;
    const dbNow = async () => new Date((await rows(`SELECT clock_timestamp() AS now`))[0].now as Date);
    const other = await receiptOf(orgs.other, 'usage-other');
    const first = await receiptOf(orgs.main, 'usage-1');
    const long = new Date('2000-01-01T00:00:00Z');
    const before = await usage(orgs.main, long);
    await run(orgs.main, 'test.add_run', { ...first, providerHost: 'inference.hetzner.com', tokens: { prompt: 100, cached: 10, completion: 20, reasoning: 5 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const middle = await dbNow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // a run without a host (Ollama) and one of another organization are never counted; a run with a host and no counts is a run
    await run(orgs.main, 'test.add_run', { ...first });
    await run(orgs.other, 'test.add_run', { ...other, providerHost: 'inference.hetzner.com', tokens: { prompt: 5000, cached: 0, completion: 5000, reasoning: 0 } });
    await run(orgs.main, 'test.add_run', { ...first, providerHost: 'inference.hetzner.com' });
    await run(orgs.main, 'test.add_run', { ...first, providerHost: 'inference.hetzner.com', tokens: { prompt: 1000, cached: 0, completion: 300, reasoning: 0 } });
    const all = await usage(orgs.main, long);
    expect(all['runs']! - before['runs']!).toBe(3);
    expect(all['prompt']! - before['prompt']!).toBe(1100);
    expect(all['cached']! - before['cached']!).toBe(10);
    expect(all['completion']! - before['completion']!).toBe(320);
    expect(all['reasoning']! - before['reasoning']!).toBe(5);
    expect(await usage(orgs.main, middle)).toEqual({ runs: 2, prompt: 1000, cached: 0, completion: 300, reasoning: 0 });
    expect(await usage(orgs.main, new Date(Date.now() + 86_400_000))).toEqual({ runs: 0, prompt: 0, cached: 0, completion: 0, reasoning: 0 });
    expect((await usage(orgs.other, long))['prompt']).toBeGreaterThanOrEqual(5000);
    // a run of the rules that stands in for a billed model counts too
    const beforeRules = await usage(orgs.main, long);
    await run(orgs.main, 'test.add_run', { ...first, byRules: true, providerHost: 'inference.hetzner.com', tokens: { prompt: 7, cached: 0, completion: 3, reasoning: null } });
    await run(orgs.main, 'test.add_run', { ...first, byRules: true });
    const afterRules = await usage(orgs.main, long);
    expect([afterRules['runs']! - beforeRules['runs']!, afterRules['prompt']! - beforeRules['prompt']!, afterRules['completion']! - beforeRules['completion']!]).toEqual([1, 7, 3]);
    // the command answers null for no run at all, and the counts otherwise
    expect(await run(orgs.main, 'extraction_settings.get', {})).toMatchObject({ paused: null, usageThisMonth: { runs: expect.any(Number) } });
  });
});

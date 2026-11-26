/**
 * End to end on the real stack: PostgreSQL (a throw-away database), the
 * development server, OAuth sign-in and an MCP client. Needs
 * MARIE_TEST_DATABASE_URL (pnpm db:up, pnpm test:db); skipped otherwise.
 */
import { randomBytes } from 'node:crypto';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { Browser, authorize, pkcePair, tokenRequest } from '@marie/demo/browser';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { APPROVE_HEADER, DEV_CLIENT, startDevServer, type DevServer } from './index.js';
import { DEV_LOGIN_NAME } from './bootstrap.js';

// Created at runtime, never written down anywhere.
const PASSWORD = randomBytes(12).toString('hex');
const REDIRECT = 'http://127.0.0.1:43111/callback';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

/** The whole authorization code flow with PKCE as the development user, then an MCP client with the token. */
async function connectAgent(app: DevServer, grant: string[]): Promise<Client> {
  const metadataUrl = `${app.origin}/.well-known/oauth-authorization-server/oauth`;
  const metadata = (await (await fetch(metadataUrl)).json()) as { authorization_endpoint: string; token_endpoint: string };
  const { verifier, challenge } = pkcePair();
  const result = await authorize({
    authorizationEndpoint: metadata.authorization_endpoint,
    clientId: DEV_CLIENT.clientId,
    redirectUri: REDIRECT,
    scope: grant.join(' '),
    resource: app.resourceUrl,
    state: 'state-xyz',
    challenge,
    challengeMethod: 'S256',
    username: DEV_LOGIN_NAME,
    password: PASSWORD,
    grant,
  }, new Browser());
  const code = result.callback?.searchParams.get('code') ?? '';
  const tokens = await tokenRequest(metadata.token_endpoint, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    client_id: DEV_CLIENT.clientId,
    code_verifier: verifier,
    resource: app.resourceUrl,
  });
  expect(tokens.status).toBe(200);
  const client = new Client({ name: 'marie-server-test', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(app.resourceUrl), {
      requestInit: { headers: { Authorization: `Bearer ${String(tokens.body['access_token'])}` } },
    }),
  );
  cleanups.push(() => client.close());
  return client;
}

type ToolResult = Awaited<ReturnType<Client['callTool']>>;
const structured = (result: ToolResult): Record<string, any> => result.structuredContent as Record<string, any>;
const text = (result: ToolResult): string => JSON.stringify(result.content);

describe.skipIf(!databaseTestsEnabled)('development server on PostgreSQL', () => {
  let t: TestDatabase;
  let app: DevServer;
  let lines: string[];
  const ALL = ['ledger:read', 'ledger:write', 'ledger:post', 'filings:write', 'audit:read'];
  const approveHeaders = { [APPROVE_HEADER]: 'yes' };
  const count = async (sql: string) => (await t.admin.query<{ n: number }>(sql)).rows[0]?.n as number;

  beforeAll(async () => {
    t = await createTestDatabase();
    lines = [];
    app = await startDevServer({ db: t.db, userPassword: PASSWORD, log: (line) => lines.push(line) });
  });
  afterAll(async () => {
    await app.stop();
    await t.drop();
  });

  it('bootstraps the organization, the chart and the tax profile, and offers the scopes of the registry', async () => {
    expect(await count(`SELECT count(*)::int AS n FROM organization`)).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM account`)).toBeGreaterThan(10);
    expect((await t.admin.query(`SELECT vat_scheme, vat_basis, vat_filing_frequency, profit_method, profit_vat_treatment, valid_from::text FROM tax_profile_period`)).rows).toEqual([
      { vat_scheme: 'AT:standard', vat_basis: 'cash', vat_filing_frequency: 'monthly', profit_method: 'cash_basis', profit_vat_treatment: 'net', valid_from: '2026-01-01' },
    ]);
    expect([...app.auth.scopes].sort()).toEqual([...ALL].sort());
    const metadata = (await (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json()) as { scopes_supported: string[] };
    expect(metadata.scopes_supported).toEqual([...ALL].sort());
  });

  it('is idempotent: a second server on the same database creates and audits nothing', async () => {
    const audit = await count(`SELECT count(*)::int AS n FROM audit_event`);
    const accounts = await count(`SELECT count(*)::int AS n FROM account`);
    const second = await startDevServer({ db: t.db, userPassword: PASSWORD });
    await second.stop();
    expect(await count(`SELECT count(*)::int AS n FROM audit_event`)).toBe(audit);
    expect(await count(`SELECT count(*)::int AS n FROM account`)).toBe(accounts);
    expect(await count(`SELECT count(*)::int AS n FROM organization`)).toBe(1);
  });

  it('lists tools by scope and lets a token without ledger:post neither see nor call journal.post', async () => {
    const full = await connectAgent(app, ALL);
    const names = (await full.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['account.list', 'booking.record_expense', 'booking.record_income', 'journal.post', 'journal.reverse', 'journal.get', 'tax_profile.set', 'chart.install_template', 'audit.verify']));

    const limited = await connectAgent(app, ['ledger:read', 'ledger:write']);
    const limitedNames = (await limited.listTools()).tools.map((tool) => tool.name);
    expect(limitedNames).toContain('booking.record_expense');
    expect(limitedNames).not.toContain('journal.post');
    expect(limitedNames).not.toContain('journal.reverse');
    expect(limitedNames).not.toContain('audit.verify');
    // The endpoint answers with a step-up challenge (403), which the SDK client reports as an error.
    await expect(limited.callTool({ name: 'journal.post', arguments: { id: '00000000-0000-7000-8000-000000000001' } })).rejects.toThrow();
  });

  it('records an expense, holds the posting, posts it after approval and keeps a verifiable audit chain', async () => {
    const agent = await connectAgent(app, ALL);
    const accounts = structured(await agent.callTool({ name: 'account.list', arguments: {} }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const supplies = accounts.find((account) => account.templateKey === 'AT:ea.office_supplies');
    expect(supplies).toBeDefined();

    const booked = await agent.callTool({
      name: 'booking.record_expense',
      arguments: {
        paymentDate: '2026-03-15',
        paymentAccount: 'bank',
        description: 'Printer paper',
        lines: [{ accountId: supplies?.id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      },
    });
    expect(booked.isError).toBeFalsy();
    const entry = structured(booked)['entry'];
    expect(entry).toMatchObject({ status: 'draft', sequenceNo: null, entryDate: '2026-03-15' });
    expect(entry.lines.reduce((sum: number, line: { amount: number }) => sum + line.amount, 0)).toBe(0);
    expect(entry.lines).toHaveLength(3); // net on the category, input VAT, payment

    const held = await agent.callTool({ name: 'journal.post', arguments: { id: entry.id } });
    expect(held.isError).toBeFalsy();
    expect(structured(held)).toMatchObject({ status: 'confirmation_required', preview: { wouldPost: { id: entry.id, status: 'draft' } } });
    const pendingId = structured(held)['pendingActionId'] as string;
    expect(lines.some((line) => line.includes('[pending] journal.post') && line.includes(pendingId))).toBe(true);
    // Nothing is posted yet.
    expect(structured(await agent.callTool({ name: 'journal.get', arguments: { id: entry.id } }))).toMatchObject({ status: 'draft', sequenceNo: null });

    // The approval stand-in: custom header, loopback, no Origin.
    const url = `${app.origin}/dev/approve/${pendingId}`;
    expect((await fetch(url, { method: 'POST' })).status).toBe(403);
    expect((await fetch(url, { method: 'POST', headers: { ...approveHeaders, origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(`${app.origin}/dev/pending`)).status).toBe(403);
    const pending = (await (await fetch(`${app.origin}/dev/pending`, { headers: approveHeaders })).json()) as Array<{ id: string; status: string }>;
    expect(pending.map((action) => action.id)).toContain(pendingId);

    const approved = await fetch(url, { method: 'POST', headers: approveHeaders });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ status: 'executed', output: { id: entry.id, status: 'posted' } });
    expect((await fetch(url, { method: 'POST', headers: approveHeaders })).status).toBe(409);

    const posted = structured(await agent.callTool({ name: 'journal.get', arguments: { id: entry.id } }));
    expect(posted).toMatchObject({ status: 'posted' });
    expect(posted['sequenceNo']).toBeGreaterThanOrEqual(1);
    const audited = await t.admin.query(`SELECT entry FROM audit_event WHERE entry->>'command' = 'journal.post' AND entry->>'pendingActionId' = $1`, [pendingId]);
    expect(audited.rows).toHaveLength(1);
    expect(audited.rows[0]?.entry).toMatchObject({ actorType: 'agent', channel: 'mcp', confirmedByUserId: app.userId });

    const verified = structured(await agent.callTool({ name: 'audit.verify', arguments: {} }));
    expect(verified).toMatchObject({ intact: true, firstBrokenSeq: null });
    expect(verified['eventCount']).toBeGreaterThan(0);
  });

  it('lets an agent with ledger:read compute the VAT return of a month, with the journal lines behind each figure', async () => {
    const reader = await connectAgent(app, ['ledger:read']);
    const names = (await reader.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['vat_return.compute', 'vat_return.export']));
    expect(names).not.toContain('journal.post');

    const result = await reader.callTool({ name: 'vat_return.compute', arguments: { period: { kind: 'month', year: 2026, month: 3 } } });
    expect(result.isError).toBeFalsy();
    const figures = structured(result);
    expect(figures).toMatchObject({ formKey: 'AT:U30', formVersion: '2026', period: { from: '2026-03-01', to: '2026-03-31' }, problems: [], warnings: [] });
    // The printer paper booked above: 20.00 input tax on line 060, one journal line behind it.
    const line060 = (figures['lines'] as Array<{ lineKey: string; amount: number; contributions: Array<{ amount: number; journalLineId: string }> }>).find((line) => line.lineKey === '060');
    expect(line060).toMatchObject({ amount: 20_00, contributions: [{ amount: 20_00, journalLineId: expect.any(String) }] });
    expect(figures['summary']).toContainEqual(expect.objectContaining({ key: 'payable', amount: -20_00, estimate: true }));

    // March predates the file format the module implements: figures yes, file no.
    const exported = await reader.callTool({ name: 'vat_return.export', arguments: { period: { kind: 'month', year: 2026, month: 3 }, taxNumber: '123456789' } });
    expect(exported.isError).toBe(true);
    expect(text(exported)).toContain('period_not_supported');
  });

  it('holds an agent\'s mark_submitted for a human with a preview, and locks the period once it is approved', async () => {
    const agent = await connectAgent(app, ALL);
    const names = (await agent.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['vat_return.prepare', 'vat_return.mark_submitted', 'vat_return.start_correction', 'vat_return.discard', 'vat_return.list', 'vat_return.get']));
    const reader = await connectAgent(app, ['ledger:read']);
    const readerNames = (await reader.listTools()).tools.map((tool) => tool.name);
    expect(readerNames).toEqual(expect.arrayContaining(['vat_return.list', 'vat_return.get']));
    expect(readerNames).not.toContain('vat_return.prepare');
    expect(readerNames).not.toContain('vat_return.mark_submitted');

    // Preparing is a draft: the agent does it alone.
    const prepared = await agent.callTool({ name: 'vat_return.prepare', arguments: { period: { kind: 'month', year: 2026, month: 3 } } });
    expect(prepared.isError).toBeFalsy();
    const filing = structured(prepared);
    expect(filing).toMatchObject({ status: 'prepared', formKey: 'AT:U30', period: { from: '2026-03-01', to: '2026-03-31' } });

    // Marking it as submitted is irreversible: held, with the figures that would be locked.
    const held = await agent.callTool({ name: 'vat_return.mark_submitted', arguments: { filingId: filing['id'], submittedOn: '2026-04-10', reference: 'REF-1' } });
    expect(held.isError).toBeFalsy();
    expect(structured(held)).toMatchObject({
      status: 'confirmation_required',
      preview: { wouldSubmit: { id: filing['id'], status: 'prepared' }, locksPeriod: { from: '2026-03-01', to: '2026-03-31' }, figuresUnchangedSincePrepared: true },
    });
    expect(structured(await agent.callTool({ name: 'vat_return.get', arguments: { filingId: filing['id'] } }))).toMatchObject({ status: 'prepared' });

    const pendingId = structured(held)['pendingActionId'] as string;
    const approved = await fetch(`${app.origin}/dev/approve/${pendingId}`, { method: 'POST', headers: approveHeaders });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ status: 'executed', output: { id: filing['id'], status: 'submitted', submittedOn: '2026-04-10', submissionReference: 'REF-1' } });
    expect(structured(await agent.callTool({ name: 'vat_return.get', arguments: { filingId: filing['id'] } }))).toMatchObject({ status: 'submitted', markedSubmittedBy: { type: 'agent' } });
    const audited = await t.admin.query(`SELECT entry FROM audit_event WHERE entry->>'command' = 'vat_return.mark_submitted' AND entry->>'pendingActionId' = $1`, [pendingId]);
    expect(audited.rows).toHaveLength(1);

    // The period is locked: a booking with a tax point in March can be recorded as a draft but not posted.
    const accounts = structured(await agent.callTool({ name: 'account.list', arguments: {} }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const supplies = accounts.find((account) => account.templateKey === 'AT:ea.office_supplies');
    const late = structured(
      await agent.callTool({
        name: 'booking.record_expense',
        arguments: { paymentDate: '2026-03-20', paymentAccount: 'bank', description: 'Late receipt', lines: [{ accountId: supplies?.id, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }] },
      }),
    )['entry'];
    const postHeld = structured(await agent.callTool({ name: 'journal.post', arguments: { id: late.id } }));
    const refused = await fetch(`${app.origin}/dev/approve/${postHeld['pendingActionId'] as string}`, { method: 'POST', headers: approveHeaders });
    expect(refused.status).not.toBe(200);
    expect(structured(await agent.callTool({ name: 'journal.get', arguments: { id: late.id } }))).toMatchObject({ status: 'draft' });
  });

  it('logs an unexpected command error for the operator with command, name, message and stack, and shows the agent only the reference', async () => {
    const agent = await connectAgent(app, ALL);
    const failure = new TypeError('relation "filing" does not exist');
    const spy = vi.spyOn(app.executor, 'execute').mockRejectedValue(failure);
    const before = lines.length;
    try {
      const result = await agent.callTool({ name: 'account.list', arguments: {} });
      expect(result.isError).toBe(true);
      const shown = text(result);
      const ref = /internal_error \(ref ([0-9a-f]{8})\)/.exec(shown)?.[1];
      expect(ref).toBeDefined();
      expect(shown).not.toMatch(/relation|filing|TypeError|at /);
      const entry = lines.slice(before).find((line) => line.includes(`ref ${ref}`));
      expect(entry).toContain('command account.list');
      expect(entry).toContain('TypeError: relation "filing" does not exist');
      expect(entry).toMatch(/\n\s+at /); // a stack trace
    } finally {
      spy.mockRestore();
    }
  });

  it('answers a booking with an invalid tax code with isError, the code and the message, and stores nothing', async () => {
    const agent = await connectAgent(app, ALL);
    const accounts = structured(await agent.callTool({ name: 'account.list', arguments: {} }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
    const supplies = accounts.find((account) => account.templateKey === 'AT:ea.office_supplies');
    const entries = await count(`SELECT count(*)::int AS n FROM journal_entry`);
    const audit = await count(`SELECT count(*)::int AS n FROM audit_event`);

    const refused = await agent.callTool({
      name: 'booking.record_expense',
      arguments: {
        paymentDate: '2026-03-16',
        paymentAccount: 'bank',
        description: 'Nonsense',
        lines: [{ accountId: supplies?.id, taxCodeKey: 'AT:vat.does_not_exist', net: 100_00, tax: 20_00 }],
      },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content).toEqual([{ type: 'text', text: 'tax_code_not_valid: Line 1: tax code AT:vat.does_not_exist is not valid on the date of this booking.' }]);
    expect(await count(`SELECT count(*)::int AS n FROM journal_entry`)).toBe(entries);
    expect(await count(`SELECT count(*)::int AS n FROM audit_event`)).toBe(audit);

    // An unknown entry is a domain error too; whatever the error, nothing internal (SQL, stack) reaches the agent.
    const broken = await agent.callTool({ name: 'journal.get', arguments: { id: '00000000-0000-7000-8000-00000000ffff' } });
    expect(broken.isError).toBe(true);
    expect(text(broken)).toContain('not_found');
    expect(text(broken)).not.toMatch(/select|insert|postgres|stack| at /i);
  });
});

describe.skipIf(!databaseTestsEnabled)('development server start-up schema check', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t.drop();
  });

  it('refuses to start while a migration is pending, names it and the command to run', async () => {
    const removed = (await t.admin.query<{ checksum: string }>(`DELETE FROM schema_migration WHERE name = '0006_filing.sql' RETURNING checksum`)).rows[0];
    try {
      const error = await startDevServer({ db: t.db, userPassword: PASSWORD }).then(
        () => undefined,
        (reason: unknown) => reason as Error,
      );
      expect(error?.message).toContain('0006_filing.sql');
      expect(error?.message).toContain('pnpm db:migrate');
    } finally {
      // As if the migration had been applied: the file itself is not run again.
      await t.admin.query(`INSERT INTO schema_migration (name, checksum) VALUES ('0006_filing.sql', $1)`, [removed?.checksum]);
    }
    // Once applied, the server starts.
    const app = await startDevServer({ db: t.db, userPassword: PASSWORD });
    await app.stop();
  });

  it('refuses to start against a database that is ahead of the code', async () => {
    await t.admin.query(`INSERT INTO schema_migration (name, checksum) VALUES ('9999_from_the_future.sql', repeat('0', 64))`);
    try {
      await expect(startDevServer({ db: t.db, userPassword: PASSWORD })).rejects.toThrow(/9999_from_the_future\.sql/);
    } finally {
      await t.admin.query(`DELETE FROM schema_migration WHERE name = '9999_from_the_future.sql'`);
    }
  });
});

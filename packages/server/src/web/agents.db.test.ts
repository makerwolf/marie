/**
 * Agents on the real sign-in, end to end: the real server on a throw-away PostgreSQL database, an MCP client (the SDK the
 * repository uses elsewhere), the authorization code flow with PKCE in a cookie-jar "browser", the API for the human side.
 * Needs MARIE_TEST_DATABASE_URL (pnpm db:up, pnpm test:db); skipped otherwise.
 *
 * Time is a variable the test moves (TOTP codes, session and grant lifetimes). The library's own token lifetimes use
 * real time; they are minutes, the test runs for seconds.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { austria } from '@marie/country-at';
import { Browser, formBody, pkcePair, tokenRequest } from './test-browser.js';
import { PgAuthStore, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore } from '@marie/files';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { resealSecrets } from './admin.js';
import { hashPassword } from './password.js';
import { SecretBox } from './secret-box.js';
import { startWebServer, type WebServer, type WebServerOptions } from './server.js';
import { generateTotpSecret, timeStep, totp } from './totp.js';

const execFileAsync = promisify(execFile);
const FAST = { memory: 256, passes: 1, parallelism: 1 };
const KEY_BYTES = randomBytes(32);
const KEY = new SecretBox(KEY_BYTES);
const PASSWORD = `pw-${randomBytes(9).toString('hex')}`;
const REDIRECT = 'http://127.0.0.1:43111/callback';
const CLIENT_ID = 'marie-local-agent';

let now = new Date('2026-04-20T10:00:00Z');
const advance = (seconds: number): void => {
  now = new Date(now.getTime() + seconds * 1000);
};
const freshCode = (secret: Buffer): string => {
  advance(30);
  return totp(secret, now);
};

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

let ipCounter = 100;

/** The app's own requests: same-origin headers, a cookie jar of one cookie, a forwarded address of its own. */
class Api {
  cookie: string | undefined;
  readonly address = `198.51.100.${(ipCounter += 1)}`;
  constructor(readonly origin: string) {}

  async send(method: string, path: string, body?: unknown): Promise<{ status: number; headers: Headers; json: any }> {
    const response = await fetch(this.origin + path, {
      method,
      headers: {
        origin: this.origin,
        'sec-fetch-site': 'same-origin',
        'x-marie-request': '1',
        'x-forwarded-for': this.address,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.cookie === undefined ? {} : { cookie: this.cookie }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const set = response.headers.getSetCookie().find((value) => value.startsWith('marie_session='));
    if (set !== undefined) this.cookie = set.split(';')[0];
    return { status: response.status, headers: response.headers, json: text === '' ? undefined : JSON.parse(text) };
  }
  post = (path: string, body: unknown = {}) => this.send('POST', path, body);
  get = (path: string) => this.send('GET', path);
  command = (name: string, input: unknown = {}) => this.post(`/api/commands/${name}`, input);
}

interface Account {
  readonly email: string;
  readonly password: string;
  readonly secret: Buffer;
  readonly userId: string;
  readonly organizationId: string;
}

const attr = (html: string, pattern: RegExp): string => {
  const match = pattern.exec(html);
  if (match?.[1] === undefined) throw new Error(`pattern ${pattern} not found in page: ${html.slice(0, 300)}`);
  return match[1].replaceAll('&amp;', '&');
};

describe.skipIf(!databaseTestsEnabled)('MCP and OAuth on the real sign-in', () => {
  let t: TestDatabase;
  let app: WebServer;
  let files: InMemoryFileStore;
  let owner: Account;
  let orgB: Account;
  const lines: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
  });

  const start = async (options: Partial<WebServerOptions> = {}, database: TestDatabase = t): Promise<WebServer> => {
    const server = await startWebServer({
      db: database.db,
      fileStore: files,
      secrets: KEY,
      port: 0,
      trustedProxies: 1,
      clock: () => now,
      auth: { passwordParameters: FAST },
      log: (line) => lines.push(line),
      ...options,
    });
    return server;
  };

  async function addAccount(email: string, options: { organizationId?: string; role?: 'owner' | 'member' | 'advisor_reads' | 'advisor_books'; agentsAllowed?: boolean; name?: string } = {}): Promise<Account> {
    let userId: string;
    let organizationId: string;
    if (options.organizationId === undefined) {
      const created = await createOrganization(t.db, { name: options.name ?? `Org of ${email}`, country: 'AT', baseCurrency: 'EUR', ownerEmail: email, ownerName: email });
      userId = created.ownerUserId;
      organizationId = created.organizationId;
    } else {
      organizationId = options.organizationId;
      userId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, agents_allowed) VALUES ($1, $2, $3, $4)`, [organizationId, userId, options.role ?? 'member', options.agentsAllowed ?? true]);
    }
    const secret = generateTotpSecret();
    const password = `pw-${randomBytes(9).toString('hex')}`;
    await app.auth.store.replaceCredential(userId, await hashPassword(password, FAST), app.auth.sealTotpSecret(userId, secret), now);
    await app.auth.store.confirmPendingTotp(userId, timeStep(now) - 1000, now);
    return { email, password, secret, userId, organizationId };
  }

  async function signIn(api: Api, account: Account): Promise<void> {
    const first = await api.post('/api/auth/sign-in', { email: account.email, password: account.password });
    expect(first.status).toBe(200);
    const second = await api.post('/api/auth/second-factor', { pendingToken: first.json.pendingToken, code: freshCode(account.secret) });
    expect(second.status).toBe(200);
  }

  interface Authorized {
    readonly browser: Browser;
    readonly code?: string;
    readonly verifier: string;
    readonly consentHtml?: string;
    readonly page?: { status: number; html: string };
  }

  /**
   * The authorization request of an agent, with a browser. Without a MARIE session in the browser the pages ask for
   * e-mail and password and then the code; with one (`browser` already holds the cookie) they go straight to the consent.
   */
  async function authorize(
    server: WebServer,
    account: Account,
    grant: readonly string[] | 'deny',
    options: { browser?: Browser; scope?: string; consentExtra?: Record<string, string | string[]>; clientId?: string } = {},
  ): Promise<Authorized> {
    const browser = options.browser ?? new Browser();
    const { verifier, challenge } = pkcePair();
    const url = new URL(`${server.issuer}/auth`);
    for (const [key, value] of Object.entries({
      response_type: 'code',
      client_id: options.clientId ?? CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: options.scope ?? (grant === 'deny' ? 'ledger:read' : grant.join(' ')),
      resource: server.resourceUrl,
      state: 'state-xyz',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })) url.searchParams.set(key, value);

    let consentHtml: string | undefined;
    let step = await browser.follow(url.href, REDIRECT);
    for (let guard = 0; guard < 8; guard += 1) {
      if (step.callback !== undefined) return { browser, verifier, code: step.callback.searchParams.get('code') ?? undefined, ...(consentHtml !== undefined && { consentHtml }) } as Authorized;
      const response = step.response;
      if (response === undefined) throw new Error('no response');
      const html = await response.text();
      if (response.status !== 200 || !/name="csrf"/u.test(html)) return { browser, verifier, page: { status: response.status, html }, ...(consentHtml !== undefined && { consentHtml }) };
      const action = new URL(attr(html, /<form method="post" action="([^"]+)"/u), step.url).href;
      const csrf = attr(html, /name="csrf" value="([^"]+)"/u);
      if (html.includes('name="email"')) {
        step = await browser.follow(action, REDIRECT, { method: 'POST', ...formBody({ csrf, email: account.email, password: account.password }) });
      } else if (html.includes('name="pending"')) {
        const pending = attr(html, /name="pending" value="([^"]+)"/u);
        step = await browser.follow(action, REDIRECT, { method: 'POST', ...formBody({ csrf, pending, code: freshCode(account.secret) }) });
      } else {
        consentHtml = html;
        const fields: Record<string, string | string[]> = grant === 'deny' ? { csrf, decision: 'deny' } : { csrf, decision: 'approve', scope: [...grant] };
        step = await browser.follow(action, REDIRECT, { method: 'POST', ...formBody({ ...fields, ...options.consentExtra }) });
      }
    }
    throw new Error('the flow did not finish');
  }

  const tokenEndpoint = (server: WebServer): string => `${server.issuer}/token`;

  async function tokens(server: WebServer, flow: Authorized): Promise<{ access: string; refresh: string }> {
    const result = await tokenRequest(tokenEndpoint(server), {
      grant_type: 'authorization_code',
      code: flow.code as string,
      redirect_uri: REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: flow.verifier,
      resource: server.resourceUrl,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return { access: String(result.body['access_token']), refresh: String(result.body['refresh_token']) };
  }

  async function connect(server: WebServer, accessToken: string): Promise<Client> {
    const client = new Client({ name: 'marie-agent-test', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(server.resourceUrl), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
    cleanups.push(() => client.close());
    return client;
  }

  /** A connected agent with a fresh grant, through the whole flow. */
  async function agent(server: WebServer, account: Account, grant: readonly string[]): Promise<{ client: Client; tokens: { access: string; refresh: string }; flow: Authorized }> {
    const flow = await authorize(server, account, grant);
    expect(flow.code, JSON.stringify(flow.page)).toBeDefined();
    const issued = await tokens(server, flow);
    return { client: await connect(server, issued.access), tokens: issued, flow };
  }

  type ToolResult = Awaited<ReturnType<Client['callTool']>>;
  const structured = (result: ToolResult): Record<string, any> => result.structuredContent as Record<string, any>;
  const toolNames = async (client: Client): Promise<string[]> => (await client.listTools()).tools.map((tool) => tool.name).filter((name) => name !== 'guide.read' && name !== 'approval.status');
  const grantRows = async (): Promise<Array<Record<string, any>>> => (await t.admin.query(`SELECT * FROM agent_grant WHERE oidc_grant_id IS NOT NULL ORDER BY created_at`)).rows;

  beforeAll(async () => {
    t = await createTestDatabase();
    files = new InMemoryFileStore();
    app = await start();
    const api = new Api(app.origin);
    const email = 'owner@example.test';
    const setup = await api.post('/api/setup', { setupToken: app.setupToken, email, displayName: 'Olga Owner', password: PASSWORD, organizationName: 'Alpha GmbH', country: 'AT' });
    expect(setup.status).toBe(201);
    const secret = base32Decode(setup.json.totp.secret);
    expect((await api.post('/api/setup/confirm', { setupToken: app.setupToken, code: freshCode(secret) })).status).toBe(200);
    const userId = (await t.admin.query<{ id: string }>(`SELECT id FROM app_user WHERE email = $1`, [email])).rows[0]?.id as string;
    const organizationId = (await t.admin.query<{ id: string }>(`SELECT id FROM organization`)).rows[0]?.id as string;
    owner = { email, password: PASSWORD, secret, userId, organizationId };
    orgB = await addAccount('owner-b@example.test', { name: 'Beta KG' });

    // The organization's chart and tax profile, as the web app would set them up.
    await signIn(api, owner);
    expect((await api.command('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-01-01'), systemAccounts: austria.chart.systemAccounts('AT:standard') })).status).toBe(200);
    expect((await api.command('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net' })).status).toBe(200);
  });
  afterAll(async () => {
    await app?.stop();
    await t?.drop();
  });

  describe('the whole flow', () => {
    it('authorizes with the real sign-in and consent, lists tools by granted scope, books through the confirmation gate and is approved by the human', async () => {
      const flow = await authorize(app, owner, ['ledger:read', 'ledger:write', 'ledger:post']);
      expect(flow.code).toBeDefined();

      // the consent names the organization and the role, lists the scopes with their commands, read-only scopes ticked
      const consent = flow.consentHtml as string;
      expect(consent).toContain('Alpha GmbH');
      expect(consent).toContain('your role there: Owner');
      expect(consent).toMatch(/value="ledger:read" checked/u);
      expect(consent).toMatch(/value="ledger:write"(?! checked)/u);
      // The words come first, the commands behind a scope are there on demand, each with its risk.
      expect(consent).toContain('Post entries');
      expect(consent).toContain('<code>journal.post</code> (Post)');
      // the level of a scope is what most of its commands have; the ones that wait for approval are counted, not painted over the whole scope
      expect(consent).toMatch(/Contains \d+ actions? that waits? for your approval/u);
      expect(consent).not.toContain('Highest level');
      // human-only scopes are not on offer at all
      for (const scope of ['agents:read', 'agents:write', 'file_access:read', 'mail_settings:read', 'mail_settings:write']) expect(consent).not.toContain(scope);

      const issued = await tokens(app, flow);
      const client = await connect(app, issued.access);
      const names = await toolNames(client);
      expect(names).toEqual(expect.arrayContaining(['account.list', 'booking.record_expense', 'journal.post', 'journal.list']));
      expect(names).not.toContain('receipt.capture'); // receipts:write was not granted
      expect(names).not.toContain('agent.list_grants');
      expect(names).not.toContain('file_access.list');

      const accounts = structured(await client.callTool({ name: 'account.list', arguments: {} }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
      const supplies = accounts.find((account) => account.templateKey === 'AT:ea.office_supplies');
      const booked = structured(
        await client.callTool({
          name: 'booking.record_expense',
          arguments: { paymentDate: '2026-04-15', paymentAccount: 'bank', description: 'Paper', lines: [{ accountId: supplies?.id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] },
        }),
      );
      const entryId = booked['entry'].id as string;
      expect(booked['entry'].status).toBe('draft');
      const held = structured(await client.callTool({ name: 'journal.post', arguments: { id: entryId, agentModel: 'Claude Opus 5.6' } }));
      expect(held['status']).toBe('confirmation_required');
      expect(structured(await client.callTool({ name: 'journal.get', arguments: { id: entryId } }))['status']).toBe('draft');

      // the human decides in the app: the held action names the grant that asked
      const api = new Api(app.origin);
      await signIn(api, owner);
      const grant = (await api.command('agent.list_grants')).json.grants[0];
      expect(grant).toMatchObject({ clientId: CLIENT_ID, clientName: 'marie-agent-test', grantedByUserId: owner.userId, revokedAt: null });
      expect([...grant.scopes].sort()).toEqual(['ledger:post', 'ledger:read', 'ledger:write']);
      const pending = (await api.get('/api/pending-actions')).json.pendingActions;
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ id: held['pendingActionId'], command: 'journal.post', requestedBy: { type: 'agent', id: CLIENT_ID, grantId: grant.id, program: 'marie-agent-test', model: 'Claude Opus 5.6' }, status: 'pending', decidedAt: null, decidedByUserId: null });
      // the history is empty before the decision; the connection details are what a person needs to connect an agent
      expect((await api.get('/api/pending-actions?status=decided')).json).toEqual({ pendingActions: [], nextBefore: null });
      expect((await api.get('/api/agent-connection')).json).toEqual({ mcpUrl: app.resourceUrl, issuer: app.issuer, clientId: CLIENT_ID });
      const approved = await api.post(`/api/pending-actions/${held['pendingActionId']}/approve`);
      expect(approved.status).toBe(200);
      expect(approved.json.status).toBe('posted');
      expect(structured(await client.callTool({ name: 'journal.get', arguments: { id: entryId } }))['status']).toBe('posted');

      // decided actions: who decided and when, newest first, and no longer in the open list
      expect((await api.get('/api/pending-actions')).json.pendingActions).toEqual([]);
      const decided = (await api.get('/api/pending-actions?status=decided')).json;
      expect(decided.pendingActions).toHaveLength(1);
      expect(decided.pendingActions[0]).toMatchObject({ id: held['pendingActionId'], status: 'approved', decidedByUserId: owner.userId });
      expect(Number.isNaN(Date.parse(decided.pendingActions[0].decidedAt))).toBe(false);
      expect(decided.nextBefore).toBeNull();
      expect((await api.get('/api/pending-actions?status=decided&limit=0')).status).toBe(400);
      expect((await api.get('/api/pending-actions?status=decided&before=nonsense')).status).toBe(400);
      expect((await api.get('/api/pending-actions?status=bogus')).status).toBe(400);

      // audit: the agent is the actor, the grant and the confirming human are recorded
      const audit = await t.admin.query(`SELECT entry FROM audit_event WHERE organization_id = $1 AND command = 'journal.post'`, [owner.organizationId]);
      expect(audit.rows[0]?.entry).toMatchObject({ actorType: 'agent', actorId: CLIENT_ID, grantId: grant.id, onBehalfOfUserId: owner.userId, confirmedByUserId: owner.userId, channel: 'mcp' });

      // the human sees what the agent did, with paging
      const activity = (await api.command('agent.list_activity', { grantId: grant.id })).json;
      expect(activity.entries.map((entry: { command: string }) => entry.command)).toEqual(['journal.post', 'booking.record_expense']);
      expect(activity.entries[0]).toMatchObject({ channel: 'mcp', confirmedByUserId: owner.userId, subject: { kind: 'journal_entry', id: entryId } });
      expect(activity.entries[1]).toMatchObject({ confirmedByUserId: null, subject: { kind: 'journal_entry', id: entryId } });
      const page = (await api.command('agent.list_activity', { grantId: grant.id, limit: 1 })).json;
      expect(page.entries).toHaveLength(1);
      expect((await api.command('agent.list_activity', { grantId: grant.id, beforeSeq: page.nextBeforeSeq })).json.entries[0].command).toBe('booking.record_expense');
      // and the grant has been used
      expect((await api.command('agent.list_grants')).json.grants[0].lastUsedAt).not.toBeNull();
    });

    it('goes straight to the consent when the browser already holds a MARIE session, and refuses the pages without the right header and token', async () => {
      const api = new Api(app.origin);
      await signIn(api, owner);
      const browser = new Browser();
      browser.cookies.push({ name: 'marie_session', value: (api.cookie as string).split('=')[1] as string, path: '/' });
      const flow = await authorize(app, owner, ['ledger:read'], { browser });
      expect(flow.code).toBeDefined();
      expect(flow.consentHtml).toContain('Signed in as owner@example.test'.replace('owner@example.test', 'Olga Owner'));

      // pages: framing, caching, sniffing
      const again = new Browser();
      const url = new URL(`${app.issuer}/auth`);
      const { challenge } = pkcePair();
      for (const [key, value] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, scope: 'ledger:read', resource: app.resourceUrl, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value);
      const loginPage = await again.follow(url.href, REDIRECT);
      expect(loginPage.response?.headers.get('x-frame-options')).toBe('DENY');
      expect(loginPage.response?.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(loginPage.response?.headers.get('cache-control')).toBe('no-store');
      const html = await loginPage.response?.text();
      const action = new URL(attr(html as string, /<form method="post" action="([^"]+)"/u), loginPage.url).href;
      const csrf = attr(html as string, /name="csrf" value="([^"]+)"/u);
      // cross-site post, wrong form token
      const cross = await again.request(action, (() => { const form = formBody({ csrf, email: owner.email, password: owner.password }); return { method: 'POST', body: form.body, headers: { ...form.headers, origin: 'https://evil.example' } }; })());
      expect(cross.status).toBe(403);
      const forged = await again.request(action, { method: 'POST', ...formBody({ csrf: 'forged', email: owner.email, password: owner.password }) });
      expect(forged.status).toBe(403);
      // the opaque origin only with Sec-Fetch-Site: same-origin
      const opaque = await again.request(action, (() => { const form = formBody({ csrf, email: 'nobody@example.test', password: 'a-wrong-password-1' }); return { method: 'POST', body: form.body, headers: { ...form.headers, origin: 'null', 'sec-fetch-site': 'same-origin' } }; })());
      expect(opaque.status).toBe(401);
    });

    it('shows a wrong password and a wrong code on the page, with the same rate limits as the API', async () => {
      const browser = new Browser();
      const url = new URL(`${app.issuer}/auth`);
      const { challenge } = pkcePair();
      for (const [key, value] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, scope: 'ledger:read', resource: app.resourceUrl, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value);
      const first = await browser.follow(url.href, REDIRECT);
      const html = (await first.response?.text()) as string;
      const action = new URL(attr(html, /<form method="post" action="([^"]+)"/u), first.url).href;
      const csrf = attr(html, /name="csrf" value="([^"]+)"/u);
      const wrong = await browser.follow(action, REDIRECT, { method: 'POST', ...formBody({ csrf, email: owner.email, password: 'not-the-password-123' }) });
      expect(wrong.response?.status).toBe(401);
      expect(await wrong.response?.text()).toContain('The e-mail address or the password is wrong.');
      const right = await browser.follow(action, REDIRECT, { method: 'POST', ...formBody({ csrf, email: owner.email, password: owner.password }) });
      const secondPage = (await right.response?.text()) as string;
      const secondAction = new URL(attr(secondPage, /<form method="post" action="([^"]+)"/u), right.url).href;
      const pending = attr(secondPage, /name="pending" value="([^"]+)"/u);
      const badCode = await browser.follow(secondAction, REDIRECT, { method: 'POST', ...formBody({ csrf, pending, code: '000000' }) });
      expect(badCode.response?.status).toBe(401);
      expect(await badCode.response?.text()).toContain('The code is wrong or was used already.');
      expect(badCode.response?.headers.get('set-cookie')).toBeNull();
    });
  });

  describe('invoices', () => {
    it('lets an agent draft an invoice, holds issuing for the human with number, recipient, totals and legal notes, and issues it once approved', async () => {
      const grant = ['contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue'];
      const { client } = await agent(app, owner, grant);
      const names = await toolNames(client);
      expect(names).toEqual(expect.arrayContaining(['contact.create', 'invoice.draft.create', 'invoice.preview', 'invoice.issue', 'invoice.cancel']));
      expect(names).not.toContain('invoice.record_payment'); // ledger:write was not granted
      expect(names).not.toContain('invoice.get_file'); // files:read was not granted

      // The profile is the person's: an agent's `organization_profile.set` waits for approval (risk `irreversible`).
      const api = new Api(app.origin);
      await signIn(api, owner);
      expect((await api.command('organization_profile.set', { legalName: 'Alpha GmbH', addressLine1: 'Hauptplatz 1', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU12345678', taxNumber: '12 345/6789', iban: 'AT611904300234573201' })).status).toBe(200);
      const contact = structured(
        await client.callTool({ name: 'contact.create', arguments: { name: 'Client SARL', addressLine1: '1 Rue Exemple', postalCode: '75001', city: 'Paris', country: 'FR', vatId: 'FR12345678901' } }),
      )['contact'];
      const drafted = structured(
        await client.callTool({ name: 'invoice.draft.create', arguments: { contactId: contact.id, issueDate: '2026-04-10', serviceFrom: '2026-04-08', serviceTo: '2026-04-08', lines: [{ name: 'Reportage', unitPrice: 950_00 }] } }),
      );
      expect(drafted).toMatchObject({ status: 'draft', number: null });
      // the agent may look at the draft as a PDF
      const preview = structured(await client.callTool({ name: 'invoice.preview', arguments: { id: drafted['id'] } }));
      expect(Buffer.from(preview['contentBase64'], 'base64').toString('latin1').startsWith('%PDF-1.7')).toBe(true);

      const held = structured(await client.callTool({ name: 'invoice.issue', arguments: { id: drafted['id'] } }));
      expect(held['status']).toBe('confirmation_required');
      expect(held['preview'].wouldIssue).toMatchObject({
        numberToBe: expect.stringMatching(/^2026-\d{4}$/u),
        recipient: { name: 'Client SARL', vatId: 'FR12345678901' },
        totals: { net: 950_00, tax: 0, gross: 950_00 },
        canIssue: true,
      });
      expect(held['preview'].wouldIssue.requiredNotes[0].key).toBe('AT:invoice_note.recipient_liable');
      expect(structured(await client.callTool({ name: 'invoice.get', arguments: { id: drafted['id'] } }))['document'].status).toBe('draft');

      const pending = (await api.get('/api/pending-actions')).json.pendingActions;
      expect(pending.find((action: { id: string }) => action.id === held['pendingActionId'])).toMatchObject({ command: 'invoice.issue', preview: { wouldIssue: { recipient: { name: 'Client SARL' } } } });
      const approved = await api.post(`/api/pending-actions/${held['pendingActionId']}/approve`);
      expect(approved.status).toBe(200);
      expect(approved.json).toMatchObject({ status: 'issued', type: 'invoice' });
      expect(approved.json.number).toBe(held['preview'].wouldIssue.numberToBe);
      // an agent never cancels alone either
      const cancel = structured(await client.callTool({ name: 'invoice.cancel', arguments: { id: drafted['id'] } }));
      expect(cancel['status']).toBe('confirmation_required');
    });

    it('serves the draft preview and the issued PDF to the web app, logs the read, and keeps the roles apart', async () => {
      const api = new Api(app.origin);
      await signIn(api, owner);
      const created = (await api.command('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' })).json.contact;
      const draft = (await api.command('invoice.draft.create', { contactId: created.id, issueDate: '2026-04-11', serviceFrom: '2026-04-09', serviceTo: '2026-04-09', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] })).json;
      expect(draft).toMatchObject({ status: 'draft', totals: { net: 1000_00, tax: 200_00, gross: 1200_00 } });

      const fetchBytes = (path: string) => fetch(app.origin + path, { headers: { cookie: api.cookie as string, 'x-forwarded-for': api.address } });
      const preview = await fetchBytes(`/api/invoices/${draft.id}/preview.pdf`);
      expect(preview.status).toBe(200);
      expect(preview.headers.get('content-type')).toBe('application/pdf');
      expect(preview.headers.get('cache-control')).toContain('no-store');
      expect(preview.headers.get('content-security-policy')).toContain('sandbox');
      expect(Buffer.from(await preview.arrayBuffer()).subarray(0, 8).toString('latin1')).toBe('%PDF-1.7');
      expect((await fetch(app.origin + `/api/invoices/${draft.id}/preview.pdf`)).status).toBe(401);

      const validated = (await api.command('invoice.validate', { id: draft.id })).json;
      expect(validated).toMatchObject({ canIssue: true, embeddedXml: true });
      const issued = (await api.command('invoice.issue', { id: draft.id })).json;
      expect(issued).toMatchObject({ status: 'issued', embeddedXml: true });
      const late = await api.get(`/api/invoices/${draft.id}/preview.pdf`);
      expect([late.status, late.json.error.code]).toEqual([422, 'wrong_status']);

      const pdf = await fetchBytes(`/api/files/${issued.pdfFileId}`);
      expect(pdf.status).toBe(200);
      expect(pdf.headers.get('content-type')).toBe('application/pdf');
      const bytes = Buffer.from(await pdf.arrayBuffer());
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(issued.contentHash);
      expect(bytes.toString('latin1')).toContain('factur-x.xml');
      const log = (await api.command('file_access.list', {})).json.entries;
      expect(log[0]).toMatchObject({ documentId: draft.id, receiptId: null, actorId: owner.userId, channel: 'ui' });

      // roles: the read-only accountant lists invoices but can neither draft nor issue; a member can draft and issue
      const accountant = await addAccount('invoice-accountant@example.test', { organizationId: owner.organizationId, role: 'advisor_reads' });
      const reader = new Api(app.origin);
      await signIn(reader, accountant);
      expect((await reader.command('invoice.list', {})).status).toBe(200);
      expect((await reader.command('invoice.draft.create', { contactId: created.id, lines: [] })).status).toBe(403);
      expect((await reader.command('invoice.issue', { id: draft.id })).status).toBe(403);
      // reading the issued PDF is a read (files:read): allowed, and logged like every other read
      expect((await fetch(app.origin + `/api/files/${issued.pdfFileId}`, { headers: { cookie: reader.cookie as string, 'x-forwarded-for': reader.address } })).status).toBe(200);
    });

    it('tells a view inside the application from a download in the access log; only the download (and an agent) takes the invoice out of MARIE', async () => {
      const api = new Api(app.origin);
      await signIn(api, owner);
      const customer = (await api.command('contact.create', { name: 'Reopen GmbH', addressLine1: 'Ring 1', postalCode: '4020', city: 'Linz', country: 'AT', vatId: 'ATU87654321' })).json.contact;
      const issueOne = async () => {
        const draft = (await api.command('invoice.draft.create', { contactId: customer.id, issueDate: '2026-04-12', serviceFrom: '2026-04-10', serviceTo: '2026-04-10', lines: [{ name: 'Porträt', unitPrice: 500_00 }] })).json;
        return (await api.command('invoice.issue', { id: draft.id })).json;
      };
      const read = (path: string) => fetch(app.origin + path, { headers: { cookie: api.cookie as string, 'x-forwarded-for': api.address } });

      // 1. the viewer: no parameter, shown inline, logged as a view
      const viewed = await issueOne();
      const inline = await read(`/api/files/${viewed.pdfFileId}`);
      expect(inline.status).toBe(200);
      expect(inline.headers.get('content-disposition')).toMatch(/^inline/u);
      await inline.arrayBuffer();
      let entries = (await api.command('file_access.list', { documentId: viewed.id })).json.entries;
      expect(entries.map((entry: { kind: string }) => entry.kind)).toEqual(['view']);
      let state = (await api.command('invoice.get', { id: viewed.id })).json;
      expect(state.reopen).toMatchObject({ allowed: true, reasonCode: 'ok' });
      expect(state.revisions[0].leftMarie).toEqual({ left: false, at: null, kind: null });

      // 2. an explicit download: an attachment, logged as a download, and the invoice has left
      const download = await read(`/api/files/${viewed.pdfFileId}?download=1`);
      expect(download.status).toBe(200);
      expect(download.headers.get('content-disposition')).toMatch(/^attachment/u);
      await download.arrayBuffer();
      entries = (await api.command('file_access.list', { documentId: viewed.id })).json.entries;
      expect(entries.map((entry: { kind: string }) => entry.kind)).toEqual(['download', 'view']);
      expect((await api.command('file_access.list', { documentId: viewed.id, kind: 'download' })).json.entries).toHaveLength(1);
      state = (await api.command('invoice.get', { id: viewed.id })).json;
      expect(state.reopen).toMatchObject({ allowed: false, reasonCode: 'left_marie' });
      expect(state.revisions[0].leftMarie).toMatchObject({ left: true, kind: 'download' });
      const refusal = await api.command('invoice.reopen', { id: viewed.id, reason: 'x' });
      expect([refusal.status, refusal.json.error.code]).toEqual([422, 'left_marie']);

      // 3. an agent: reopening is held for the human, with number, recipient, policy and the left-MARIE state; fetching the PDF counts
      const second = await issueOne();
      const { client } = await agent(app, owner, ['invoices:read', 'invoices:issue', 'files:read']);
      const held = structured(await client.callTool({ name: 'invoice.reopen', arguments: { id: second.id, reason: 'Tippfehler' } }));
      expect(held['status']).toBe('confirmation_required');
      expect(held['preview'].wouldReopen).toMatchObject({ number: second.number, policy: 'until_released', leftMarie: { left: false }, decision: { allowed: true }, recipient: { name: 'Reopen GmbH' } });
      const reopened = await api.post(`/api/pending-actions/${held['pendingActionId']}/approve`);
      expect(reopened.status).toBe(200);
      expect(reopened.json.document.reopened).toBe(true);
      await api.command('invoice.reopen.cancel', { id: second.id });
      const bytes = structured(await client.callTool({ name: 'invoice.get_file', arguments: { id: second.id } }));
      expect(Buffer.from(bytes['contentBase64'], 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-');
      entries = (await api.command('file_access.list', { documentId: second.id })).json.entries;
      expect(entries[0]).toMatchObject({ kind: 'agent', actorType: 'agent' });
      state = (await api.command('invoice.get', { id: second.id })).json;
      expect(state.revisions[0].leftMarie).toMatchObject({ left: true, kind: 'agent' });
      expect((await api.command('invoice.reopen', { id: second.id })).json.error.code).toBe('left_marie');
      // changing the policy is held for a human as well
      const policy = structured(await client.callTool({ name: 'invoice_policy.set', arguments: { policy: 'with_warning' } }));
      expect(policy['status']).toBe('confirmation_required');
      expect(policy['preview'].wouldChangePolicy).toMatchObject({ from: 'until_released', to: 'with_warning' });
      expect((await api.command('invoice_policy.get', {})).json.policy).toBe('until_released');
    });
  });

  describe('start-up', () => {
    it('refuses a port that is taken with a message that names the likely cause', async () => {
      const port = Number(new URL(app.origin).port);
      await expect(start({ port })).rejects.toThrow(/Another MARIE server is probably running/u);
    });
  });

  describe('stored grants', () => {
    it('keeps an agent connected across a restart: the access token still works, the refresh token rotates, a reused one ends the grant', async () => {
      const first = await start();
      const port = Number(new URL(first.origin).port);
      const { client, tokens: issued } = await agent(first, owner, ['ledger:read']);
      expect((await client.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();
      await client.close();
      await first.stop();

      // The same database, a new process image: same port so the issuer is the same.
      const second = await start({ port });
      cleanups.push(() => second.stop());
      const resumed = await connect(second, issued.access);
      expect((await resumed.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();

      const refreshed = await tokenRequest(tokenEndpoint(second), { grant_type: 'refresh_token', refresh_token: issued.refresh, client_id: CLIENT_ID, resource: second.resourceUrl });
      expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
      expect(refreshed.body['refresh_token']).not.toBe(issued.refresh);
      const renewed = await connect(second, String(refreshed.body['access_token']));
      expect((await renewed.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();

      // Reuse of the consumed refresh token: refused, and the whole grant ends (the library's reuse detection).
      const reuse = await tokenRequest(tokenEndpoint(second), { grant_type: 'refresh_token', refresh_token: issued.refresh, client_id: CLIENT_ID, resource: second.resourceUrl });
      expect(reuse.status).toBe(400);
      const rows = await grantRows();
      expect(rows.at(-1)?.revoked_at).not.toBeNull();
      const response = await fetch(second.resourceUrl, { method: 'POST', headers: { authorization: `Bearer ${String(refreshed.body['access_token'])}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
      expect(response.status).toBe(401);
      const next = await tokenRequest(tokenEndpoint(second), { grant_type: 'refresh_token', refresh_token: String(refreshed.body['refresh_token']), client_id: CLIENT_ID, resource: second.resourceUrl });
      expect(next.status).toBe(400);
    });

    it('lists the grants and revokes one: the next call fails at once, the tokens are gone from storage', async () => {
      const { client, tokens: issued } = await agent(app, owner, ['ledger:read']);
      expect((await client.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();
      const api = new Api(app.origin);
      await signIn(api, owner);
      const grants = (await api.command('agent.list_grants')).json.grants as Array<{ id: string; revokedAt: string | null; scopes: string[] }>;
      const grant = grants.find((candidate) => candidate.scopes.join() === 'ledger:read') as { id: string };
      expect(grant).toBeDefined();
      // somebody else's grant cannot be revoked, an unknown one neither
      const other = new Api(app.origin);
      await signIn(other, orgB);
      expect((await other.command('agent.revoke_grant', { id: grant.id })).json.error).toMatchObject({ reason: 'domain_error', code: 'grant_not_found' });
      expect((await other.command('agent.list_grants')).json.grants).toEqual([]);

      const revoked = await api.command('agent.revoke_grant', { id: grant.id });
      expect(revoked.status).toBe(200);
      await expect(client.callTool({ name: 'account.list', arguments: {} })).rejects.toThrow();
      const refresh = await tokenRequest(tokenEndpoint(app), { grant_type: 'refresh_token', refresh_token: issued.refresh, client_id: CLIENT_ID, resource: app.resourceUrl });
      expect(refresh.status).toBe(400);
      const stored = await t.admin.query(`SELECT count(*)::int AS n FROM oauth_record WHERE grant_id IS NOT NULL AND payload ->> 'grantId' = (SELECT oidc_grant_id FROM agent_grant WHERE id = $1)`, [grant.id]);
      expect(stored.rows[0]).toEqual({ n: 0 });
      expect((await api.command('agent.list_grants')).json.grants.find((candidate: { id: string }) => candidate.id === grant.id)).toBeUndefined();
      expect((await api.command('agent.list_grants', { includeRevoked: true })).json.grants.find((candidate: { id: string }) => candidate.id === grant.id).revokedAt).not.toBeNull();
      expect((await api.command('agent.revoke_grant', { id: grant.id })).json.error.code).toBe('grant_already_revoked');
      // the revocation is audited as the human's
      const audit = await t.admin.query(`SELECT entry FROM audit_event WHERE command = 'agent.revoke_grant'`);
      expect(audit.rows[0]?.entry).toMatchObject({ actorType: 'user', actorId: owner.userId, channel: 'ui' });
    });

    it('fails closed when the grant expires or is revoked in the database, or the user leaves the organization or loses a role', async () => {
      const { client } = await agent(app, owner, ['ledger:read']);
      expect((await client.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();
      const latest = (await grantRows()).at(-1) as { id: string };
      await t.admin.query(`UPDATE agent_grant SET expires_at = '2020-01-01' WHERE id = $1`, [latest.id]);
      await expect(client.callTool({ name: 'account.list', arguments: {} })).rejects.toThrow();

      // a member who is removed from the organization: their agent stops
      const member = await addAccount('leaver@example.test', { organizationId: owner.organizationId, role: 'member' });
      const { client: leaving } = await agent(app, member, ['ledger:read']);
      expect((await leaving.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();
      await t.admin.query(`DELETE FROM membership WHERE user_id = $1`, [member.userId]);
      await expect(leaving.callTool({ name: 'account.list', arguments: {} })).rejects.toThrow();
    });

    it('stops the agents of a person whose membership ended or expired, and the owner ending it also revokes the grants and what waits for approval', async () => {
      const ownerApi = new Api(app.origin);
      await signIn(ownerApi, owner);
      const member = await addAccount('ending@example.test', { organizationId: owner.organizationId, role: 'member' });
      const { client } = await agent(app, member, ['ledger:read']);
      expect((await client.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();
      const members = (await ownerApi.command('member.list')).json.members as Array<{ id: string; userId: string }>;
      const mine = members.find((candidate) => candidate.userId === member.userId) as { id: string };
      expect((await ownerApi.command('member.end', { id: mine.id })).status).toBe(200);
      await expect(client.callTool({ name: 'account.list', arguments: {} })).rejects.toThrow();
      const grant = (await t.admin.query<{ revoked_at: Date | null }>(`SELECT revoked_at FROM agent_grant WHERE granted_by_user_id = $1`, [member.userId])).rows;
      expect(grant.length).toBeGreaterThan(0);
      expect(grant.every((row) => row.revoked_at !== null)).toBe(true);

      // an end date in the past does the same without any command
      const timed = await addAccount('lapsing@example.test', { organizationId: owner.organizationId, role: 'member' });
      const { client: lapsing } = await agent(app, timed, ['ledger:read']);
      expect((await lapsing.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();
      await t.admin.query(`UPDATE membership SET expires_at = $2 WHERE user_id = $1`, [timed.userId, new Date(now.getTime() - 1000)]);
      await expect(lapsing.callTool({ name: 'account.list', arguments: {} })).rejects.toThrow();
    });

    it('refuses the consent of a person whose membership allows no agents, and stops a grant of theirs when the owner switches agents off', async () => {
      const advisor = await addAccount('no-agents@example.test', { organizationId: owner.organizationId, role: 'advisor_reads', agentsAllowed: false });
      const shown = await authorize(app, advisor, 'deny');
      expect(shown.consentHtml).toContain('You may not connect an application in this organization');
      expect(shown.consentHtml).not.toMatch(/value="approve"/u);
      // a form that says "approve" anyway (a forged post) is shown the same page again, never a grant: the flow does not finish
      await expect(authorize(app, advisor, ['ledger:read'])).rejects.toThrow('did not finish');
      expect((await t.admin.query(`SELECT 1 FROM agent_grant WHERE granted_by_user_id = $1`, [advisor.userId])).rowCount).toBe(0);

      // an advisor with the switch on connects; the owner turns it off; the grant is revoked and stops working
      const allowed = await addAccount('with-agents@example.test', { organizationId: owner.organizationId, role: 'advisor_reads', agentsAllowed: true });
      const { client } = await agent(app, allowed, ['ledger:read']);
      expect((await client.callTool({ name: 'account.list', arguments: {} })).isError).toBeFalsy();
      const ownerApi = new Api(app.origin);
      await signIn(ownerApi, owner);
      const mine = ((await ownerApi.command('member.list')).json.members as Array<{ id: string; userId: string }>).find((candidate) => candidate.userId === allowed.userId) as { id: string };
      expect((await ownerApi.command('member.update', { id: mine.id, agentsAllowed: false })).json.agentsAllowed).toBe(false);
      await expect(client.callTool({ name: 'account.list', arguments: {} })).rejects.toThrow();
      const revoked = (await t.admin.query<{ revoked_at: Date | null }>(`SELECT revoked_at FROM agent_grant WHERE granted_by_user_id = $1`, [allowed.userId])).rows;
      expect(revoked.every((row) => row.revoked_at !== null)).toBe(true);
    });

    it('cuts a grant to what the user may do today when the role is downgraded', async () => {
      const account = await addAccount('downgrade@example.test', { organizationId: owner.organizationId, role: 'member' });
      const { tokens: issued, client } = await agent(app, account, ['ledger:read', 'ledger:write']);
      expect(await toolNames(client)).toContain('booking.record_expense');
      await t.admin.query(`UPDATE membership SET role = 'advisor_reads' WHERE user_id = $1`, [account.userId]);
      const downgraded = await connect(app, issued.access);
      const names = await toolNames(downgraded);
      expect(names).toContain('account.list');
      expect(names).not.toContain('booking.record_expense');
    });
  });

  describe('roles and organizations', () => {
    it('lets a read-only accountant grant read scopes only, whatever the form says', async () => {
      const accountant = await addAccount('accountant@example.test', { organizationId: owner.organizationId, role: 'advisor_reads' });
      const flow = await authorize(app, accountant, ['ledger:read', 'ledger:write', 'ledger:post'], { scope: 'ledger:read ledger:write ledger:post' });
      expect(flow.consentHtml).toContain('your role there: Tax advisor, reads');
      expect(flow.consentHtml).toMatch(/value="ledger:write" disabled/u);
      expect(flow.consentHtml).toMatch(/value="ledger:post" disabled/u);
      expect(flow.consentHtml).toMatch(/value="ledger:read" checked/u);
      expect(flow.consentHtml).toContain('Your role in this organization may not grant this permission.');
      const issued = await tokens(app, flow);
      const client = await connect(app, issued.access);
      const names = await toolNames(client);
      expect(names).toContain('account.list');
      expect(names).not.toContain('booking.record_expense');
      expect(names).not.toContain('journal.post');
      const grant = (await grantRows()).at(-1) as { scopes: string[] };
      expect(grant.scopes).toEqual(['ledger:read']);

      // asking only for what the role may not grant: nothing to approve
      const none = await authorize(app, accountant, ['ledger:write'], { scope: 'ledger:write' });
      expect(none.code).toBeUndefined();
      expect(none.page?.html).toContain('Tick at least one permission');
    });

    it('binds a grant to the organization of the session at consent: another organization stays out of reach', async () => {
      // one person, two organizations; the grant is made while the session acts in Alpha
      const both = await addAccount('both@example.test', { organizationId: owner.organizationId, role: 'owner' });
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [orgB.organizationId, both.userId]);
      const apiB = new Api(app.origin);
      await signIn(apiB, orgB);
      expect((await apiB.command('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-01-01'), systemAccounts: austria.chart.systemAccounts('AT:standard') })).status).toBe(200);

      const flow = await authorize(app, both, ['ledger:read']);
      expect(flow.consentHtml).toMatch(/<strong>(Alpha GmbH|Org of both@example\.test)<\/strong>/u);
      const issued = await tokens(app, flow);
      const client = await connect(app, issued.access);
      const idsOf = async (organizationId: string): Promise<string[]> => (await t.admin.query<{ id: string }>(`SELECT id FROM account WHERE organization_id = $1 ORDER BY id`, [organizationId])).rows.map((row) => row.id);
      const listed = async (c: Client): Promise<string[]> => ((structured(await c.callTool({ name: 'account.list', arguments: {} }))['accounts'] as Array<{ id: string }>).map((account) => account.id)).sort();
      const alpha = await idsOf(owner.organizationId);
      expect(await listed(client)).toEqual(alpha);

      // the person now works in the other organization in the web app: the agent stays where it was granted
      const web = new Api(app.origin);
      await signIn(web, both);
      expect((await web.post('/api/auth/organization', { organizationId: orgB.organizationId })).status).toBe(200);
      expect(await listed(client)).toEqual(alpha);
      const row = (await grantRows()).at(-1) as { organization_id: string };
      expect(row.organization_id).toBe(owner.organizationId);

      // and with a session acting in Beta, a new consent names Beta and binds to it
      const browser = new Browser();
      browser.cookies.push({ name: 'marie_session', value: (web.cookie as string).split('=')[1] as string, path: '/' });
      const betaFlow = await authorize(app, both, ['ledger:read'], { browser });
      expect(betaFlow.consentHtml).toContain('Beta KG');
      const betaClient = await connect(app, (await tokens(app, betaFlow)).access);
      const beta = await idsOf(orgB.organizationId);
      expect(beta.length).toBeGreaterThan(0);
      expect(await listed(betaClient)).toEqual(beta);
      expect(beta.some((id) => alpha.includes(id))).toBe(false);
    });
  });

  describe('clients and discovery', () => {
    it('serves the metadata of the resource and the authorization server on the one origin, without the human-only scopes', async () => {
      const resource = (await (await fetch(`${app.origin}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
      expect(resource.resource).toBe(app.resourceUrl);
      expect(resource.authorization_servers).toEqual([app.issuer]);
      expect(resource.scopes_supported).toContain('ledger:post');
      for (const scope of ['agents:read', 'agents:write', 'file_access:read', 'mail_settings:read', 'mail_settings:write']) expect(resource.scopes_supported).not.toContain(scope);
      const metadata = (await (await fetch(`${app.origin}/.well-known/oauth-authorization-server/oauth`)).json()) as Record<string, any>;
      expect(metadata['issuer']).toBe(app.issuer);
      expect(metadata['authorization_endpoint']).toBe(`${app.issuer}/auth`);
      expect(metadata['registration_endpoint']).toBeUndefined();
      expect(metadata['code_challenge_methods_supported']).toEqual(['S256']);
      const jwks = (await (await fetch(`${app.issuer}/jwks`)).json()) as { keys: Array<Record<string, unknown>> };
      expect(jwks.keys.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(jwks)).not.toContain('"d"');
      // no token: the challenge points to the metadata
      const unauthorized = await fetch(app.resourceUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers.get('www-authenticate')).toContain('resource_metadata');
      // the API and the web app sit on the same origin
      expect((await fetch(`${app.origin}/api/health`)).status).toBe(200);
    });

    const authorizationRequest = (redirectUri: string): string => {
      const url = new URL(`${app.issuer}/auth`);
      const { challenge } = pkcePair();
      for (const [key, value] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirectUri, scope: 'ledger:read', resource: app.resourceUrl, code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value);
      return url.href;
    };

    it('accepts the callback path of mcp-remote (/oauth/callback) on any loopback port', async () => {
      for (const redirectUri of ['http://localhost:51823/oauth/callback', 'http://127.0.0.1:9696/oauth/callback']) {
        const step = await new Browser().follow(authorizationRequest(redirectUri), redirectUri);
        expect(step.callback, redirectUri).toBeUndefined();
        expect(step.response?.status, redirectUri).toBe(200);
        // the sign-in page of the interaction, not an error page
        expect(await step.response?.text(), redirectUri).toContain('name="email"');
      }
    });

    it('refuses the callback path of mcp-remote on a host that is not loopback, and a longer path', async () => {
      for (const redirectUri of ['http://attacker.example:51823/oauth/callback', 'https://attacker.example/oauth/callback', 'http://localhost:51823/oauth/callback/more']) {
        const step = await new Browser().follow(authorizationRequest(redirectUri), redirectUri);
        expect(step.callback, redirectUri).toBeUndefined();
        expect(step.response?.status, redirectUri).toBe(400);
        const html = (await step.response?.text()) as string;
        expect(html, redirectUri).toContain('redirect_uri');
        expect(html, redirectUri).not.toContain('name="email"');
      }
    });

    it('keeps dynamic client registration off unless it is switched on, and then lets a client in with a registration', async () => {
      expect((await fetch(`${app.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }) })).status).toBe(404);
      const open = await start({ agents: { dynamicClientRegistration: { initialAccessToken: 'registration-token-for-tests' } } });
      cleanups.push(() => open.stop());
      const body = JSON.stringify({ client_name: 'Some agent', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
      expect((await fetch(`${open.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status).toBe(401);
      const created = await fetch(`${open.issuer}/reg`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer registration-token-for-tests' }, body });
      expect(created.status).toBe(201);
      const registered = (await created.json()) as { client_id: string };
      // such a client's name is its own: the consent says so
      const flow = await authorize(open, owner, ['ledger:read'], { clientId: registered.client_id });
      expect(flow.consentHtml).toContain('not registered by the operator');
      expect(flow.consentHtml).toContain('Some agent');
    });
  });

  describe('what is stored', () => {
    it('keeps no usable token in the database and gives the application role no access to token material', async () => {
      const { tokens: issued } = await agent(app, owner, ['ledger:read']);
      const everything = JSON.stringify((await t.admin.query(`SELECT * FROM oauth_record`)).rows);
      expect(everything).not.toContain(issued.refresh);
      expect(everything).not.toContain(issued.access);
      const digest = createHash('sha256').update(issued.refresh).digest('hex');
      const stored = await t.admin.query(`SELECT model, payload, consumed_at FROM oauth_record WHERE id_hash = $1`, [digest]);
      expect(stored.rows).toHaveLength(1);
      expect(stored.rows[0]?.model).toBe('RefreshToken');
      expect(stored.rows[0]?.payload.jti).toBeUndefined();
      // authorization codes: hashed as well
      for (const row of (await t.admin.query(`SELECT model, id_hash FROM oauth_record WHERE model IN ('AuthorizationCode', 'RefreshToken')`)).rows) expect(row.id_hash).toMatch(/^[0-9a-f]{64}$/u);

      for (const table of ['oauth_record', 'oauth_signing_key']) {
        for (const statement of [`SELECT * FROM ${table}`, `DELETE FROM ${table}`, `INSERT INTO ${table} DEFAULT VALUES`]) {
          await expect(t.app.query(statement), statement).rejects.toThrow(/permission denied/u);
        }
        const flags = (await t.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [table])).rows[0];
        expect(flags).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      }
      // the functions: definer, owner, fixed search_path, only the application role
      const functions = await t.admin.query<{ proname: string; owner: string; prosecdef: boolean; proconfig: string[] | null; acl: string[] | null }>(
        `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.proacl::text[] AS acl
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'oauth\\_%' OR p.proname LIKE 'agent\\_grant\\_%')`,
      );
      expect(functions.rows.length).toBeGreaterThanOrEqual(10);
      for (const fn of functions.rows) {
        expect([fn.owner, fn.prosecdef, fn.proconfig], fn.proname).toEqual(['marie_owner', true, ['search_path=pg_catalog, pg_temp']]);
        expect(fn.acl?.some((entry) => entry.startsWith('=')), fn.proname).toBe(false);
      }
      // a consumed code cannot be consumed twice, also not at the same time
      const code = (await t.admin.query<{ id_hash: string }>(`SELECT id_hash FROM oauth_record WHERE model = 'AuthorizationCode' LIMIT 1`)).rows[0]?.id_hash as string;
      const results = await Promise.all(Array.from({ length: 6 }, async () => (await t.app.query(`SELECT oauth_consume('AuthorizationCode', $1, now()) AS ok`, [code])).rows[0]?.ok as boolean));
      expect(results.filter(Boolean).length).toBeLessThanOrEqual(1);
    });

    it('stores the signing key and the TOTP secrets sealed, and signs with the same key after a restart', async () => {
      const key = (await t.admin.query<{ private_jwk_sealed: Buffer; public_jwk: { kid: string } }>(`SELECT private_jwk_sealed, public_jwk FROM oauth_signing_key`)).rows;
      expect(key).toHaveLength(1);
      expect(key[0]?.private_jwk_sealed.toString('utf8')).not.toContain('"d"');
      expect(SecretBox.isSealed(key[0]?.private_jwk_sealed as Buffer)).toBe(true);
      expect(KEY.open(key[0]?.private_jwk_sealed as Buffer, `oauth_signing_key:${key[0]?.public_jwk.kid}`).toString('utf8')).toContain('"d"');
      const secrets = await t.admin.query<{ totp_secret: Buffer }>(`SELECT totp_secret FROM user_credential WHERE totp_secret IS NOT NULL`);
      for (const row of secrets.rows) expect(SecretBox.isSealed(row.totp_secret)).toBe(true);
    });

    it('rotates the signing key when the newest is old, keeps the old one for verification, and retires it later', async () => {
      const blank = await createTestDatabase();
      try {
        const first = await start({}, blank);
        await first.stop();
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM oauth_signing_key')).rows[0]).toEqual({ n: 1 });
        const day = 86_400_000;
        const before = now;
        now = new Date(before.getTime() + 91 * day);
        const second = await start({}, blank);
        await second.stop();
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM oauth_signing_key WHERE retired_at IS NULL')).rows[0]).toEqual({ n: 2 });
        const jwks = second.authorizationServer.publicJwks.keys;
        expect(jwks).toHaveLength(2);
        // the first key is retired once the new one has been around for a week
        now = new Date(now.getTime() + 8 * day);
        const third = await start({}, blank);
        await third.stop();
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM oauth_signing_key WHERE retired_at IS NULL')).rows[0]).toEqual({ n: 1 });
        now = before;
      } finally {
        await blank.drop();
      }
    });
  });

  describe('secrets at rest: sealed by the reseal command over the owner role, signing keys at start-up', () => {
    const plain = (): Buffer => randomBytes(20);

    it('seals TOTP secrets that are still plain text (reseal, owner role), idempotently, and sign-in keeps working with the application role', async () => {
      const blank = await createTestDatabase();
      try {
        const legacyServer = await start({}, blank);
        const user = await createOrganization(blank.db, { name: 'Legacy', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'legacy@example.test', ownerName: 'Legacy' });
        const secret = plain();
        const password = `pw-${randomBytes(9).toString('hex')}`;
        // the first version of the sign-in stored the secret as it is
        await legacyServer.auth.store.replaceCredential(user.ownerUserId, await hashPassword(password, FAST), secret, now);
        await legacyServer.auth.store.confirmPendingTotp(user.ownerUserId, timeStep(now) - 1000, now);
        await legacyServer.stop();
        expect((await blank.admin.query<{ n: number }>(`SELECT octet_length(totp_secret) AS n FROM user_credential`)).rows[0]?.n).toBe(20);

        // the server does not seal at start; the operator command does
        const untouched = await start({}, blank);
        await untouched.stop();
        expect((await blank.admin.query<{ n: number }>(`SELECT octet_length(totp_secret) AS n FROM user_credential`)).rows[0]?.n).toBe(20);
        expect(await resealSecrets(blank.ownerPool(), KEY)).toEqual({ totpSealed: 1, totpResealed: 0, mailResealed: 0, bankConnectionsResealed: 0, bankFetchKeysResealed: 0, ersteConnectResealed: 0, extractionTokensResealed: 0, backupKeysResealed: 0, signingKeysResealed: 0, invitationEnrolmentsResealed: 0 });
        const upgraded = await start({}, blank);
        cleanups.push(() => upgraded.stop());
        const stored = (await blank.admin.query<{ totp_secret: Buffer }>(`SELECT totp_secret FROM user_credential`)).rows[0]?.totp_secret as Buffer;
        expect(SecretBox.isSealed(stored)).toBe(true);
        expect(KEY.open(stored, `user_credential:totp:${user.ownerUserId}`).equals(secret)).toBe(true);
        const api = new Api(upgraded.origin);
        await signIn(api, { email: 'legacy@example.test', password, secret, userId: user.ownerUserId, organizationId: user.organizationId });
        expect((await api.get('/api/auth/session')).status).toBe(200);

        // second run: nothing left to do
        expect(await resealSecrets(blank.ownerPool(), KEY)).toEqual({ totpSealed: 0, totpResealed: 0, mailResealed: 0, bankConnectionsResealed: 0, bankFetchKeysResealed: 0, ersteConnectResealed: 0, extractionTokensResealed: 0, backupKeysResealed: 0, signingKeysResealed: 0, invitationEnrolmentsResealed: 0 });
      } finally {
        await blank.drop();
      }
    });

    it('the reseal command prints counts only, is idempotent and exits non-zero for a key that does not open a value', async () => {
      const blank = await createTestDatabase();
      try {
        const user = await createOrganization(blank.db, { name: 'Cli', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'cli@example.test', ownerName: 'Cli' });
        const secret = plain();
        const store = new PgAuthStore(blank.db);
        await store.replaceCredential(user.ownerUserId, await hashPassword('pw-cli-test-1234', FAST), secret, now);
        const script = fileURLToPath(new URL('../../dist/admin-main.js', import.meta.url));
        const run = async (keyText: string): Promise<{ code: number; out: string }> => {
          try {
            const { stdout, stderr } = await execFileAsync(process.execPath, [script, 'reseal'], {
              env: { PATH: process.env['PATH'] ?? '', MARIE_DATABASE_OWNER_URL: blank.ownerUrl, MARIE_SECRET_KEY: keyText },
            });
            return { code: 0, out: stdout + stderr };
          } catch (error) {
            const failed = error as { code?: number; stdout?: string; stderr?: string };
            return { code: failed.code ?? 1, out: (failed.stdout ?? '') + (failed.stderr ?? '') };
          }
        };
        const first = await run(KEY_BYTES.toString('base64'));
        expect(first.code).toBe(0);
        expect(first.out).toContain('1 sealed');
        expect(first.out).not.toContain(secret.toString('hex'));
        expect((await run(KEY_BYTES.toString('base64'))).out).toContain('0 sealed');
        const wrong = await run(randomBytes(32).toString('base64'));
        expect(wrong.code).toBe(1);
        expect(wrong.out).toContain('Reseal failed');
      } finally {
        await blank.drop();
      }
    });

    it('refuses the wrong key, a tampered value and a value moved to another user (reseal), and the server refuses a wrong key at start', async () => {
      const blank = await createTestDatabase();
      try {
        const first = await start({}, blank);
        const api = new Api(first.origin);
        const setup = await api.post('/api/setup', { setupToken: first.setupToken, email: 'one@example.test', displayName: 'One', password: PASSWORD, organizationName: 'One', country: 'AT' });
        expect(setup.status).toBe(201);
        await first.stop();

        await expect(start({ secrets: new SecretBox(randomBytes(32)) }, blank)).rejects.toThrow(/not configured|does not open/u);
        await expect(resealSecrets(blank.ownerPool(), new SecretBox(randomBytes(32)))).rejects.toThrow(/not configured|does not open/u);

        const sealed = (await blank.admin.query<{ totp_pending_secret: Buffer }>(`SELECT totp_pending_secret FROM user_credential`)).rows[0]?.totp_pending_secret as Buffer;
        const damaged = Buffer.from(sealed);
        damaged[damaged.length - 3] = (damaged[damaged.length - 3] as number) ^ 1;
        await blank.admin.query(`UPDATE user_credential SET totp_pending_secret = $1`, [damaged]);
        await expect(resealSecrets(blank.ownerPool(), KEY)).rejects.toThrow(/does not open/u);
        await blank.admin.query(`UPDATE user_credential SET totp_pending_secret = $1`, [sealed]);

        // a valid ciphertext of somebody else's row does not open for this one
        const other = KEY.seal(randomBytes(20), 'user_credential:totp:00000000-0000-7000-8000-00000000dead');
        await blank.admin.query(`UPDATE user_credential SET totp_pending_secret = $1`, [other]);
        await expect(resealSecrets(blank.ownerPool(), KEY)).rejects.toThrow(/does not open/u);
        await blank.admin.query(`UPDATE user_credential SET totp_pending_secret = $1`, [sealed]);
        await resealSecrets(blank.ownerPool(), KEY);
        const fine = await start({}, blank);
        await fine.stop();
      } finally {
        await blank.drop();
      }
    });

    it('re-seals (reseal command) with the new key when the old one is configured as previous, and refuses the old key alone afterwards', async () => {
      const blank = await createTestDatabase();
      try {
        const first = await start({}, blank);
        const api = new Api(first.origin);
        await api.post('/api/setup', { setupToken: first.setupToken, email: 'rot@example.test', displayName: 'Rot', password: PASSWORD, organizationName: 'Rot', country: 'AT' });
        await first.stop();
        const newBytes = randomBytes(32);
        const rotated = new SecretBox(newBytes, [KEY_BYTES]);
        expect((await resealSecrets(blank.ownerPool(), rotated)).totpResealed).toBe(1);
        const second = await start({ secrets: rotated }, blank);
        await second.stop();
        const stored = (await blank.admin.query<{ totp_pending_secret: Buffer }>(`SELECT totp_pending_secret FROM user_credential`)).rows[0]?.totp_pending_secret as Buffer;
        expect(rotated.isCurrent(stored)).toBe(true);
        const keyRow = (await blank.admin.query<{ private_jwk_sealed: Buffer }>(`SELECT private_jwk_sealed FROM oauth_signing_key`)).rows[0]?.private_jwk_sealed as Buffer;
        expect(rotated.isCurrent(keyRow)).toBe(true);
        // the old key alone does not open it any more; the new one alone does
        await expect(start({}, blank)).rejects.toThrow(/not configured/u);
        await expect(resealSecrets(blank.ownerPool(), KEY)).rejects.toThrow(/not configured/u);
        const alone = await start({ secrets: new SecretBox(newBytes) }, blank);
        await alone.stop();
      } finally {
        await blank.drop();
      }
    });

    it('re-seals the pending secret of an open invitation enrolment on key rotation, and the person who confirms afterwards gets a secret sealed with the current key', async () => {
      const blank = await createTestDatabase();
      try {
        const first = await start({}, blank);
        const api = new Api(first.origin);
        const setup = await api.post('/api/setup', { setupToken: first.setupToken, email: 'inv-rot@example.test', displayName: 'Inv Rot', password: PASSWORD, organizationName: 'Inv Rot', country: 'AT' });
        const ownerSecret = base32Decode(setup.json.totp.secret);
        expect((await api.post('/api/setup/confirm', { setupToken: first.setupToken, code: freshCode(ownerSecret) })).status).toBe(200);
        await signIn(api, { email: 'inv-rot@example.test', password: PASSWORD, secret: ownerSecret, userId: '', organizationId: '' });
        const invited = await api.command('member.invite', { email: 'guest@example.test', displayName: 'Guest', role: 'advisor_reads' });
        expect(invited.status).toBe(200);
        const token = (invited.json.link as string).slice((invited.json.link as string).lastIndexOf('/invitation/') + '/invitation/'.length);
        const guest = new Api(first.origin);
        const begun = await guest.post(`/api/invitations/${token}/accept`, { password: `pw-${randomBytes(9).toString('hex')}` });
        expect(begun.status).toBe(201);
        const guestSecret = base32Decode(begun.json.totp.secret);
        await first.stop();

        const newBytes = randomBytes(32);
        const rotated = new SecretBox(newBytes, [KEY_BYTES]);
        expect((await resealSecrets(blank.ownerPool(), rotated)).invitationEnrolmentsResealed).toBe(1);
        expect((await resealSecrets(blank.ownerPool(), rotated)).invitationEnrolmentsResealed).toBe(0);
        const pending = (await blank.admin.query<{ pending_secret: Buffer }>(`SELECT pending_secret FROM invitation_enrolment`)).rows[0]?.pending_secret as Buffer;
        expect(rotated.isCurrent(pending)).toBe(true);

        // a key that cannot open it is refused
        await expect(resealSecrets(blank.ownerPool(), new SecretBox(randomBytes(32)))).rejects.toThrow(/not configured|does not open/u);

        // the server on the new key confirms, and stores a secret of the new key
        const second = await start({ secrets: rotated }, blank);
        cleanups.push(() => second.stop());
        const done = await new Api(second.origin).post(`/api/invitations/${token}/confirm`, { code: freshCode(guestSecret) });
        expect(done.status).toBe(200);
        const stored = (await blank.admin.query<{ user_id: string; totp_secret: Buffer }>(`SELECT c.user_id, c.totp_secret FROM user_credential c JOIN app_user u ON u.id = c.user_id WHERE u.email = 'guest@example.test'`)).rows[0];
        expect(new SecretBox(newBytes).isCurrent(stored?.totp_secret as Buffer)).toBe(true);
        expect(new SecretBox(newBytes).open(stored?.totp_secret as Buffer, `user_credential:totp:${stored?.user_id}`).equals(guestSecret)).toBe(true);
      } finally {
        await blank.drop();
      }
    });

    it('re-seals mail_settings.password_sealed on key rotation (reseal command) and refuses a key that cannot open it', async () => {
      const blank = await createTestDatabase();
      try {
        const first = await start({}, blank);
        const api = new Api(first.origin);
        const setup = await api.post('/api/setup', { setupToken: first.setupToken, email: 'mail-rot@example.test', displayName: 'Mail Rot', password: PASSWORD, organizationName: 'Mail Rot', country: 'AT' });
        expect(setup.status).toBe(201);
        const secret = base32Decode(setup.json.totp.secret);
        expect((await api.post('/api/setup/confirm', { setupToken: first.setupToken, code: freshCode(secret) })).status).toBe(200);
        await signIn(api, { email: 'mail-rot@example.test', password: PASSWORD, secret, userId: '', organizationId: '' });
        const saved = await api.command('mail_settings.set', {
          host: 'smtp.example.com',
          port: 587,
          security: 'starttls',
          username: 'office@example.com',
          password: 'smtp-secret-password',
          fromName: 'Mail Rot',
          fromAddress: 'office@example.com',
          replyTo: null,
          bccSelf: false,
        });
        expect(saved.status).toBe(200);
        const orgId = (await blank.admin.query<{ organization_id: string }>(`SELECT organization_id FROM mail_settings`)).rows[0]?.organization_id as string;
        await first.stop();

        const newBytes = randomBytes(32);
        const rotated = new SecretBox(newBytes, [KEY_BYTES]);
        expect((await resealSecrets(blank.ownerPool(), rotated)).mailResealed).toBe(1);
        const second = await start({ secrets: rotated }, blank);
        await second.stop();
        const sealedRow = (await blank.admin.query<{ password_sealed: Buffer }>(`SELECT password_sealed FROM mail_settings WHERE organization_id = $1`, [orgId])).rows[0]?.password_sealed as Buffer;
        expect(rotated.isCurrent(sealedRow)).toBe(true);
        expect(rotated.open(sealedRow, `mail_settings:${orgId}`).toString('utf8')).toBe('smtp-secret-password');

        // Old key alone can no longer open it; wrong key stops startup; new key alone succeeds.
        await expect(start({}, blank)).rejects.toThrow(/not configured/u);
        await expect(start({ secrets: new SecretBox(randomBytes(32)) }, blank)).rejects.toThrow(/not configured/u);
        await expect(resealSecrets(blank.ownerPool(), new SecretBox(randomBytes(32)))).rejects.toThrow(/not configured/u);
        const alone = await start({ secrets: new SecretBox(newBytes) }, blank);
        await alone.stop();
      } finally {
        await blank.drop();
      }
    });

    it('keeps OAuth interaction cookies and CSRF tokens valid across restarts and key rotation', async () => {
      const blank = await createTestDatabase();
      try {
        const first = await start({}, blank);
        const api = new Api(first.origin);
        const setup = await api.post('/api/setup', { setupToken: first.setupToken, email: 'oauth-rot@example.test', displayName: 'OAuth Rot', password: PASSWORD, organizationName: 'OAuth Rot', country: 'AT' });
        expect(setup.status).toBe(201);
        const secret = base32Decode(setup.json.totp.secret);
        expect((await api.post('/api/setup/confirm', { setupToken: first.setupToken, code: freshCode(secret) })).status).toBe(200);

        const browser = new Browser();
        const { challenge } = pkcePair();
        const authUrl = new URL(`${first.issuer}/auth`);
        for (const [k, v] of Object.entries({
          response_type: 'code',
          client_id: CLIENT_ID,
          redirect_uri: REDIRECT,
          scope: 'ledger:read',
          resource: first.resourceUrl,
          state: 'restart-state',
          code_challenge: challenge,
          code_challenge_method: 'S256',
        })) authUrl.searchParams.set(k, v);
        const step = await browser.follow(authUrl.href, REDIRECT);
        const html = await (step.response as Response).text();
        const action = new URL(attr(html, /<form method="post" action="([^"]+)"/u), step.url);
        const csrf = attr(html, /name="csrf" value="([^"]+)"/u);
        await first.stop();

        // Restart with a rotated secret key (with the old key configured as previous) on a fixed port matching the issuer.
        const port = Number(new URL(first.origin).port);
        const rotated = new SecretBox(randomBytes(32), [KEY_BYTES]);
        const second = await start({ secrets: rotated, port }, blank);
        cleanups.push(() => second.stop());

        const nextStep = await browser.follow(`${second.origin}${action.pathname}`, REDIRECT, {
          method: 'POST',
          ...formBody({ csrf, email: 'oauth-rot@example.test', password: PASSWORD }),
        });
        expect(nextStep.response?.status).toBe(200);
        const secondHtml = await (nextStep.response as Response).text();
        expect(secondHtml).toContain('name="pending"');
      } finally {
        await blank.drop();
      }
    });
  });

  describe('the program behind the shared client id', () => {
    it('names a grant after the programs that use it, five at most', async () => {
      const { tokens: issued } = await agent(app, owner, ['ledger:read']);
      const as = async (clientInfo: { name: string; title?: string }) => {
        const client = new Client({ version: '1', ...clientInfo }, { versionNegotiation: { mode: 'auto' } });
        await client.connect(new StreamableHTTPClientTransport(new URL(app.resourceUrl), { requestInit: { headers: { Authorization: `Bearer ${issued.access}` } } }));
        cleanups.push(() => client.close());
        await client.listTools();
      };
      const newest = async () => (await grantRows()).at(-1) as Record<string, any>;
      await as({ name: 'claude-code', title: 'Claude Code' });
      await as({ name: 'opencode' });
      await as({ name: 'claude-code', title: 'Claude Code' });
      expect(await newest()).toMatchObject({ client_id: CLIENT_ID, client_name: 'marie-agent-test, Claude Code, OpenCode' });
      for (const name of ['four', 'five', 'six']) await as({ name });
      expect((await newest())['programs']).toEqual(['marie-agent-test', 'Claude Code', 'OpenCode', 'four', 'five']);
    });
  });

  describe('a draft the agent did not ask to post (ADR-0074)', () => {
    it('stands under approvals, is posted or discarded by the person and is read back by the agent', async () => {
      const { client } = await agent(app, owner, ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write']);
      const api = new Api(app.origin);
      await signIn(api, owner);
      const accounts = structured(await client.callTool({ name: 'account.list', arguments: {} }))['accounts'] as Array<{ id: string; templateKey: string | null }>;
      const supplies = accounts.find((account) => account.templateKey === 'AT:ea.office_supplies')?.id;

      const captured = await api.command('receipt.capture', { fileName: 'paper.png', contentBase64: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64') });
      expect(captured.status, JSON.stringify(captured.json)).toBe(200);
      const receiptId = captured.json.receipt.id as string;
      const updated = await api.command('receipt.update', {
        id: receiptId,
        supplierName: 'Papier Huber',
        issueDate: '2026-04-15',
        currency: 'EUR',
        grossAmount: 120_00,
        netAmount: 100_00,
        taxAmount: 20_00,
        lines: [{ description: 'Paper', accountId: supplies, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      });
      expect(updated.status, JSON.stringify(updated.json)).toBe(200);
      const ready = await api.command('receipt.mark_ready', { id: receiptId });
      expect(ready.status, JSON.stringify(ready.json)).toBe(200);
      const book = async (): Promise<string> => {
        const booked = await client.callTool({ name: 'receipt.book', arguments: { id: receiptId, paymentDate: '2026-04-15', paymentAccount: 'bank', agentModel: 'Claude Sonnet 5.6' } });
        expect(booked.isError, JSON.stringify(booked.content)).toBeFalsy();
        return (await t.admin.query<{ id: string }>(`SELECT id FROM journal_entry WHERE status = 'draft' AND source_id = $1`, [receiptId])).rows[0]?.id as string;
      };
      const all = async (): Promise<Array<Record<string, any>>> => (await api.get('/api/pending-actions')).json.pendingActions;
      // Earlier tests leave requests and drafts behind.
      const before = new Set((await all()).map((item) => item['id']));
      const list = async () => (await all()).filter((item) => !before.has(item['id']));

      const first = await book();
      expect(await list()).toMatchObject([{ id: first, command: 'journal.post', origin: 'draft', discardsDraft: true, reason: null, preview: { wouldPost: { id: first } }, requestedBy: { program: 'marie-agent-test', model: 'Claude Sonnet 5.6' } }]);
      // The search reads the receipt behind the entry, which the stored action does not name; the titles come from the page.
      const hits = async (text: string, status = 'pending', extra: Record<string, unknown> = {}) =>
        ((await api.post('/api/pending-actions/search', { status, text, titles: { draft: 'Vorbereitete Buchung' }, ...extra })).json.pendingActions as Array<{ id: string }>).map((item) => item.id);
      expect(await hits('huber vorbereitete 120,00')).toEqual([first]);
      expect(await hits('huber marie-agent-test sonnet')).toEqual([first]);
      expect(await hits('huber nobody')).toEqual([]);
      expect((await api.post('/api/pending-actions/search', { status: 'pending' })).status).toBe(400);
      expect((await api.post('/api/pending-actions/search', { status: 'pending', text: 'a', titles: { draft: 1 } })).status).toBe(400);
      expect((await api.post('/api/pending-actions/search', { status: 'pending', text: 'a', limit: 'many' })).status).toBe(400);
      expect((await api.post(`/api/agent-drafts/${first}/decline`, { note: 'not yet' })).status).toBe(200);
      expect(await hits('huber')).toEqual([]);
      expect(await hits('"not', 'decided')).toEqual([]);
      expect(await hits('not yet sonnet', 'decided')).toHaveLength(1);
      expect(await list()).toEqual([]);
      expect((await api.command('receipt.get', { id: receiptId })).json.status).toBe('ready');
      const status = structured(await client.callTool({ name: 'approval.status', arguments: { status: 'rejected' } }))['actions'];
      expect(status).toMatchObject([{ origin: 'draft', targetId: first, declineNote: 'not yet' }]);
      expect((await api.post(`/api/agent-drafts/${first}/approve`)).status).toBe(409);

      // A declined request takes the draft with it and does not come back as a draft card.
      const second = await book();
      const held = structured(await client.callTool({ name: 'journal.post', arguments: { id: second } }));
      expect(await list()).toMatchObject([{ id: held['pendingActionId'], origin: 'request', discardsDraft: true }]);
      expect((await api.post(`/api/agent-drafts/${second}/approve`)).status).toBe(409);
      expect((await api.post(`/api/pending-actions/${held['pendingActionId']}/decline`)).status).toBe(200);
      expect(await list()).toEqual([]);

      // Posted on another page: the waiting request is closed.
      const third = await book();
      const waiting = structured(await client.callTool({ name: 'journal.post', arguments: { id: third } }));
      expect((await api.command('journal.post', { id: third })).status).toBe(200);
      expect(await list()).toEqual([]);
      expect(structured(await client.callTool({ name: 'approval.status', arguments: { pendingActionIds: [waiting['pendingActionId']] } }))['actions']).toMatchObject([{ status: 'approved' }]);

      // Another person neither sees nor decides the draft.
      const fourth = structured(
        await client.callTool({
          name: 'booking.record_expense',
          arguments: { paymentDate: '2026-04-16', paymentAccount: 'bank', description: 'Pens', lines: [{ accountId: supplies, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }] },
        }),
      )['entry'].id as string;
      const member = await addAccount('member-drafts@example.test', { organizationId: owner.organizationId });
      const theirs = new Api(app.origin);
      await signIn(theirs, member);
      expect((await theirs.get('/api/pending-actions')).json.pendingActions).toEqual([]);
      expect(await hits('pens')).toEqual([fourth]);
      expect((await theirs.post('/api/pending-actions/search', { status: 'pending', text: 'pens' })).json.pendingActions).toEqual([]);
      expect((await theirs.post(`/api/agent-drafts/${fourth}/approve`)).json.error.reason).toBe('not_allowed_to_decide');
      const approved = await api.post(`/api/agent-drafts/${fourth}/approve`);
      expect(approved.json.status).toBe('posted');
      const stored = await t.admin.query(`SELECT posted_by_actor_type, posted_by_actor_id, created_by_actor_type FROM journal_entry WHERE id = $1`, [fourth]);
      expect(stored.rows[0]).toEqual({ posted_by_actor_type: 'user', posted_by_actor_id: owner.userId, created_by_actor_type: 'agent' });
    });
  });
});

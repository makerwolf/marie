/**
 * Updates from the web app through the HTTP API (ADR-0064): who sees and changes what, the fresh confirmation, the refusals and the request file the
 * host service reads. The scaffolding is that of `backup-key.db.test.ts`. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore } from '@marie/files';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from './password.js';
import { SecretBox } from './secret-box.js';
import { startWebServer, type WebServer } from './server.js';
import { generateTotpSecret, timeStep, totp } from './totp.js';
import { hashRecoveryCode, newRecoveryCode } from './tokens.js';

const SECRET_BYTES = randomBytes(32);
const KEY = new SecretBox(SECRET_BYTES);
const FAST = { memory: 256, passes: 1, parallelism: 1 };
const PASSWORD = `pw-${randomBytes(9).toString('hex')}`;
let now = new Date('2026-12-05T10:00:00Z');
let ipCounter = 40;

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
/** A code the server has not seen: moves the clock to a time step above every earlier one. */
function freshCode(secret: Buffer): string {
  now = new Date(now.getTime() + 30_000);
  return totp(secret, now);
}

interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  json(): any;
}

/** One person's browser: a cookie and an address of its own, so the throttling of one test does not reach another. */
class Client {
  cookie: string | undefined;
  readonly address = `198.51.100.${(ipCounter += 1)}`;
  constructor(readonly origin: string) {}

  async send(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Reply> {
    const headers: Record<string, string> = {
      origin: this.origin,
      'sec-fetch-site': 'same-origin',
      'x-marie-request': '1',
      'x-forwarded-for': this.address,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(this.cookie === undefined ? {} : { cookie: this.cookie }),
      ...extra,
    };
    const response = await fetch(new URL(path, this.origin), { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    const set = response.headers.getSetCookie().find((value) => /^(__Host-)?marie_session=/u.test(value));
    if (set !== undefined) this.cookie = set.split(';')[0];
    return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) };
  }
  get = (path: string, extra: Record<string, string> = {}) => this.send('GET', path, undefined, extra);
  post = (path: string, body: unknown = {}) => this.send('POST', path, body);
}

interface Account {
  readonly email: string;
  readonly password: string;
  readonly secret: Buffer;
  readonly userId: string;
}

describe.skipIf(!databaseTestsEnabled)('updates from the web app through the HTTP API', () => {
  let t: TestDatabase;
  let app: WebServer;
  let owner: Account;
  let member: Account;
  let otherOrganizationOwner: Account;
  let ownerClient: Client;
  let updateDir: string;
  let releases: unknown;
  const lines: string[] = [];

  async function signIn(account: Account): Promise<Client> {
    const client = new Client(app.origin);
    const first = await client.post('/api/auth/sign-in', { email: account.email, password: account.password });
    expect(first.status).toBe(200);
    const second = await client.post('/api/auth/second-factor', { pendingToken: first.json().pendingToken, code: freshCode(account.secret) });
    expect(second.status).toBe(200);
    return client;
  }

  async function addAccount(email: string, organizationId: string | undefined): Promise<Account & { organizationId: string }> {
    let userId: string;
    let organization: string;
    if (organizationId === undefined) {
      const created = await createOrganization(t.db, { name: `Org ${email}`, country: 'AT', baseCurrency: 'EUR', ownerEmail: email, ownerName: email });
      userId = created.ownerUserId;
      organization = created.organizationId;
    } else {
      organization = organizationId;
      userId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [organization, userId]);
    }
    const secret = generateTotpSecret();
    const password = `pw-${randomBytes(9).toString('hex')}`;
    await app.auth.store.replaceCredential(userId, await hashPassword(password, FAST), app.auth.sealTotpSecret(userId, secret), now);
    await app.auth.store.confirmPendingTotp(userId, timeStep(now) - 1000, now);
    await app.auth.store.replaceRecoveryCodes(userId, Array.from({ length: 10 }, newRecoveryCode).map(hashRecoveryCode));
    return { email, password, secret, userId, organizationId: organization };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    updateDir = await mkdtemp(join(tmpdir(), 'marie-upd-'));
    app = await startWebServer({
      updateDirectory: updateDir,
      installedVersion: 'v2026.12.0-alpha.4',
      releasesUrl: 'https://example.test/releases',
      releaseFetch: (async () => new Response(JSON.stringify(releases), { status: 200 })) as unknown as typeof fetch,
      secrets: KEY,
      db: t.db,
      fileStore: new InMemoryFileStore(),
      port: 0,
      trustedProxies: 1,
      maxFileBytes: 64 * 1024,
      clock: () => now,
      auth: { passwordParameters: FAST, idleSeconds: 86_400, absoluteSeconds: 172_800 },
      log: (line) => lines.push(line),
    });
    // The first-run setup through the API: the person it creates owns the installation.
    const setupClient = new Client(app.origin);
    const email = 'owner@example.test';
    const setup = await setupClient.post('/api/setup', { setupToken: app.setupToken, email, displayName: 'Olga Owner', password: PASSWORD, organizationName: 'Alpha GmbH', country: 'AT' });
    expect(setup.status).toBe(201);
    const secret = base32Decode(setup.json().totp.secret);
    expect((await setupClient.post('/api/setup/confirm', { setupToken: app.setupToken, code: freshCode(secret) })).status).toBe(200);
    const row = (await t.admin.query<{ id: string; org: string }>(`SELECT u.id, m.organization_id AS org FROM app_user u JOIN membership m ON m.user_id = u.id WHERE u.email = $1`, [email])).rows[0];
    owner = { email, password: PASSWORD, secret, userId: row?.id as string };
    member = await addAccount('member@example.test', row?.org);
    otherOrganizationOwner = await addAccount('other@example.test', undefined);
    ownerClient = await signIn(owner);
  });
  afterAll(async () => {
    await app?.stop();
    await t?.drop();
    await rm(updateDir, { recursive: true, force: true });
  });

  const url = '/api/installation/update';
  const start = (client: Client, account: Account, extra: Record<string, unknown> = {}) =>
    client.post(url, { tag: 'v2026.12.0-alpha.5', password: account.password, code: freshCode(account.secret), ...extra });
  const writeHost = () => writeFile(join(updateDir, 'host.json'), JSON.stringify({ at: now.toISOString(), installed: 'v2026.12.0-alpha.4', agent: 1 }));
  const reason = (reply: Reply): [number, string] => [reply.status, reply.json().error.reason];
  const audited = async (command: string) => (await t.admin.query(`SELECT entry FROM audit_event WHERE entry->>'command' = $1`, [command])).rows.map((r) => r.entry);

  it('refuses everybody but a signed-in person, shows a member only the fact and no agent token reaches it', async () => {
    expect((await new Client(app.origin).get(url)).status).toBe(401);
    expect((await new Client(app.origin).get(url, { authorization: 'Bearer not-a-session' })).status).toBe(401);
    const memberClient = await signIn(member);
    expect((await memberClient.get(url)).json()).toEqual({ isInstallationOwner: false });
    const catalog = (await ownerClient.get('/api/commands')).json();
    expect(catalog.commands.filter((command: { name: string }) => /^(installation|update)\b/u.test(command.name))).toEqual([]);
  });

  it('refuses a person who is not the installation owner on every route', async () => {
    const memberClient = await signIn(member);
    expect(reason(await start(memberClient, member))).toEqual([403, 'not_installation_owner']);
    expect(reason(await memberClient.post(`${url}/check`))).toEqual([403, 'not_installation_owner']);
    expect(reason(await memberClient.send('PUT', '/api/installation/update-settings', { checkEnabled: false }))).toEqual([403, 'not_installation_owner']);
  });

  it('shows the owner that nothing is known before a look, then the newest release', async () => {
    releases = [{ tag_name: 'v2026.12.0-alpha.5', name: 'Alpha 5', body: 'Fixes <script>', draft: false, html_url: 'https://github.com/makerwolf/marie/releases/tag/v2026.12.0-alpha.5' }];
    const before = (await ownerClient.get(url)).json();
    expect(before).toMatchObject({ isInstallationOwner: true, installedVersion: 'v2026.12.0-alpha.4', checkEnabled: true, comparison: 'unknown', release: null, host: { available: false } });
    const checked = await ownerClient.post(`${url}/check`);
    expect(checked.status).toBe(200);
    expect(checked.json()).toMatchObject({ outcome: 'checked', view: { comparison: 'newer', release: { tag: 'v2026.12.0-alpha.5', notes: 'Fixes <script>' } } });
    // at most once a minute
    expect((await ownerClient.post(`${url}/check`)).json().outcome).toBe('too_soon');
  });

  it('refuses a start without a host service, for the wrong tag, and with a wrong password or code', async () => {
    expect(reason(await start(ownerClient, owner))).toEqual([409, 'host_unavailable']);
    await writeHost();
    expect(reason(await start(ownerClient, owner, { tag: 'v2026.12.0-alpha.4' }))).toEqual([409, 'tag_not_newest']);
    expect(reason(await start(ownerClient, owner, { password: 'wrong-password' }))).toEqual([403, 'reauthentication_failed']);
    expect(reason(await start(ownerClient, owner, { code: '000000' }))).toEqual([403, 'reauthentication_failed']);
    expect((await ownerClient.post(url, { password: owner.password })).status).toBe(400);
    expect(await audited('installation.update_start')).toEqual([]);
    await expect(readFile(join(updateDir, 'request.json'))).rejects.toThrow();
  });

  it('writes the audit event and the request file, and takes no second request while one waits', async () => {
    const done = await start(ownerClient, owner);
    expect(done.status).toBe(202);
    const request = JSON.parse(await readFile(join(updateDir, 'request.json'), 'utf8'));
    expect(request).toMatchObject({ id: done.json().request.id, tag: 'v2026.12.0-alpha.5', allowUncomparable: false });
    const events = await audited('installation.update_start');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorId: owner.userId, input: { tag: 'v2026.12.0-alpha.5', installedVersion: 'v2026.12.0-alpha.4' } });
    expect(reason(await start(ownerClient, owner))).toEqual([409, 'update_busy']);
    expect((await ownerClient.get(url)).json()).toMatchObject({ request: { id: request.id }, state: null });
  });

  it('shows what the host reports, and takes the next request once the state is final', async () => {
    const id = JSON.parse(await readFile(join(updateDir, 'request.json'), 'utf8')).id;
    const state = (step: string) => writeFile(join(updateDir, 'state.json'), JSON.stringify({ id, tag: 'v2026.12.0-alpha.5', from: 'v2026.12.0-alpha.4', step, error: step === 'failed' ? 'update_failed' : null, startedAt: now.toISOString(), endedAt: null }));
    await state('building');
    await writeHost();
    expect((await ownerClient.get(url)).json()).toMatchObject({ request: null, state: { step: 'building' } });
    expect(reason(await start(ownerClient, owner))).toEqual([409, 'update_busy']);
    await state('failed');
    expect((await ownerClient.get(url)).json()).toMatchObject({ state: { step: 'failed', error: 'update_failed' } });
    await writeHost();
    expect((await start(ownerClient, owner)).status).toBe(202);
  });

  it('switches the look off with a boolean only, refuses a look then and audits the change', async () => {
    const put = (body: unknown) => ownerClient.send('PUT', '/api/installation/update-settings', body);
    for (const bad of [{}, { checkEnabled: 'false' }, { checkEnabled: 0 }]) expect((await put(bad)).status).toBe(400);
    expect((await put({ checkEnabled: false })).json()).toEqual({ checkEnabled: false });
    expect((await ownerClient.get(url)).json().checkEnabled).toBe(false);
    expect(reason(await ownerClient.post(`${url}/check`))).toEqual([409, 'update_check_disabled']);
    expect((await put({ checkEnabled: true })).status).toBe(200);
    const events = await audited('installation.update_settings_set');
    expect(events.map((e) => e.input)).toEqual([{ checkEnabled: false }, { checkEnabled: true }]);
  });
});

/**
 * The backup key of the installation through the HTTP API (ADR-0034): who may read the status and create a key, the fresh confirmation,
 * the recovery sheet data and what the audit log, the logs and the database keep of it. Needs MARIE_TEST_DATABASE_URL (pnpm test:db).
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOrganization, createDatabase, listBackupKeysSealed } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore } from '@marie/files';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { backupKeepDays } from './backup-admin.js';
import { backupKeyFingerprint } from './backup-key-service.js';
import { backupKeyAad } from './keys.js';
import { hashPassword } from './password.js';
import { SecretBox } from './secret-box.js';
import { startWebServer, type WebServer } from './server.js';
import { generateTotpSecret, timeStep, totp } from './totp.js';
import { hashRecoveryCode, newRecoveryCode } from './tokens.js';

const filesDirectory = mkdtempSync(join(tmpdir(), 'marie-storage-files-'));
writeFileSync(join(filesDirectory, 'receipt'), '12345');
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

describe.skipIf(!databaseTestsEnabled)('the backup key of the installation through the HTTP API', () => {
  let t: TestDatabase;
  let app: WebServer;
  let owner: Account;
  let member: Account;
  let otherOrganizationOwner: Account;
  let ownerClient: Client;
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
    app = await startWebServer({
      secrets: KEY,
      db: t.db,
      fileStore: new InMemoryFileStore(),
      storageDirectories: { files: filesDirectory },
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
    rmSync(filesDirectory, { recursive: true, force: true });
  });

  const create = (client: Client, account: Account, extra: Record<string, unknown> = {}) =>
    client.post('/api/installation/backup-key', { currentPassword: account.password, code: freshCode(account.secret), ...extra });
  const storedKeys = async () => (await t.admin.query<{ id: string; key_sealed: Buffer; fingerprint: string }>(`SELECT id, key_sealed, fingerprint FROM backup_key ORDER BY seq`)).rows;

  it('reaches the person who set the installation up through the first-run setup', async () => {
    const status = await ownerClient.get('/api/installation/backup');
    expect(status.status).toBe(200);
    expect(status.headers.get('cache-control')).toBe('no-store');
    expect(status.json()).toEqual({ isInstallationOwner: true, nightlyIncludeImport: false, keepDays: null, keySet: false, keySetAt: null, keyFingerprint: null, keyCount: 0, lastBackup: null, lastRestore: null, server: null, sheetOutdated: false });
  });

  it('shows any signed-in person the status, owner or not, and nobody who is not signed in', async () => {
    const memberClient = await signIn(member);
    expect((await memberClient.get('/api/installation/backup')).json()).toMatchObject({ isInstallationOwner: false, keySet: false });
    // the owner of another organization is no installation owner either
    const other = await signIn(otherOrganizationOwner);
    expect((await other.get('/api/installation/backup')).json()).toMatchObject({ isInstallationOwner: false });
    const anonymous = new Client(app.origin);
    expect((await anonymous.get('/api/installation/backup')).status).toBe(401);
    expect((await anonymous.post('/api/installation/backup-key', { currentPassword: PASSWORD, code: '000000' })).status).toBe(401);
  });

  it('is not reachable with an agent token: the routes take a session cookie only, and no command is about the backup key', async () => {
    const bearer = new Client(app.origin);
    for (const reply of [
      await bearer.get('/api/installation/backup', { authorization: 'Bearer not-a-session' }),
      await bearer.send('POST', '/api/installation/backup-key', { currentPassword: PASSWORD, code: '000000' }, { authorization: 'Bearer not-a-session' }),
    ]) {
      expect(reply.status).toBe(401);
    }
    const catalog = (await ownerClient.get('/api/commands')).json();
    expect(catalog.commands.filter((command: { name: string }) => /backup|installation/u.test(command.name))).toEqual([]);
  });

  it('refuses a person who is not the installation owner, even with the right password and code, and says nothing else', async () => {
    const memberClient = await signIn(member);
    const refused = await create(memberClient, member);
    expect([refused.status, refused.json().error.reason]).toEqual([403, 'not_installation_owner']);
    expect(await storedKeys()).toHaveLength(0);
  });

  it('lets only the installation owner switch the nightly backup of the exports, strictly with a boolean, and writes it to the audit log', async () => {
    const put = (client: Client, body: unknown) => client.send('PUT', '/api/installation/backup-settings', body);
    const memberClient = await signIn(member);
    const refused = await put(memberClient, { nightlyIncludeImport: true });
    expect([refused.status, refused.json().error.reason]).toEqual([403, 'not_installation_owner']);
    expect((await put(new Client(app.origin), { nightlyIncludeImport: true })).status).toBe(401);
    for (const bad of [{}, { nightlyIncludeImport: 'true' }, { nightlyIncludeImport: 1 }, { nightlyIncludeImport: null }]) {
      expect((await put(ownerClient, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await ownerClient.get('/api/installation/backup')).json().nightlyIncludeImport).toBe(false);
    const done = await put(ownerClient, { nightlyIncludeImport: true });
    expect([done.status, done.json()]).toEqual([200, { nightlyIncludeImport: true }]);
    expect((await ownerClient.get('/api/installation/backup')).json().nightlyIncludeImport).toBe(true);
    // a member never sees it
    expect((await memberClient.get('/api/installation/backup')).json().nightlyIncludeImport).toBe(false);
    expect((await put(ownerClient, { nightlyIncludeImport: false })).status).toBe(200);
    expect((await ownerClient.get('/api/installation/backup')).json().nightlyIncludeImport).toBe(false);
    const events = (await t.admin.query<{ entry: { actorId: string; input: unknown } }>(`SELECT entry FROM audit_event WHERE entry->>'command' = 'installation.backup_settings_set' ORDER BY seq`)).rows;
    expect(events.map((event) => [event.entry.actorId, event.entry.input])).toEqual([
      [owner.userId, { nightlyIncludeImport: true }],
      [owner.userId, { nightlyIncludeImport: false }],
    ]);
  });

  it('lets only the installation owner set the days after which old backups go, a whole number from 0 to 3650, and writes it to the audit log', async () => {
    const put = (client: Client, body: unknown) => client.send('PUT', '/api/installation/backup-settings', body);
    const memberClient = await signIn(member);
    expect((await put(memberClient, { keepDays: 14 })).json().error.reason).toBe('not_installation_owner');
    for (const bad of ['14', 1.5, -1, 3651, null, true]) expect((await put(ownerClient, { keepDays: bad })).status, JSON.stringify(bad)).toBe(400);
    const done = await put(ownerClient, { keepDays: 14 });
    expect([done.status, done.json()]).toEqual([200, { keepDays: 14 }]);
    expect((await ownerClient.get('/api/installation/backup')).json()).toMatchObject({ keepDays: 14, nightlyIncludeImport: false });
    // a member never sees it
    expect((await memberClient.get('/api/installation/backup')).json().keepDays).toBeNull();
    const events = (await t.admin.query<{ entry: { input: unknown } }>(`SELECT entry FROM audit_event WHERE entry->>'command' = 'installation.backup_settings_set' ORDER BY seq DESC LIMIT 1`)).rows;
    expect(events[0]?.entry.input).toEqual({ keepDays: 14 });
    // the script of the host: the setting, else what its configuration says
    const pool = t.ownerPool();
    expect(await backupKeepDays(pool, 'nonsense')).toBe(14);
    await t.admin.query('UPDATE backup_setting SET keep_days = NULL');
    expect(await backupKeepDays(pool, '45')).toBe(45);
    for (const bad of ['', '3o', '-1', '4000']) await expect(backupKeepDays(pool, bad), bad).rejects.toThrow(/MARIE_BACKUP_KEEP_DAYS/u);
  });

  it('shows the storage to the installation owner only', async () => {
    expect((await new Client(app.origin).get('/api/installation/storage')).status).toBe(401);
    expect((await (await signIn(member)).get('/api/installation/storage')).json().error.reason).toBe('not_installation_owner');
    const use = (await ownerClient.get('/api/installation/storage')).json();
    expect(use.parts).toEqual({ backups: null, files: 5, database: expect.any(Number), imports: null, diagnostics: null });
    expect(use.disk.totalBytes).toBeGreaterThan(use.disk.freeBytes);
    expect(use.nightly).toBeNull();
  });

  it('needs the password and a fresh code, counts a wrong answer like a failed sign-in and then makes the person wait', async () => {
    const client = await signIn(owner);
    expect((await client.post('/api/installation/backup-key', { currentPassword: owner.password, code: '000000' })).json().error.reason).toBe('reauthentication_failed');
    expect((await client.post('/api/installation/backup-key', { currentPassword: 'wrong-password', code: freshCode(owner.secret) })).json().error.reason).toBe('reauthentication_failed');
    expect((await client.post('/api/installation/backup-key', {})).status).toBe(400);
    expect(await storedKeys()).toHaveLength(0);
    // five wrong answers are free, then the account waits
    const guesser = await signIn(owner);
    let status = 0;
    for (let attempt = 0; attempt < 8 && status !== 429; attempt += 1) {
      status = (await guesser.post('/api/installation/backup-key', { currentPassword: owner.password, code: '000000' })).status;
    }
    expect(status).toBe(429);
    // while it waits, even the right answer is not taken
    expect((await guesser.post('/api/installation/backup-key', { currentPassword: owner.password, code: totp(owner.secret, now) })).status).toBe(429);
    expect(await storedKeys()).toHaveLength(0);
    // the account stays quiet for an hour: the counter starts again
    now = new Date(now.getTime() + 61 * 60_000);
  });

  it('creates the first key and returns the data of the recovery sheet, once, with nothing cached', async () => {
    const reply = await create(ownerClient, owner);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    const sheet = reply.json();
    const [stored] = await storedKeys();
    expect(stored).toBeDefined();
    expect(sheet).toEqual({
      createdAt: now.toISOString(),
      origin: app.origin,
      secretKey: SECRET_BYTES.toString('base64'),
      backupKeys: [{ key: expect.stringMatching(/^[A-Za-z0-9+/]{43}=$/u), fingerprint: stored?.fingerprint, createdAt: now.toISOString(), current: true }],
    });
    const key = Buffer.from(sheet.backupKeys[0].key, 'base64');
    expect(key).toHaveLength(32);
    // what the database keeps is sealed, bound to the key's id, and opens to what the sheet showed
    expect(stored?.key_sealed.includes(key)).toBe(false);
    expect(KEY.open(stored?.key_sealed as Buffer, backupKeyAad(stored?.id as string)).equals(key)).toBe(true);
    expect(() => KEY.open(stored?.key_sealed as Buffer, backupKeyAad('00000000-0000-4000-8000-000000000000'))).toThrow();
    expect(stored?.fingerprint).toBe(backupKeyFingerprint(key));
    // the status shows no secret
    const status = await ownerClient.get('/api/installation/backup');
    expect(status.json()).toEqual({ isInstallationOwner: true, nightlyIncludeImport: false, keepDays: null, keySet: true, keySetAt: now.toISOString(), keyFingerprint: stored?.fingerprint, keyCount: 1, lastBackup: null, lastRestore: null, server: null, sheetOutdated: false });
    expect(status.text).not.toContain(sheet.backupKeys[0].key);
    expect(status.text).not.toContain(sheet.secretKey);
  });

  it('creates a second key on request and shows both on the new sheet, the new one first and current', async () => {
    const [first] = await storedKeys();
    const reply = await create(ownerClient, owner);
    expect(reply.status).toBe(200);
    const sheet = reply.json();
    const stored = await storedKeys();
    expect(stored).toHaveLength(2);
    expect(sheet.backupKeys.map((entry: { fingerprint: string; current: boolean }) => [entry.fingerprint, entry.current])).toEqual([
      [stored[1]?.fingerprint, true],
      [first?.fingerprint, false],
    ]);
    for (const [index, entry] of sheet.backupKeys.entries()) {
      const row = stored[1 - index];
      expect(KEY.open(row?.key_sealed as Buffer, backupKeyAad(row?.id as string)).toString('base64')).toBe(entry.key);
    }
    expect(sheet.backupKeys[0].key).not.toBe(sheet.backupKeys[1].key);
    expect((await ownerClient.get('/api/installation/backup')).json()).toMatchObject({ keyCount: 2, keyFingerprint: stored[1]?.fingerprint });
  });

  it('writes that a key was created, by whom and its fingerprint to the audit log, and no key value anywhere', async () => {
    const stored = await storedKeys();
    const events = (await t.admin.query<{ entry: Record<string, unknown> }>(`SELECT entry FROM audit_event WHERE entry->>'command' = 'installation.backup_key_create' ORDER BY seq`)).rows;
    expect(events.map((event) => event.entry)).toMatchObject([
      { actorType: 'user', actorId: owner.userId, channel: 'ui', output: { fingerprint: stored[0]?.fingerprint, keyCount: 1 } },
      { actorType: 'user', actorId: owner.userId, channel: 'ui', output: { fingerprint: stored[1]?.fingerprint, keyCount: 2 } },
    ]);
    const keys = (await listBackupKeysSealed(createDatabase(t.ownerPool()))).map((row) => KEY.open(row.keySealed, backupKeyAad(row.id)));
    const everything = JSON.stringify(events) + JSON.stringify((await t.admin.query(`SELECT entry FROM audit_event`)).rows) + lines.join('\n');
    for (const key of keys) {
      for (const form of [key.toString('base64'), key.toString('hex'), key.toString('base64url')]) expect(everything).not.toContain(form);
    }
    expect(everything).not.toContain(SECRET_BYTES.toString('base64'));
    // a failed attempt of a non-owner left nothing in the audit log
    expect(events).toHaveLength(2);
  });

  it('says the sheet is outdated for the owner only: the last restore changed the secret key and the current backup key is older than it', async () => {
    const memberClient = await signIn(member);
    const outdated = async (client: Client) => (await client.get('/api/installation/backup')).json().sheetOutdated;
    expect(await outdated(ownerClient)).toBe(false);
    // a restore that did not change the secret key
    now = new Date(now.getTime() + 30_000);
    await t.admin.query(`SELECT restore_run_record('marie-upload-20261205T100000Z-aaaaaaaa.tar.enc', NULL, $1, false)`, [now]);
    expect(await outdated(ownerClient)).toBe(false);
    // one that did
    now = new Date(now.getTime() + 30_000);
    await t.admin.query(`SELECT restore_run_record('marie-upload-20261205T100100Z-bbbbbbbb.tar.enc', NULL, $1, true)`, [now]);
    expect(await outdated(ownerClient)).toBe(true);
    expect(await outdated(memberClient)).toBe(false);
    // a new key makes a new sheet
    expect((await create(ownerClient, owner)).status).toBe(200);
    expect(await outdated(ownerClient)).toBe(false);
  });
});

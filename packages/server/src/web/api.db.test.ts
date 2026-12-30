/**
 * The HTTP API end to end: a real server on port 0, PostgreSQL (a throw-away database), `node:http` as the client,
 * no browser. Needs MARIE_TEST_DATABASE_URL (pnpm db:up, pnpm test:db); skipped otherwise.
 *
 * Time is a variable the test moves: sessions, throttling and TOTP all read the server's clock.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import type { BankConnection } from '@marie/bank';
import { austria } from '@marie/country-at';
import { createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore } from '@marie/files';
import { openYearExport, writeExport } from '@marie/import-sevdesk/testing';
import { sampleCmykJpeg, sampleImagePng, samplePdf, samplePng, sampleXml } from '@marie/files/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { UnknownUserError, resetCredentials } from './admin.js';
import { hashPassword } from './password.js';
import { SecretBox } from './secret-box.js';
import { startWebServer, type WebServer } from './server.js';
import { generateTotpSecret, timeStep, totp } from './totp.js';
import { newRecoveryCode, hashRecoveryCode } from './tokens.js';
import { YaxiArchives } from '../yaxi-archives.js';

const KEY = new SecretBox(randomBytes(32));
const FAST = { memory: 256, passes: 1, parallelism: 1 };
const PASSWORD = `pw-${randomBytes(9).toString('hex')}`;
const MAX_FILE = 64 * 1024;

let now = new Date('2026-04-20T10:00:00Z');
const advance = (seconds: number): void => {
  now = new Date(now.getTime() + seconds * 1000);
};

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
  json(): any;
  setCookies(): string[];
}

let ipCounter = 10;

/** One client: its own cookie jar and its own (forwarded) address, so throttling of one test never reaches another. */
class Client {
  cookie: string | undefined;
  readonly address = `198.51.100.${(ipCounter += 1)}`;

  constructor(readonly origin: string) {}

  /** Raw request with exactly the headers given (plus the cookie, unless `cookie: false`). */
  async raw(method: string, path: string, options: { headers?: Record<string, string>; body?: Buffer | string; cookie?: boolean } = {}): Promise<Reply> {
    const url = new URL(this.origin);
    const headers: Record<string, string> = { 'x-forwarded-for': this.address, ...options.headers };
    if (this.cookie !== undefined && options.cookie !== false) headers['cookie'] = this.cookie;
    return new Promise((resolve, reject) => {
      const req = request({ host: url.hostname, port: url.port, method, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json: () => JSON.parse(body.toString('utf8')),
            setCookies: () => (res.headers['set-cookie'] ?? []),
          });
        });
      });
      req.on('error', reject);
      req.end(options.body);
    });
  }

  /** What the app's own `fetch` sends: same-origin headers and the custom header. */
  async send(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Reply> {
    const headers: Record<string, string> = {
      origin: this.origin,
      'sec-fetch-site': 'same-origin',
      'x-marie-request': '1',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...extra,
    };
    return this.raw(method, path, { headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
  }

  get = (path: string) => this.send('GET', path);
  post = (path: string, body: unknown = {}) => this.send('POST', path, body);
  put = (path: string, body: unknown = {}) => this.send('PUT', path, body);

  /** The raw body is the file itself; its name travels in a header. */
  upload(bytes: Buffer, name = 'invoice.pdf', query = '', path = '/api/files/receipts'): Promise<Reply> {
    return this.raw('POST', `${path}${query}`, {
      headers: {
        origin: this.origin,
        'sec-fetch-site': 'same-origin',
        'x-marie-request': '1',
        'content-type': 'application/octet-stream',
        'x-marie-file-name': encodeURIComponent(name),
      },
      body: bytes,
    });
  }

  /** Stores the session cookie of a response, as a browser would. */
  keep(reply: Reply): void {
    const set = reply.setCookies().find((value) => /^(__Host-)?marie_session=/u.test(value));
    if (set === undefined) return;
    const [pair] = set.split(';');
    this.cookie = /=$/u.test(pair ?? '') ? undefined : pair;
  }
}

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
  advance(30);
  return totp(secret, now);
}

interface Account {
  readonly email: string;
  readonly password: string;
  readonly secret: Buffer;
  readonly userId: string;
  readonly recoveryCodes: string[];
}

describe.skipIf(!databaseTestsEnabled)('HTTP API: sign-in, setup, commands and files', () => {
  let t: TestDatabase;
  let app: WebServer;
  let files: InMemoryFileStore;
  const lines: string[] = [];
  let owner: Account;
  let orgA: string;
  let orgB: string;
  let ownerB: Account;

  const newClient = (server: WebServer = app) => new Client(server.origin);

  async function addAccount(options: { email: string; organizationId?: string; role?: 'owner' | 'member' | 'advisor_reads' | 'advisor_books'; agentsAllowed?: boolean; name?: string }): Promise<Account & { organizationId: string }> {
    let userId: string;
    let organizationId: string;
    if (options.organizationId === undefined) {
      const created = await createOrganization(t.db, { name: options.name ?? `Org of ${options.email}`, country: 'AT', baseCurrency: 'EUR', ownerEmail: options.email, ownerName: options.email });
      userId = created.ownerUserId;
      organizationId = created.organizationId;
    } else {
      organizationId = options.organizationId;
      userId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ($1, $1) RETURNING id`, [options.email])).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, agents_allowed) VALUES ($1, $2, $3, $4)`, [organizationId, userId, options.role ?? 'member', options.agentsAllowed ?? true]);
    }
    const secret = generateTotpSecret();
    const recoveryCodes = Array.from({ length: 10 }, newRecoveryCode);
    const password = `pw-${randomBytes(9).toString('hex')}`;
    await app.auth.store.replaceCredential(userId, await hashPassword(password, FAST), app.auth.sealTotpSecret(userId, secret), now);
    await app.auth.store.confirmPendingTotp(userId, timeStep(now) - 1000, now);
    await app.auth.store.replaceRecoveryCodes(userId, recoveryCodes.map(hashRecoveryCode));
    return { email: options.email, password, secret, userId, recoveryCodes, organizationId };
  }

  async function signIn(client: Client, account: Account, code?: string, remember?: boolean): Promise<Reply> {
    const first = await client.post('/api/auth/sign-in', { email: account.email, password: account.password });
    expect(first.status, 'sign-in step 1').toBe(200);
    const second = await client.post('/api/auth/second-factor', { pendingToken: first.json().pendingToken, code: code ?? freshCode(account.secret), ...(remember !== undefined && { remember }) });
    client.keep(second);
    return second;
  }

  async function signedIn(account: Account): Promise<Client> {
    const client = newClient();
    expect((await signIn(client, account)).status).toBe(200);
    return client;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    files = new InMemoryFileStore();
    app = await startWebServer({
      secrets: KEY,
      db: t.db,
      fileStore: files,
      port: 0,
      trustedProxies: 1,
      maxFileBytes: MAX_FILE,
      clock: () => now,
      auth: { passwordParameters: FAST, idleSeconds: 600, absoluteSeconds: 3600, rememberSeconds: 3 * 86_400 },
      log: (line) => lines.push(line),
    });
    // First run through the API itself: this is how the owner of org A comes to exist.
    const client = newClient();
    const email = 'owner@example.test';
    const setup = await client.post('/api/setup', { setupToken: app.setupToken, email, displayName: 'Olga Owner', password: PASSWORD, organizationName: 'Alpha GmbH', country: 'AT' });
    expect(setup.status).toBe(201);
    const secret = base32Decode(setup.json().totp.secret);
    const confirmed = await client.post('/api/setup/confirm', { setupToken: app.setupToken, code: freshCode(secret) });
    expect(confirmed.status).toBe(200);
    const userId = (await t.admin.query<{ id: string }>(`SELECT id FROM app_user WHERE email = $1`, [email])).rows[0]?.id as string;
    orgA = (await t.admin.query<{ id: string }>(`SELECT id FROM organization`)).rows[0]?.id as string;
    owner = { email, password: PASSWORD, secret, userId, recoveryCodes: confirmed.json().recoveryCodes };
    const beta = await addAccount({ email: 'owner-b@example.test', name: 'Beta KG' });
    ownerB = beta;
    orgB = beta.organizationId;
  });
  afterAll(async () => {
    await app?.stop();
    await t?.drop();
  });

  describe('the diagnostic archives of failed YAXI calls (ADR-0032, section 5)', () => {
    it('lists and serves them to the owner of the organization only', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'marie-archives-'));
      const yaxiArchives = new YaxiArchives({ directory, log: () => undefined, now: () => Date.UTC(2026, 11, 28, 9, 30) });
      await yaxiArchives.keep('t-a', orgA, async () => 'sealed-a');
      await yaxiArchives.keep('t-b', orgB, async () => 'sealed-b');
      const server = await startWebServer({ secrets: KEY, db: t.db, fileStore: files, port: 0, trustedProxies: 1, clock: () => now, bankFetch: { connectionFor: () => ({}) as BankConnection, environment: 'integration', yaxiArchives }, auth: { passwordParameters: FAST, idleSeconds: 600, absoluteSeconds: 3600 }, log: () => undefined });
      try {
        const as = async (account: Account): Promise<Client> => {
          const client = newClient(server);
          expect((await signIn(client, account)).status).toBe(200);
          return client;
        };
        const path = '/api/bank-fetch/yaxi-archives';
        const [nameA, nameB] = [orgA, orgB].map((id, index) => `yaxi-20261228T093000Z-${id}-t-${index === 0 ? 'a' : 'b'}.txt`) as [string, string];
        const client = await as(owner);
        expect((await client.get(path)).json()).toEqual({ available: true, archives: [{ name: nameA, keptAt: '2026-12-28T09:30:00.000Z', sizeBytes: 31 }] });
        const reply = await client.get(`${path}/${nameA}`);
        expect([reply.status, reply.body.toString()]).toEqual([200, 'Trace for ticket t-a:\nsealed-a\n']);
        expect(reply.headers).toMatchObject({ 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
        expect(String(reply.headers['content-disposition'])).toContain(`attachment; filename="${nameA}"`);
        // another organization's archive, no archive, a way out of the folder
        for (const name of [nameB, 'notes.txt', '..', '..%2Fnotes.txt']) expect((await client.get(`${path}/${name}`)).status).toBe(404);

        expect((await newClient(server).get(path)).status).toBe(401);
        const member = await as(await addAccount({ email: 'archives-member@example.test', organizationId: orgA, role: 'member' }));
        expect([(await member.get(path)).status, (await member.get(`${path}/${nameA}`)).status]).toEqual([403, 403]);

        // a server that keeps none
        const plain = await signedIn(owner);
        expect((await plain.get(path)).json()).toEqual({ available: false, archives: [] });
        expect((await plain.get(`${path}/${nameA}`)).status).toBe(404);
      } finally {
        await server.stop();
        await rm(directory, { recursive: true, force: true });
      }
    });
  });

  describe('the address of the person for the bank (ADR-0077, section 5)', () => {
    it('gives the provider the IPv4 address of the request, and nothing for another one', async () => {
      const seen: Array<string | undefined> = [];
      const connection: BankConnection = {
        searchBanks: async () => [],
        startConnection: async (input) => {
          seen.push(input.personAddress);
          return { kind: 'failed', reason: 'canceled', message: null };
        },
        continueConnection: async () => ({ kind: 'failed', reason: 'canceled', message: null }),
        fetchTransactions: async () => Promise.reject(new Error('not used')),
        fetchBalance: async () => Promise.reject(new Error('not used')),
      };
      const server = await startWebServer({
        secrets: KEY,
        db: t.db,
        fileStore: files,
        port: 0,
        trustedProxies: 1,
        clock: () => now,
        auth: { passwordParameters: FAST },
        log: (line) => lines.push(line),
        bankFetch: {
          connectionFor: () => connection,
          environment: 'integration',
          ersteConnect: { check: async () => ({ kind: 'ok', wallet: { walletId: 'w', walletSecret: 's' }, certificateUntil: '2027-12-01' }), connectionFor: () => connection },
        },
      });
      try {
        const account = await addAccount({ email: 'bank-owner@example.test' });
        const client = newClient(server);
        expect((await signIn(client, account)).status).toBe(200);
        const command = async (name: string, input: unknown, address?: string) => {
          const reply = await client.send('POST', `/api/commands/${name}`, input, address === undefined ? {} : { 'x-forwarded-for': address });
          expect(reply.status, `${name} ${reply.body.toString('utf8')}`).toBe(200);
          return reply.json();
        };
        await t.admin.query(`INSERT INTO account (organization_id, key, name, kind, system_role) VALUES ($1, 'bank', 'Bank', 'asset', 'bank')`, [account.organizationId]);
        await command('bank_erste_connect.set', { environment: 'sandbox', clientId: 'c', clientSecret: 's', apiKey: 'k', certificate: '-----BEGIN CERTIFICATE-----', privateKey: '-----BEGIN PRIVATE KEY-----' });
        const bankAccountId = (await command('bank_account.create', { name: 'Girokonto', iban: 'AT611904300234573201', startDate: '2026-01-01' })).bankAccount.id as string;
        const start = { bankAccountId, provider: 'erste_connect', bankId: 'EBOE', fetchedFrom: '2026-04-20' };
        await command('bank_connection.start', start);
        await command('bank_connection.start', start, '2001:db8::1');
        expect(seen).toEqual([client.address, undefined]);
        expect(lines.join('\n')).not.toContain(client.address);
      } finally {
        await server.stop();
      }
    });
  });

  describe('response headers and request rules', () => {
    it('sends the protective headers on every API response, errors included', async () => {
      const client = newClient();
      for (const reply of [await client.get('/api/health'), await client.get('/api/auth/session'), await client.get('/api/nothing-here'), await client.send('PUT', '/api/setup', {})]) {
        expect(reply.headers['cache-control'], String(reply.status)).toBe('no-store');
        expect(reply.headers['x-content-type-options']).toBe('nosniff');
        expect(reply.headers['x-frame-options']).toBe('DENY');
        expect(reply.headers['referrer-policy']).toBe('same-origin');
        expect(reply.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        expect(reply.headers['content-type']).toContain('application/json');
      }
      expect((await client.get('/api/nothing-here')).status).toBe(404);
      const wrongMethod = await client.send('PUT', '/api/setup', {});
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers['allow']).toContain('GET');
    });

    it('answers a path outside /api with JSON 404 when no web directory is configured', async () => {
      const reply = await newClient().get('/inbox');
      expect(reply.status).toBe(404);
      expect(reply.json().error.reason).toBe('not_found');
    });

    it('refuses state-changing requests that are not same-origin or lack the custom header, before anything else happens', async () => {
      const client = newClient();
      const json = JSON.stringify({ email: 'x@example.test', password: 'whatever-password' });
      const post = (headers: Record<string, string>, cookie = false) =>
        client.raw('POST', '/api/auth/sign-in', { headers: { 'content-type': 'application/json', ...headers }, body: json, cookie });
      const reasons = async (reply: Reply) => [reply.status, reply.json().error.reason];

      // no custom header
      expect(await reasons(await post({ origin: client.origin, 'sec-fetch-site': 'same-origin' }))).toEqual([403, 'cross_site_request']);
      // cross-site
      expect(await reasons(await post({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'x-marie-request': '1' }))).toEqual([403, 'cross_site_request']);
      expect(await reasons(await post({ origin: 'https://evil.example', 'x-marie-request': '1' }))).toEqual([403, 'cross_site_request']);
      // the opaque origin: only together with Sec-Fetch-Site: same-origin
      expect(await reasons(await post({ origin: 'null', 'x-marie-request': '1' }))).toEqual([403, 'cross_site_request']);
      expect((await post({ origin: 'null', 'sec-fetch-site': 'same-origin', 'x-marie-request': '1' })).status).toBe(401);
      // neither header: a client without a cookie may (command line), a client with the session cookie may not
      expect((await post({ 'x-marie-request': '1' })).status).toBe(401);
      const signed = await signedIn(owner);
      const withCookie = await signed.raw('POST', '/api/auth/organization', { headers: { 'content-type': 'application/json', 'x-marie-request': '1' }, body: '{}' });
      expect([withCookie.status, withCookie.json().error.reason]).toEqual([403, 'cross_site_request']);
      // a form post cannot add the header: it cannot reach a command either
      const form = await signed.raw('POST', '/api/commands/account.list', { headers: { origin: signed.origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1' });
      expect(form.status).toBe(403);
    });

    it('accepts only JSON bodies, bounded in size', async () => {
      const client = newClient();
      const same = { origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1' };
      const text = await client.raw('POST', '/api/auth/sign-in', { headers: { ...same, 'content-type': 'text/plain' }, body: '{"email":"a@b.cc"}' });
      expect([text.status, text.json().error.reason]).toEqual([415, 'unsupported_media_type']);
      const broken = await client.raw('POST', '/api/auth/sign-in', { headers: { ...same, 'content-type': 'application/json' }, body: '{nope' });
      expect([broken.status, broken.json().error.reason]).toEqual([400, 'invalid_json']);
      const huge = await client.post('/api/auth/sign-in', { email: 'a@example.test', password: 'x'.repeat(20_000) });
      expect([huge.status, huge.json().error.reason]).toEqual([413, 'payload_too_large']);
      const missing = await client.post('/api/auth/sign-in', { email: 'a@example.test' });
      expect([missing.status, missing.json().error.reason]).toEqual([400, 'invalid_input']);
    });
  });

  describe('first-run setup', () => {
    it('runs through the steps, can be repeated while the second factor is unconfirmed, and closes for good', async () => {
      const blank = await createTestDatabase();
      const store = new InMemoryFileStore();
      const server = await startWebServer({ secrets: KEY, db: blank.db, fileStore: store, port: 0, trustedProxies: 1, clock: () => now, auth: { passwordParameters: FAST }, log: () => undefined });
      try {
        const client = newClient(server);
        const token = server.setupToken as string;
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect((await client.get('/api/setup')).json()).toEqual({ needed: true, stage: 'none', restore: 'none' });
        // only the hash is stored
        const stored = (await blank.admin.query<{ token_hash: Buffer }>('SELECT token_hash FROM setup_token')).rows;
        expect(stored).toHaveLength(1);
        expect(stored[0]?.token_hash.toString('utf8')).not.toContain(token);
        // nobody can sign in yet, and the answer is the usual one
        expect((await client.post('/api/auth/sign-in', { email: 'first@example.test', password: 'a-long-enough-password' })).json().error.reason).toBe('invalid_credentials');

        const body = { setupToken: token, email: 'First@Example.test', displayName: 'First', password: PASSWORD, organizationName: 'First GmbH', country: 'AT' };
        expect((await client.post('/api/setup', { ...body, setupToken: 'wrong' })).json().error.reason).toBe('invalid_setup_token');
        expect((await client.post('/api/setup', { ...body, password: 'short' })).json().error).toMatchObject({ reason: 'invalid_password', code: 'too_short' });
        expect((await client.post('/api/setup', { ...body, password: 'first@example.test' })).json().error).toMatchObject({ reason: 'invalid_password', code: 'is_email' });
        expect((await client.post('/api/setup', { ...body, country: 'ZZ' })).json().error.reason).toBe('unsupported_country');
        expect((await client.get('/api/setup')).json().stage).toBe('none');

        const created = await client.post('/api/setup', body);
        expect(created.status).toBe(201);
        expect(created.json()).toMatchObject({ baseCurrency: 'EUR', totp: { otpauthUri: expect.stringMatching(/^otpauth:\/\/totp\/MARIE:first%40example\.test\?secret=[A-Z2-7]{32}/u) } });
        expect((await client.get('/api/setup')).json()).toEqual({ needed: true, stage: 'enrolment_pending', restore: 'none' });
        // the account exists but cannot sign in before the second factor is proven
        expect((await client.post('/api/auth/sign-in', { email: 'first@example.test', password: PASSWORD })).json().error.reason).toBe('invalid_credentials');

        // abandoned: do it again with other values; there is still exactly one user and one organization
        const again = await client.post('/api/setup', { ...body, email: 'second@example.test', organizationName: 'Second GmbH' });
        expect(again.status).toBe(201);
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM app_user')).rows[0]).toEqual({ n: 1 });
        expect((await blank.admin.query('SELECT name FROM organization')).rows).toEqual([{ name: 'Second GmbH' }]);
        const secret = base32Decode(again.json().totp.secret);
        // a code of the first (replaced) secret is useless
        expect((await client.post('/api/setup/confirm', { setupToken: token, code: totp(base32Decode(created.json().totp.secret), now) })).json().error.reason).toBe('invalid_code');
        expect((await client.post('/api/setup/confirm', { setupToken: token, code: '000000' })).status).toBe(400);

        const done = await client.post('/api/setup/confirm', { setupToken: token, code: totp(secret, now) });
        expect(done.status).toBe(200);
        expect(done.json().recoveryCodes).toHaveLength(10);
        for (const code of done.json().recoveryCodes as string[]) expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/u);
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM setup_token')).rows[0]).toEqual({ n: 0 });
        expect((await client.get('/api/setup')).json()).toEqual({ needed: false, stage: 'complete', restore: 'none' });
        // closed: the token is gone and nothing can be created
        expect((await client.post('/api/setup', body)).json().error.reason).toBe('invalid_setup_token');
        expect((await blank.admin.query('SELECT count(*)::int AS n FROM app_user')).rows[0]).toEqual({ n: 1 });

        // and now the account signs in: password and the next code
        const first = await client.post('/api/auth/sign-in', { email: 'second@example.test', password: PASSWORD });
        expect(first.status).toBe(200);
        advance(30);
        const session = await client.post('/api/auth/second-factor', { pendingToken: first.json().pendingToken, code: totp(secret, now) });
        expect(session.status).toBe(200);
        expect(session.json()).toMatchObject({ user: { email: 'second@example.test' }, organization: { name: 'Second GmbH', role: 'owner', baseCurrency: 'EUR', country: 'AT' } });
      } finally {
        await server.stop();
        await blank.drop();
      }
    });

    it('issues a new setup token at every start while no user is confirmed, and none afterwards', async () => {
      const blank = await createTestDatabase();
      try {
        const first = await startWebServer({ secrets: KEY, db: blank.db, fileStore: new InMemoryFileStore(), port: 0, log: () => undefined });
        const second = await startWebServer({ secrets: KEY, db: blank.db, fileStore: new InMemoryFileStore(), port: 0, log: () => undefined });
        expect(first.setupToken).not.toBe(second.setupToken);
        const client = newClient(second);
        const body = { email: 'a@example.test', displayName: 'A', password: PASSWORD, organizationName: 'A', country: 'AT' };
        expect((await client.post('/api/setup', { ...body, setupToken: first.setupToken })).json().error.reason).toBe('invalid_setup_token');
        expect((await client.post('/api/setup', { ...body, setupToken: second.setupToken })).status).toBe(201);
        await first.stop();
        await second.stop();
        const third = await startWebServer({ secrets: KEY, db: blank.db, fileStore: new InMemoryFileStore(), port: 0, log: () => undefined });
        expect(third.setupToken).toBeDefined(); // still unconfirmed: still needed
        await third.stop();
      } finally {
        await blank.drop();
      }
    });
  });

  describe('sign-in', () => {
    it('answers an unknown e-mail and a wrong password exactly alike', async () => {
      const client = newClient();
      const unknown = await client.post('/api/auth/sign-in', { email: 'nobody@example.test', password: 'a-password-of-some-length' });
      const wrong = await client.post('/api/auth/sign-in', { email: owner.email, password: 'a-password-of-some-length' });
      expect(unknown.status).toBe(401);
      expect(wrong.status).toBe(401);
      expect(wrong.body.toString()).toBe(unknown.body.toString());
      expect(unknown.json()).toEqual({ error: { reason: 'invalid_credentials', message: 'The e-mail address or the password is wrong.' } });
      expect(unknown.setCookies()).toEqual([]);
    });

    it('does the same work for an unknown e-mail as for a wrong password (one password hash each)', async () => {
      const client = newClient();
      const timed = async (email: string): Promise<number> => {
        const start = process.hrtime.bigint();
        await client.post('/api/auth/sign-in', { email, password: 'a-password-of-some-length' });
        return Number(process.hrtime.bigint() - start) / 1e6;
      };
      await timed('warm@example.test');
      const unknown = await Promise.all(Array.from({ length: 3 }, (_, i) => timed(`ghost${i}@example.test`)));
      const wrong = await Promise.all(Array.from({ length: 3 }, () => timed(owner.email)));
      // with test parameters a hash takes a millisecond or two; the point is that neither path returns without hashing
      expect(Math.min(...unknown)).toBeGreaterThan(0);
      expect(Math.abs(Math.min(...unknown) - Math.min(...wrong))).toBeLessThan(150);
    });

    it('gives only a pending token after the password: never a session, and it is worthless alone', async () => {
      const client = newClient();
      const first = await client.post('/api/auth/sign-in', { email: owner.email.toUpperCase(), password: owner.password });
      expect(first.status).toBe(200);
      expect(first.json()).toMatchObject({ status: 'second_factor_required', expiresInSeconds: 300, methods: ['totp', 'recovery_code'] });
      expect(first.setCookies()).toEqual([]);
      const pending = first.json().pendingToken as string;
      client.cookie = `marie_session=${pending}`;
      expect((await client.get('/api/auth/session')).status).toBe(401);
      client.cookie = undefined;
      expect((await client.get('/api/auth/session')).status).toBe(401);
      expect((await client.get('/api/commands')).status).toBe(401);
    });

    it('issues a session cookie with the right attributes after the second factor, and the session says who and what', async () => {
      const client = newClient();
      const reply = await signIn(client, owner);
      expect(reply.status).toBe(200);
      const cookie = reply.setCookies()[0] as string;
      expect(cookie).toMatch(/^marie_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/u); // a session of the browser: no Max-Age
      expect(cookie).not.toMatch(/Secure/u); // plain-http first start
      const body = reply.json();
      expect(body).toMatchObject({
        user: { id: owner.userId, email: owner.email, displayName: 'Olga Owner' },
        organization: { id: orgA, name: 'Alpha GmbH', role: 'owner' },
        session: { idleTimeoutSeconds: 600, remembered: false },
      });
      expect(body.scopes).toContain('ledger:post');
      expect(body.scopes).toContain('file_access:read');
      const session = (await client.get('/api/auth/session')).json();
      expect(session.user.id).toBe(owner.userId);
      expect(session.commandsVersion).toMatch(/^[0-9a-f]{16}$/u);
      // the token is stored hashed: a database dump holds no usable session
      const token = (client.cookie as string).split('=')[1] as string;
      const rows = await t.admin.query<{ token_hash: Buffer }>(`SELECT token_hash FROM user_session`);
      expect(rows.rows.some((row) => row.token_hash.toString('utf8').includes(token))).toBe(false);
      // a new sign-in is a new session id
      const other = newClient();
      await signIn(other, owner);
      expect(other.cookie).not.toBe(client.cookie);
    });

    it('refuses a wrong code, counts attempts, and burns the pending token after five', async () => {
      const client = newClient();
      const first = await client.post('/api/auth/sign-in', { email: owner.email, password: owner.password });
      const pendingToken = first.json().pendingToken;
      for (let left = 4; left >= 1; left -= 1) {
        const wrong = await client.post('/api/auth/second-factor', { pendingToken, code: '000000' });
        expect(wrong.status).toBe(401);
        expect(wrong.json().error).toMatchObject({ reason: 'invalid_code', attemptsLeft: left });
      }
      expect((await client.post('/api/auth/second-factor', { pendingToken, code: '000000' })).json().error.attemptsLeft).toBe(0);
      // even the right code is no use any more
      const late = await client.post('/api/auth/second-factor', { pendingToken, code: freshCode(owner.secret) });
      expect([late.status, late.json().error.reason]).toEqual([401, 'invalid_pending_token']);
      expect((await client.post('/api/auth/second-factor', { pendingToken: 'made-up', code: '123456' })).json().error.reason).toBe('invalid_pending_token');
    });

    it('expires the pending token after five minutes', async () => {
      const client = newClient();
      const first = await client.post('/api/auth/sign-in', { email: owner.email, password: owner.password });
      advance(301);
      const late = await client.post('/api/auth/second-factor', { pendingToken: first.json().pendingToken, code: freshCode(owner.secret) });
      expect(late.json().error.reason).toBe('invalid_pending_token');
    });

    it('accepts a TOTP code once: a replay is refused, a code of an earlier step too', async () => {
      const first = newClient();
      advance(30);
      const code = totp(owner.secret, now);
      expect((await signIn(first, owner, code)).status).toBe(200);
      const replay = newClient();
      const again = await signIn(replay, owner, code);
      expect([again.status, again.json().error.reason]).toEqual([401, 'invalid_code']);
      // the code of the previous step is inside the window, but older than what was accepted
      const older = await signIn(newClient(), owner, totp(owner.secret, new Date(now.getTime() - 30_000)));
      expect(older.status).toBe(401);
      // the next code is fine
      expect((await signIn(newClient(), owner)).status).toBe(200);
    });

    it('accepts a recovery code once, in any spelling', async () => {
      const account = await addAccount({ email: 'recovery@example.test', organizationId: orgA, role: 'member' });
      const [one, two] = account.recoveryCodes as [string, string];
      expect((await signIn(newClient(), account, ` ${one.toUpperCase()} `)).status).toBe(200);
      const reused = await signIn(newClient(), account, one);
      expect([reused.status, reused.json().error.reason]).toEqual([401, 'invalid_code']);
      expect((await signIn(newClient(), account, two.replace('-', ''))).status).toBe(200);
      expect(await app.auth.recoveryCodesLeft(account.userId)).toBe(8);
    });

    it('sets a Secure, __Host- cookie and HSTS when the public origin is https', async () => {
      const secure = await startWebServer({ secrets: KEY, db: t.db, fileStore: files, port: 0, publicOrigin: 'https://marie.test', trustedProxies: 1, clock: () => now, auth: { passwordParameters: FAST }, log: () => undefined });
      try {
        const client = new Client(secure.origin);
        const send = (path: string, body: unknown) =>
          client.raw('POST', path, { headers: { origin: 'https://marie.test', 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const first = await send('/api/auth/sign-in', { email: owner.email, password: owner.password });
        const second = await send('/api/auth/second-factor', { pendingToken: first.json().pendingToken, code: freshCode(owner.secret) });
        expect(second.status).toBe(200);
        expect(second.setCookies()[0]).toMatch(/^__Host-marie_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Secure$/u);
        expect(second.headers['strict-transport-security']).toBeDefined();
        // the plain-http origin of the same server is no longer accepted for state-changing requests
        const wrongOrigin = await client.raw('POST', '/api/auth/sign-in', { headers: { origin: secure.origin, 'x-marie-request': '1', 'content-type': 'application/json' }, body: '{}' });
        expect(wrongOrigin.status).toBe(403);
      } finally {
        await secure.stop();
      }
    });
  });

  describe('rate limiting', () => {
    it('slows an account down with exponential back-off, uniformly for known and unknown e-mail, and lets it go with time', async () => {
      for (const email of ['ghost-limit@example.test', owner.email]) {
        const client = newClient();
        // five wrong answers are free, the sixth is the last one answered normally ...
        for (let attempt = 1; attempt <= 6; attempt += 1) {
          expect((await client.post('/api/auth/sign-in', { email, password: 'wrong-password-123' })).status, `${email} #${attempt}`).toBe(401);
        }
        // ... then the account waits 30 s, whatever it is called
        const blocked = await client.post('/api/auth/sign-in', { email, password: 'wrong-password-123' });
        expect(blocked.status).toBe(429);
        expect(blocked.headers['retry-after']).toBe('30');
        expect(blocked.json().error).toMatchObject({ reason: 'too_many_attempts', retryAfterSeconds: 30 });
        // even the right password does not get in while blocked
        expect((await client.post('/api/auth/sign-in', { email, password: owner.password })).status).toBe(429);
        advance(31);
        expect((await client.post('/api/auth/sign-in', { email, password: 'wrong-password-123' })).status).toBe(401);
        // the next wait is twice as long
        const second = await client.post('/api/auth/sign-in', { email, password: 'wrong-password-123' });
        expect([second.status, second.headers['retry-after']]).toEqual([429, '60']);
        advance(61);
      }
    });

    it('limits a client address across accounts, and is not confused by a forged X-Forwarded-For', async () => {
      const client = newClient();
      for (let attempt = 1; attempt <= 21; attempt += 1) {
        expect((await client.post('/api/auth/sign-in', { email: `many${attempt}@example.test`, password: 'wrong-password-123' })).status, `#${attempt}`).toBe(401);
      }
      const blocked = await client.post('/api/auth/sign-in', { email: 'many-new@example.test', password: 'wrong-password-123' });
      expect(blocked.status).toBe(429);
      // a client can prepend whatever it wants: the proxy's entry (the last one) counts
      const forged = await client.raw('POST', '/api/auth/sign-in', {
        headers: { origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.77, ${client.address}` },
        body: JSON.stringify({ email: 'forger@example.test', password: 'wrong-password-123' }),
      });
      expect(forged.status).toBe(429);
      // another address is unaffected
      expect((await newClient().post('/api/auth/sign-in', { email: 'many-new@example.test', password: 'wrong-password-123' })).status).toBe(401);
    });

    it('keeps its counters in the database, so a restart does not reset them', async () => {
      const client = newClient();
      const email = 'persist-limit@example.test';
      for (let attempt = 1; attempt <= 6; attempt += 1) await client.post('/api/auth/sign-in', { email, password: 'wrong-password-123' });
      const restarted = await startWebServer({ secrets: KEY, db: t.db, fileStore: files, port: 0, trustedProxies: 1, clock: () => now, auth: { passwordParameters: FAST }, log: () => undefined });
      try {
        const reply = await new Client(restarted.origin).raw('POST', '/api/auth/sign-in', {
          headers: { origin: restarted.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'application/json', 'x-forwarded-for': client.address },
          body: JSON.stringify({ email, password: 'wrong-password-123' }),
        });
        expect(reply.status).toBe(429);
      } finally {
        await restarted.stop();
      }
      advance(3600);
    });
  });

  describe('sessions', () => {
    it('ends after the idle time, but not while it is used, and after the absolute time whatever happens', async () => {
      const account = await addAccount({ email: 'lifetime@example.test', organizationId: orgA, role: 'member' });
      const idle = await signedIn(account);
      advance(500);
      expect((await idle.get('/api/auth/session')).status).toBe(200);
      advance(500);
      expect((await idle.get('/api/auth/session')).status).toBe(200); // used 500 s ago: alive
      advance(601);
      expect((await idle.get('/api/auth/session')).status).toBe(401); // idle for more than 600 s

      const busy = await signedIn(account);
      for (let step = 0; step < 6; step += 1) {
        advance(500);
        expect((await busy.get('/api/auth/session')).status, `step ${step}`).toBe(200);
      }
      advance(500); // 3500 s since sign-in
      expect((await busy.get('/api/auth/session')).status).toBe(200);
      advance(200); // 3700 s: past the absolute lifetime of 3600 s, although never idle
      expect((await busy.get('/api/auth/session')).status).toBe(401);
    });

    it('a remembered session has a cookie with Max-Age, no idle timeout in effect, and ends at its own lifetime', async () => {
      const account = await addAccount({ email: 'remember@example.test', organizationId: orgA, role: 'member' });
      const client = newClient();
      const reply = await signIn(client, account, undefined, true);
      expect(reply.status).toBe(200);
      expect(reply.setCookies()[0]).toMatch(/^marie_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=259200$/u);
      expect(reply.json().session).toMatchObject({ idleTimeoutSeconds: 259_200, remembered: true });
      advance(3000); // far beyond the idle limit of 600 s for a normal session
      const view = await client.get('/api/auth/session');
      expect(view.status).toBe(200);
      expect(view.json().session).toMatchObject({ idleTimeoutSeconds: 259_200, remembered: true });
      // switching the organization keeps the kind and does not re-issue the cookie
      const sessions = (await client.get('/api/auth/sessions')).json().sessions as Array<{ current: boolean; remembered: boolean }>;
      expect(sessions.find((s) => s.current)?.remembered).toBe(true);
      advance(3 * 86_400); // past the lifetime
      expect((await client.get('/api/auth/session')).status).toBe(401);

      // a plain boolean is required
      const first = await newClient().post('/api/auth/sign-in', { email: account.email, password: account.password });
      const bad = await newClient().post('/api/auth/second-factor', { pendingToken: first.json().pendingToken, code: freshCode(account.secret), remember: 'yes' });
      expect(bad.status).toBe(400);
    });

    it('a person chooses the days of "stay signed in"; the installation maximum caps them', async () => {
      const account = await addAccount({ email: 'days@example.test', organizationId: orgA, role: 'member' });
      const client = await signedIn(account);
      const before = (await client.get('/api/auth/session')).json();
      expect(before).toMatchObject({ rememberDays: 3, rememberMaxDays: 3 });

      for (const bad of [0, 4, 1.5, '2', null]) expect((await client.put('/api/auth/remember-days', { days: bad })).status, String(bad)).toBe(400);
      expect((await client.put('/api/auth/remember-days', {})).status).toBe(400);
      expect((await newClient().put('/api/auth/remember-days', { days: 2 })).status).toBe(401);

      const saved = await client.put('/api/auth/remember-days', { days: 2 });
      expect(saved.status).toBe(200);
      expect(saved.json()).toEqual({ rememberDays: 2, rememberMaxDays: 3 });
      expect((await client.get('/api/auth/session')).json()).toMatchObject({ rememberDays: 2, rememberMaxDays: 3 });

      const other = newClient();
      const reply = await signIn(other, account, undefined, true);
      expect(reply.setCookies()[0]).toMatch(/Max-Age=172800$/u);
      expect(reply.json().session).toMatchObject({ idleTimeoutSeconds: 172_800, remembered: true });
      expect(reply.json()).toMatchObject({ rememberDays: 2 });
      // a plain sign-in keeps the normal lifetime
      const plain = await signIn(newClient(), account);
      expect(plain.setCookies()[0]).not.toMatch(/Max-Age/u);

      // a stored value above the maximum (the maximum was lowered later) is capped
      await app.auth.store.setRememberDays(account.userId, 90);
      const capped = await signIn(newClient(), account, undefined, true);
      expect(capped.setCookies()[0]).toMatch(/Max-Age=259200$/u);
      expect(capped.json()).toMatchObject({ rememberDays: 3, rememberMaxDays: 3 });
    });

    describe('themes of a person (ADR-0061)', () => {
      const FOREST = { format: 'marie-theme', version: 1, name: 'Wald', light: { accent: '#1f6b3a', bg: '#faf9f5' }, dark: { accent: '#7fd39a' } };

      it('lists the four built-in themes with their palettes, and nothing chosen at first', async () => {
        const client = await signedIn(await addAccount({ email: 'themes-a@example.test', organizationId: orgA, role: 'member' }));
        expect((await newClient().get('/api/me/themes')).status).toBe(401);
        const reply = await client.get('/api/me/themes');
        expect(reply.status).toBe(200);
        const body = reply.json();
        expect(body.choice).toBeNull();
        expect(body.themes.map((x: { id: string }) => x.id)).toEqual(['builtin:standard', 'builtin:high-contrast', 'builtin:forest', 'builtin:graphite']);
        expect(body.themes[0]).toMatchObject({ builtin: true, name: 'Standard', createdAt: null, contrastProblems: [] });
        expect(body.themes[0].resolved.light.bg).toBe('#fbfaf8');
        expect(body.themes[0].resolved.dark.bg).toBe('#141311');
        expect(body.themes[0].file).toMatchObject({ format: 'marie-theme', version: 1 });
      })

      it('uploads, renames, exports, chooses and deletes an own theme', async () => {
        const client = await signedIn(await addAccount({ email: 'themes-b@example.test', organizationId: orgA, role: 'member' }));
        const made = await client.post('/api/me/themes', FOREST);
        expect(made.status).toBe(201);
        const created = made.json().theme;
        expect(created).toMatchObject({ builtin: false, name: 'Wald', contrastProblems: [] });
        expect(created.resolved.light.accent).toBe('#1f6b3a');
        expect(created.resolved.light.text).toBe('#1d1c1a'); // from the standard palette
        expect(created.file.light).toEqual({ accent: '#1f6b3a', bg: '#faf9f5' });
        const id = created.id as string;

        expect((await client.send('PATCH', `/api/me/themes/${id}`, { name: '  Tannen ' })).json().theme).toMatchObject({ name: 'Tannen', file: { name: 'Tannen' } });
        for (const bad of [{}, { name: '' }, { name: 'x'.repeat(61) }, { name: 5 }]) expect((await client.send('PATCH', `/api/me/themes/${id}`, bad)).status).toBe(400);
        expect((await client.send('PATCH', '/api/me/themes/builtin:forest', { name: 'X' })).json().error.code).toBe('theme_builtin');
        expect((await client.send('PATCH', '/api/me/themes/00000000-0000-4000-8000-000000000000', { name: 'X' })).status).toBe(404);

        const own = await client.get(`/api/me/themes/${id}/export`);
        expect(own.status).toBe(200);
        expect(own.headers['content-disposition']).toContain('filename="tannen.marie-theme.json"');
        expect(JSON.parse(own.body.toString('utf8'))).toMatchObject({ format: 'marie-theme', version: 1, name: 'Tannen', light: { accent: '#1f6b3a', bg: '#faf9f5' } });
        const builtin = await client.get('/api/me/themes/builtin:forest/export');
        expect(builtin.headers['content-disposition']).toContain('filename="forest.marie-theme.json"');
        expect((await client.get('/api/me/themes/builtin%3Agraphite/export')).status).toBe(200);
        expect((await client.get('/api/me/themes/builtin:nope/export')).status).toBe(404);

        expect((await client.put('/api/me/theme-choice', { choice: id })).json()).toEqual({ choice: id });
        expect((await client.get('/api/me/themes')).json().choice).toBe(id);
        expect((await client.put('/api/me/theme-choice', { choice: 'builtin:graphite' })).json()).toEqual({ choice: 'builtin:graphite' });
        expect((await client.put('/api/me/theme-choice', { choice: id })).status).toBe(200);
        expect((await client.send('DELETE', `/api/me/themes/${id}`)).json()).toEqual({ choice: null });
        expect((await client.send('DELETE', `/api/me/themes/${id}`)).status).toBe(404);
        expect((await client.send('DELETE', '/api/me/themes/builtin:standard')).json().error.code).toBe('theme_builtin');
        expect((await client.put('/api/me/theme-choice', { choice: null })).json()).toEqual({ choice: null });
        for (const bad of [{}, { choice: 5 }, { choice: 'builtin:nope' }, { choice: 'nonsense' }, { choice: id }]) {
          expect([400, 404], JSON.stringify(bad)).toContain((await client.put('/api/me/theme-choice', bad)).status);
        }
        expect((await client.get('/api/me/themes')).json().themes).toHaveLength(4);
      })

      it('refuses an invalid file, a file that is hard to read, and the twenty-first theme', async () => {
        const client = await signedIn(await addAccount({ email: 'themes-c@example.test', organizationId: orgA, role: 'member' }));
        const invalid = await client.post('/api/me/themes', { ...FOREST, light: { accent: 'green', gradient: '#000000' } });
        expect(invalid.status).toBe(400);
        expect(invalid.json().error).toMatchObject({ code: 'theme_invalid' });
        expect(invalid.json().error.problems.map((p: { code: string; path: string }) => `${p.code}:${p.path}`).sort()).toEqual(['bad_color:light.accent', 'unknown_key:light.gradient']);

        const pale = await client.post('/api/me/themes', { format: 'marie-theme', version: 1, name: 'Pale', light: { text: '#cccccc' } });
        expect(pale.status).toBe(400);
        expect(pale.json().error.code).toBe('theme_contrast');
        expect(pale.json().error.problems).toContainEqual({ mode: 'light', foreground: 'text', background: 'bg', ratio: 1.53, needed: 4.5 });

        expect((await client.post('/api/me/themes', { name: 'x'.repeat(20_000) })).status).toBeGreaterThanOrEqual(400);
        expect((await client.get('/api/me/themes')).json().themes).toHaveLength(4);

        for (let i = 1; i <= 20; i += 1) expect((await client.post('/api/me/themes', { ...FOREST, name: `Wald ${i}` })).status).toBe(201);
        const over = await client.post('/api/me/themes', FOREST);
        expect(over.status).toBe(400);
        expect(over.json().error).toMatchObject({ code: 'theme_limit', limit: 20 });
      })

      it('never shows or lets one person touch another person\'s theme, and keeps them apart from the organization', async () => {
        const alice = await signedIn(await addAccount({ email: 'themes-d@example.test', organizationId: orgA, role: 'member' }));
        const bob = await signedIn(await addAccount({ email: 'themes-e@example.test', organizationId: orgA, role: 'member' }));
        const id = (await alice.post('/api/me/themes', FOREST)).json().theme.id as string;
        expect((await bob.get('/api/me/themes')).json().themes).toHaveLength(4);
        expect((await bob.get(`/api/me/themes/${id}/export`)).status).toBe(404);
        expect((await bob.send('PATCH', `/api/me/themes/${id}`, { name: 'Mine' })).status).toBe(404);
        expect((await bob.send('DELETE', `/api/me/themes/${id}`)).status).toBe(404);
        expect((await bob.put('/api/me/theme-choice', { choice: id })).status).toBe(404);
        expect((await bob.get('/api/me/themes')).json().choice).toBeNull();
        // still there for the owner of it
        expect((await alice.get('/api/me/themes')).json().themes).toHaveLength(5);
        // a state-changing call needs the app's own headers like every other
        expect((await alice.raw('POST', '/api/me/themes', { headers: { 'content-type': 'application/json' }, body: JSON.stringify(FOREST) })).status).toBe(403);
      })
    });

    it('signs out: the cookie is cleared and the old one is dead', async () => {
      const client = await signedIn(owner);
      const old = client.cookie;
      const out = await client.post('/api/auth/sign-out');
      expect(out.status).toBe(204);
      expect(out.setCookies()[0]).toMatch(/^marie_session=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0/u);
      const replay = newClient();
      replay.cookie = old;
      expect((await replay.get('/api/auth/session')).status).toBe(401);
      expect((await newClient().post('/api/auth/sign-out')).status).toBe(204); // idempotent
    });

    it('lists the sessions and ends one, or all the others', async () => {
      const account = await addAccount({ email: 'multi@example.test', organizationId: orgA, role: 'member' });
      const a = await signedIn(account);
      const b = await signedIn(account);
      const c = await signedIn(account);
      const listed = (await a.get('/api/auth/sessions')).json().sessions as Array<{ id: string; current: boolean; userAgent: string | null; clientAddress: string }>;
      expect(listed).toHaveLength(3);
      expect(listed.filter((s) => s.current)).toHaveLength(1);
      expect(listed.find((s) => s.current)?.clientAddress).toBe(a.address);
      const bId = ((await b.get('/api/auth/sessions')).json().sessions as typeof listed).find((s) => s.current)?.id as string;
      expect((await a.send('DELETE', `/api/auth/sessions/${bId}`)).status).toBe(200);
      expect((await b.get('/api/auth/session')).status).toBe(401);
      expect((await a.send('DELETE', `/api/auth/sessions/${bId}`)).json().error.reason).toBe('unknown_session');
      // the session of somebody else cannot be ended
      const foreign = ((await (await signedIn(owner)).get('/api/auth/sessions')).json().sessions as typeof listed)[0]?.id as string;
      expect((await a.send('DELETE', `/api/auth/sessions/${foreign}`)).status).toBe(404);
      expect((await a.send('DELETE', '/api/auth/sessions')).json()).toEqual({ ended: 1 });
      expect((await c.get('/api/auth/session')).status).toBe(401);
      expect((await a.get('/api/auth/session')).status).toBe(200);
    });

    it('switches the organization of a user with several, and only to one they belong to', async () => {
      const account = await addAccount({ email: 'two-orgs@example.test', organizationId: orgA, role: 'owner' });
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'advisor_reads')`, [orgB, account.userId]);
      const client = await signedIn(account);
      const session = (await client.get('/api/auth/session')).json();
      expect(session.organizations.map((o: { name: string }) => o.name)).toEqual(['Alpha GmbH', 'Beta KG']);
      expect(session.organization.id).toBe(orgA);
      const switched = await client.post('/api/auth/organization', { organizationId: orgB });
      expect(switched.status).toBe(200);
      expect(switched.json().organization).toMatchObject({ id: orgB, role: 'advisor_reads' });
      expect(switched.json().scopes).not.toContain('ledger:post');
      expect((await client.post('/api/auth/organization', { organizationId: '00000000-0000-7000-8000-00000000dead' })).json().error.reason).toBe('not_a_member');
      expect((await client.get('/api/auth/session')).json().organization.id).toBe(orgB);
    });
  });

  describe('credentials', () => {
    it('changes the password with the current password and a fresh code, ends the other sessions, and keeps this one', async () => {
      const account = await addAccount({ email: 'change@example.test', organizationId: orgA, role: 'member' });
      const here = await signedIn(account);
      const elsewhere = await signedIn(account);
      const change = (body: Record<string, unknown>) => here.post('/api/auth/password', body);
      const next = `new-${randomBytes(9).toString('hex')}`;
      expect((await change({ currentPassword: 'wrong', newPassword: next, code: freshCode(account.secret) })).json().error.reason).toBe('reauthentication_failed');
      expect((await change({ currentPassword: account.password, newPassword: next, code: '000000' })).json().error.reason).toBe('reauthentication_failed');
      expect((await change({ currentPassword: account.password, newPassword: 'short', code: freshCode(account.secret) })).json().error).toMatchObject({ reason: 'invalid_password', code: 'too_short' });
      const done = await change({ currentPassword: account.password, newPassword: next, code: freshCode(account.secret) });
      expect(done.status).toBe(200);
      expect(done.json()).toEqual({ endedSessions: 1 });
      expect((await elsewhere.get('/api/auth/session')).status).toBe(401);
      expect((await here.get('/api/auth/session')).status).toBe(200);
      expect((await newClient().post('/api/auth/sign-in', { email: account.email, password: account.password })).status).toBe(401);
      expect((await newClient().post('/api/auth/sign-in', { email: account.email, password: next })).status).toBe(200);
      // a session of someone who is not signed in cannot do it at all
      expect((await newClient().post('/api/auth/password', {})).status).toBe(401);
    });

    it('re-enrols the authenticator: the old one works until the new one is confirmed, then it does not', async () => {
      const account = await addAccount({ email: 'reenrol@example.test', organizationId: orgA, role: 'member' });
      const here = await signedIn(account);
      const elsewhere = await signedIn(account);
      expect((await here.post('/api/auth/totp/begin', { currentPassword: 'wrong', code: freshCode(account.secret) })).status).toBe(403);
      const begin = await here.post('/api/auth/totp/begin', { currentPassword: account.password, code: freshCode(account.secret) });
      expect(begin.status).toBe(200);
      const fresh = base32Decode(begin.json().secret);
      expect(begin.json().otpauthUri).toContain(`secret=${begin.json().secret}`);
      // still the old secret for signing in
      expect((await signedIn(account)).cookie).toBeDefined();
      // a code of the new secret that is not confirmed yet does not sign anybody in
      expect((await signIn(newClient(), { ...account, secret: fresh })).status).toBe(401);
      expect((await here.post('/api/auth/totp/confirm', { code: '000000' })).json().error.reason).toBe('invalid_code');
      advance(30);
      const confirmed = await here.post('/api/auth/totp/confirm', { code: totp(fresh, now) });
      expect(confirmed.status).toBe(200);
      expect(confirmed.json().recoveryCodes).toHaveLength(10);
      expect((await elsewhere.get('/api/auth/session')).status).toBe(401);
      expect((await signIn(newClient(), account)).status).toBe(401); // the old secret is gone
      expect((await signIn(newClient(), { ...account, secret: fresh })).status).toBe(200);
      // the old recovery codes stopped working with the new set
      expect((await signIn(newClient(), account, account.recoveryCodes[0])).status).toBe(401);
    });

    it('lets the operator reset a locked-out user with the owner role: new password, new authenticator, new recovery codes, sessions ended, throttling cleared', async () => {
      const account = await addAccount({ email: 'locked-out@example.test', organizationId: orgA, role: 'member' });
      const open = await signedIn(account);
      const attacker = newClient();
      for (let attempt = 0; attempt < 7; attempt += 1) await attacker.post('/api/auth/sign-in', { email: account.email, password: 'wrong-password-123' });
      expect((await attacker.post('/api/auth/sign-in', { email: account.email, password: account.password })).status).toBe(429);

      // the application role cannot do it: it has no access to the tables, and the function is not for it either
      await expect(t.app.query(`SELECT auth_credential_replace('00000000-0000-7000-8000-00000000dead', 'x', 'x', now())`)).rejects.toThrow();
      await expect(resetCredentials(t.ownerPool(), 'nobody@example.test', { box: KEY, now })).rejects.toBeInstanceOf(UnknownUserError);
      const reset = await resetCredentials(t.ownerPool(), account.email.toUpperCase(), { box: KEY, now });
      expect(reset.recoveryCodes).toHaveLength(10);
      expect(reset.otpauthUri).toContain(`secret=${reset.totpSecret}`);

      expect((await open.get('/api/auth/session')).status).toBe(401);
      expect((await newClient().post('/api/auth/sign-in', { email: account.email, password: account.password })).status).toBe(401); // the old password
      const fresh = { ...account, password: reset.password, secret: base32Decode(reset.totpSecret) };
      expect((await signIn(attacker, fresh)).status).toBe(200); // not blocked any more, the new credentials work
      expect((await signIn(newClient(), fresh, reset.recoveryCodes[0])).status).toBe(200);
      expect((await signIn(newClient(), fresh, reset.recoveryCodes[0])).status).toBe(401);
    });

    it('creates new recovery codes only with the password and a fresh code', async () => {
      const account = await addAccount({ email: 'codes@example.test', organizationId: orgA, role: 'member' });
      const client = await signedIn(account);
      expect((await client.post('/api/auth/recovery-codes', { currentPassword: account.password, code: '111111' })).status).toBe(403);
      const issued = await client.post('/api/auth/recovery-codes', { currentPassword: account.password, code: freshCode(account.secret) });
      expect(issued.json().recoveryCodes).toHaveLength(10);
      expect(new Set(issued.json().recoveryCodes).size).toBe(10);
    });
  });

  describe('commands through HTTP', () => {
    let client: Client;
    beforeAll(async () => {
      client = await signedIn(owner);
    });
    const call = (name: string, input: unknown = {}) => client.post(`/api/commands/${name}`, input);

    it('lists the commands with their schemas, risk and scope, deterministic and versioned', async () => {
      const first = await client.get('/api/commands');
      expect(first.status).toBe(200);
      const catalog = first.json();
      expect(catalog.version).toBe(first.headers['etag']?.toString().replaceAll('"', ''));
      expect(catalog.commands.length).toBeGreaterThan(30);
      const post = catalog.commands.find((c: { name: string }) => c.name === 'journal.post');
      expect(post).toMatchObject({ scope: 'ledger:post', risk: 'book', inverse: 'journal.reverse', input: { type: 'object' }, output: { type: 'object' } });
      expect((await client.get('/api/commands')).body.equals(first.body)).toBe(true);
      const cached = await client.send('GET', '/api/commands', undefined, { 'if-none-match': first.headers['etag'] as string });
      expect(cached.status).toBe(304);
      expect((await newClient().get('/api/commands')).status).toBe(401);
    });

    it('installs the chart, sets the tax profile, records an expense, posts it and computes the VAT return', async () => {
      const chart = await call('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-01-01'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      expect(chart.status).toBe(200);
      const profile = await call('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net' });
      expect(profile.status).toBe(200);
      expect(profile.headers['x-marie-audit-seq']).toBeDefined();

      const accounts = (await call('account.list')).json().accounts as Array<{ id: string; templateKey: string | null }>;
      const supplies = accounts.find((account) => account.templateKey === 'AT:ea.office_supplies')?.id;
      const booked = await call('booking.record_expense', {
        paymentDate: '2026-04-15',
        paymentAccount: 'bank',
        description: 'Printer paper',
        lines: [{ accountId: supplies, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      });
      expect(booked.status).toBe(200);
      const posted = await call('journal.post', { id: booked.json().entry.id });
      expect(posted.status).toBe(200);
      expect(posted.json()).toMatchObject({ status: 'posted' });

      const vat = await call('vat_return.compute', { period: { kind: 'month', year: 2026, month: 4 } });
      expect(vat.status).toBe(200);
      const amounts = (vat.json().lines as Array<{ lineKey: string; amount: number }>).map((line) => line.amount);
      expect(amounts).toContain(20_00); // the input tax of the expense
      expect(vat.json().problems).toEqual([]);

      // the same chain is audited as the human, on the channel ui
      const audit = await t.admin.query<{ command: string; actor_type: string; entry: { channel: string } }>(
        `SELECT command, actor_type, entry FROM audit_event WHERE organization_id = $1 AND command = 'journal.post'`,
        [orgA],
      );
      expect(audit.rows[0]).toMatchObject({ actor_type: 'user', entry: { channel: 'ui' } });
      expect((await call('audit.verify')).json()).toMatchObject({ intact: true });
    });

    it('maps the rejections to stable codes: 400, 404, 422', async () => {
      const invalid = await call('journal.post', { id: 'not-a-uuid' });
      expect(invalid.status).toBe(400);
      expect(invalid.json().error).toMatchObject({ reason: 'invalid_input' });
      const unknown = await call('nothing.here');
      expect([unknown.status, unknown.json().error.reason]).toEqual([404, 'unknown_command']);
      const missing = await call('journal.post', { id: '00000000-0000-7000-8000-00000000dead' });
      expect(missing.status).toBe(422);
      expect(missing.json().error).toMatchObject({ reason: 'domain_error', code: expect.any(String), message: expect.any(String) });
      expect((await newClient().post('/api/commands/account.list')).status).toBe(401);
      // a path that is not a command name never reaches the executor
      expect((await client.post('/api/commands/..%2Fetc')).status).toBe(404);
    });

    it('reports an unexpected error with a reference, and writes the detail to the operator log under the same reference', async () => {
      const spy = vi.spyOn(app.executor, 'execute').mockRejectedValueOnce(new TypeError('relation "filing" does not exist'));
      const before = lines.length;
      const reply = await call('account.list');
      spy.mockRestore();
      expect(reply.status).toBe(500);
      const { error } = reply.json();
      expect(error).toMatchObject({ reason: 'internal_error', ref: expect.stringMatching(/^[0-9a-f]{8}$/u) });
      expect(reply.body.toString()).not.toMatch(/relation|filing|TypeError|at /u);
      const entry = lines.slice(before).find((line) => line.includes(`ref ${error.ref}`));
      expect(entry).toContain('command account.list');
      expect(entry).toContain('TypeError: relation "filing" does not exist');
    });

    it('lists, approves and declines the pending actions of agents that act for the signed-in user, and nobody else', async () => {
      const entryId = (
        await call('booking.record_expense', {
          paymentDate: '2026-04-16',
          paymentAccount: 'cash',
          description: 'Held',
          lines: [{ accountId: ((await call('account.list')).json().accounts as Array<{ id: string; templateKey: string | null }>).find((a) => a.templateKey === 'AT:ea.office_supplies')?.id, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }],
        })
      ).json().entry.id as string;
      const grantId = '00000000-0000-7000-8000-0000000000a1';
      await t.admin.query(
        `INSERT INTO agent_grant (id, organization_id, client_id, client_name, granted_by_user_id, scopes)
         VALUES ($1, $2, 'agent-1', 'Agent 1', $3, $4)`,
        [grantId, orgA, owner.userId, ['ledger:post', 'ledger:read']],
      );
      const agent = { type: 'agent' as const, id: 'agent-1', onBehalfOfUserId: owner.userId, grantId, scopes: new Set(['ledger:post', 'ledger:read']) };
      const held = await app.executor.execute('journal.post', { id: entryId }, { actor: agent, channel: 'mcp', organizationId: orgA, now });
      expect(held.status).toBe('confirmation_required');
      const pendingId = (held as { pendingActionId: string }).pendingActionId;
      const stranger = await app.executor.execute('journal.post', { id: entryId }, { actor: { ...agent, onBehalfOfUserId: ownerB.userId }, channel: 'mcp', organizationId: orgA, now });
      const strangerId = (stranger as { pendingActionId: string }).pendingActionId;

      const listed = (await client.get('/api/pending-actions')).json().pendingActions as Array<{ id: string; command: string; requestedBy: { id: string } }>;
      expect(listed.map((action) => action.id)).toEqual([pendingId]);
      expect(listed[0]).toMatchObject({ command: 'journal.post', requestedBy: { type: 'agent', id: 'agent-1' }, status: 'pending', reason: null, declineNote: null });
      expect((await client.post(`/api/pending-actions/${strangerId}/approve`)).json().error.reason).toBe('not_allowed_to_decide');
      expect((await client.post('/api/pending-actions/00000000-0000-7000-8000-00000000dead/approve')).status).toBe(404);

      const approved = await client.post(`/api/pending-actions/${pendingId}/approve`);
      expect(approved.status).toBe(200);
      expect(approved.json()).toMatchObject({ status: 'posted' });
      expect((await client.post(`/api/pending-actions/${pendingId}/approve`)).status).toBe(409);
      expect((await client.post(`/api/pending-actions/${pendingId}/decline`)).json().error.reason).toBe('not_pending');
      const declinedFirst = await app.executor.execute('journal.reverse', { id: entryId }, { actor: agent, channel: 'mcp', organizationId: orgA, now });
      if (declinedFirst.status === 'confirmation_required') {
        const declined = await client.post(`/api/pending-actions/${declinedFirst.pendingActionId}/decline`);
        expect(declined.json()).toEqual({ status: 'declined', pendingActionId: declinedFirst.pendingActionId });

        // The history: decisions of agents that act for this user only, newest decision first, paged by a stable cursor.
        const page1 = (await client.get('/api/pending-actions?status=decided&limit=1')).json();
        expect(page1.pendingActions.map((action: { id: string }) => action.id)).toEqual([declinedFirst.pendingActionId]);
        expect(page1.pendingActions[0]).toMatchObject({ status: 'rejected', decidedByUserId: owner.userId });
        expect(page1.nextBefore).toEqual(expect.stringContaining('|'));
        const page2 = (await client.get(`/api/pending-actions?status=decided&limit=1&before=${encodeURIComponent(page1.nextBefore)}`)).json();
        expect(page2.pendingActions.map((action: { id: string }) => action.id)).toEqual([pendingId]);
        expect(page2.pendingActions[0]).toMatchObject({ status: 'approved', decidedByUserId: owner.userId });
        expect(page2.nextBefore).toBeNull();
        // The other user's held action is not in anyone else's history, and a filter by one outcome works.
        expect(((await client.get('/api/pending-actions?status=approved')).json().pendingActions as unknown[]).length).toBe(1);
        expect(((await client.get('/api/pending-actions?status=rejected')).json().pendingActions as unknown[]).length).toBe(1);
      }
    });

    it('gives the reason of the agent and takes a note with a decline', async () => {
      const agent = { type: 'agent' as const, id: 'agent-1', onBehalfOfUserId: owner.userId, grantId: '00000000-0000-7000-8000-0000000000a1', scopes: new Set(['ledger:post', 'ledger:read']) };
      const accounts = (await call('account.list')).json().accounts as Array<{ id: string; templateKey: string | null }>;
      const entryId = (
        await call('booking.record_expense', {
          paymentDate: '2026-04-17',
          paymentAccount: 'cash',
          description: 'Noted',
          lines: [{ accountId: accounts.find((a) => a.templateKey === 'AT:ea.office_supplies')?.id, taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }],
        })
      ).json().entry.id as string;
      const held = await app.executor.execute('journal.post', { id: entryId }, { actor: agent, channel: 'mcp', organizationId: orgA, now }, { approvalReason: 'the till receipt' });
      const id = (held as { pendingActionId: string }).pendingActionId;
      expect((await client.post(`/api/pending-actions/${id}/decline`, { note: 5 })).json().error.reason).toBe('invalid_input');
      expect((await client.post(`/api/pending-actions/${id}/decline`, { note: 'a'.repeat(501) })).status).toBe(400);
      expect((await client.post(`/api/pending-actions/${id}/decline`, { note: 'not this one' })).status).toBe(200);
      const rejected = (await client.get('/api/pending-actions?status=rejected')).json().pendingActions as Array<{ id: string }>;
      expect(rejected.find((action) => action.id === id)).toMatchObject({ reason: 'the till receipt', declineNote: 'not this one' });
    });
  });

  describe('roles', () => {
    it('keeps a read-only accountant from changing anything, and shows only what they may call', async () => {
      // an advisor comes in without agents (the switch of the membership is off): no agent scopes, no approvals
      const accountant = await addAccount({ email: 'accountant@example.test', organizationId: orgA, role: 'advisor_reads', agentsAllowed: false });
      const client = await signedIn(accountant);
      const session = (await client.get('/api/auth/session')).json();
      expect(session.organization).toMatchObject({ role: 'advisor_reads', agentsAllowed: false });
      expect(session.scopes).toEqual(['audit:read', 'bank:read', 'booking_file:write', 'contacts:read', 'estimates:read', 'files:read', 'handover:export', 'import:read', 'inquiries:read', 'inquiries:write', 'invoices:read', 'items:read', 'ledger:read', 'receipts:read']);
      expect((await client.post('/api/commands/account.list')).status).toBe(200);
      const catalog = (await client.get('/api/commands')).json();
      // only taking part in inquiries, and the chart of the advisor's own office for the booking file (ADR-0080: no change of the books), changes anything for an advisor who reads
      expect(catalog.commands.filter((command: { risk: string; name: string }) => command.risk !== 'read').map((command: { name: string }) => command.name).filter((name: string) => !name.startsWith('inquiry.'))).toEqual(['booking_file.assign', 'booking_file.set_chart']);
      expect((await client.post('/api/commands/agent.list_grants')).status).toBe(403);

      const post = await client.post('/api/commands/journal.post', { id: '00000000-0000-7000-8000-00000000dead' });
      expect([post.status, post.json().error.reason]).toEqual([403, 'forbidden']);
      expect((await client.post('/api/commands/account.create', { key: 'x', name: 'X', kind: 'asset' })).status).toBe(403);
      expect((await client.post('/api/commands/tax_profile.set', {})).status).toBe(403);
      expect((await client.upload(samplePdf('accountant') as Buffer)).status).toBe(403);
      expect((await client.get('/api/pending-actions')).status).toBe(403);
      expect((await client.post('/api/commands/file_access.list')).status).toBe(403);
      // reads that cover documents are allowed
      expect((await client.post('/api/commands/receipt.list')).status).toBe(200);
    });

    it('lets an advisor who reads ask a question and the owner answer it, and the advisor set it done, over the API', async () => {
      const advisor = await signedIn(await addAccount({ email: 'inquiry-advisor@example.test', organizationId: orgA, role: 'advisor_reads', agentsAllowed: false, name: 'Berta Beraterin' }));
      // The test clock stands in April 2026, the memberships were made now: unread counts posts sent since the membership began.
      await t.admin.query(`UPDATE membership SET created_at = '2026-01-01T00:00:00Z' WHERE organization_id = $1`, [orgA]);
      const ownerClient = await signedIn(owner);
      const asked = await advisor.post('/api/commands/inquiry.ask', { text: 'Fehlt zur Reise im Mai ein Beleg?' });
      expect(asked.status).toBe(200);
      const inquiryId = asked.json().inquiryId as string;
      expect(asked.json()).toMatchObject({ state: 'sent', number: 1 });
      // the owner has it unread, answers, and the advisor sees the answer; the book commands stay shut
      expect((await ownerClient.post('/api/commands/inquiry.counts', {})).json()).toEqual({ unreadInquiries: 1, waiting: 1 });
      const listed = (await ownerClient.post('/api/commands/inquiry.list', { state: 'open' })).json().inquiries as Array<Record<string, any>>;
      expect(listed).toEqual([expect.objectContaining({ id: inquiryId, askingSide: 'advisor', askedBy: expect.objectContaining({ name: 'inquiry-advisor@example.test' }), unread: 1, subject: null })]);
      expect((await ownerClient.post('/api/commands/inquiry.mark_read', { inquiryId })).json()).toEqual({ inquiryId, seenNumber: 1 });
      expect((await ownerClient.post('/api/commands/inquiry.post', { inquiryId, text: 'Ja, ich lade ihn hoch.' })).json()).toMatchObject({ state: 'sent', number: 2 });
      const read = (await advisor.post('/api/commands/inquiry.get', { id: inquiryId })).json();
      expect(read.inquiry).toMatchObject({ state: 'answered', postCount: 2, unread: 1 });
      expect(read.posts.map((post: Record<string, any>) => [post.authorName, post.side, post.text])).toEqual([
        ['inquiry-advisor@example.test', 'advisor', 'Fehlt zur Reise im Mai ein Beleg?'],
        ['Olga Owner', 'organization', 'Ja, ich lade ihn hoch.'],
      ]);
      expect((await advisor.post('/api/commands/inquiry.set_done', { inquiryId })).json()).toEqual({ inquiryId, state: 'done' });
      expect((await advisor.post('/api/commands/inquiry.get', { id: inquiryId })).json().inquiry.state).toBe('done');
      expect((await advisor.post('/api/commands/journal.post', { id: '00000000-0000-7000-8000-00000000dead' })).status).toBe(403);
      // the log knows the commands, not the text
      const audit = await t.admin.query(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command LIKE 'inquiry.%'`, [orgA]);
      expect(audit.rows.length).toBeGreaterThanOrEqual(4);
      expect(audit.rows.every((row: { entry: string }) => !row.entry.includes('Beleg') && !row.entry.includes('hoch'))).toBe(true);
    });

    it('lets an advisor with agents switched on use approvals like a member, and keeps the owner-only commands out of reach of every advisor', async () => {
      const reader = await signedIn(await addAccount({ email: 'agents-on@example.test', organizationId: orgA, role: 'advisor_reads', agentsAllowed: true }));
      expect((await reader.get('/api/pending-actions')).status).toBe(200);
      expect((await reader.get('/api/auth/session')).json().scopes).toEqual(expect.arrayContaining(['agents:read', 'agents:write']));
      for (const name of ['member.list', 'member.invite', 'member.end']) expect((await reader.post(`/api/commands/${name}`, {})).status, name).toBe(403);
    });

    it('lets an advisor who books capture receipts and draft entries, and refuses everything that issues, sends or changes the organization', async () => {
      const books = await signedIn(await addAccount({ email: 'books@example.test', organizationId: orgA, role: 'advisor_books', agentsAllowed: false }));
      const session = (await books.get('/api/auth/session')).json();
      expect(session.organization.role).toBe('advisor_books');
      expect(session.scopes).toEqual(expect.arrayContaining(['ledger:write', 'ledger:post', 'filings:write', 'receipts:write', 'bank:write', 'contacts:write']));
      expect(session.scopes).not.toEqual(expect.arrayContaining(['invoices:issue']));
      // allowed: the upload gets past the scope check (an empty file is what is wrong), an entry draft is tried (400: the empty input is wrong, not the caller)
      const captured = await books.upload(Buffer.alloc(0), 'advisor.pdf');
      expect([captured.status, captured.json().error.reason]).toEqual([400, 'empty_file']);
      expect((await books.post('/api/commands/journal.draft.create', {})).status).toBe(400);
      expect((await books.post('/api/commands/receipt.list')).status).toBe(200);
      // refused
      for (const name of ['invoice.issue', 'invoice.draft.create', 'bank_connection.start', 'document.send', 'organization_profile.set', 'import.start_run', 'mail_settings.set', 'member.invite', 'agent.list_grants']) {
        const reply = await books.post(`/api/commands/${name}`, {});
        expect([name, reply.status, reply.json().error.reason]).toEqual([name, 403, 'forbidden']);
      }
      expect((await books.get('/api/pending-actions')).status).toBe(403);
    });

    it('lets members do everything but read the file access log', async () => {
      const member = await addAccount({ email: 'member@example.test', organizationId: orgA, role: 'member' });
      const client = await signedIn(member);
      expect((await client.post('/api/commands/account.list')).status).toBe(200);
      expect((await client.post('/api/commands/file_access.list')).status).toBe(403);
      expect((await client.post('/api/commands/journal.draft.create', {})).status).toBe(400); // allowed to try
    });

    it('keeps the mail server settings from a read-only accountant and from a member, and never shows the password', async () => {
      const settings = { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@example.test', password: 'http-geheim', fromName: 'Alpha', fromAddress: 'office@example.test', bccSelf: false };
      const accountant = await signedIn(await addAccount({ email: 'mail-accountant@example.test', organizationId: orgA, role: 'advisor_reads' }));
      const member = await signedIn(await addAccount({ email: 'mail-member@example.test', organizationId: orgA, role: 'member' }));
      for (const [who, client] of [['accountant', accountant], ['member', member]] as const) {
        for (const [name, body] of [['mail_settings.get', {}], ['mail_settings.set', settings], ['mail_settings.test', { to: 'x@example.com' }]] as const) {
          const reply = await client.post(`/api/commands/${name}`, body);
          expect([who, name, reply.status, reply.json().error?.reason]).toEqual([who, name, 403, 'forbidden']);
        }
        expect((await client.get('/api/auth/session')).json().scopes, who).not.toContain('mail_settings:write');
        expect((await client.get('/api/commands')).json().commands.map((command: { name: string }) => command.name), who).not.toContain('mail_settings.set');
      }
      expect((await accountant.post('/api/commands/document.send', { id: '00000000-0000-7000-8000-00000000dead', to: ['x@example.com'] })).status).toBe(403);

      const ownerClient = await signedIn(owner);
      const saved = await ownerClient.post('/api/commands/mail_settings.set', settings);
      expect(saved.status).toBe(200);
      expect(saved.json()).toMatchObject({ passwordSet: true, configured: true, host: 'smtp.example.com' });
      expect(saved.body.toString()).not.toContain('http-geheim');
      expect((await ownerClient.post('/api/commands/mail_settings.get', {})).body.toString()).not.toContain('http-geheim');
      const stored = await t.admin.query(`SELECT to_jsonb(m)::text AS row FROM mail_settings m WHERE organization_id = $1`, [orgA]);
      expect(stored.rows[0].row).not.toContain('http-geheim');
      const audit = await t.admin.query(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command = 'mail_settings.set'`, [orgA]);
      expect(audit.rows.length).toBeGreaterThan(0);
      expect(audit.rows.every((row: { entry: string }) => !row.entry.includes('http-geheim'))).toBe(true);
    });
  });

  describe('bytes', () => {
    let client: Client;
    const pdf = Buffer.from(samplePdf('upload-test'));
    let receiptId: string;
    let fileId: string;
    beforeAll(async () => {
      client = await signedIn(owner);
    });

    it('uploads a file as the raw body, like receipt.capture: same command, same audit, channel ui', async () => {
      const reply = await client.upload(pdf, 'Rechnung Äpfel.pdf');
      expect(reply.status).toBe(201);
      const out = reply.json();
      expect(out).toMatchObject({ created: true, duplicateOf: null, receipt: { status: 'inbox', files: [{ mimeType: 'application/pdf', source: 'upload', originalName: 'Rechnung Äpfel.pdf', size: pdf.length }] } });
      receiptId = out.receipt.id;
      fileId = out.receipt.files[0].id;
      const audit = await t.admin.query<{ entry: { channel: string; actorType: string; input: Record<string, unknown> } }>(
        `SELECT entry FROM audit_event WHERE organization_id = $1 AND command = 'receipt.capture'`,
        [orgA],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]?.entry).toMatchObject({ channel: 'ui', actorType: 'user', input: { fileName: 'Rechnung Äpfel.pdf', size: pdf.length } });
      expect(JSON.stringify(audit.rows[0]?.entry)).not.toContain(pdf.toString('base64').slice(0, 30)); // the document is not copied into the audit log

      const again = await client.upload(pdf, 'again.pdf');
      expect(again.status).toBe(200);
      expect(again.json()).toMatchObject({ created: false, duplicateOf: receiptId });
      const asDraft = await client.upload(Buffer.from(samplePng(5)), 'till.png', '?kind=till_receipt');
      expect(asDraft.json().receipt.kind).toBe('till_receipt');

      // the hint of the person travels in a header (percent-encoded), never in the address; the audit log keeps only that there was one
      const hinted = await client.raw('POST', '/api/files/receipts', {
        headers: { origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'application/octet-stream', 'x-marie-file-name': 'h.pdf', 'x-marie-extraction-hint': encodeURIComponent(' Tankrechnung Firmenauto Ä ') },
        body: Buffer.from(samplePdf('hinted')),
      });
      expect([hinted.status, hinted.json().receipt.extractionHint]).toEqual([201, 'Tankrechnung Firmenauto Ä']);
      const tooLong = await client.raw('POST', '/api/files/receipts', {
        headers: { origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'application/octet-stream', 'x-marie-file-name': 'h2.pdf', 'x-marie-extraction-hint': 'x'.repeat(201) },
        body: Buffer.from(samplePdf('hinted2')),
      });
      expect([tooLong.status, tooLong.json().error.reason]).toEqual([400, 'invalid_input']);
      expect((await client.upload(Buffer.from(samplePdf('later')), 'later.pdf', '?read=later')).status).toBe(201);
      expect((await client.upload(Buffer.from(samplePdf('pages')), 'pages.pdf', '?read=pages')).status).toBe(201);
      expect((await client.upload(Buffer.from(samplePdf('later2')), 'later2.pdf', '?read=never')).status).toBe(400);
    });

    it('refuses what it should: nobody signed in, a form, an empty or hostile file, and too many bytes', async () => {
      expect((await newClient().upload(pdf)).status).toBe(401);
      const form = await client.raw('POST', '/api/files/receipts', { headers: { origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'multipart/form-data; boundary=x', 'x-marie-file-name': 'a.pdf' }, body: '--x--' });
      expect([form.status, form.json().error.reason]).toEqual([415, 'unsupported_media_type']);
      const empty = await client.upload(Buffer.alloc(0));
      expect([empty.status, empty.json().error.reason]).toEqual([400, 'empty_file']);
      const hostile = await client.upload(Buffer.from('<html><script>alert(1)</script></html>'), 'invoice.pdf');
      expect([hostile.status, hostile.json().error]).toEqual([422, expect.objectContaining({ reason: 'domain_error', code: 'unsupported_file_type' })]);
      const big = await client.upload(Buffer.concat([Buffer.from(samplePdf('big')), Buffer.alloc(MAX_FILE)]));
      expect([big.status, big.json().error.reason]).toEqual([413, 'payload_too_large']);
      const badKind = await client.upload(Buffer.from(samplePdf('badkind')), 'a.pdf', '?kind=bogus');
      expect([badKind.status, badKind.json().error.reason]).toEqual([400, 'invalid_input']);
      const accountant = await addAccount({ email: 'upload-ro@example.test', organizationId: orgA, role: 'advisor_reads' });
      const ro = await signedIn(accountant);
      expect((await ro.upload(Buffer.from(samplePdf('ro')), 'ro.pdf')).status).toBe(403);
      // a body that lies about its length (chunked, no Content-Length) is cut off while it streams
      const chunked = await new Promise<number>((resolve) => {
        const url = new URL(client.origin);
        const req = request({ host: url.hostname, port: url.port, method: 'POST', path: '/api/files/receipts', headers: { cookie: client.cookie as string, origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'application/octet-stream', 'x-forwarded-for': client.address, 'transfer-encoding': 'chunked' } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', () => resolve(413));
        req.write(Buffer.from(samplePdf('chunk')));
        req.write(Buffer.alloc(MAX_FILE));
        req.end();
      });
      expect(chunked).toBe(413);
    });

    it('downloads a stored file with safe headers, and writes every read to the access log in the same transaction', async () => {
      const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n as number;
      const reply = await client.get(`/api/files/${fileId}`);
      expect(reply.status).toBe(200);
      expect(reply.body.equals(pdf)).toBe(true);
      expect(reply.headers).toMatchObject({
        'content-type': 'application/pdf',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
      });
      expect(String(reply.headers['content-disposition'])).toMatch(/^inline; filename="Rechnung _pfel\.pdf"; filename\*=UTF-8''Rechnung%20%C3%84pfel\.pdf$/u);
      expect(reply.headers['cache-control']).toBe('private, no-store');
      const log = await t.admin.query(`SELECT * FROM file_access_log WHERE organization_id = $1 ORDER BY id DESC LIMIT 1`, [orgA]);
      expect(log.rowCount).toBe(1);
      expect(log.rows[0]).toMatchObject({ organization_id: orgA, actor_type: 'user', actor_id: owner.userId, channel: 'ui', file_id: fileId, receipt_id: receiptId });
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n).toBe(before + 1);

      const base = Buffer.from(samplePdf('multi-chunk'));
      const large = Buffer.concat([base, Buffer.alloc(Math.max(0, MAX_FILE - base.length - 512), 0x20)]);
      const uploadedLarge = await client.upload(large, 'large.pdf');
      expect(uploadedLarge.status).toBe(201);
      const largeId = uploadedLarge.json().receipt.files[0].id as string;
      const downloadedLarge = await client.get(`/api/files/${largeId}`);
      expect(downloadedLarge.status).toBe(200);
      expect(downloadedLarge.body.equals(large)).toBe(true);
    });

    it('serves PNG inline and XML as an attachment, always with the type decided from the bytes', async () => {
      const png = (await client.upload(Buffer.from(samplePng(9)), 'scan.png')).json().receipt.files[0].id as string;
      const xml = (await client.upload(Buffer.from(sampleXml('x')), 'e-invoice.xml')).json().receipt.files[0].id as string;
      const pngReply = await client.get(`/api/files/${png}`);
      expect([pngReply.headers['content-type'], String(pngReply.headers['content-disposition']).startsWith('inline;')]).toEqual(['image/png', true]);
      const xmlReply = await client.get(`/api/files/${xml}`);
      expect(xmlReply.headers['content-type']).toBe('application/xml');
      expect(String(xmlReply.headers['content-disposition'])).toMatch(/^attachment;/u);
      expect(xmlReply.headers['content-security-policy']).toContain('sandbox');
      expect(xmlReply.headers['x-content-type-options']).toBe('nosniff');
    });

    it('serves the PDF of an archived invoice, logs the read against it and names it in the access log', async () => {
      const original = Buffer.from(samplePdf('archived'));
      const written = await client.post('/api/commands/archived_invoice.import', {
        sourceSystem: 'sevdesk', sourceId: '4711', number: 'RE-2019-0007', sourceType: 'RE', contactId: null, customerName: 'Alt Kunde GmbH', buyerAddress: null,
        issueDate: '2025-03-01', serviceFrom: null, serviceTo: null, dueDate: null, currency: 'EUR', netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000,
        headerText: null, footerText: null, lines: [], entryIds: [], relatesTo: '2025-03-01', pdfBase64: original.toString('base64'),
      });
      expect(written.status).toBe(200);
      const archivedId = written.json().id as string;
      const file = (await client.post('/api/commands/archived_invoice.get', { id: archivedId })).json().invoice.fileId as string;

      const viewed = await client.get(`/api/files/${file}`);
      expect([viewed.status, viewed.headers['content-type'], viewed.body.equals(original)]).toEqual([200, 'application/pdf', true]);
      const downloaded = await client.get(`/api/files/${file}?download=1`);
      expect(String(downloaded.headers['content-disposition'])).toMatch(/^attachment; filename="RE-2019-0007\.pdf"/u);

      const listed = (await client.post('/api/commands/file_access.list', { subject: 'archived_invoice' })).json().entries as Record<string, unknown>[];
      expect(listed.map((entry) => [entry['kind'], entry['archivedInvoiceId'], entry['documentNumber'], entry['documentId'], entry['receiptId']])).toEqual([
        ['download', archivedId, 'RE-2019-0007', null, null],
        ['view', archivedId, 'RE-2019-0007', null, null],
      ]);
      expect((await client.post('/api/commands/file_access.list', { archivedInvoiceId: archivedId })).json().entries).toHaveLength(2);
      expect((await client.post('/api/commands/file_access.list', { subject: 'document' })).json().entries).toEqual([]);
    });

    it('uploads a bank statement as the raw body: its own route, the statement owns the file, reads are logged against it, nothing lands in the receipt inbox', async () => {
      await client.post('/api/commands/chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-01-01'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      const account = (await client.post('/api/commands/bank_account.create', { name: 'Girokonto', iban: 'AT611904300234573201', startDate: '2026-01-01' })).json().bankAccount.id as string;
      const xml = Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M</MsgId><CreDtTm>2026-02-01T00:00:00</CreDtTm></GrpHdr>' +
          '<Stmt><Id>S</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-01-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>' +
          '<Ntry><AcctSvcrRef>U-1</AcctSvcrRef><Amt Ccy="EUR">12.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-01-05</Dt></BookgDt></Ntry></Stmt></BkToCstmrStmt></Document>',
      );
      const receiptsBefore = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM receipt WHERE organization_id = $1`, [orgA])).rows[0]?.n;
      const reply = await client.upload(xml, 'Auszug Jänner.xml', `?bankAccountId=${account}`, '/api/files/bank-statements');
      expect(reply.status).toBe(201);
      const out = reply.json();
      expect(out).toMatchObject({ created: true, statement: { status: 'uploaded', bankAccountId: account, fileName: 'Auszug Jänner.xml', format: 'camt.053.001.02', periodFrom: '2026-01-01', entryCount: null }, preview: { format: 'camt.053.001.02' } });
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM receipt WHERE organization_id = $1`, [orgA])).rows[0]?.n).toBe(receiptsBefore);
      const audit = await t.admin.query<{ entry: { channel: string; input: Record<string, unknown> } }>(`SELECT entry FROM audit_event WHERE organization_id = $1 AND command = 'bank_statement.upload'`, [orgA]);
      expect(audit.rows[0]?.entry).toMatchObject({ channel: 'ui', input: { fileName: 'Auszug Jänner.xml', size: xml.length } });
      expect(JSON.stringify(audit.rows[0]?.entry)).not.toContain(xml.toString('base64').slice(0, 30));

      const again = await client.upload(xml, 'again.xml', `?bankAccountId=${account}`, '/api/files/bank-statements');
      expect([again.status, again.json().created, again.json().statement.id]).toEqual([200, false, out.statement.id]);

      // the file is served like any stored file: type from the bytes, attachment, logged against the statement
      const served = await client.get(`/api/files/${out.statement.fileId}`);
      expect(served.status).toBe(200);
      expect(served.body.equals(xml)).toBe(true);
      expect(served.headers['content-type']).toBe('application/xml');
      expect(String(served.headers['content-disposition'])).toMatch(/^attachment;/u);
      const log = await t.admin.query(`SELECT receipt_id, document_id, bank_statement_id, kind FROM file_access_log WHERE organization_id = $1 AND file_id = $2`, [orgA, out.statement.fileId]);
      expect(log.rows).toEqual([{ receipt_id: null, document_id: null, bank_statement_id: out.statement.id, kind: 'view' }]);
      const listed = (await client.post('/api/commands/file_access.list', { limit: 5, subject: 'bank_statement' })).json();
      expect(listed.entries[0]).toMatchObject({ bankStatementId: out.statement.id, bankStatementLabel: 'Auszug Jänner.xml', receiptId: null, documentId: null });
    });

    it('refuses a statement upload that is not one: no bank account, another type, a form, nobody signed in', async () => {
      const csv = Buffer.from('Datum;Betrag\n01.02.2026;1,00\n');
      expect((await newClient().upload(csv, 'a.csv', '?bankAccountId=x', '/api/files/bank-statements')).status).toBe(401);
      const noAccount = await client.upload(csv, 'a.csv', '', '/api/files/bank-statements');
      expect([noAccount.status, noAccount.json().error.reason]).toEqual([400, 'invalid_input']);
      const account = (await client.post('/api/commands/bank_account.list')).json().bankAccounts[0].id as string;
      const pdfReply = await client.upload(pdf, 'a.pdf', `?bankAccountId=${account}`, '/api/files/bank-statements');
      expect([pdfReply.status, pdfReply.json().error]).toEqual([422, expect.objectContaining({ code: 'unsupported_file_type' })]);
      const html = await client.upload(Buffer.from('<html><script>alert(1)</script></html>'), 'a.csv', `?bankAccountId=${account}`, '/api/files/bank-statements');
      expect(html.json().error).toMatchObject({ code: 'unsupported_file_type' });
      const form = await client.raw('POST', `/api/files/bank-statements?bankAccountId=${account}`, { headers: { origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'multipart/form-data; boundary=x', 'x-marie-file-name': 'a.csv' }, body: '--x--' });
      expect([form.status, form.json().error.reason]).toEqual([415, 'unsupported_media_type']);
      // a CSV is a statement, but never a receipt
      const asReceipt = await client.upload(csv, 'a.csv');
      expect(asReceipt.json().error).toMatchObject({ code: 'unsupported_file_type' });
      const asStatement = await client.upload(csv, 'a.csv', `?bankAccountId=${account}`, '/api/files/bank-statements');
      expect([asStatement.status, asStatement.json().statement.format]).toEqual([201, 'csv']);
    });

    it('also logs the reads of agents (receipt.get_file) in the same log, and lists the log for owners', async () => {
      const agent = { type: 'agent' as const, id: 'agent-reader', onBehalfOfUserId: owner.userId, grantId: '00000000-0000-7000-8000-0000000000a2', scopes: new Set(['files:read']) };
      const read = await app.executor.execute('receipt.get_file', { receiptId }, { actor: agent, channel: 'mcp', organizationId: orgA, now });
      expect(read.status).toBe('executed');
      const rows = await t.admin.query(`SELECT actor_type, actor_id, on_behalf_of_user_id, grant_id, channel FROM file_access_log WHERE organization_id = $1 AND actor_type = 'agent'`, [orgA]);
      expect(rows.rows).toEqual([{ actor_type: 'agent', actor_id: 'agent-reader', on_behalf_of_user_id: owner.userId, grant_id: agent.grantId, channel: 'mcp' }]);

      const listed = (await client.post('/api/commands/file_access.list', { limit: 100 })).json();
      expect(listed.entries.length).toBeGreaterThanOrEqual(2);
      expect(listed.entries[0]).toMatchObject({ actorType: 'agent', channel: 'mcp', receiptId });
      expect(listed.entries.some((e: { actorType: string; channel: string; fileId: string }) => e.actorType === 'user' && e.channel === 'ui' && e.fileId === fileId)).toBe(true);
      const first = (await client.post('/api/commands/file_access.list', { limit: 1 })).json();
      expect(first.entries).toHaveLength(1);
      expect((await client.post('/api/commands/file_access.list', { limit: 1, beforeId: first.nextBeforeId })).json().entries[0].id).not.toBe(first.entries[0].id);
    });

    it('logs nothing and discloses nothing for a file that is not there, or is not one of this organization', async () => {
      const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n;
      expect((await client.get('/api/files/00000000-0000-7000-8000-00000000dead')).status).toBe(404);
      expect((await client.get('/api/files/not-a-uuid')).status).toBe(404);
      const other = await signedIn(ownerB);
      const foreign = await other.get(`/api/files/${fileId}`);
      expect([foreign.status, foreign.json().error.reason]).toEqual([404, 'file_not_found']);
      expect((await newClient().get(`/api/files/${fileId}`)).status).toBe(401);
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n).toBe(before);
    });

    it('does not release a file whose bytes no longer match the record, and says so with a reference', async () => {
      const victim = Buffer.from(samplePdf('damaged'));
      const stored = (await client.upload(victim, 'damaged.pdf')).json().receipt.files[0];
      const key = (await t.admin.query<{ storage_key: string }>(`SELECT storage_key FROM file WHERE id = $1`, [stored.id])).rows[0]?.storage_key as string;
      files.tamper(orgA, key, Buffer.from('%PDF-1.7 not what was stored'));
      const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n;
      const reply = await client.get(`/api/files/${stored.id}`);
      expect(reply.status).toBe(500);
      expect(reply.json().error.reason).toBe('internal_error');
      expect(reply.body.toString()).not.toContain('blob_corrupt');
      expect(lines.some((line) => line.includes('blob_corrupt'))).toBe(true);
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n).toBe(before);
    });
  });

  describe('company logo', () => {
    const png = Buffer.from(sampleImagePng());
    const headers = (client: Client, name = 'logo.png') => ({ origin: client.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', 'content-type': 'application/octet-stream', 'x-marie-file-name': encodeURIComponent(name) });
    const profile = { legalName: 'Muster e.U.', addressLine1: 'Gasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT' };
    let client: Client;
    let fileId: string;
    beforeAll(async () => {
      client = await signedIn(owner);
    });

    it('stores a PNG, names it in the profile, and shows it to members of the organization only, with the hardening headers and no access log row', async () => {
      const stored = await client.raw('POST', '/api/files/logo', { headers: headers(client), body: png });
      expect([stored.status, Object.keys(stored.json())]).toEqual([201, ['fileId']]);
      fileId = stored.json().fileId;
      // not named by any profile version yet: not served
      expect((await client.get(`/api/organization/logo/${fileId}`)).status).toBe(404);
      expect((await client.post('/api/commands/organization_profile.set', { ...profile, logoFileId: fileId })).status).toBe(200);
      const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n;
      const reply = await client.get(`/api/organization/logo/${fileId}`);
      expect(reply.status).toBe(200);
      expect(reply.body.equals(png)).toBe(true);
      expect(reply.headers).toMatchObject({
        'content-type': 'image/png',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
        'cache-control': 'private, no-store',
      });
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n).toBe(before);
      // still served after a newer profile version took the logo away: an issued document may name it
      expect((await client.post('/api/commands/organization_profile.set', { ...profile, logoFileId: null })).status).toBe(200);
      expect((await client.get(`/api/organization/logo/${fileId}`)).status).toBe(200);
    });

    it('refuses what it should: nobody signed in, a form, other types, a CMYK JPEG, an empty file and more than 1 MB', async () => {
      expect((await newClient().raw('POST', '/api/files/logo', { headers: headers(client), body: png })).status).toBe(401);
      const form = await client.raw('POST', '/api/files/logo', { headers: { ...headers(client), 'content-type': 'multipart/form-data; boundary=x' }, body: '--x--' });
      expect([form.status, form.json().error.reason]).toEqual([415, 'unsupported_media_type']);
      const pdf = await client.raw('POST', '/api/files/logo', { headers: headers(client, 'logo.pdf'), body: Buffer.from(samplePdf('logo')) });
      expect([pdf.status, pdf.json().error]).toEqual([422, expect.objectContaining({ code: 'unsupported_file_type' })]);
      const cmyk = await client.raw('POST', '/api/files/logo', { headers: headers(client, 'logo.jpg'), body: Buffer.from(sampleCmykJpeg()) });
      expect([cmyk.status, cmyk.json().error]).toEqual([422, expect.objectContaining({ code: 'unsupported_logo' })]);
      const empty = await client.raw('POST', '/api/files/logo', { headers: headers(client), body: Buffer.alloc(0) });
      expect([empty.status, empty.json().error.reason]).toEqual([400, 'empty_file']);
      const big = await client.raw('POST', '/api/files/logo', { headers: headers(client), body: Buffer.concat([png, Buffer.alloc(1024 * 1024)]) });
      expect([big.status, big.json().error.reason]).toEqual([413, 'payload_too_large']);
    });

    it('keeps it from another organization and from a role that cannot change the profile', async () => {
      const other = await signedIn(ownerB);
      const foreign = await other.get(`/api/organization/logo/${fileId}`);
      expect([foreign.status, foreign.json().error.reason]).toEqual([404, 'file_not_found']);
      expect((await newClient().get(`/api/organization/logo/${fileId}`)).status).toBe(401);
      const accountant = await addAccount({ email: 'logo-accountant@example.test', organizationId: orgA, role: 'advisor_reads' });
      const readonly = await signedIn(accountant);
      expect((await readonly.raw('POST', '/api/files/logo', { headers: headers(readonly), body: png })).status).toBe(403);
      expect((await readonly.get(`/api/organization/logo/${fileId}`)).status).toBe(200);
      // another organization cannot name the file in its own profile either
      expect((await other.post('/api/commands/organization_profile.set', { ...profile, logoFileId: fileId })).json().error.code).toBe('file_not_found');
    });
  });

  describe('the original files of the import (ADR-0024)', () => {
    let work: string;
    let importApp: WebServer;
    let client: Client;
    const exportedPdf = samplePdf('o7001');

    beforeAll(async () => {
      work = await mkdtemp(join(tmpdir(), 'marie-import-api-'));
      const exported = openYearExport((b) => {
        // templates of recurring vouchers: one in a closed year (2023) that a voucher of an open year was made from, one nothing was made from, one without a file
        b.recurringVoucher({ id: 7100, interval: 'P0Y1M', start: '2023-01-10', file: samplePdf('template') });
        b.voucher({ id: 7101, date: '2026-03-06', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 7100 });
        b.recurringVoucher({ id: 7110, interval: 'P1Y', start: '2023-01-10', file: samplePdf('lonely') });
        b.recurringVoucher({ id: 7120, interval: 'P1Y', start: '2023-01-10' });
        b.voucher({ id: 7121, date: '2026-03-07', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }], origin: 7120 });
        // a voucher whose file the test turns into a link out of the export directory
        b.voucher({ id: 7200, date: '2026-03-08', status: '100', positions: [{ account: 101, rate: 20, net: 10000 }], file: samplePdf('escape') });
      });
      exported.files.set('voucher-5555.pdf', samplePdf('orphan')); // a file for a document that is not in the export at all
      exported.files.set('voucher-7002.txt', Buffer.from('not a document')); // another type under a voucher name is never served
      exported.files.delete('voucher-7002.pdf');
      await writeExport(join(work, orgA, 'open-year'), exported);
      importApp = await startWebServer({ secrets: KEY, db: t.db, fileStore: files, port: 0, trustedProxies: 1, maxFileBytes: MAX_FILE, clock: () => now, importDirectory: work, auth: { passwordParameters: FAST, idleSeconds: 600, absoluteSeconds: 3600 }, log: () => undefined });
      client = newClient(importApp);
      expect((await signIn(client, owner)).status).toBe(200);
    });
    afterAll(async () => {
      await importApp?.stop();
      await rm(work, { recursive: true, force: true });
    });

    const file = (kind: string, id: string, who: Client = client) => who.get(`/api/import/sevdesk/files/${kind}/${id}`);

    it('needs a signed-in person, and answers 404 while there is no draft, no plan or no import folder', async () => {
      expect((await newClient(importApp).get('/api/import/sevdesk/files/voucher/7001')).status).toBe(401);
      expect((await file('voucher', '7001')).status).toBe(404); // no draft yet
      expect((await client.post('/api/commands/import_draft.set_source', { exportName: 'open-year' })).status).toBe(200);
      expect((await file('voucher', '7001')).status).toBe(404); // no years yet
      expect((await client.post('/api/commands/import_draft.set_scope', { cutoverDate: '2026-11-30', closedThroughYear: 2025, assumeBaseCurrency: false })).status).toBe(200);
      // the server without an import folder: the commands say so, the route knows nothing
      const plain = await signedIn(owner);
      expect((await plain.get('/api/import/sevdesk/files/voucher/7001')).status).toBe(404);
      const refused = await plain.post('/api/commands/import_draft.list_sources');
      expect([refused.status, refused.json().error.code]).toEqual([422, 'import_not_configured']);
      expect((await plain.post('/api/commands/import_draft.get')).json()).toMatchObject({ configured: false });
    });

    it('serves the file of a document that is on the list, with the headers of the file route', async () => {
      const reply = await file('voucher', '7001');
      expect(reply.status).toBe(200);
      expect(reply.body.equals(Buffer.from(exportedPdf))).toBe(true);
      expect(reply.headers).toMatchObject({
        'content-type': 'application/pdf',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'self'; base-uri 'none'",
        'x-frame-options': 'SAMEORIGIN',
        'cache-control': 'private, no-store',
      });
      expect(String(reply.headers['content-disposition'])).toMatch(/^inline; filename="voucher-7001\.pdf"/u);
    });

    it('answers 404 for a document that is not on the list, one without a usable file, another kind and an id that is no document', async () => {
      expect((await file('voucher', '5555')).status).toBe(404); // a file the export holds, for a document that is not on the list
      expect((await file('voucher', '7015')).status).toBe(404); // on the list, no file in the export
      expect((await file('voucher', '7002')).status).toBe(404); // on the list, but the file is not a document
      expect((await file('invoice', '7001')).status).toBe(404); // the other kind
      expect((await file('voucher', '99999')).status).toBe(404);
      expect((await file('voucher', '..%2Fmanifest')).status).toBe(404);
      expect((await file('contract', '7001')).status).toBe(404); // not a route of this API
      expect((await file('voucher', '5555')).json().error.reason).toBe('file_not_found');
    });

    it('serves the document of a template of recurring vouchers that a voucher was made from, whatever the template\'s date, and no other', async () => {
      const reply = await file('voucher', '7100'); // a template of 2023, a closed year, on no list of documents
      expect(reply.status).toBe(200);
      expect(reply.body.equals(Buffer.from(samplePdf('template')))).toBe(true);
      expect(String(reply.headers['content-disposition'])).toMatch(/^inline; filename="voucher-7100\.pdf"/u);
      expect((await file('voucher', '7110')).status).toBe(404); // a template with a file that nothing was made from
      expect((await file('voucher', '7120')).status).toBe(404); // made from, but no file
      expect((await file('invoice', '7100')).status).toBe(404);
      // and the dialog's command says where to look
      const positions = (await client.post('/api/commands/import_draft.account_mapping_positions', { accountId: '101', taxType: 'custom', taxSetId: null, ratePercent: 20 })).json();
      expect(positions.positions.find((position: { voucherId: string }) => position.voucherId === '7101')).toMatchObject({ hasFile: false, template: { voucherId: '7100', hasFile: true } });
    });

    it('does not write the file access log for a template either', async () => {
      const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n as number;
      expect((await file('voucher', '7100')).status).toBe(200);
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n).toBe(before);
    });

    it('serves nothing to another organization, whose draft and export directory are its own', async () => {
      const other = newClient(importApp);
      expect((await signIn(other, ownerB)).status).toBe(200);
      expect((await other.post('/api/commands/import_draft.list_sources')).json().sources).toEqual([]);
      const foreignSet = await other.post('/api/commands/import_draft.set_source', { exportName: 'open-year' });
      expect([foreignSet.status, foreignSet.json().error.code]).toEqual([422, 'import_source_unknown']);
      expect((await file('voucher', '7001', other)).status).toBe(404);
    });

    it('serves the file of a voucher of an open year that the account mapping shows, also to a member who can only read', async () => {
      const reply = await file('voucher', '7006'); // an open voucher (not an exception), listed through its positions
      expect([reply.status, reply.headers['content-type']]).toEqual([200, 'application/pdf']);
      expect(reply.body.equals(Buffer.from(samplePdf('o7006')))).toBe(true);
      const accountant = await addAccount({ email: 'import-files-accountant@example.test', organizationId: orgA, role: 'advisor_reads' });
      const reader = newClient(importApp);
      expect((await signIn(reader, accountant)).status).toBe(200);
      const read = await file('voucher', '7006', reader);
      expect([read.status, read.body.equals(reply.body)]).toEqual([200, true]);
      expect((await file('voucher', '7006', newClient(importApp))).status).toBe(401);
    });

    it('serves nothing from outside the export directory: an export name with a path, a link out of the folder, an id with a path', async () => {
      for (const exportName of ['../open-year', `../${orgA}/open-year`, '..', '/etc', 'open-year/..']) {
        const refused = await client.post('/api/commands/import_draft.set_source', { exportName });
        expect(refused.status, exportName).not.toBe(200);
      }
      // a voucher on the list whose file turns into a link to a file outside of the export directory
      const inside = join(work, orgA, 'open-year', 'files', 'voucher-7200.pdf');
      expect((await file('voucher', '7200')).status).toBe(200);
      await writeFile(join(work, 'outside.pdf'), samplePdf('escape'));
      await rm(inside);
      await symlink(join(work, 'outside.pdf'), inside);
      try {
        const linked = await file('voucher', '7200');
        expect([linked.status, linked.json().error.reason]).toEqual([404, 'file_not_found']);
      } finally {
        await rm(inside);
        await writeFile(inside, samplePdf('escape'));
      }
      expect((await file('voucher', '7200')).status).toBe(200);
      for (const id of ['..', '..%2F..%2Foutside', '7001%2F..%2F7002', '%2e%2e%2fmanifest.json']) {
        expect((await file('voucher', id)).status, id).toBe(404);
      }
    });

    it('does not write the file access log (the export files are not stored files of MARIE)', async () => {
      const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n as number;
      expect((await file('voucher', '7001')).status).toBe(200);
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log`)).rows[0]?.n).toBe(before);
    });
  });

  describe('tenant isolation through the API', () => {
    it('shows an organization only its own data, whatever the ids a client sends', async () => {
      const a = await signedIn(owner);
      const b = await signedIn(ownerB);
      const receiptsA = (await a.post('/api/commands/receipt.list', {})).json().receipts as Array<{ id: string }>;
      expect(receiptsA.length).toBeGreaterThan(0);
      expect((await b.post('/api/commands/receipt.list', {})).json().receipts).toEqual([]);
      const foreign = await b.post('/api/commands/receipt.get', { id: receiptsA[0]?.id });
      expect([foreign.status, foreign.json().error.code]).toEqual([422, 'not_found']);
      expect((await b.post('/api/commands/account.list', {})).json().accounts).toEqual([]);
      expect((await b.post('/api/commands/file_access.list', {})).json().entries).toEqual([]);
      expect((await b.post('/api/commands/journal.list', {})).json().entries ?? []).toEqual([]);
      expect((await b.get('/api/pending-actions')).json().pendingActions).toEqual([]);
      // and cannot step into the other organization
      expect((await b.post('/api/auth/organization', { organizationId: orgA })).json().error.reason).toBe('not_a_member');
      // the session list shows nothing of other people's sessions
      const mine = (await b.get('/api/auth/sessions')).json().sessions as Array<{ id: string }>;
      const ids = (await t.admin.query<{ id: string }>(`SELECT id FROM user_session WHERE user_id = $1 AND ended_at IS NULL AND expires_at > $2`, [ownerB.userId, now])).rows.map((row) => row.id);
      expect(mine.map((session) => session.id).sort()).toEqual(ids.sort());
    });

    it('returns 400 with security headers for a malformed request URL instead of 500', async () => {
      const reply = await new Promise<{ status: number; body: string; nosniff: string | undefined }>((resolve, reject) => {
        const url = new URL(app.origin);
        const req = request({ host: url.hostname, port: url.port, method: 'GET', path: 'http://[bad' }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), nosniff: String(res.headers['x-content-type-options']) }));
        });
        req.on('error', reject);
        req.end();
      });
      expect(reply.status).toBe(400);
      expect(reply.nosniff).toBe('nosniff');
      expect(reply.body).toBeTruthy();
    });
  });

  describe('members and invitations (ADR-0048)', () => {
    const tokenOf = (link: string): string => link.slice(link.lastIndexOf('/invitation/') + '/invitation/'.length);
    const invite = async (client: Client, body: Record<string, unknown>): Promise<{ link: string; token: string; invitationId: string }> => {
      const reply = await client.post('/api/commands/member.invite', body);
      expect([reply.status, reply.status === 200 ? '' : reply.body.toString()]).toEqual([200, '']);
      const { link, invitationId } = reply.json();
      return { link, token: tokenOf(link), invitationId };
    };

    it('brings a new person in by link, password and second factor, and never stores or logs the token or the address', async () => {
      const ownerClient = await signedIn(owner);
      const { link, token, invitationId } = await invite(ownerClient, { email: ' Nora.Berater@Example.TEST ', displayName: 'Nora Berater', role: 'advisor_books' });
      expect(link).toBe(`${app.origin}/invitation/${token}`);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);

      // the audit log: ids and roles, no address, no name, no token
      const audit = (await t.admin.query<{ entry: string }>(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command = 'member.invite'`, [orgA])).rows.map((row) => row.entry).join('\n');
      expect(audit).toContain('advisor_books');
      for (const secret of [token, 'example.test', 'Nora', 'Berater']) expect(audit).not.toContain(secret);
      expect((await t.admin.query(`SELECT 1 FROM invitation WHERE token_hash = decode($1, 'hex')`, [createHash('sha256').update(token).digest('hex')])).rowCount).toBe(1);

      const list = (await ownerClient.post('/api/commands/member.list')).json();
      expect(list.invitations.find((i: { id: string }) => i.id === invitationId)).toMatchObject({ email: 'nora.berater@example.test', name: 'Nora Berater', role: 'advisor_books', agentsAllowed: false });
      expect(list.members.find((m: { role: string }) => m.role === 'owner')).toMatchObject({ email: 'owner@example.test', agentsAllowed: true });

      const anonymous = newClient();
      const view = await anonymous.get(`/api/invitations/${token}`);
      expect(view.status).toBe(200);
      expect(view.json()).toEqual({ organizationName: 'Alpha GmbH', email: 'nora.berater@example.test', displayName: 'Nora Berater', role: 'advisor_books', expiresAt: expect.any(String), hasLogin: false });
      expect(new Date(view.json().expiresAt).getTime() - now.getTime()).toBe(7 * 86_400_000);

      expect((await anonymous.post(`/api/invitations/${token}/accept`, { password: 'short' })).json().error.reason).toBe('invalid_password');
      const password = `pw-${randomBytes(9).toString('hex')}`;
      const begun = await anonymous.post(`/api/invitations/${token}/accept`, { password });
      expect(begun.status).toBe(201);
      const secret = base32Decode(begun.json().totp.secret);
      expect((await anonymous.post(`/api/invitations/${token}/confirm`, { code: '000000' })).json().error.reason).toBe('invalid_code');
      // nothing exists before the code is right: the person cannot sign in
      expect((await newClient().post('/api/auth/sign-in', { email: 'nora.berater@example.test', password })).json().error.reason).toBe('invalid_credentials');
      const done = await anonymous.post(`/api/invitations/${token}/confirm`, { code: freshCode(secret) });
      expect(done.status).toBe(200);
      expect(done.json().recoveryCodes).toHaveLength(10);

      // used once
      expect((await anonymous.get(`/api/invitations/${token}`)).status).toBe(404);
      expect((await anonymous.post(`/api/invitations/${token}/accept`, { password })).status).toBe(404);
      expect((await anonymous.post(`/api/invitations/${token}/confirm`, { code: freshCode(secret) })).status).toBe(404);

      const nora: Account = { email: 'nora.berater@example.test', password, secret, userId: '', recoveryCodes: done.json().recoveryCodes };
      const client = await signedIn(nora);
      const session = (await client.get('/api/auth/session')).json();
      expect(session.organization).toMatchObject({ name: 'Alpha GmbH', role: 'advisor_books', agentsAllowed: false });
      expect(session.scopes).toContain('receipts:write');
      expect(session.scopes).not.toContain('agents:read');
    });

    it('answers an unknown, a revoked, a replaced and an expired token with one and the same 404', async () => {
      const ownerClient = await signedIn(owner);
      const revoked = await invite(ownerClient, { email: 'revoked@example.test', displayName: 'Rita Revoked', role: 'member' });
      expect((await ownerClient.post('/api/commands/member.revoke_invitation', { id: revoked.invitationId })).status).toBe(200);
      const replaced = await invite(ownerClient, { email: 'replaced@example.test', displayName: 'Rolf Replaced', role: 'member' });
      await invite(ownerClient, { email: 'replaced@example.test', displayName: 'Rolf Replaced', role: 'advisor_reads' });
      const anonymous = newClient();
      const answers = [];
      for (const token of ['x'.repeat(43), revoked.token, replaced.token]) {
        const reply = await anonymous.get(`/api/invitations/${token}`);
        answers.push([reply.status, reply.body.toString()]);
      }
      expect(answers[0]?.[0]).toBe(404);
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);

      const late = await invite(ownerClient, { email: 'late@example.test', displayName: 'Lars Late', role: 'member' });
      // an invitation is frozen against such a change (migration 0088); the test ages it with the guard off
      await t.admin.query(`ALTER TABLE invitation DISABLE TRIGGER invitation_guard`);
      await t.admin.query(`UPDATE invitation SET expires_at = $2 WHERE organization_id = $1 AND email = 'late@example.test'`, [orgA, new Date(now.getTime() - 1000)]);
      await t.admin.query(`ALTER TABLE invitation ENABLE TRIGGER invitation_guard`);
      const expired = await anonymous.get(`/api/invitations/${late.token}`);
      expect([expired.status, expired.body.toString()]).toEqual(answers[0]);
    });

    it('lets a person who can sign in accept with their session, only with the invited address', async () => {
      const ownerClient = await signedIn(owner);
      const person = await addAccount({ email: 'existing@example.test', name: 'Existing KG' });
      const stranger = await addAccount({ email: 'stranger@example.test', name: 'Stranger KG' });
      const { token } = await invite(ownerClient, { email: 'existing@example.test', displayName: 'Ernst Existing', role: 'advisor_reads', agentsAllowed: true });
      const anonymous = newClient();
      expect((await anonymous.get(`/api/invitations/${token}`)).json()).toMatchObject({ hasLogin: true });
      // without a session and without a password: sign in first; with a password: the address has a sign-in already
      expect((await anonymous.post(`/api/invitations/${token}/accept`, {})).status).toBe(401);
      expect((await anonymous.post(`/api/invitations/${token}/accept`, { password: `pw-${randomBytes(9).toString('hex')}` })).json().error.reason).toBe('sign_in_required');
      // somebody else's session
      const wrong = await signedIn(stranger);
      expect((await wrong.post(`/api/invitations/${token}/accept`, {})).json().error.reason).toBe('wrong_account');
      // theirs
      const right = await signedIn(person);
      const accepted = await right.post(`/api/invitations/${token}/accept`, {});
      expect(accepted.status).toBe(200);
      expect(accepted.json()).toMatchObject({ organizationName: 'Alpha GmbH', role: 'advisor_reads' });
      expect((await right.post(`/api/invitations/${token}/accept`, {})).status).toBe(404);
      const organizations = (await right.get('/api/auth/session')).json().organizations as Array<{ id: string; role: string; agentsAllowed: boolean }>;
      expect(organizations.find((o) => o.id === orgA)).toMatchObject({ role: 'advisor_reads', agentsAllowed: true });
      const switched = await right.post('/api/auth/organization', { organizationId: orgA });
      expect(switched.json().organization).toMatchObject({ id: orgA, role: 'advisor_reads' });
    });

    const credentialOf = async (userId: string) =>
      (await t.admin.query<{ password_hash: string; totp_secret: Buffer; confirmed: boolean; recovery: string }>(
        `SELECT c.password_hash, c.totp_secret, c.totp_confirmed_at IS NOT NULL AS confirmed,
                (SELECT string_agg(code_hash, ',' ORDER BY code_hash) FROM recovery_code r WHERE r.user_id = c.user_id) AS recovery
         FROM user_credential c WHERE c.user_id = $1`,
        [userId],
      )).rows[0];

    it('refuses to confirm an enrolment for an address that can sign in by now, and leaves its password, second factor and recovery codes as they were', async () => {
      const ownerClient = await signedIn(owner);
      const { token } = await invite(ownerClient, { email: 'takeover@example.test', displayName: 'Tina Takeover', role: 'advisor_reads' });
      const anonymous = newClient();
      const begun = await anonymous.post(`/api/invitations/${token}/accept`, { password: `pw-${randomBytes(9).toString('hex')}` });
      expect(begun.status).toBe(201);
      const attackerSecret = base32Decode(begun.json().totp.secret);
      // the person gets a confirmed sign-in another way (as a member of the other organization)
      const person = await addAccount({ email: 'takeover@example.test', organizationId: orgB, role: 'member' });
      const before = await credentialOf(person.userId);
      expect(before?.confirmed).toBe(true);
      const refused = await anonymous.post(`/api/invitations/${token}/confirm`, { code: freshCode(attackerSecret) });
      expect([refused.status, refused.json().error.reason]).toEqual([409, 'sign_in_required']);
      expect(await credentialOf(person.userId)).toEqual(before);
      // nothing was used up
      expect((await anonymous.get(`/api/invitations/${token}`)).json()).toMatchObject({ hasLogin: true });
      expect((await t.admin.query(`SELECT 1 FROM membership WHERE organization_id = $1 AND user_id = $2`, [orgA, person.userId])).rowCount).toBe(0);
    });

    it('answers 409 and not 500 for the second of two organizations that invite the same new address', async () => {
      const clientA = await signedIn(owner);
      const clientB = await signedIn(ownerB);
      const a = await invite(clientA, { email: 'twice@example.test', displayName: 'Tom Twice', role: 'advisor_reads' });
      const b = await invite(clientB, { email: 'twice@example.test', displayName: 'Tom Twice', role: 'advisor_reads' });
      const personA = newClient();
      const personB = newClient();
      const beginA = await personA.post(`/api/invitations/${a.token}/accept`, { password: `pw-${randomBytes(9).toString('hex')}` });
      const beginB = await personB.post(`/api/invitations/${b.token}/accept`, { password: `pw-${randomBytes(9).toString('hex')}` });
      expect([beginA.status, beginB.status]).toEqual([201, 201]);
      const first = await personA.post(`/api/invitations/${a.token}/confirm`, { code: freshCode(base32Decode(beginA.json().totp.secret)) });
      expect(first.status).toBe(200);
      const second = await personB.post(`/api/invitations/${b.token}/confirm`, { code: freshCode(base32Decode(beginB.json().totp.secret)) });
      expect([second.status, second.json().error.reason]).toEqual([409, 'sign_in_required']);
      // the first credentials stand; the person accepts the second invitation with a session
      const user = (await t.admin.query<{ id: string }>(`SELECT id FROM app_user WHERE email = 'twice@example.test'`)).rows[0]?.id as string;
      expect((await credentialOf(user))?.confirmed).toBe(true);
      expect((await t.admin.query(`SELECT 1 FROM invitation WHERE token_hash = decode($1, 'hex') AND accepted_at IS NULL`, [createHash('sha256').update(b.token).digest('hex')])).rowCount).toBe(1);
    });

    it('gives the credentials to the existing user row of the address when it has no confirmed sign-in, sealed again with the current key for that user', async () => {
      const ownerClient = await signedIn(owner);
      const { token } = await invite(ownerClient, { email: 'unconfirmed@example.test', displayName: 'Uta Unconfirmed', role: 'advisor_reads' });
      // the enrolment is begun while no user row exists (a random id) ...
      const strayId = '0197a0a0-0000-7000-8000-0000000000aa';
      const secret = generateTotpSecret();
      expect(await app.auth.store.enrolInvitee(createHash('sha256').update(token).digest(), now, strayId, await hashPassword(PASSWORD, FAST), app.auth.sealTotpSecret(strayId, secret))).toBe(true);
      // ... and a user row of the address without a sign-in appears (a membership of the other organization)
      const existing = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ('unconfirmed@example.test', 'Uta') RETURNING id`)).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, agents_allowed) VALUES ($1, $2, 'member', false)`, [orgB, existing]);
      const done = await newClient().post(`/api/invitations/${token}/confirm`, { code: freshCode(secret) });
      expect([done.status, done.json().recoveryCodes?.length]).toEqual([200, 10]);
      const stored = await credentialOf(existing);
      expect(stored?.confirmed).toBe(true);
      expect(KEY.open(stored?.totp_secret as Buffer, `user_credential:totp:${existing}`).equals(secret)).toBe(true);
      expect((await t.admin.query(`SELECT 1 FROM app_user WHERE email = 'unconfirmed@example.test'`)).rowCount).toBe(1);
      expect((await t.admin.query(`SELECT role FROM membership WHERE organization_id = $1 AND user_id = $2`, [orgA, existing])).rows[0]).toEqual({ role: 'advisor_reads' });
    });

    it('stops a membership at its end date, and ends it at once on request while the person keeps their other organization', async () => {
      const ownerClient = await signedIn(owner);
      const timed = await addAccount({ email: 'timed@example.test', name: 'Timed KG' });
      const { token } = await invite(ownerClient, { email: 'timed@example.test', displayName: 'Tim Timed', role: 'advisor_reads', membershipExpiresAt: new Date(now.getTime() + 120_000).toISOString() });
      const timedClient = await signedIn(timed);
      expect((await timedClient.post(`/api/invitations/${token}/accept`, {})).status).toBe(200);
      expect((await timedClient.post('/api/auth/organization', { organizationId: orgA })).status).toBe(200);
      expect((await timedClient.post('/api/commands/account.list')).status).toBe(200);
      advance(150);
      // the session of that organization is gone; the person signs in again and lands in their own
      expect((await timedClient.post('/api/commands/account.list')).status).toBe(401);
      const again = await signedIn(timed);
      expect((await again.get('/api/auth/session')).json().organization.name).toBe('Timed KG');
      expect((await again.post('/api/auth/organization', { organizationId: orgA })).json().error.reason).toBe('not_a_member');

      // ended by the owner: sessions in this organization stop, the person's own organization stays
      const ownerAgain = await signedIn(owner);
      const ended = await addAccount({ email: 'ended@example.test', name: 'Ended KG' });
      const second = await invite(ownerAgain, { email: 'ended@example.test', displayName: 'Enna Ended', role: 'advisor_books' });
      const endedClient = await signedIn(ended);
      expect((await endedClient.post(`/api/invitations/${second.token}/accept`, {})).status).toBe(200);
      expect((await endedClient.post('/api/auth/organization', { organizationId: orgA })).status).toBe(200);
      const member = ((await ownerAgain.post('/api/commands/member.list')).json().members as Array<{ id: string; email: string }>).find((m) => m.email === 'ended@example.test');
      const end = await ownerAgain.post('/api/commands/member.end', { id: member?.id });
      expect(end.status).toBe(200);
      expect(end.json()).toMatchObject({ role: 'advisor_books', endedAt: expect.any(String) });
      expect((await endedClient.post('/api/commands/account.list')).status).toBe(401);
      const back = await signedIn(ended);
      expect((await back.get('/api/auth/session')).json().organization.name).toBe('Ended KG');
      // the name still resolves in the list, marked ended
      expect(((await ownerAgain.post('/api/commands/member.list')).json().members as Array<{ email: string; endedAt: string | null }>).find((m) => m.email === 'ended@example.test')?.endedAt).not.toBeNull();
      // and the audit entries of both commands name ids and roles only
      const audit = (await t.admin.query<{ entry: string }>(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1 AND command IN ('member.end', 'member.update')`, [orgA])).rows.map((row) => row.entry).join('\n');
      expect(audit).not.toContain('example.test');
      expect(audit).not.toContain('Enna');
    });

    it('refuses to change oneself or an owner, to make an owner, to invite a member twice and to end an ended membership', async () => {
      const ownerClient = await signedIn(owner);
      const members = (await ownerClient.post('/api/commands/member.list')).json().members as Array<{ id: string; email: string; role: string }>;
      const own = members.find((m) => m.email === 'owner@example.test') as { id: string };
      for (const [name, body] of [['member.update', { id: own.id, agentsAllowed: false }], ['member.end', { id: own.id }]] as const) {
        const reply = await ownerClient.post(`/api/commands/${name}`, body);
        expect([name, reply.status, reply.json().error.code]).toEqual([name, 422, 'cannot_change_self']);
      }
      expect((await ownerClient.post('/api/commands/member.invite', { email: 'x@example.test', displayName: 'X', role: 'owner' })).status).toBe(400);
      const active = members.find((m) => m.email === 'existing@example.test') as { id: string };
      expect((await ownerClient.post('/api/commands/member.update', { id: active.id, role: 'owner' })).status).toBe(400);
      const dup = await ownerClient.post('/api/commands/member.invite', { email: 'EXISTING@example.test', displayName: 'Dup', role: 'member' });
      expect([dup.status, dup.json().error.code]).toEqual([422, 'already_member']);
      const past = await ownerClient.post('/api/commands/member.update', { id: active.id, expiresAt: new Date(now.getTime() - 1000).toISOString() });
      expect(past.json().error.code).toBe('expiry_in_past');
      const ended = members.find((m) => m.email === 'ended@example.test') as { id: string };
      expect((await ownerClient.post('/api/commands/member.end', { id: ended.id })).json().error.code).toBe('member_ended');
      // a member cannot do any of it
      const memberClient = await signedIn(await addAccount({ email: 'plain-member@example.test', organizationId: orgA, role: 'member' }));
      expect((await memberClient.post('/api/commands/member.list')).status).toBe(403);
    });

    it('keeps the invitation and hands out the link when the mail cannot go out', async () => {
      const ownerClient = await signedIn(owner);
      const reply = await ownerClient.post('/api/commands/member.invite', { email: 'unmailed@example.test', displayName: 'Uwe Unmailed', role: 'member', send: true });
      expect(reply.status).toBe(200);
      // the mail server of this organization (an earlier test saved one) cannot be reached: the invitation stays, the link is there, the reason is told
      expect(reply.json()).toMatchObject({ mailed: false, mailError: expect.any(String), link: expect.stringContaining('/invitation/') });
    });
  });
});

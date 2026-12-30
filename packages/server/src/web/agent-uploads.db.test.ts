/**
 * Upload addresses for agents (ADR-0073), end to end: the real server on a throw-away PostgreSQL database, an agent with a real grant that
 * asks for a key over MCP, and the real `curl` that sends the file. Needs MARIE_TEST_DATABASE_URL (pnpm db:up, pnpm test:db).
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { claimAgentUpload, createOrganization, finishAgentUpload, holdAgentUpload, releaseAgentUpload, sweepAgentUploads } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentUploadKeyHash } from '../agent-uploads.js';
import { hashPassword } from './password.js';
import { SecretBox } from './secret-box.js';
import { startWebServer, type WebServer, type WebServerOptions } from './server.js';
import { Browser, formBody, pkcePair, tokenRequest } from './test-browser.js';
import { generateTotpSecret, timeStep, totp } from './totp.js';

const execFileAsync = promisify(execFile);
const FAST = { memory: 256, passes: 1, parallelism: 1 };
const KEY = new SecretBox(randomBytes(32));
const REDIRECT = 'http://127.0.0.1:43111/callback';
const CLIENT_ID = 'marie-local-agent';
/** A name as a stranger might choose it: umlaut, brackets, braces, a space. */
const NAME = 'Jänner [1] {a}.pdf';

let now = new Date('2026-04-20T10:00:00Z');
const advance = (seconds: number): void => {
  now = new Date(now.getTime() + seconds * 1000);
};

interface Account {
  readonly email: string;
  readonly password: string;
  readonly secret: Buffer;
  readonly userId: string;
  readonly organizationId: string;
}

interface Answer {
  readonly status: number;
  readonly json: any;
}

const attr = (html: string, pattern: RegExp): string => (pattern.exec(html)?.[1] ?? '').replaceAll('&amp;', '&');

describe.skipIf(!databaseTestsEnabled)('upload addresses for agents', () => {
  let t: TestDatabase;
  let app: WebServer;
  let small: WebServer;
  let hasty: WebServer;
  let files: InMemoryFileStore;
  let owner: Account;
  let directory: string;
  let agent: Client;
  const lines: string[] = [];
  const clients: Client[] = [];
  const keys: string[] = [];

  const start = (options: Partial<WebServerOptions> = {}): Promise<WebServer> =>
    startWebServer({ db: t.db, fileStore: files, secrets: KEY, port: 0, clock: () => now, auth: { passwordParameters: FAST }, log: (line) => lines.push(line), ...options });

  async function addAccount(email: string, organizationId?: string): Promise<Account> {
    let userId: string;
    let organization = organizationId;
    if (organization === undefined) {
      const created = await createOrganization(t.db, { name: `Org of ${email}`, country: 'AT', baseCurrency: 'EUR', ownerEmail: email, ownerName: email });
      userId = created.ownerUserId;
      organization = created.organizationId;
    } else {
      userId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, agents_allowed) VALUES ($1, $2, 'member', true)`, [organization, userId]);
    }
    const secret = generateTotpSecret();
    const password = `pw-${randomBytes(9).toString('hex')}`;
    await app.auth.store.replaceCredential(userId, await hashPassword(password, FAST), app.auth.sealTotpSecret(userId, secret), now);
    await app.auth.store.confirmPendingTotp(userId, timeStep(now) - 1000, now);
    return { email, password, secret, userId, organizationId: organization };
  }

  /** The authorization code flow of an agent, sign-in and consent included; returns a connected MCP client. */
  async function connectAgent(account: Account, scope = 'receipts:read receipts:write'): Promise<Client> {
    const browser = new Browser();
    const { verifier, challenge } = pkcePair();
    const url = new URL(`${app.issuer}/auth`);
    for (const [key, value] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, scope, resource: app.resourceUrl, state: 's', code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value);
    let step = await browser.follow(url.href, REDIRECT);
    for (let guard = 0; step.callback === undefined && guard < 8; guard += 1) {
      const html = await (step.response as Response).text();
      const action = new URL(attr(html, /<form method="post" action="([^"]+)"/u), step.url).href;
      const csrf = attr(html, /name="csrf" value="([^"]+)"/u);
      let fields: Record<string, string | string[]>;
      if (html.includes('name="email"')) fields = { csrf, email: account.email, password: account.password };
      else if (html.includes('name="pending"')) {
        advance(30);
        fields = { csrf, pending: attr(html, /name="pending" value="([^"]+)"/u), code: totp(account.secret, now) };
      } else fields = { csrf, decision: 'approve', scope: scope.split(' ') };
      step = await browser.follow(action, REDIRECT, { method: 'POST', ...formBody(fields) });
    }
    const issued = await tokenRequest(`${app.issuer}/token`, { grant_type: 'authorization_code', code: step.callback?.searchParams.get('code') as string, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier, resource: app.resourceUrl });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    const client = new Client({ name: 'marie-upload-test', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(app.resourceUrl), { requestInit: { headers: { Authorization: `Bearer ${String(issued.body['access_token'])}` } } }));
    clients.push(client);
    return client;
  }

  const call = async (client: Client, name: string, args: Record<string, unknown>): Promise<Record<string, any>> => (await client.callTool({ name, arguments: args })) as Record<string, any>;

  async function requestUpload(client: Client, entries: unknown[]): Promise<{ uploadId: string; key: string; files: Array<{ url: string }> }> {
    const result = await call(client, 'receipt.request_upload', { files: entries });
    expect(result['isError'], JSON.stringify(result)).not.toBe(true);
    keys.push(result['structuredContent'].key);
    return result['structuredContent'];
  }
  const oneUpload = (client: Client = agent) => requestUpload(client, [{ fileName: NAME, direction: 'expense' }]);

  async function fileWith(content: Uint8Array | string, name = NAME): Promise<string> {
    const folder = await mkdtemp(join(directory, 'f-'));
    await writeFile(join(folder, name), content);
    return join(folder, name);
  }
  const pdf = (seed: string): Promise<string> => fileWith(samplePdf(seed));

  /** The command the example gives, run by the real curl. */
  async function curl(url: string, key: string, path: string): Promise<Answer> {
    const { stdout } = await execFileAsync('curl', ['-sS', '-g', '-T', path, '-H', `Authorization: Bearer ${key}`, '-H', 'X-Marie-Request: 1', '-w', '\n%{http_code}', url]);
    const cut = stdout.lastIndexOf('\n');
    return { status: Number(stdout.slice(cut + 1)), json: JSON.parse(stdout.slice(0, cut)) };
  }

  const receiptCount = async (organizationId = owner.organizationId): Promise<number> =>
    (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM receipt WHERE organization_id = $1`, [organizationId])).rows[0]?.n ?? -1;

  beforeAll(async () => {
    t = await createTestDatabase();
    files = new InMemoryFileStore();
    directory = await mkdtemp(join(tmpdir(), 'marie-upload-'));
    app = await start();
    small = await start({ maxFileBytes: 4096 });
    hasty = await start({ agentUploadTimeoutMs: 100 });
    owner = await addAccount('owner@example.test');
    agent = await connectAgent(owner);
  });
  afterAll(async () => {
    for (const client of clients) await client.close();
    await small?.stop();
    await hasty?.stop();
    await app?.stop();
    await t?.drop();
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  });

  it('stores a file the real curl sends, as the agent, and keeps the key out of the logs', async () => {
    const upload = await oneUpload();
    const sent = await curl(upload.files[0]?.url as string, upload.key, await pdf('happy'));
    expect(sent).toMatchObject({ status: 201, json: { created: true, duplicateOf: null } });
    const file = (await t.admin.query<{ original_name: string }>(`SELECT original_name FROM file WHERE organization_id = $1`, [owner.organizationId])).rows;
    expect(file.map((row) => row.original_name)).toContain(NAME);

    const audit = (await t.admin.query<{ entry: any }>(`SELECT entry FROM audit_event WHERE organization_id = $1 AND command = 'receipt.capture'`, [owner.organizationId])).rows;
    const grant = (await t.admin.query<{ id: string }>(`SELECT id FROM agent_grant WHERE granted_by_user_id = $1`, [owner.userId])).rows[0]?.id;
    expect(audit[0]?.entry).toMatchObject({ actorType: 'agent', actorId: CLIENT_ID, grantId: grant, onBehalfOfUserId: owner.userId, channel: 'mcp' });
    const everything = JSON.stringify((await t.admin.query(`SELECT entry FROM audit_event`)).rows) + lines.join('\n');
    expect(everything).not.toContain(upload.key);
    // only the hash of the key is stored
    const stored = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM agent_upload WHERE key_hash = sha256(convert_to($1, 'UTF8'))`, [upload.key])).rows[0]?.n;
    expect(stored).toBe(1);
  });

  it('gives an example that works as it stands in a shell, also with a file name that holds shell code', async () => {
    const result = await call(agent, 'receipt.request_upload', { files: [{ fileName: NAME, direction: 'income' }] });
    const { key, example } = result['structuredContent'] as { key: string; example: string };
    keys.push(key);
    const path = await fileWith(samplePdf('shell'), 'Jänner $(touch pwned) `touch pwned` [1-2].pdf');
    const { stdout } = await execFileAsync('sh', ['-c', example.replace('/path/to/file', () => path)], { cwd: directory });
    const answer = JSON.parse(stdout);
    expect(answer).toMatchObject({ created: true, duplicateOf: null });
    expect(await readdir(directory)).not.toContain('pwned');
    const row = (await t.admin.query<{ direction: string }>(`SELECT direction FROM receipt WHERE id = $1`, [answer.receiptId])).rows[0];
    expect(row?.direction).toBe('income');
  });

  it('refuses a second file for a used number and names the receipt', async () => {
    const upload = await oneUpload();
    const url = upload.files[0]?.url as string;
    const first = await curl(url, upload.key, await pdf('twice'));
    const second = await curl(url, upload.key, await pdf('twice-again'));
    expect(second).toMatchObject({ status: 409, json: { error: { reason: 'upload_already_used', receiptId: first.json.receiptId } } });
  });

  it('answers every wrong credential with the same 401', async () => {
    const upload = await oneUpload();
    const url = upload.files[0]?.url as string;
    const path = await pdf('credentials');
    const before = await receiptCount();
    const refused = { status: 401, json: { error: { reason: 'invalid_upload_key' } } };
    expect(await curl(url, randomBytes(32).toString('base64url'), path)).toMatchObject(refused);
    expect(await curl(url, 'short', path)).toMatchObject(refused);
    expect(await curl(url.replace(/1$/u, '2'), upload.key, path)).toMatchObject(refused);
    // no key at all, also with a signed-in person's cookie
    const bare = await fetch(url, { method: 'PUT', headers: { 'x-marie-request': '1', cookie: 'marie_session=anything', origin: app.origin }, body: 'x' });
    expect(bare.status).toBe(401);
    advance(15 * 60);
    expect(await curl(url, upload.key, path)).toMatchObject(refused);

    const cancelled = await oneUpload();
    await call(agent, 'receipt.cancel_upload', { uploadId: cancelled.uploadId });
    expect(await curl(cancelled.files[0]?.url as string, cancelled.key, path)).toMatchObject(refused);
    expect(await receiptCount()).toBe(before);
  });

  it('gives the number back after a refused file', async () => {
    const upload = await oneUpload();
    const url = upload.files[0]?.url as string;
    const refused = await curl(url, upload.key, await fileWith('just text, no document', 'notes.txt'));
    expect(refused.status, JSON.stringify(refused.json)).toBe(422);
    expect(await curl(url, upload.key, await fileWith('', 'empty.pdf'))).toMatchObject({ status: 400, json: { error: { reason: 'empty_file' } } });
    expect((await curl(url, upload.key, await pdf('after-refusal'))).status).toBe(201);
  });

  it('refuses a file above the limit and gives the number back', async () => {
    const upload = await oneUpload();
    const url = upload.files[0]?.url as string;
    const big = await fetch(url.replace(app.origin, small.origin), { method: 'PUT', headers: { authorization: `Bearer ${upload.key}`, 'x-marie-request': '1' }, body: Buffer.alloc(5000, 1) });
    expect(big.status).toBe(413);
    expect((await curl(url, upload.key, await pdf('small-enough'))).status).toBe(201);
  });

  /** A PUT whose body is held back after the first bytes. */
  async function halfSent(url: string, key: string, body: Uint8Array) {
    const request = httpRequest(url, { method: 'PUT', headers: { authorization: `Bearer ${key}`, 'x-marie-request': '1', 'content-length': body.length } });
    const answered = new Promise<number>((resolve, reject) => {
      request.on('response', (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.on('error', reject);
    });
    answered.catch(() => undefined);
    await new Promise<void>((resolve) => request.write(body.subarray(0, 8), () => resolve()));
    await waitForClaim(true);
    return { finish: () => (request.end(body.subarray(8)), answered), abort: () => request.destroy() };
  }
  async function waitForClaim(claimed: boolean): Promise<void> {
    for (let tries = 0; tries < 200; tries += 1) {
      const n = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM agent_upload_file WHERE claimed_at IS NOT NULL AND used_at IS NULL`)).rows[0]?.n ?? 0;
      if (n > 0 === claimed) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`the claim did not become ${String(claimed)}`);
  }

  it('lets one of two uploads of a number through, and gives it back when the connection breaks', async () => {
    const upload = await oneUpload();
    const url = upload.files[0]?.url as string;
    const path = await pdf('parallel');
    const before = await receiptCount();
    const held = await halfSent(url, upload.key, samplePdf('parallel'));
    expect(await curl(url, upload.key, path)).toMatchObject({ status: 409, json: { error: { reason: 'upload_in_progress' } } });
    expect(await held.finish()).toBe(201);
    expect(await receiptCount()).toBe(before + 1);

    const broken = await oneUpload();
    const half = await halfSent(broken.files[0]?.url as string, broken.key, samplePdf('broken'));
    half.abort();
    await waitForClaim(false);
    expect((await curl(broken.files[0]?.url as string, broken.key, await pdf('broken'))).status).toBe(201);

    const raced = await oneUpload();
    const racedPath = await pdf('raced');
    const both = await Promise.all([1, 2].map(() => curl(raced.files[0]?.url as string, raced.key, racedPath)));
    expect(both.map((answer) => answer.status).sort()).toEqual([201, 409]);
    expect(await receiptCount()).toBe(before + 3);
  });

  it('stores nothing for an upload whose claim ended and was taken over', async () => {
    const upload = await requestUpload(agent, [{ fileName: NAME, direction: 'expense' }]);
    const url = upload.files[0]?.url as string;
    const before = await receiptCount();
    const slow = await halfSent(url, upload.key, samplePdf('slow-first'));
    advance(5 * 60 + 1);
    const taken = await curl(url, upload.key, await pdf('slow-second'));
    expect(taken.status).toBe(201);
    expect(await slow.finish()).toBe(409);
    expect(await receiptCount()).toBe(before + 1);

    // taken over, but not stored yet: the claim is the other's
    const again = await oneUpload();
    const hash = agentUploadKeyHash(again.key);
    const first = await halfSent(again.files[0]?.url as string, again.key, samplePdf('slow-third'));
    advance(5 * 60 + 1);
    const other = now;
    expect(await claimAgentUpload(t.db, hash, 1, other)).toBe(true);
    expect(await first.finish()).toBe(409);
    expect(await receiptCount()).toBe(before + 1);
    expect(await holdAgentUpload(t.db, hash, 1, other, now)).toBe(true);
    await releaseAgentUpload(t.db, hash, 1, now);
  });

  it('stores nothing when the key ended or was cancelled while the file was arriving', async () => {
    const before = await receiptCount();
    const late = await oneUpload();
    advance(14 * 60);
    const half = await halfSent(late.files[0]?.url as string, late.key, samplePdf('late'));
    advance(2 * 60);
    expect(await half.finish()).toBe(401);
    await waitForClaim(false);

    const cancelled = await oneUpload();
    const other = await halfSent(cancelled.files[0]?.url as string, cancelled.key, samplePdf('cancelled'));
    await call(agent, 'receipt.cancel_upload', { uploadId: cancelled.uploadId });
    expect(await other.finish()).toBe(401);
    await waitForClaim(false);
    expect(await receiptCount()).toBe(before);
  });

  it('ends an upload that does not arrive in time and gives the number back', async () => {
    const upload = await oneUpload();
    const url = upload.files[0]?.url as string;
    const request = httpRequest(url.replace(app.origin, hasty.origin), { method: 'PUT', headers: { authorization: `Bearer ${upload.key}`, 'x-marie-request': '1', 'content-length': 1000 } });
    const status = await new Promise<number>((resolve, reject) => {
      request.on('response', (response) => resolve(response.resume().statusCode ?? 0));
      request.on('error', reject);
      request.write('%PDF-1.7');
    });
    request.destroy();
    expect(status).toBe(408);
    await waitForClaim(false);
    expect((await curl(url, upload.key, await pdf('in-time'))).status).toBe(201);
  });

  it('claims, holds and finishes only with the key, only while it is open, and only the own claim', async () => {
    const upload = await oneUpload();
    const hash = agentUploadKeyHash(upload.key);
    const receiptId = (await t.admin.query<{ id: string }>('SELECT id FROM receipt WHERE organization_id = $1 LIMIT 1', [owner.organizationId])).rows[0]?.id as string;
    const later = (minutes: number): Date => new Date(now.getTime() + minutes * 60_000);
    expect(await claimAgentUpload(t.db, agentUploadKeyHash('x'.repeat(43)), 1, now)).toBe(false);
    expect(await claimAgentUpload(t.db, hash, 1, later(16))).toBe(false);
    expect(await claimAgentUpload(t.db, hash, 1, now)).toBe(true);
    expect(await holdAgentUpload(t.db, hash, 1, now, later(16))).toBe(false);
    expect(await finishAgentUpload(t.db, hash, 1, later(1), now, receiptId)).toBe(false);
    await call(agent, 'receipt.cancel_upload', { uploadId: upload.uploadId });
    expect(await holdAgentUpload(t.db, hash, 1, now, later(1))).toBe(false);
    // the file was stored before the cancellation: the number is used up all the same, once
    expect(await finishAgentUpload(t.db, hash, 1, now, later(1), receiptId)).toBe(true);
    expect(await finishAgentUpload(t.db, hash, 1, now, later(1), receiptId)).toBe(false);
    const open = await oneUpload();
    await claimAgentUpload(t.db, agentUploadKeyHash(open.key), 1, now);
    await expect(finishAgentUpload(t.db, agentUploadKeyHash(open.key), 1, now, now, crypto.randomUUID())).rejects.toThrow(/foreign key/);
    await releaseAgentUpload(t.db, agentUploadKeyHash(open.key), 1, now);
  });

  it('adds a further file to a receipt', async () => {
    const first = await oneUpload();
    const { receiptId } = (await curl(first.files[0]?.url as string, first.key, await fileWith(samplePdf('page-1')))).json;
    const second = await requestUpload(agent, [{ fileName: 'Seite 2.pdf', receiptId }]);
    const added = await curl(second.files[0]?.url as string, second.key, await pdf('page-2'));
    expect(added).toMatchObject({ status: 201, json: { receiptId, created: true } });
    const n = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM receipt_file WHERE receipt_id = $1`, [receiptId])).rows[0]?.n;
    expect(n).toBe(2);
  });

  it('keeps the organizations apart', async () => {
    const stranger = await addAccount('owner-b@example.test');
    const other = await connectAgent(stranger);
    const mine = await oneUpload();
    const { receiptId } = (await curl(mine.files[0]?.url as string, mine.key, await pdf('tenant-a'))).json;
    const refused = await call(other, 'receipt.request_upload', { files: [{ fileName: 'x.pdf', receiptId }] });
    expect(refused['isError']).toBe(true);
    const open = await oneUpload();
    expect((await call(other, 'receipt.cancel_upload', { uploadId: open.uploadId }))['isError']).toBe(true);
    const theirs = await oneUpload(other);
    const before = await receiptCount();
    expect((await curl(theirs.files[0]?.url as string, theirs.key, await pdf('tenant-b'))).status).toBe(201);
    expect(await receiptCount()).toBe(before);
    expect(await receiptCount(stranger.organizationId)).toBe(1);
    // the application role sees no upload without an organization
    const client = await t.app.connect();
    try {
      expect((await client.query('SELECT count(*)::int AS n FROM agent_upload')).rows[0]).toEqual({ n: 0 });
    } finally {
      client.release();
    }
  });

  it('ends a key when the person loses the right to write receipts', async () => {
    const member = await addAccount('member@example.test', owner.organizationId);
    const theirs = await connectAgent(member);
    const upload = await oneUpload(theirs);
    await t.admin.query(`UPDATE membership SET role = 'advisor_reads' WHERE user_id = $1`, [member.userId]);
    expect(await curl(upload.files[0]?.url as string, upload.key, await pdf('lost-role'))).toMatchObject({ status: 401, json: { error: { reason: 'invalid_upload_key' } } });
  });

  it('ends a key at once when the grant is revoked', async () => {
    const member = await addAccount('member-2@example.test', owner.organizationId);
    const theirs = await connectAgent(member);
    const upload = await oneUpload(theirs);
    await t.admin.query(`UPDATE agent_grant SET revoked_at = $2 WHERE granted_by_user_id = $1`, [member.userId, now]);
    expect(await curl(upload.files[0]?.url as string, upload.key, await pdf('revoked'))).toMatchObject({ status: 401, json: { error: { reason: 'invalid_upload_key' } } });
  });

  it('sweeps uploads a day after their end, and no sooner', async () => {
    await oneUpload();
    const count = async () => (await t.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM agent_upload_file')).rows[0]?.n ?? -1;
    const before = await count();
    expect(await sweepAgentUploads(t.db, now)).toBe(0);
    expect(await count()).toBe(before);
    expect(await sweepAgentUploads(t.db, new Date(now.getTime() + 2 * 86_400_000))).toBeGreaterThan(0);
    expect(await count()).toBe(0);
    for (const key of keys) expect(lines.join('\n')).not.toContain(key);
  });
});

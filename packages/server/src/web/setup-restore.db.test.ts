/**
 * The routes of a restore into a fresh installation during its setup (ADR-0034, amendment of 2026-12-20): the setup token as the only credential, the
 * checks of the keys, the refusals and the effect on the setup itself. A real server on port 0 with a backup folder, PostgreSQL (a throw-away
 * database); the backup worker is a heartbeat file here (the worker's own work is tested in `backup-restore.test.ts`). Needs MARIE_TEST_DATABASE_URL.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore } from '@marie/files';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dirs, ensureDirs } from '../backup-files.js';
import { openRestoreKeys } from '../backup-restore-keys.js';
import { SecretBox } from './secret-box.js';
import { startWebServer, type WebServer } from './server.js';
import { totp } from './totp.js';

const KEY = new SecretBox(randomBytes(32));
const FAST = { memory: 256, passes: 1, parallelism: 1 };
const PASSWORD = `pw-${randomBytes(9).toString('hex')}`;
const BACKUP_KEY = randomBytes(32).toString('base64');
const OLD_SECRET = randomBytes(32).toString('base64');
const NAME = 'marie-upload-20261220T100000Z-aaaaaaaa.tar.enc';
let ipCounter = 100;

interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  json(): any;
}

class Client {
  readonly address = `198.51.100.${(ipCounter += 1)}`;
  constructor(readonly origin: string) {}

  async send(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, raw?: Buffer): Promise<Reply> {
    const headers: Record<string, string> = {
      origin: this.origin,
      'sec-fetch-site': 'same-origin',
      'x-marie-request': '1',
      'x-forwarded-for': this.address,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...extra,
    };
    const response = await fetch(new URL(path, this.origin), { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }), ...(raw !== undefined && { body: raw }) });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) };
  }
  get = (path: string) => this.send('GET', path);
  post = (path: string, body: unknown = {}) => this.send('POST', path, body);
  upload = (bytes: Buffer, token: string | undefined) =>
    this.send('POST', '/api/setup/restore/upload', undefined, { 'content-type': 'application/octet-stream', ...(token !== undefined && { 'x-marie-setup-token': token }) }, bytes);
}

describe.skipIf(!databaseTestsEnabled)('restore during setup through the HTTP API', () => {
  let t: TestDatabase;
  let app: WebServer;
  let volume: string;
  let token: string;
  const lines: string[] = [];
  const clock = (): Date => new Date('2026-12-20T10:00:00Z');
  const reason = (reply: Reply): string => `${reply.status} ${reply.json().error?.reason}`;
  const heartbeat = async (): Promise<void> => {
    await writeFile(dirs(volume).heartbeat, '');
    await utimes(dirs(volume).heartbeat, clock(), clock());
  };
  const body = (extra: Record<string, unknown> = {}) => ({ setupToken: token, archiveName: NAME, backupKey: BACKUP_KEY, secretKey: OLD_SECRET, ...extra });

  beforeAll(async () => {
    volume = await mkdtemp(join(tmpdir(), 'marie-sr-'));
    await ensureDirs(volume);
    t = await createTestDatabase();
    app = await startWebServer({
      secrets: KEY,
      db: t.db,
      fileStore: new InMemoryFileStore(),
      port: 0,
      trustedProxies: 1,
      maxFileBytes: 64 * 1024,
      clock,
      backupDirectory: volume,
      auth: { passwordParameters: FAST, idleSeconds: 600, absoluteSeconds: 3600 },
      log: (line) => lines.push(line),
    });
    token = app.setupToken as string;
  });
  afterAll(async () => {
    await app?.stop();
    await t?.drop();
    await rm(volume, { recursive: true, force: true });
  });

  const jobs = async (): Promise<string[]> => (await readdir(dirs(volume).jobs)).filter((name) => name.endsWith('.json'));

  it('tells the page whether a restore is possible: starting while the worker has no heartbeat, then available', async () => {
    const client = new Client(app.origin);
    const before = await client.get('/api/setup');
    expect(before.json()).toEqual({ needed: true, stage: 'none', restore: 'starting' });
    expect(before.headers.get('cache-control')).toBe('no-store');
    await heartbeat();
    expect((await client.get('/api/setup')).json()).toEqual({ needed: true, stage: 'none', restore: 'available' });
  });

  it('refuses a wrong token on every route, throttled, and an upload before its body is read', async () => {
    const client = new Client(app.origin);
    expect(reason(await client.post('/api/setup/restore/archives', { setupToken: 'wrong' }))).toBe('403 invalid_setup_token');
    expect(reason(await client.post('/api/setup/restore', body({ setupToken: 'wrong' })))).toBe('403 invalid_setup_token');
    const upload = await client.upload(Buffer.from('MARIEBK1 content'), undefined);
    expect(reason(upload)).toBe('403 invalid_setup_token');
    expect(upload.headers.get('connection')).toBe('close');
    expect(reason(await client.upload(Buffer.from('MARIEBK1 content'), 'wrong'))).toBe('403 invalid_setup_token');
    expect(await readdir(dirs(volume).archives)).toEqual([]);
    expect(await jobs()).toEqual([]);
    // the same address is slowed down after a few wrong tokens (the throttle of the setup)
    let throttled: Reply | undefined;
    for (let i = 0; i < 40 && throttled === undefined; i += 1) {
      const reply = await client.post('/api/setup/restore/archives', { setupToken: 'wrong' });
      if (reply.status !== 403) throttled = reply;
    }
    expect(throttled?.status).toBe(429);
  });

  it('needs the usual headers of a request of the app', async () => {
    const reply = await fetch(new URL('/api/setup/restore/archives', app.origin), { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, body: JSON.stringify({ setupToken: token }) });
    expect(reply.status).toBe(403);
    expect(((await reply.json()) as { error: { reason: string } }).error.reason).toBe('cross_site_request');
  });

  it('lists the archives, takes an upload with the token in a header, and refuses a file that is not an archive', async () => {
    const client = new Client(app.origin);
    expect((await client.post('/api/setup/restore/archives', { setupToken: token })).json()).toEqual({ archives: [] });
    expect(reason(await client.upload(Buffer.from('plain tar'), token))).toBe('400 not_a_backup');
    const uploaded = await client.upload(Buffer.concat([Buffer.from('MARIEBK1'), randomBytes(50)]), token);
    expect(uploaded.status).toBe(201);
    expect(uploaded.headers.get('cache-control')).toBe('no-store');
    const archive = uploaded.json().archive as { name: string; sizeBytes: number; kind: string };
    expect(archive).toMatchObject({ kind: 'upload', sizeBytes: 58 });
    expect((await client.post('/api/setup/restore/archives', { setupToken: token })).json().archives.map((a: { name: string }) => a.name)).toEqual([archive.name]);
    // keep it under the name the other tests use
    await rm(join(dirs(volume).archives, archive.name));
    await writeFile(join(dirs(volume).archives, NAME), 'MARIEBK1 content');
  });

  it('checks the two keys (base64 of 32 bytes, white space ignored), the archive and the service, and leaves archive and setup alone', async () => {
    const client = new Client(app.origin);
    for (const bad of ['', 'abc', randomBytes(32).toString('hex'), randomBytes(31).toString('base64')]) {
      expect(reason(await client.post('/api/setup/restore', body({ backupKey: bad })))).toBe('400 invalid_backup_key');
      expect(reason(await client.post('/api/setup/restore', body({ secretKey: bad })))).toBe('400 invalid_secret_key');
    }
    expect(reason(await client.post('/api/setup/restore', body({ archiveName: 'marie-upload-20261220T100000Z-bbbbbbbb.tar.enc' })))).toBe('404 backup_not_found');
    expect(reason(await client.post('/api/setup/restore', body({ archiveName: '../heartbeat' })))).toBe('404 backup_not_found');
    expect(reason(await client.post('/api/setup/restore', { setupToken: token }))).toBe('400 invalid_input');
    expect(await jobs()).toEqual([]);
    expect(await readdir(dirs(volume).archives)).toEqual([NAME]);
    expect((await client.get('/api/setup')).json().stage).toBe('none');
  });

  it('starts the restore: 202 with the job, the keys sealed in the request file only, and the setup waits for it', async () => {
    const client = new Client(app.origin);
    const spaced = `${BACKUP_KEY.slice(0, 11)} \n${BACKUP_KEY.slice(11)} `;
    const started = await client.post('/api/setup/restore', body({ backupKey: spaced }));
    expect(started.status).toBe(202);
    expect(started.headers.get('cache-control')).toBe('no-store');
    const job = started.json().job as { id: string; kind: string; status: string; archiveName: string };
    expect(job).toMatchObject({ kind: 'restore', status: 'queued', archiveName: NAME });
    expect(started.text).not.toContain('sealedKeys');
    for (const key of [BACKUP_KEY, OLD_SECRET]) expect(started.text).not.toContain(key);

    const [file] = await jobs();
    expect(file).toBe(`${job.id}.json`);
    const text = await readFile(join(dirs(volume).jobs, file as string), 'utf8');
    for (const key of [BACKUP_KEY, OLD_SECRET, Buffer.from(BACKUP_KEY, 'base64').toString('hex'), Buffer.from(OLD_SECRET, 'base64').toString('hex')]) expect(text).not.toContain(key);
    const request = JSON.parse(text) as { requestedBy: unknown; sealedKeys: string };
    expect(request.requestedBy).toBeNull();
    const opened = openRestoreKeys(KEY, job.id, request.sealedKeys);
    expect([opened.backupKey.toString('base64'), opened.secretKey.toString('base64')]).toEqual([BACKUP_KEY, OLD_SECRET]);
    expect(lines.join('\n')).not.toContain(BACKUP_KEY);

    // progress is the existing route, without a session
    const progress = await client.get(`/api/installation/restore/${job.id}`);
    expect(progress.json().job).toMatchObject({ id: job.id, kind: 'restore', status: 'queued' });
    // a second restore, an upload and a setup all wait
    expect(reason(await client.post('/api/setup/restore', body()))).toBe('409 backup_busy');
    expect(reason(await client.upload(Buffer.from('MARIEBK1'), token))).toBe('409 backup_busy');
    const setup = { setupToken: token, email: 'first@example.test', displayName: 'First', password: PASSWORD, organizationName: 'First GmbH', country: 'AT' };
    expect(reason(await client.post('/api/setup', setup))).toBe('409 backup_busy');
    expect(reason(await client.post('/api/setup/confirm', { setupToken: token, code: '000000' }))).toBe('409 backup_busy');
    // a wrong token is still a wrong token
    expect(reason(await new Client(app.origin).post('/api/setup', { ...setup, setupToken: 'wrong' }))).toBe('403 invalid_setup_token');
    // the database was not touched
    expect((await t.admin.query('SELECT count(*)::int AS n FROM app_user')).rows[0]).toEqual({ n: 0 });

    // the job ends (the worker would write this): the setup is possible again
    await writeFile(join(dirs(volume).state, `${job.id}.json`), JSON.stringify({ id: job.id, kind: 'restore', status: 'failed', step: 'open', archiveName: NAME, startedAt: '2026-12-20T10:00:00Z', finishedAt: '2026-12-20T10:00:05Z', error: { code: 'archive_not_opened', changed: false } }));
    await rm(join(dirs(volume).jobs, `${job.id}.json`));
    expect(await readdir(dirs(volume).archives)).toEqual([NAME]);
    expect((await client.post('/api/setup', setup)).status).toBe(201);
  });

  it('closes for good once the setup is complete: the token and the restore routes refuse, and GET /api/setup offers no restore', async () => {
    const client = new Client(app.origin);
    const pending = await t.admin.query<{ id: string }>('SELECT id FROM app_user');
    expect(pending.rows).toHaveLength(1);
    // the abandoned setup (enrolment pending) may still be replaced: the routes accept the token
    expect((await client.post('/api/setup/restore/archives', { setupToken: token })).status).toBe(200);
    // confirm the setup
    const record = await app.auth.store.totp(pending.rows[0]?.id as string);
    const plain = KEY.open(record?.pendingSecret as Buffer, `user_credential:totp:${pending.rows[0]?.id}`);
    expect((await client.post('/api/setup/confirm', { setupToken: token, code: totp(plain, clock()) })).status).toBe(200);
    expect((await client.get('/api/setup')).json()).toEqual({ needed: false, stage: 'complete', restore: 'none' });
    expect(reason(await client.post('/api/setup/restore/archives', { setupToken: token }))).toBe('403 invalid_setup_token');
    expect(reason(await client.post('/api/setup/restore', body()))).toBe('403 invalid_setup_token');
    expect(reason(await client.upload(Buffer.from('MARIEBK1'), token))).toBe('403 invalid_setup_token');
  });
});

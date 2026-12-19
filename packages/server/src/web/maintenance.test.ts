import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dirs, ensureDirs, quietFile, readActiveRestore, writeJsonAtomic } from '../backup-files.js';
import { RestoreMaintenance } from './maintenance.js';
import { startMaintenanceServer } from './maintenance-server.js';

const ID = '11111111-1111-4111-8111-111111111111';
const state = (patch: Record<string, unknown>) => ({ id: ID, kind: 'restore', status: 'running', step: 'open', archiveName: null, startedAt: '2026-12-19T10:00:00.000Z', finishedAt: null, error: null, ...patch });

const until = async (condition: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  for (let i = 0; i < 400; i += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};

describe('the maintenance of a restore', () => {
  let root: string;
  let servers: Server[];
  let exits: number[];
  let quiesced: number;
  const setState = (patch: Record<string, unknown>) => writeJsonAtomic(join(dirs(root).state, `${ID}.json`), state(patch));
  const maintenance = (extra: Partial<ConstructorParameters<typeof RestoreMaintenance>[0]> = {}) =>
    new RestoreMaintenance({
      directory: root,
      quiesce: async () => void (quiesced += 1),
      exit: (code) => void exits.push(code),
      pollMs: 5,
      exitDelayMs: 10,
      drainMs: 200,
      ...extra,
    });
  /** A server like the real one: the gate first, then an application that answers 200 "app" to anything. */
  const serve = async (m: RestoreMaintenance): Promise<string> => {
    const server = createServer((req, res) => {
      m.track(res);
      if (m.gate(req, res)) return;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('app');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'marie-mt-'));
    await ensureDirs(root);
    servers = [];
    exits = [];
    quiesced = 0;
  });
  afterEach(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  });

  it('serves normally until the job waits for the server, then answers 503 maintenance to everything but the health check and the status', async () => {
    const m = maintenance();
    const base = await serve(m);
    await setState({ step: 'database' });
    m.watch(ID);
    expect((await fetch(`${base}/api/anything`)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(m.entered).toBe(false);

    await setState({ step: 'waiting_for_server' });
    await until(() => m.quiet, 'quiet');
    expect(quiesced).toBe(1);
    expect(existsSync(quietFile(root, ID))).toBe(true);

    for (const [method, path] of [['GET', '/api/auth/session'], ['POST', '/api/commands/x.y'], ['GET', '/'], ['GET', '/mcp'], ['POST', '/mcp'], ['GET', '/api/health/x'], ['POST', '/api/health'], ['GET', '/api/installation/restore']] as const) {
      const response = await fetch(`${base}${path}`, { method });
      expect([method, path, response.status]).toEqual([method, path, 503]);
      expect(await response.json()).toMatchObject({ error: { reason: 'maintenance', code: 'maintenance' } });
    }
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    expect((await fetch(`${base}/api/installation/restore/${ID}`)).status).toBe(200);
    expect(exits).toEqual([]);

    await setState({ status: 'done', step: null, finishedAt: '2026-12-19T10:05:00.000Z' });
    await until(() => exits.length > 0, 'the exit');
    expect(exits).toEqual([0]);
  });

  it('exits after a failed job too, once the server went quiet', async () => {
    const m = maintenance();
    await serve(m);
    await setState({ step: 'waiting_for_server' });
    m.watch(ID);
    await until(() => m.quiet, 'quiet');
    await setState({ status: 'failed', error: { code: 'server_not_quiet', changed: false } });
    await until(() => exits.length > 0, 'the exit');
    expect(exits).toEqual([0]);
  });

  it('does nothing to the server when the job fails before it is asked to be quiet', async () => {
    const m = maintenance();
    const base = await serve(m);
    await setState({ step: 'migrate' });
    m.watch(ID);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await setState({ status: 'failed', step: 'migrate', error: { code: 'secret_key_mismatch', changed: false } });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(exits).toEqual([]);
    expect(m.entered).toBe(false);
    expect(quiesced).toBe(0);
    expect((await fetch(`${base}/api/anything`)).status).toBe(200);
  });

  it('waits for a request in flight before it ends its work', async () => {
    const m = maintenance();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const server = createServer((req, res) => {
      m.track(res);
      if (m.gate(req, res)) return;
      void held.then(() => res.end('late'));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const slow = fetch(`${base}/api/slow`).then((response) => response.text());
    await new Promise((resolve) => setTimeout(resolve, 20));
    await setState({ step: 'waiting_for_server' });
    m.watch(ID);
    await until(() => m.entered, 'maintenance');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(quiesced).toBe(0);
    expect(m.quiet).toBe(false);
    release();
    expect(await slow).toBe('late');
    await until(() => m.quiet, 'quiet');
    expect(quiesced).toBe(1);
  });

  it('goes on after the limit when a request never ends', async () => {
    const m = maintenance({ drainMs: 30 });
    const server = createServer((req, res) => {
      m.track(res);
      if (!m.gate(req, res)) res.writeHead(200).write('never ends');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    void fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/stuck`).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await setState({ step: 'waiting_for_server' });
    m.watch(ID);
    await until(() => m.quiet, 'quiet');
    expect(quiesced).toBe(1);
  });

  describe('at start', () => {
    it('finds a restore that runs at "waiting_for_server" or "swap", and no other', async () => {
      for (const step of ['open', 'safety_backup', 'database', 'migrate', 'files']) {
        await setState({ step });
        expect(await readActiveRestore(root), step).toBeUndefined();
      }
      await setState({ status: 'failed', step: 'swap' });
      expect(await readActiveRestore(root)).toBeUndefined();
      await setState({ status: 'failed', step: 'swap', error: { code: 'interrupted', changed: true } });
      expect(await readActiveRestore(root)).toBeUndefined();
      await setState({ step: 'waiting_for_server' });
      expect((await readActiveRestore(root))?.id).toBe(ID);
      await setState({ step: 'swap' });
      expect((await readActiveRestore(root))?.step).toBe('swap');
    });

    it('starts in maintenance without a database, writes the quiet file, answers health and status only, and ends with the job', async () => {
      await setState({ step: 'swap' });
      const active = await readActiveRestore(root);
      const m = maintenance();
      const server = await startMaintenanceServer({ directory: root, maintenance: m, state: active as NonNullable<typeof active>, host: '127.0.0.1', port: 0, log: () => undefined });
      servers.push(server);
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect(existsSync(quietFile(root, ID))).toBe(true);
      expect((await fetch(`${base}/api/health`)).status).toBe(200);
      const status = await fetch(`${base}/api/installation/restore/${ID}`);
      expect(await status.json()).toMatchObject({ job: { id: ID, status: 'running', step: 'swap' } });
      expect((await fetch(`${base}/api/installation/restore/22222222-2222-4222-8222-222222222222`)).status).toBe(404);
      const refused = await fetch(`${base}/api/auth/session`);
      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({ error: { code: 'maintenance' } });
      expect(exits).toEqual([]);
      await setState({ status: 'failed', step: 'swap', error: { code: 'interrupted', changed: true } });
      await until(() => exits.length > 0, 'the exit');
      expect(exits).toEqual([0]);
      expect(quiesced).toBe(0);
    });
  });
});

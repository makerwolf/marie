import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostFile, MAX_FILE_BYTES, readHost, readUpdateFiles, requestFile, stateFile, writeRequest } from './update-files.js';

const NOW = new Date('2026-12-20T12:00:00Z');
const ID = '3f2b8a52-7c3e-4f0a-9d3a-0a5b0c4d1e11';
const OTHER = '9a1c3d52-7c3e-4f0a-9d3a-0a5b0c4d1e22';
const minutesAgo = (n: number): string => new Date(NOW.getTime() - n * 60_000).toISOString();

describe('the files shared with the update service of the host', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'marie-update-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const put = (file: string, value: unknown) => writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  const request = (over: Record<string, unknown> = {}) => ({ id: ID, tag: 'v2026.12.0-alpha.5', requestedAt: minutesAgo(1), allowUncomparable: false, ...over });
  const state = (over: Record<string, unknown> = {}) => ({ id: ID, tag: 'v2026.12.0-alpha.5', from: 'v2026.12.0-alpha.4', step: 'building', error: null, startedAt: minutesAgo(2), endedAt: null, ...over });

  it('counts the host as there while host.json is younger than three minutes', async () => {
    expect(await readHost(dir, NOW)).toEqual({ available: false, installed: null });
    await put(hostFile(dir), { at: minutesAgo(1), installed: 'v2026.12.0-alpha.4', agent: 1 });
    expect(await readHost(dir, NOW)).toEqual({ available: true, installed: 'v2026.12.0-alpha.4' });
    await put(hostFile(dir), { at: minutesAgo(4), installed: 'v2026.12.0-alpha.4', agent: 1 });
    expect((await readHost(dir, NOW)).available).toBe(false);
    await put(hostFile(dir), { at: new Date(NOW.getTime() + 3_600_000).toISOString(), installed: 'x', agent: 1 });
    expect((await readHost(dir, NOW)).available).toBe(false);
  });

  it('ignores files of the wrong shape, too large or not JSON', async () => {
    await put(hostFile(dir), 'not json');
    expect((await readHost(dir, NOW)).available).toBe(false);
    await put(hostFile(dir), { at: 'yesterday', installed: 'x', agent: 1 });
    expect((await readHost(dir, NOW)).available).toBe(false);
    await put(stateFile(dir), state({ step: 'rm -rf' }));
    expect((await readUpdateFiles(dir, NOW)).state).toBeNull();
    await put(stateFile(dir), state({ id: '../../etc' }));
    expect((await readUpdateFiles(dir, NOW)).state).toBeNull();
    await put(stateFile(dir), JSON.stringify(state({ from: 'x'.repeat(MAX_FILE_BYTES) })));
    expect((await readUpdateFiles(dir, NOW)).state).toBeNull();
  });

  it('maps an unknown error code to none and keeps the rest', async () => {
    await put(stateFile(dir), state({ step: 'failed', error: 'Traceback: secret', endedAt: minutesAgo(1) }));
    const view = await readUpdateFiles(dir, NOW);
    expect(view.state).toMatchObject({ step: 'failed', error: null });
    expect(view.busy).toBe(false);
  });

  it('is busy while a fresh request waits or a state is not final', async () => {
    expect((await readUpdateFiles(dir, NOW)).busy).toBe(false);
    await put(requestFile(dir), request());
    const waiting = await readUpdateFiles(dir, NOW);
    expect(waiting.busy).toBe(true);
    expect(waiting.pending?.id).toBe(ID);
    await put(stateFile(dir), state());
    const running = await readUpdateFiles(dir, NOW);
    expect(running).toMatchObject({ busy: true, pending: null });
    await put(stateFile(dir), state({ step: 'done', endedAt: minutesAgo(0) }));
    expect((await readUpdateFiles(dir, NOW)).busy).toBe(false);
  });

  it('treats a request older than 15 minutes with no state as not taken and removes it', async () => {
    await put(requestFile(dir), request({ requestedAt: minutesAgo(16) }));
    const view = await readUpdateFiles(dir, NOW);
    expect(view).toMatchObject({ pending: null, busy: false });
    expect(view.expiredRequest?.id).toBe(ID);
    expect(await readdir(dir)).not.toContain('request.json');
    expect((await readUpdateFiles(dir, NOW)).expiredRequest).toBeNull();
  });

  it('does not take an old request for pending when a state answers it, but a state of another request does not answer', async () => {
    await put(requestFile(dir), request({ requestedAt: minutesAgo(60) }));
    await put(stateFile(dir), state({ step: 'done', endedAt: minutesAgo(50) }));
    expect(await readUpdateFiles(dir, NOW)).toMatchObject({ pending: null, expiredRequest: null });
    await put(stateFile(dir), state({ id: OTHER, step: 'done', endedAt: minutesAgo(50) }));
    expect((await readUpdateFiles(dir, NOW)).expiredRequest?.id).toBe(ID);
  });

  it('writes the request through a temporary file and leaves nothing else behind', async () => {
    await writeRequest(dir, { id: ID, tag: 'v2026.12.0-alpha.5', requestedAt: NOW.toISOString(), allowUncomparable: true });
    expect(await readdir(dir)).toEqual(['request.json']);
    expect(JSON.parse(await readFile(requestFile(dir), 'utf8'))).toEqual({ id: ID, tag: 'v2026.12.0-alpha.5', requestedAt: NOW.toISOString(), allowUncomparable: true });
  });
});

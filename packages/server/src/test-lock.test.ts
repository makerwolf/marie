import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';

// The lock of the test runs is a plain script of the repository (scripts/test-lock.mjs), without types.
const SCRIPT = new URL('../../../scripts/test-lock.mjs', import.meta.url).href;
type Release = () => Promise<void>;
const { acquireTestLock } = (await import(/* @vite-ignore */ SCRIPT)) as {
  acquireTestLock(options: { port: number; log: (text: string) => void }): Promise<Release>;
};

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

describe('the lock of the test runs', () => {
  it('lets one run through at a time, who waits longest first', async () => {
    const port = await freePort();
    const events: string[] = [];
    const run = async (name: string): Promise<void> => {
      const release = await acquireTestLock({ port, log: () => events.push(`${name} waits`) });
      events.push(`${name} starts`);
      await sleep(20);
      events.push(`${name} ends`);
      await release();
    };
    const release = await acquireTestLock({ port, log: () => {} });
    const waiting: Promise<void>[] = [];
    for (const name of ['b', 'c', 'd']) {
      waiting.push(run(name));
      await expect.poll(() => events).toContain(`${name} waits`);
    }
    expect(events).toEqual(['b waits', 'c waits', 'd waits']);
    await release();
    await Promise.all(waiting);
    expect(events.filter((event) => !event.endsWith('waits'))).toEqual(['b starts', 'b ends', 'c starts', 'c ends', 'd starts', 'd ends']);
  });

  it('is free again when the process that holds it is killed', async () => {
    const port = await freePort();
    const code = `const { acquireTestLock } = await import(${JSON.stringify(SCRIPT)}); await acquireTestLock({ port: ${port} }); console.log('held'); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await once(child.stdout, 'data');
      const messages: string[] = [];
      const waiting = acquireTestLock({ port, log: (text) => messages.push(text) });
      await expect.poll(() => messages.length).toBe(1);
      expect(messages[0]).toContain(`process ${child.pid}`);
      child.kill('SIGKILL');
      await (await waiting)();
      expect(messages[1]).toContain('starting after');
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('does not wait for another program on the port', async () => {
    const other = createServer((socket) => socket.on('error', () => {}).resume().end('HTTP/1.1 400 Bad Request\r\n\r\n')).listen(0, '127.0.0.1');
    await once(other, 'listening');
    const messages: string[] = [];
    const release = await acquireTestLock({ port: (other.address() as AddressInfo).port, log: (text) => messages.push(text) });
    await release();
    expect(messages).toEqual([expect.stringContaining('another program')]);
    await new Promise((done) => other.close(done));
  });
});

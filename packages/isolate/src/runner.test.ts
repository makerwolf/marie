import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createRunner, IsolateError, type Runner } from './index.js';

const entry = fileURLToPath(new URL('./test-child.mjs', import.meta.url));

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IsolateError) return error.code;
    throw error;
  }
  return 'resolved';
}

describe('runner', () => {
  const runner: Runner = createRunner({ entry, timeoutMs: 10_000 });

  it('runs a task in a child and returns the result, also binary data', async () => {
    expect(await runner.run('sum', [1, 2, 3])).toBe(6);
    const echoed = await runner.run<{ bytes: Uint8Array }>('echo', { bytes: new Uint8Array([1, 2, 3]) });
    expect([...echoed.bytes]).toEqual([1, 2, 3]);
  });

  it('gives the child an empty environment', async () => {
    const withSecret = createRunner({ entry, env: { ONLY: '1' } });
    process.env['MARIE_TEST_SECRET'] = 'x';
    const names = await withSecret.run<string[]>('env', null);
    expect(names).toContain('ONLY');
    expect(names).not.toContain('MARIE_TEST_SECRET');
    delete process.env['MARIE_TEST_SECRET'];
  });

  it('kills a child that holds too much memory', async () => {
    const started = Date.now();
    expect(await codeOf(runner.run('hog', { megabytes: 2000 }, { memoryLimitBytes: 160 * 1024 * 1024 }))).toBe('memory_limit');
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it('stops a child that takes too long', async () => {
    expect(await codeOf(runner.run('sleep', { ms: 5000 }, { timeoutMs: 300 }))).toBe('timeout');
  });

  it('refuses a result above the limit', async () => {
    expect(await codeOf(runner.run('big', { bytes: 2 * 1024 * 1024 }, { maxResultBytes: 1024 * 1024 }))).toBe('result_too_large');
    expect((await runner.run<Buffer>('big', { bytes: 1000 }, { maxResultBytes: 1024 * 1024 })).byteLength).toBe(1000);
  });

  it('reports a child that dies or exits without an answer', async () => {
    expect(await codeOf(runner.run('crash', null))).toBe('crashed');
    expect(await codeOf(runner.run('exit', null))).toBe('crashed');
  });

  it('passes on the error of a handler and names an unknown task', async () => {
    await expect(runner.run('fail', null)).rejects.toMatchObject({ code: 'task_failed', message: 'went wrong' });
    expect(await codeOf(runner.run('nope', null))).toBe('task_failed');
  });

  it('runs at most two children at once and queues the rest', async () => {
    const queued = createRunner({ entry, maxConcurrent: 2 });
    const started = Date.now();
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => queued.run<string>('sleep', { ms: 600 }).then(() => ({ n, at: Date.now() - started }))));
    // Five calls, two at a time: three rounds. One round is at least 600 ms.
    expect(Math.max(...results.map((r) => r.at))).toBeGreaterThanOrEqual(1800);
  });

  it('stop kills running children, rejects waiting calls and refuses new ones', async () => {
    const stoppable = createRunner({ entry, maxConcurrent: 2 });
    const calls = [1, 2, 3].map(() => codeOf(stoppable.run('sleep', { ms: 20_000 })));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const started = Date.now();
    await stoppable.stop();
    expect(Date.now() - started).toBeLessThan(3000);
    expect(await Promise.all(calls)).toEqual(['stopped', 'stopped', 'stopped']);
    expect(await codeOf(stoppable.run('sum', [1]))).toBe('stopped');
  });

  it('aborts a running child and a queued call via AbortSignal and frees the slot (H-4)', async () => {
    const abortable = createRunner({ entry, maxConcurrent: 1, timeoutMs: 20_000 });
    const pre = new AbortController();
    pre.abort();
    expect(await codeOf(abortable.run('sum', [1], { signal: pre.signal }))).toBe('aborted');

    const first = new AbortController();
    const second = new AbortController();
    const running = codeOf(abortable.run('sleep', { ms: 20_000 }, { signal: first.signal }));
    const queued = codeOf(abortable.run('sleep', { ms: 20_000 }, { signal: second.signal }));
    await new Promise((resolve) => setTimeout(resolve, 250));
    second.abort();
    expect(await queued).toBe('aborted');

    const started = Date.now();
    first.abort();
    expect(await running).toBe('aborted');
    expect(Date.now() - started).toBeLessThan(3000);
    // Slot is free again for new work.
    expect(await abortable.run('sum', [2, 3])).toBe(5);
    await abortable.stop();
  });
});

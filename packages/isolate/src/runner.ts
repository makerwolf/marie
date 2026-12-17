/**
 * The parent side: one fresh child process per call, with limits the child
 * cannot talk its way out of.
 *
 * Why a process and not a worker thread: inflated data (a decompression bomb)
 * lives in ArrayBuffers outside the V8 heap, which `resourceLimits` of a
 * worker does not cover. A child process has an RSS the parent can read and a
 * SIGKILL the child cannot catch (docs/spikes/0039).
 */
import { execFile, fork, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { deserialize } from 'node:v8';
import { IsolateError } from './error.js';
import type { ReplyMessage, TaskMessage } from './protocol.js';

/** Resident memory at which the child is killed. */
export const DEFAULT_MEMORY_LIMIT_BYTES = 512 * 1024 * 1024;
/** Wall-clock time of one call. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** How often the resident memory is read: where `/proc` exists (Linux). */
export const DEFAULT_POLL_INTERVAL_MS = 25;
/** How often it is read elsewhere (one `ps` process per read). */
export const DEFAULT_PS_POLL_INTERVAL_MS = 100;
/** Largest serialised result. */
export const DEFAULT_MAX_RESULT_BYTES = 64 * 1024 * 1024;
/** Children at once; further calls wait. */
export const DEFAULT_MAX_CONCURRENT = 2;
/** The old space of the child's V8 heap; buffers are not part of it, the memory limit above covers them. */
export const CHILD_HEAP_MB = 256;

const PAGE_SIZE = 4096;

export interface CallLimits {
  readonly memoryLimitBytes?: number;
  readonly timeoutMs?: number;
  readonly maxResultBytes?: number;
}

export interface RunOptions extends CallLimits {
  /** Aborts a queued or running call and kills its child process (`IsolateError('aborted')`). */
  readonly signal?: AbortSignal | undefined;
}

export interface RunnerOptions extends CallLimits {
  /** Absolute path of the compiled child entry (a file that calls `runChild`). */
  readonly entry: string;
  readonly pollIntervalMs?: number;
  readonly maxConcurrent?: number;
  /** Environment of the child. Default: empty, so that it holds none of the server's secrets. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface Runner {
  /** Runs `task` in a fresh child and returns its result; rejects with an `IsolateError`. */
  run<T>(task: string, payload: unknown, limits?: RunOptions): Promise<T>;
  /** Kills the running children, rejects the waiting calls and refuses new ones. For shutdown. */
  stop(): Promise<void>;
}

function residentBytesLinux(pid: number): Promise<number | undefined> {
  return readFile(`/proc/${pid}/statm`, 'utf8').then(
    (text) => {
      const pages = Number(text.split(' ')[1]);
      return Number.isFinite(pages) ? pages * PAGE_SIZE : undefined;
    },
    () => undefined,
  );
}

function residentBytesPs(pid: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 2000 }, (error, stdout) => {
      const kilobytes = Number(stdout.trim());
      resolve(error === null && Number.isFinite(kilobytes) && stdout.trim() !== '' ? kilobytes * 1024 : undefined);
    });
  });
}

export function createRunner(options: RunnerOptions): Runner {
  const linux = process.platform === 'linux';
  const readResident = linux ? residentBytesLinux : residentBytesPs;
  const pollMs = options.pollIntervalMs ?? (linux ? DEFAULT_POLL_INTERVAL_MS : DEFAULT_PS_POLL_INTERVAL_MS);
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
  let stopped = false;

  /** Each running call: kills its child and rejects with the given error; resolves when the child is gone. */
  const running = new Set<(error: IsolateError) => Promise<void>>();
  const waiting: { start: () => void; reject: (error: IsolateError) => void; cleanup: () => void }[] = [];

  function execute(task: string, payload: unknown, limits: Required<CallLimits>, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new IsolateError('aborted'));
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = fork(options.entry, [], {
          serialization: 'advanced',
          execArgv: [`--max-old-space-size=${CHILD_HEAP_MB}`],
          env: { ...options.env },
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
      } catch {
        reject(new IsolateError('crashed', 'the child could not be started'));
        return;
      }
      let outcome: { readonly value: unknown } | { readonly error: IsolateError } | undefined;
      let timer: NodeJS.Timeout | undefined;
      let poller: NodeJS.Timeout | undefined;
      let closed = false;
      let closeWaiters: (() => void)[] = [];

      const onSignalAbort = (): void => {
        void abort(new IsolateError('aborted'));
      };

      const conclude = (result: NonNullable<typeof outcome>): Promise<void> => {
        if (outcome !== undefined) return closedPromise;
        outcome = result;
        clearTimeout(timer);
        clearTimeout(poller);
        signal?.removeEventListener('abort', onSignalAbort);
        if (!closed) child.kill('SIGKILL');
        return closedPromise;
      };
      const closedPromise = new Promise<void>((done) => {
        closeWaiters.push(done);
      });
      const abort = (error: IsolateError): Promise<void> => conclude({ error });
      running.add(abort);

      child.once('close', (code, exitSignal) => {
        closed = true;
        clearTimeout(timer);
        clearTimeout(poller);
        signal?.removeEventListener('abort', onSignalAbort);
        running.delete(abort);
        outcome ??= { error: new IsolateError('crashed', `the child ended without an answer (${exitSignal ?? `exit ${String(code)}`})`) };
        if ('error' in outcome) reject(outcome.error);
        else resolve(outcome.value);
        for (const done of closeWaiters) done();
        closeWaiters = [];
      });
      child.once('error', () => void abort(new IsolateError('crashed', 'the child could not be started')));
      if (signal !== undefined) {
        if (signal.aborted) {
          onSignalAbort();
          return;
        }
        signal.addEventListener('abort', onSignalAbort, { once: true });
      }
      child.on('message', (raw) => {
        if (outcome !== undefined) return;
        const reply = raw as ReplyMessage;
        if (reply.ok) {
          try {
            void conclude({ value: deserialize(Buffer.from(reply.data.buffer, reply.data.byteOffset, reply.data.byteLength)) });
          } catch {
            void abort(new IsolateError('crashed', 'the answer of the child could not be read'));
          }
        } else void abort(new IsolateError(reply.code, reply.message));
      });

      timer = setTimeout(() => void abort(new IsolateError('timeout', `no answer within ${limits.timeoutMs} ms`)), limits.timeoutMs);

      const pid = child.pid;
      const poll = (): void => {
        if (outcome !== undefined || pid === undefined) return;
        void readResident(pid).then((bytes) => {
          if (outcome !== undefined) return;
          if (bytes !== undefined && bytes > limits.memoryLimitBytes) {
            void abort(new IsolateError('memory_limit', `the child went above ${Math.round(limits.memoryLimitBytes / 1024 / 1024)} MB`));
          } else poller = setTimeout(poll, pollMs);
        });
      };
      poller = setTimeout(poll, pollMs);

      const message: TaskMessage = { task, payload, maxResultBytes: limits.maxResultBytes };
      child.send(message, (error) => {
        if (error !== null) void abort(new IsolateError('crashed', 'the task could not be sent to the child'));
      });
    });
  }

  function pump(): void {
    while (!stopped && running.size < maxConcurrent && waiting.length > 0) {
      const next = waiting.shift();
      if (next === undefined) break;
      next.cleanup();
      next.start();
    }
  }

  return {
    run<T>(task: string, payload: unknown, limits: RunOptions = {}): Promise<T> {
      if (stopped) return Promise.reject(new IsolateError('stopped'));
      const signal = limits.signal;
      if (signal?.aborted) return Promise.reject(new IsolateError('aborted'));
      const effective: Required<CallLimits> = {
        memoryLimitBytes: limits.memoryLimitBytes ?? options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES,
        timeoutMs: limits.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxResultBytes: limits.maxResultBytes ?? options.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES,
      };
      return new Promise<T>((resolve, reject) => {
        const start = (): void => {
          execute(task, payload, effective, signal).then((value) => resolve(value as T), reject).finally(pump);
        };
        // `running` counts the children that are started; starting happens synchronously in `execute`.
        if (running.size < maxConcurrent) start();
        else {
          const onQueuedAbort = (): void => {
            const index = waiting.indexOf(entry);
            if (index >= 0) waiting.splice(index, 1);
            reject(new IsolateError('aborted'));
          };
          const entry = {
            start,
            reject,
            cleanup: () => signal?.removeEventListener('abort', onQueuedAbort),
          };
          waiting.push(entry);
          signal?.addEventListener('abort', onQueuedAbort, { once: true });
        }
      });
    },

    async stop(): Promise<void> {
      stopped = true;
      for (const entry of waiting.splice(0)) {
        entry.cleanup();
        entry.reject(new IsolateError('stopped'));
      }
      await Promise.all([...running].map((abort) => abort(new IsolateError('stopped'))));
    },
  };
}

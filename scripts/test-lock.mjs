/**
 * One test run at a time on this machine, over all worktrees and sessions: a run that starts while another one is
 * going waits until that one has ended. Several runs side by side overload the machine, and tests that pass alone then
 * hit their time limits.
 *
 * It is the first global setup of vitest (vitest.config.ts, packages/web/vitest.config.ts) and of Playwright
 * (packages/web/playwright.config.ts), so it holds however a run is started. The lock is a listening port on the
 * loopback address: the operating system gives it to one process only and takes it back when that process ends, also
 * after a crash or `kill -9`, so no stale lock can stay behind. Whoever waits keeps a connection to the holder; its end
 * is the signal to try again, and the holder names the order (who waits longest goes first).
 *
 * `MARIE_TEST_LOCK=off` runs without it. Watch mode never takes it: it would hold it until somebody ends it.
 */
import { connect, createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const HOST = '127.0.0.1';
// Below the ranges the systems take ports for outgoing connections from.
const PORT = 23940;
const PROTOCOL = 'marie-test-lock-1';
/** Between two waiting runs at a release, so that the first in the order has the port before the next one asks. */
const TURN_MS = 300;
/** A holder on a very busy machine may take a while to answer; a foreign program on the port never does. */
const ANSWER_MS = 60_000;
const REMIND_MS = 60_000;
/** Connections in a row that ended without an answer, before the port counts as somebody else's. */
const MAX_SILENT = 50;

const say = (text) => process.stderr.write(`[test-lock] ${text}\n`);

/** Calls `onMessage` with every JSON line that arrives, with `undefined` for a line that is none. */
function readLines(socket, onMessage) {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        message = undefined;
      }
      onMessage(message?.protocol === PROTOCOL ? message : undefined);
    }
  });
}

const send = (socket, message) => socket.write(`${JSON.stringify({ protocol: PROTOCOL, ...message })}\n`);

/** Takes the port. Gives the function that releases it, or `undefined` when another process has it. */
function tryListen(port) {
  return new Promise((resolve, reject) => {
    const since = Date.now();
    const waiting = new Map();
    const server = createServer((socket) => {
      waiting.set(socket, Number.MAX_SAFE_INTEGER);
      socket.unref();
      socket.on('error', () => {});
      socket.on('close', () => waiting.delete(socket));
      readLines(socket, (message) => {
        if (typeof message?.since === 'number') waiting.set(socket, message.since);
      });
      send(socket, { pid: process.pid, folder: process.cwd(), since });
    });
    server.once('error', (error) => (error.code === 'EADDRINUSE' ? resolve(undefined) : reject(error)));
    server.listen({ host: HOST, port }, () => {
      // The lock must not keep a finished run alive.
      server.unref();
      resolve(async () => {
        const closed = new Promise((done) => server.close(done));
        const order = [...waiting].sort(([, a], [, b]) => a - b);
        for (const [index, [socket]] of order.entries()) {
          send(socket, { turn: index });
          socket.destroySoon();
        }
        await closed;
      });
    });
  });
}

/** Waits at the holder. Gives the place in the order, `silent` when it ended without a word, `foreign` when it is no lock. */
function waitForHolder(port, since, onHolder) {
  return new Promise((resolve) => {
    let holder;
    let turn = 0;
    let foreign = false;
    const socket = connect({ host: HOST, port });
    const noAnswer = setTimeout(() => {
      foreign = true;
      socket.destroy();
    }, ANSWER_MS);
    let reminder;
    socket.on('connect', () => send(socket, { since }));
    socket.on('error', () => {});
    readLines(socket, (message) => {
      if (message === undefined) {
        foreign = holder === undefined;
        if (foreign) socket.destroy();
      } else if (typeof message.turn === 'number') {
        turn = message.turn;
      } else if (holder === undefined) {
        holder = message;
        clearTimeout(noAnswer);
        onHolder(holder);
        reminder = setInterval(() => onHolder(holder), REMIND_MS);
      }
    });
    socket.on('close', () => {
      clearTimeout(noAnswer);
      clearInterval(reminder);
      resolve(foreign ? 'foreign' : holder === undefined ? 'silent' : turn);
    });
  });
}

const minutes = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')} min`;

/** Waits for the lock and takes it. Gives the function that releases it. */
export async function acquireTestLock({ port = PORT, log = say } = {}) {
  const since = Date.now();
  let silent = 0;
  let waited = false;
  for (;;) {
    const release = await tryListen(port);
    if (release !== undefined) {
      if (waited) log(`The other run has ended, starting after ${minutes(Date.now() - since)}.`);
      return release;
    }
    const result = await waitForHolder(port, since, (holder) => {
      waited = true;
      log(
        `Another test run is going (process ${holder.pid} in ${holder.folder}, for ${minutes(Date.now() - holder.since)}). ` +
          `Waiting for ${minutes(Date.now() - since)}; no need to start again. MARIE_TEST_LOCK=off runs without waiting.`,
      );
    });
    silent = result === 'silent' ? silent + 1 : 0;
    if (result === 'foreign' || silent > MAX_SILENT) {
      log(`Port ${port} belongs to another program, running without the lock.`);
      return async () => {};
    }
    await sleep(result === 'silent' ? 100 : result * TURN_MS);
  }
}

// vitest loads this file once per project, so what they share lies at the process.
const SHARED = Symbol.for(PROTOCOL);

/** The global setup of vitest (gets the project) and Playwright (gets the configuration). Gives the teardown. */
export default async function globalSetup(context) {
  if (process.env.MARIE_TEST_LOCK === 'off' || context?.config?.watch === true) return () => {};
  const shared = (globalThis[SHARED] ??= { users: 0, release: undefined });
  shared.users += 1;
  shared.release ??= acquireTestLock();
  await shared.release;
  return async () => {
    shared.users -= 1;
    if (shared.users > 0) return;
    const release = await shared.release;
    shared.release = undefined;
    await release();
  };
}

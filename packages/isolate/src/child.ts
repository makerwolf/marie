/**
 * The child side of a single-use process: register named handlers, answer
 * exactly one task, exit. Imports only Node built-ins so that a test child can
 * load it without a build.
 */
import { writeFileSync } from 'node:fs';
import { serialize } from 'node:v8';
import type { ReplyMessage, TaskMessage } from './protocol.js';

export type TaskHandlers = Readonly<Record<string, (payload: never) => Promise<unknown> | unknown>>;

/**
 * Marks this process as the first victim of the kernel's out-of-memory killer
 * (Linux only, best effort): when the container hits its memory limit, the
 * child dies and the server survives. Lowering the score needs a privilege;
 * raising it does not.
 */
export function preferAsOomVictim(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    writeFileSync('/proc/self/oom_score_adj', '1000');
    return true;
  } catch {
    return false;
  }
}

/** Call once at the top of a child entry file. Handles one task and exits. */
export function runChild(handlers: TaskHandlers): void {
  preferAsOomVictim();
  const send = process.send?.bind(process);
  if (send === undefined) throw new Error('A child entry must be started with fork().');
  // The parent went away: nothing to answer to.
  process.once('disconnect', () => process.exit(1));
  process.once('message', (raw: TaskMessage) => {
    void (async () => {
      let reply: ReplyMessage;
      try {
        const handler = handlers[raw.task];
        if (handler === undefined) throw new Error(`unknown task ${String(raw.task)}`);
        const result = await handler(raw.payload as never);
        const data = serialize(result);
        reply = data.byteLength > raw.maxResultBytes
          ? { ok: false, code: 'result_too_large', message: 'the result is larger than the limit' }
          : { ok: true, data };
      } catch (error) {
        reply = { ok: false, code: 'task_failed', message: error instanceof Error ? error.message : 'task failed' };
      }
      send(reply, () => process.exit(0));
    })();
  });
}

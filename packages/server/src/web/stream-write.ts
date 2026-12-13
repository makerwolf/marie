/**
 * Writing a chunk to a response that may be slow or gone. A pause for backpressure waits for `drain` or `close`; both
 * waits share one AbortController that is aborted afterwards, so no listener stays behind (not even the one for `error`
 * that `once` adds) and no orphaned promise can reject later. A client that went away is a value, not an error.
 */
import { once } from 'node:events';
import type { Writable } from 'node:stream';

/** Thrown by `writeChunk` callers that must unwind (the ZIP writer) when the client went away; not a failure of the server. */
export class ClientGoneError extends Error {
  constructor() {
    super('The client went away.');
    this.name = 'ClientGoneError';
  }
}

/** A response that cannot take more: destroyed, already closed, or ended (a write after `end` is an error). */
const gone = (res: Writable): boolean => res.destroyed || res.closed || res.writableEnded;

/** Writes one chunk. Returns `false` when the client is gone (before, during or right after the write), `true` when the chunk was accepted and the stream is ready again. */
export async function writeChunk(res: Writable, chunk: Uint8Array): Promise<boolean> {
  if (gone(res)) return false;
  const ready = res.write(chunk);
  // A write can destroy the stream on the spot (a socket that failed), without any pause.
  if (gone(res)) return false;
  if (ready) return true;
  const controller = new AbortController();
  const { signal } = controller;
  try {
    // `close` may arrive without `destroyed` being set; only `drain` means the stream is ready again.
    const outcome = await Promise.race([once(res, 'drain', { signal }).then(() => 'drain' as const), once(res, 'close', { signal }).then(() => 'close' as const)]);
    if (outcome === 'close') return false;
  } catch (error) {
    // `error` on the response ends the wait with a rejection of `once`: the client is gone as far as this write is concerned.
    if (!(error instanceof Error) || error.name === 'AbortError') throw error;
    return false;
  } finally {
    controller.abort();
  }
  return !gone(res);
}

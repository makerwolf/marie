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

/** Writes one chunk. Returns `false` when the client is gone (before or during the pause), `true` when the chunk was accepted and the stream is ready again. */
export async function writeChunk(res: Writable, chunk: Uint8Array): Promise<boolean> {
  if (res.destroyed) return false;
  if (res.write(chunk)) return true;
  const controller = new AbortController();
  const { signal } = controller;
  try {
    await Promise.race([once(res, 'drain', { signal }), once(res, 'close', { signal })]);
  } catch (error) {
    // `error` on the response ends the wait with a rejection of `once`: the client is gone as far as this write is concerned.
    if (!(error instanceof Error) || error.name === 'AbortError') throw error;
    return false;
  } finally {
    controller.abort();
  }
  return !res.destroyed;
}

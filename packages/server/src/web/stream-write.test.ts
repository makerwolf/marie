import { EventEmitter } from 'node:events';
import type { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { writeChunk } from './stream-write.js';

class FakeResponse extends EventEmitter {
  destroyed = false;
  closed = false;
  writableEnded = false;
  destroyOnWrite = false;
  full = false;
  write(): boolean {
    if (this.destroyOnWrite) this.destroyed = true;
    return !this.full;
  }
}
const asWritable = (fake: FakeResponse): Writable => fake as unknown as Writable;
const counts = (fake: FakeResponse) => ['drain', 'close', 'error'].map((name) => fake.listenerCount(name));

describe('writeChunk', () => {
  it('accepts a chunk at once when there is no backpressure', async () => {
    const res = new FakeResponse();
    expect(await writeChunk(asWritable(res), new Uint8Array(1))).toBe(true);
  });

  it('leaves no listener behind after many paused writes, and a later error rejects nothing', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const res = new FakeResponse();
      res.on('error', () => undefined); // the server's own handler, like a real response has
      const before = counts(res);
      res.full = true;
      for (let i = 0; i < 200; i += 1) {
        const pending = writeChunk(asWritable(res), new Uint8Array(1));
        res.emit('drain');
        expect(await pending).toBe(true);
      }
      expect(counts(res)).toEqual(before);
      res.emit('error', new Error('socket hang up'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('ends the wait when the client closes during a pause, and cleans up', async () => {
    const res = new FakeResponse();
    res.full = true;
    const before = counts(res);
    const pending = writeChunk(asWritable(res), new Uint8Array(1));
    res.destroyed = true;
    res.emit('close');
    expect(await pending).toBe(false);
    expect(counts(res)).toEqual(before);
  });

  it('reports a response that is already gone, and an error during the pause, as a client that went away', async () => {
    const gone = new FakeResponse();
    gone.destroyed = true;
    expect(await writeChunk(asWritable(gone), new Uint8Array(1))).toBe(false);

    const res = new FakeResponse();
    res.full = true;
    const before = counts(res);
    const pending = writeChunk(asWritable(res), new Uint8Array(1));
    res.emit('error', new Error('boom'));
    expect(await pending).toBe(false);
    expect(counts(res)).toEqual(before);
  });

  it('reports a response that is closed or ended before the write, and one the write itself destroyed', async () => {
    const closed = new FakeResponse();
    closed.closed = true;
    expect(await writeChunk(asWritable(closed), new Uint8Array(1))).toBe(false);
    const ended = new FakeResponse();
    ended.writableEnded = true;
    expect(await writeChunk(asWritable(ended), new Uint8Array(1))).toBe(false);
    const broken = new FakeResponse();
    broken.destroyOnWrite = true;
    expect(await writeChunk(asWritable(broken), new Uint8Array(1))).toBe(false);
  });

  it('gives false for a close during the pause even when the stream was not marked destroyed, and cleans up', async () => {
    const res = new FakeResponse();
    res.full = true;
    const before = counts(res);
    const pending = writeChunk(asWritable(res), new Uint8Array(1));
    res.emit('close');
    expect(await pending).toBe(false);
    expect(counts(res)).toEqual(before);
  });
});

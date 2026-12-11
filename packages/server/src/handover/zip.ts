/**
 * A streaming ZIP writer over `fflate` (MIT): entries are pushed one after the other and every chunk the writer produces goes to `write` before the
 * next one is pushed, so neither the archive nor a document is ever held in memory (a chunk of a document at a time). Text is deflated, stored
 * documents (PDF, images, XML of an e-invoice) are stored as they are. File names are UTF-8.
 */
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

export class ZipStreamWriter {
  readonly #write: (chunk: Uint8Array) => Promise<void>;
  readonly #mtime: Date;
  readonly #zip: Zip;
  #queue: Uint8Array[] = [];
  #error: Error | undefined;

  constructor(write: (chunk: Uint8Array) => Promise<void>, mtime: Date) {
    this.#write = write;
    this.#mtime = mtime;
    this.#zip = new Zip((error, chunk) => {
      if (error !== null) this.#error = error instanceof Error ? error : new Error(String(error));
      else this.#queue.push(chunk);
    });
  }

  async #flush(): Promise<void> {
    if (this.#error !== undefined) throw this.#error;
    const chunks = this.#queue;
    this.#queue = [];
    for (const chunk of chunks) if (chunk.length > 0) await this.#write(chunk);
  }

  /** A whole entry from memory; `compress` for text. */
  async addBytes(path: string, bytes: Uint8Array, compress: boolean): Promise<void> {
    const entry = compress ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
    entry.mtime = this.#mtime;
    this.#zip.add(entry);
    entry.push(bytes, true);
    await this.#flush();
  }

  /** An entry from a stream of chunks, stored. */
  async addStream(path: string, chunks: AsyncIterable<Uint8Array>): Promise<void> {
    const entry = new ZipPassThrough(path);
    entry.mtime = this.#mtime;
    this.#zip.add(entry);
    let pending: Uint8Array | undefined;
    for await (const chunk of chunks) {
      // The last chunk must carry the final flag, so one chunk is held back.
      if (pending !== undefined) {
        entry.push(pending, false);
        await this.#flush();
      }
      pending = chunk;
    }
    entry.push(pending ?? new Uint8Array(0), true);
    await this.#flush();
  }

  async finish(): Promise<void> {
    this.#zip.end();
    await this.#flush();
  }
}

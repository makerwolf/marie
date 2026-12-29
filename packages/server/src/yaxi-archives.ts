/**
 * The diagnostic archives of failed YAXI calls (ADR-0032, section 5). YAXI's support asks for them; only YAXI can decrypt them, and they may hold
 * personal data. So MARIE only keeps them in a folder of the server and sends them to nobody: whether YAXI gets one is a person's decision.
 * An archive can be fetched for as long as the ticket of the call is valid (minutes), which is why it is fetched right after the failure.
 */
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describeError, type FetchYaxiArchive } from '@marie/bank-yaxi';

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const KEEP_FILES = 20;
/** Fetches at once; a failure beyond that has its log line only. */
const MAX_RUNNING = 3;
const DEADLINE_MS = 30_000;
const RETRY_AFTER_MS = 10_000;
const MAX_CHARACTERS = 20 * 1024 * 1024;

/** Only names of this form are ever deleted: `yaxi-20261228T093000Z-<ticket id>.txt`. */
const NAME = /^yaxi-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-[\w-]{1,80}\.txt$/u;

export interface YaxiArchivesOptions {
  readonly directory: string;
  readonly log: (line: string) => void;
  /** Tests. */
  readonly now?: () => number;
  readonly retryAfterMs?: number;
  readonly deadlineMs?: number;
}

class ArchiveTimeout extends Error {}
class ArchiveUnusable extends Error {}

export class YaxiArchives {
  readonly #o: YaxiArchivesOptions;
  #running = 0;

  constructor(options: YaxiArchivesOptions) {
    this.#o = options;
  }

  /** Fetches the archive (a second time if the first try fails) and writes it to the folder. Never throws; the log names the file or the kind of the error. */
  async keep(ticketId: string, fetch: FetchYaxiArchive): Promise<void> {
    if (this.#running >= MAX_RUNNING) return;
    this.#running += 1;
    try {
      const archive = await this.#fetch(fetch).catch(async () => {
        await new Promise((resolve) => setTimeout(resolve, this.#o.retryAfterMs ?? RETRY_AFTER_MS).unref());
        return this.#fetch(fetch);
      });
      const stamp = new Date(this.#now()).toISOString().replace(/[-:]|\.\d+/gu, '');
      const name = `yaxi-${stamp}-${ticketId.replace(/[^\w-]/gu, '').slice(0, 80)}.txt`;
      await mkdir(this.#o.directory, { recursive: true, mode: 0o700 });
      // The form in which YAXI's documentation prints it (https://docs.yaxi.tech/diagnostics.html): its support gets the file as it is.
      await writeFile(join(this.#o.directory, name), `Trace for ticket ${ticketId}:\n${archive}\n`, { mode: 0o600, flag: 'wx' });
      this.#o.log(`[bank-yaxi] ticket ${ticketId}: diagnostic archive kept as ${name}`);
      await this.prune();
    } catch (error) {
      const { error: kind, code } = describeError(error);
      this.#o.log(`[bank-yaxi] ticket ${ticketId}: no diagnostic archive, ${kind}${code === null ? '' : ` ${code}`}`);
    } finally {
      this.#running -= 1;
    }
  }

  /** Deletes archives older than 30 days and all but the newest 20. Never throws. */
  async prune(): Promise<void> {
    try {
      const names = (await readdir(this.#o.directory)).filter((name) => NAME.test(name)).sort().reverse();
      const old = names.filter((name, index) => index >= KEEP_FILES || this.#now() - keptAt(name) > KEEP_MS);
      for (const name of old) await rm(join(this.#o.directory, name), { force: true });
    } catch (error) {
      const { error: kind, code } = describeError(error);
      if (code !== 'ENOENT') this.#o.log(`[bank-yaxi] old diagnostic archives could not be deleted, ${kind}${code === null ? '' : ` ${code}`}`);
    }
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  async #fetch(fetch: FetchYaxiArchive): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ArchiveTimeout()), this.#o.deadlineMs ?? DEADLINE_MS);
      timer.unref();
    });
    try {
      const archive = await Promise.race([fetch(), deadline]);
      if (archive.trim() === '' || archive.length > MAX_CHARACTERS) throw new ArchiveUnusable();
      return archive;
    } finally {
      clearTimeout(timer);
    }
  }
}

function keptAt(name: string): number {
  const [, year, month, day, hour, minute, second] = NAME.exec(name) ?? [];
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
}

/**
 * The system under test: the real server (as `pnpm server` composes it) on a free port, a throw-away PostgreSQL
 * database, the built web app. Time is a variable: the TOTP rule "a code is accepted only for a higher time step than
 * any before" would otherwise make every test wait up to 30 seconds.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTestDatabase, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore } from '@marie/files';
import { SecretBox, startWebServer, type WebServer, type WebServerOptions } from '@marie/server';

export const WEB_DIST = fileURLToPath(new URL('../dist', import.meta.url));

export interface Harness {
  readonly origin: string;
  /** The one-time setup token the server printed at start. */
  readonly setupToken: string;
  /** The server's clock. */
  now(): Date;
  /** Moves the server's clock forward. */
  advance(seconds: number): void;
  /** A code the server has not seen yet for this key: moves the clock one TOTP step and computes the code for it. */
  freshCode(secret: string): string;
  stop(): Promise<void>;
}

export async function startHarness(options: { mailCaptureDirectory?: string; importDirectory?: string; backupDirectory?: string; storageDirectories?: WebServerOptions['storageDirectories']; importFetchTesting?: WebServerOptions['importFetchTesting']; bankFetch?: WebServerOptions['bankFetch']; startAt?: string } = {}): Promise<Harness> {
  const database: TestDatabase = await createTestDatabase();
  // `startAt`: the server's clock starts at this instant and runs on from there (a test that needs a day of the year, such as December).
  let offsetMs = options.startAt === undefined ? 0 : Date.parse(options.startAt) - Date.now();
  const clock = (): Date => new Date(Date.now() + offsetMs);
  let server: WebServer;
  try {
    server = await startWebServer({
      db: database.db,
      fileStore: new InMemoryFileStore(),
      secrets: new SecretBox(randomBytes(32)),
      host: '127.0.0.1',
      port: 0,
      webDirectory: WEB_DIST,
      maxFileBytes: 1024 * 1024,
      ...(options.mailCaptureDirectory !== undefined && { mailCaptureDirectory: options.mailCaptureDirectory }),
      ...(options.importDirectory !== undefined && { importDirectory: options.importDirectory }),
      ...(options.backupDirectory !== undefined && { backupDirectory: options.backupDirectory }),
      ...(options.storageDirectories !== undefined && { storageDirectories: options.storageDirectories }),
      ...(options.importFetchTesting !== undefined && { importFetchTesting: options.importFetchTesting }),
      ...(options.bankFetch !== undefined && { bankFetch: options.bankFetch }),
      clock,
      // Fast hashing parameters: the real ones (64 MiB) are checked by the server's own tests.
      auth: { passwordParameters: { memory: 256, passes: 1, parallelism: 1 } },
      log: () => undefined,
    });
  } catch (error) {
    await database.drop();
    throw error;
  }
  if (server.setupToken === undefined) throw new Error('The fresh database offered no setup token.');
  const setupToken = server.setupToken;
  return {
    origin: server.origin,
    setupToken,
    now: clock,
    advance: (seconds) => {
      offsetMs += seconds * 1000;
    },
    freshCode(secret) {
      offsetMs += 30_000;
      return totpCode(secret, clock());
    },
    async stop() {
      await server.stop();
      await database.drop();
    },
  };
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of text.replace(/[\s=]/gu, '').toUpperCase()) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238, as an authenticator app computes it: SHA-1, 30 seconds, six digits. */
export function totpCode(secret: string, at: Date): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / 1000 / 30)));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = (digest.at(-1) ?? 0) & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, '0');
}

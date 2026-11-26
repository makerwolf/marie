/**
 * The MARIE server: HTTP API with human sign-in (password and TOTP), sessions, first-run setup, file upload and
 * download, and the web build if configured.
 *
 *   pnpm db:migrate               (owner role, once and after every update)
 *   MARIE_DATABASE_URL=postgres://marie_app:...@host/marie pnpm server
 *
 * Configuration: environment variables, documented in .env.example. On a fresh database it prints a one-time setup
 * token (once, never again; a restart before the first user exists prints a new one).
 */
import { fileURLToPath } from 'node:url';
import { createDatabase, createPool } from '@marie/db';
import { DiskFileStore } from '@marie/storage-disk';
import { ConfigError, readServeConfig } from './web/config.js';
import { startWebServer } from './web/server.js';

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

let config;
try {
  config = readServeConfig(process.env, fileURLToPath(new URL('../../../', import.meta.url)));
} catch (error) {
  fail(error instanceof ConfigError ? error.message : String(error));
}
const settings = config as NonNullable<typeof config>;

const fileStore = new DiskFileStore({ root: settings.fileDirectory });
try {
  await fileStore.ensureRoot();
} catch (error) {
  fail(`The file directory ${settings.fileDirectory} cannot be used: ${error instanceof Error ? error.message : String(error)}`);
}

const pool = createPool(settings.databaseUrl, { max: 10, applicationName: 'marie-server' });
const app = await startWebServer({
  db: createDatabase(pool),
  fileStore,
  host: settings.host,
  port: settings.port,
  ...(settings.publicOrigin !== undefined && { publicOrigin: settings.publicOrigin }),
  ...(settings.webDirectory !== undefined && { webDirectory: settings.webDirectory }),
  trustedProxies: settings.trustedProxies,
  maxFileBytes: settings.maxFileBytes,
  auth: { idleSeconds: settings.idleSeconds, absoluteSeconds: settings.absoluteSeconds, issuer: settings.issuer },
  log: (line) => console.log(line),
}).catch(async (error: unknown) => {
  await pool.end();
  return fail(`Start-up failed: ${error instanceof Error ? error.message : String(error)}`);
});

console.log(`MARIE is listening on ${app.origin}${settings.publicOrigin === undefined ? '' : ` (public origin ${settings.publicOrigin})`}`);
console.log(`Receipt files: ${settings.fileDirectory} (limit ${Math.floor(settings.maxFileBytes / 1024 / 1024)} MB per file)`);
console.log(settings.webDirectory === undefined ? 'Web app: none configured (API only; set MARIE_WEB_DIR)' : `Web app: ${settings.webDirectory}`);
if (settings.publicOrigin === undefined && settings.host !== '127.0.0.1' && settings.host !== '::1') {
  console.warn('WARNING: MARIE_PUBLIC_ORIGIN is not set although the server listens beyond loopback. Without TLS, session cookies and passwords travel in the clear.');
}
if (app.setupToken !== undefined) {
  console.log('');
  console.log('FIRST-RUN SETUP. No user exists yet. Setup token (shown once, valid until the first user is confirmed):');
  console.log(`  ${app.setupToken}`);
  console.log('');
}

function shutdown(): void {
  void app
    .stop()
    .then(() => pool.end())
    .finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

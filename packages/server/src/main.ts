/**
 * DEVELOPMENT PREVIEW: single user, no sign-in, no UI.
 *
 *   pnpm db:up && pnpm db:migrate
 *   MARIE_DEV_PASSWORD=<12+ characters> pnpm dev:server      (or copy .env.example to .env)
 *
 * Environment: MARIE_DATABASE_URL (application role `marie_app`), MARIE_DEV_PASSWORD
 * (the development user's login), MARIE_DEV_PORT (default 3930), MARIE_DEV_VAT_SCHEME
 * (default AT:standard), MARIE_DEV_DCR=1 (dynamic client registration for MCP hosts
 * that need it). Listens on 127.0.0.1 only. The bootstrap is idempotent and runs at start-up.
 */
import { createDatabase, createPool } from '@marie/db';
import { startDevServer } from './app.js';
import { DEV_LOGIN_NAME } from './bootstrap.js';

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const password = process.env['MARIE_DEV_PASSWORD'];
// The placeholder of .env.example is public: it must never work as a login.
if (password === undefined || password.length < 12 || password === 'dev-only-change-me') {
  fail("MARIE_DEV_PASSWORD must be set to your own password of at least 12 characters, not the placeholder (it is the development user's login; see .env.example).");
}
const databaseUrl = process.env['MARIE_DATABASE_URL'];
if (databaseUrl === undefined || databaseUrl === '') {
  fail('MARIE_DATABASE_URL must be set to the application role URL (see .env.example). Run pnpm db:migrate first.');
}
const port = Number(process.env['MARIE_DEV_PORT'] ?? 3930);
if (!Number.isInteger(port) || port < 1 || port > 65_535 || port === 3920) {
  fail(`MARIE_DEV_PORT ${process.env['MARIE_DEV_PORT']} is not usable (3920 is reserved).`);
}

console.log('MARIE development preview: single user, no sign-in, no UI. Not for real data.');

const pool = createPool(databaseUrl ?? '', { max: 10, applicationName: 'marie-dev-server' });
const app = await startDevServer({
  db: createDatabase(pool),
  userPassword: password ?? '',
  port,
  log: (line) => console.log(line),
  ...(process.env['MARIE_DEV_VAT_SCHEME'] !== undefined && { vatScheme: process.env['MARIE_DEV_VAT_SCHEME'] }),
  ...(process.env['MARIE_DEV_DCR'] === '1' && { dynamicClientRegistration: {} }),
}).catch(async (error: unknown) => {
  await pool.end();
  return fail(`Start-up failed: ${error instanceof Error ? error.message : String(error)}`);
});

console.log(`MCP endpoint:           ${app.resourceUrl}`);
console.log(`Authorization server:   ${app.issuer}`);
console.log(`Resource metadata:      ${app.origin}/.well-known/oauth-protected-resource/mcp`);
console.log(`Pre-registered client:  marie-dev-client (public, PKCE S256, redirect http://127.0.0.1/callback with any port)`);
console.log(`Login:                  ${DEV_LOGIN_NAME} / the password from MARIE_DEV_PASSWORD`);
console.log(`Approvals (stand-in):   curl -H 'x-marie-dev-approve: yes' ${app.origin}/dev/pending`);

function shutdown(): void {
  void app
    .stop()
    .then(() => pool.end())
    .finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

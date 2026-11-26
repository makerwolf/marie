/**
 * Operator command line (database owner role):
 *
 *   MARIE_DATABASE_OWNER_URL=postgres://marie_owner:...@host/marie MARIE_SECRET_KEY=... pnpm auth:reset <e-mail>
 *
 * Gives the user a new generated password, a new authenticator secret and ten new recovery codes, ends their sessions
 * and clears the sign-in throttling. Prints them once; hand them to the person over a channel you trust, and have them
 * change the password and re-enrol the authenticator at once. This is how a locked-out single user recovers when the
 * recovery codes are gone: there is no e-mail yet.
 */
import { createPool } from '@marie/db';
import { UnknownUserError, resetCredentials } from './web/admin.js';
import { SecretBox } from './web/secret-box.js';

const [command, email] = process.argv.slice(2);
if (command !== 'reset' || email === undefined || process.argv.length > 4) {
  console.error('Usage: pnpm auth:reset <e-mail>   (needs MARIE_DATABASE_OWNER_URL, the database owner role)');
  process.exit(2);
}
const url = process.env['MARIE_DATABASE_OWNER_URL'];
if (url === undefined || url === '') {
  console.error('MARIE_DATABASE_OWNER_URL must be set to the owner role URL (the one used for pnpm db:migrate).');
  process.exit(2);
}

const pool = createPool(url ?? '', { max: 1, applicationName: 'marie-admin' });
try {
  const reset = await resetCredentials(pool, email, { box: SecretBox.fromEnvironment(process.env) });
  console.log(`Credentials of ${reset.email} were reset. All their sessions ended. Shown once:`);
  console.log(`  New password:       ${reset.password}`);
  console.log(`  Authenticator key:  ${reset.totpSecret}`);
  console.log(`  Authenticator URI:  ${reset.otpauthUri}`);
  console.log('  Recovery codes:');
  for (const code of reset.recoveryCodes) console.log(`    ${code}`);
} catch (error) {
  console.error(error instanceof UnknownUserError ? error.message : `Reset failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}

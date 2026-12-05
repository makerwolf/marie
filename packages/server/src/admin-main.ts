/**
 * Operator command line (database owner role):
 *
 *   MARIE_DATABASE_OWNER_URL=postgres://marie_owner:...@host/marie MARIE_SECRET_KEY=... pnpm auth:reset <e-mail>
 *   MARIE_DATABASE_OWNER_URL=... MARIE_SECRET_KEY=... [MARIE_SECRET_KEY_PREVIOUS=...] pnpm secrets:reseal
 *
 * reset: gives the user a new generated password, a new authenticator secret and ten new recovery codes, ends their
 * sessions and clears the sign-in throttling. Prints them once; hand them to the person over a channel you trust, and have
 * them change the password and re-enrol the authenticator at once. This is how a locked-out single user recovers when the
 * recovery codes are gone: there is no e-mail yet.
 *
 * reseal: opens every stored authenticator secret, mail password and bank connection data with the configured key(s), seals plain-text
 * authenticator secrets and re-seals values of an older key with the current one. Run it after every change of
 * MARIE_SECRET_KEY (put the old key into MARIE_SECRET_KEY_PREVIOUS first); the deployment runs it on every start.
 * Idempotent. Prints counts only. Exits with 1 if a value cannot be opened with the configured keys.
 */
import { createPool } from '@marie/db';
import { UnknownUserError, resealSecrets, resetCredentials } from './web/admin.js';
import { SecretBox } from './web/secret-box.js';

const [command, email] = process.argv.slice(2);
const valid = (command === 'reset' && email !== undefined && process.argv.length === 4) || (command === 'reseal' && email === undefined);
if (!valid) {
  console.error('Usage: pnpm auth:reset <e-mail>  |  pnpm secrets:reseal   (needs MARIE_DATABASE_OWNER_URL, the database owner role, and MARIE_SECRET_KEY)');
  process.exit(2);
}
const url = process.env['MARIE_DATABASE_OWNER_URL'];
if (url === undefined || url === '') {
  console.error('MARIE_DATABASE_OWNER_URL must be set to the owner role URL (the one used for pnpm db:migrate).');
  process.exit(2);
}

const pool = createPool(url ?? '', { max: 1, applicationName: 'marie-admin' });
try {
  const box = SecretBox.fromEnvironment(process.env);
  if (command === 'reseal') {
    const report = await resealSecrets(pool, box);
    console.log(`Authenticator secrets: ${report.totpSealed} sealed (were plain text), ${report.totpResealed} re-sealed with the current key.`);
    console.log(`Mail passwords: ${report.mailResealed} re-sealed with the current key.`);
    console.log(`Bank connection data: ${report.bankConnectionsResealed} re-sealed with the current key.`);
    console.log(`Bank fetch keys: ${report.bankFetchKeysResealed} re-sealed with the current key.`);
  } else {
    const reset = await resetCredentials(pool, email ?? '', { box });
    console.log(`Credentials of ${reset.email} were reset. All their sessions ended. Shown once:`);
    console.log(`  New password:       ${reset.password}`);
    console.log(`  Authenticator key:  ${reset.totpSecret}`);
    console.log(`  Authenticator URI:  ${reset.otpauthUri}`);
    console.log('  Recovery codes:');
    for (const code of reset.recoveryCodes) console.log(`    ${code}`);
  }
} catch (error) {
  console.error(
    error instanceof UnknownUserError ? error.message : `${command === 'reseal' ? 'Reseal' : 'Reset'} failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}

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
 * Idempotent. Prints counts only. Exits with 1 if a value cannot be opened with the configured keys. It re-seals the backup keys too (ADR-0034).
 *
 * The backup commands serve `deploy/marie backup` and `restore` (ADR-0034). They need MARIE_DATABASE_OWNER_URL and MARIE_SECRET_KEY, print no key
 * and take none as an argument:
 *   backup-key-exists                                        exit 0 if a backup key is stored, 3 if none (prints nothing)
 *   backup-nightly-includes-import                           exit 0 if the nightly backup takes the exports of the old system along (the setting of the web app), 3 if not (prints nothing)
 *   backup-keep-days <fallback>                              prints after how many days old archives go (0: never): the setting of the web app, else the fallback
 *   backup-folder-report <archives> <bytes> <newest> <oldest> <disk KB> <free KB> <yes|no|unknown> <fallback>
 *                                                            leaves for the web app what the host knows of its backup folder (MARIE_BACKUP_DIR/host.json)
 *   backup-encrypt                                           stdin to stdout, with the current key; prints `key <fingerprint>` to stderr; 3 if no key
 *   backup-decrypt                                           stdin to stdout, tries every stored key; 3 if no key is stored, 4 if none opens the archive
 *   backup-recorded <archive-file-name> <encrypted|unencrypted> [fingerprint]
 *                                                            records a finished backup (the fingerprint is required for an encrypted one)
 */
import { createPool } from '@marie/db';
import { BackupCryptoError } from './backup-crypto.js';
import { UnknownUserError, resealSecrets, resetCredentials } from './web/admin.js';
import { hostFolderFromArguments, writeHostFolder } from './backup-files.js';
import { backupKeepDays, backupKeyExists, decryptWithStoredKeys, nightlyBackupIncludesImport, encryptWithStoredKey, recordFinishedBackup } from './web/backup-admin.js';
import { SecretBox } from './web/secret-box.js';

const USAGE =
  'Usage: pnpm auth:reset <e-mail>  |  pnpm secrets:reseal  |  backup-key-exists  |  backup-nightly-includes-import  |  backup-keep-days <fallback>  |  backup-folder-report …  |  backup-encrypt  |  backup-decrypt  |  ' +
  'backup-recorded <archive-file-name> <encrypted|unencrypted> [fingerprint]   (needs MARIE_DATABASE_OWNER_URL, the database owner role, and MARIE_SECRET_KEY)';
/** Exit codes of the backup commands that the script on the host tells apart. */
const EXIT_NO_KEY = 3;
const EXIT_WRONG_KEY = 4;

const [command, ...rest] = process.argv.slice(2);
const valid =
  (command === 'reset' && rest.length === 1) ||
  (command === 'backup-keep-days' && rest.length === 1) ||
  (command === 'backup-folder-report' && rest.length === 8) ||
  ((command === 'reseal' || command === 'backup-key-exists' || command === 'backup-nightly-includes-import' || command === 'backup-encrypt' || command === 'backup-decrypt') && rest.length === 0) ||
  (command === 'backup-recorded' && (rest.length === 2 || rest.length === 3) && (rest[1] === 'encrypted' || rest[1] === 'unencrypted'));
if (!valid) {
  console.error(USAGE);
  process.exit(2);
}
const email = command === 'reset' ? rest[0] : undefined;
const url = process.env['MARIE_DATABASE_OWNER_URL'];
if (url === undefined || url === '') {
  console.error('MARIE_DATABASE_OWNER_URL must be set to the owner role URL (the one used for pnpm db:migrate).');
  process.exit(2);
}

const pool = createPool(url ?? '', { max: 1, applicationName: 'marie-admin' });
try {
  if (command === 'backup-key-exists') {
    process.exitCode = (await backupKeyExists(pool)) ? 0 : EXIT_NO_KEY;
  } else if (command === 'backup-nightly-includes-import') {
    process.exitCode = (await nightlyBackupIncludesImport(pool)) ? 0 : EXIT_NO_KEY;
  } else if (command === 'backup-keep-days') {
    console.log(String(await backupKeepDays(pool, rest[0] ?? '')));
  } else if (command === 'backup-folder-report') {
    const directory = process.env['MARIE_BACKUP_DIR'];
    if (directory === undefined || directory === '') throw new Error('MARIE_BACKUP_DIR is not set.');
    const folder = hostFolderFromArguments(rest.slice(0, 7), await backupKeepDays(pool, rest[7] ?? ''), new Date());
    if (folder === undefined) throw new Error('The report of the backup folder cannot be read.');
    await writeHostFolder(directory, folder);
  } else if (command === 'backup-recorded') {
    await recordFinishedBackup(pool, { archiveName: rest[0] ?? '', encrypted: rest[1] === 'encrypted', keyFingerprint: rest[2] });
  } else if (command === 'backup-encrypt') {
    const fingerprint = await encryptWithStoredKey(pool, SecretBox.fromEnvironment(process.env), process.stdin, process.stdout);
    if (fingerprint === undefined) {
      console.error('No backup key is stored.');
      process.exitCode = EXIT_NO_KEY;
    } else {
      await new Promise<void>((resolve, reject) => {
        process.stdout.on('error', reject);
        process.stdout.end(() => resolve());
      });
      console.error(`key ${fingerprint}`);
    }
  } else if (command === 'backup-decrypt') {
    const result = await decryptWithStoredKeys(pool, SecretBox.fromEnvironment(process.env), process.stdin, process.stdout);
    if (result === 'no_key') {
      console.error('No backup key is stored.');
      process.exitCode = EXIT_NO_KEY;
    } else {
      await new Promise<void>((resolve, reject) => {
        process.stdout.on('error', reject);
        process.stdout.end(() => resolve());
      });
    }
  } else if (command === 'reseal') {
    const report = await resealSecrets(pool, SecretBox.fromEnvironment(process.env));
    console.log(`Authenticator secrets: ${report.totpSealed} sealed (were plain text), ${report.totpResealed} re-sealed with the current key.`);
    console.log(`Mail passwords: ${report.mailResealed} re-sealed with the current key.`);
    console.log(`Bank connection data: ${report.bankConnectionsResealed} re-sealed with the current key.`);
    console.log(`Bank fetch keys: ${report.bankFetchKeysResealed} re-sealed with the current key.`);
    console.log(`Erste Connect credentials: ${report.ersteConnectResealed} re-sealed with the current key.`);
    console.log(`Provider tokens: ${report.extractionTokensResealed} re-sealed with the current key.`);
    console.log(`Backup keys: ${report.backupKeysResealed} re-sealed with the current key.`);
    console.log(`Signing keys: ${report.signingKeysResealed} re-sealed with the current key.`);
    console.log(`Invitation enrolments: ${report.invitationEnrolmentsResealed} re-sealed with the current key.`);
  } else {
    const reset = await resetCredentials(pool, email ?? '', { box: SecretBox.fromEnvironment(process.env) });
    console.log(`Credentials of ${reset.email} were reset. All their sessions ended. Shown once:`);
    console.log(`  New password:       ${reset.password}`);
    console.log(`  Authenticator key:  ${reset.totpSecret}`);
    console.log(`  Authenticator URI:  ${reset.otpauthUri}`);
    console.log('  Recovery codes:');
    for (const code of reset.recoveryCodes) console.log(`    ${code}`);
  }
} catch (error) {
  if (error instanceof UnknownUserError) console.error(error.message);
  else if (command === 'backup-decrypt' && error instanceof BackupCryptoError && /authentication failed/u.test(error.message)) {
    console.error('No stored backup key opens this archive.');
    process.exitCode = EXIT_WRONG_KEY;
  } else {
    const label = command === 'reseal' ? 'Reseal' : command === 'reset' ? 'Reset' : 'Backup command';
    console.error(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode ??= 1;
  }
  process.exitCode ??= 1;
} finally {
  await pool.end();
}

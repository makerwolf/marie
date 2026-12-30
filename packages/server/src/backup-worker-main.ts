/**
 * The backup worker as a long-lived container (`backup` of deploy/compose.yaml): the owner and admin database credentials and MARIE_SECRET_KEY live
 * here and in `reseal`, never in the web server. Needs MARIE_DATABASE_OWNER_URL, MARIE_DATABASE_ADMIN_URL, MARIE_SECRET_KEY, MARIE_BACKUP_DIR and MARIE_FILE_DIR (and, optionally, MARIE_IMPORT_DIR).
 */
import { spawn } from 'node:child_process';
import { backupSettingKeepDays, createDatabase, createPool } from '@marie/db';
import { openRestoreKeys } from './backup-restore-keys.js';
import { openStagingDatabase, shippedMigrationNames } from './backup-restore-staging.js';
import { BackupWorker, type ToolProcess, type ToolRunner } from './backup-worker.js';
import { backupKeyExists, decryptWithStoredKeys, encryptWithStoredKey, recordFinishedBackup } from './web/backup-admin.js';
import { SecretBox } from './web/secret-box.js';

const need = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`${name} must be set.`);
    process.exit(2);
  }
  return value;
};

/** Real programs. Their error output goes to this process's log, cut short; it never reaches a state file. */
const runner: ToolRunner = {
  spawn: ({ command, args, env }): ToolProcess => {
    // The tools get what they need (PG*), not the secret key or the database URLs.
    const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
    for (const name of ['MARIE_SECRET_KEY', 'MARIE_SECRET_KEY_PREVIOUS', 'MARIE_DATABASE_OWNER_URL', 'MARIE_DATABASE_ADMIN_URL']) delete childEnv[name];
    const child = spawn(command, [...args], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let tail = '';
    child.stderr.on('data', (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf8')).slice(-2000);
    });
    const exit = new Promise<number>((resolve) => {
      child.on('error', (error) => {
        console.error(`[backup] ${command} could not be started: ${error.message}`);
        resolve(-1);
      });
      child.on('close', (code) => {
        if (code !== 0 && tail !== '') console.error(`[backup] ${command} said: ${tail.trim()}`);
        resolve(code ?? -1);
      });
    });
    child.stdin.on('error', () => undefined);
    return { stdin: child.stdin, stdout: child.stdout, exit, kill: () => void child.kill('SIGTERM') };
  },
};

const ownerUrl = need('MARIE_DATABASE_OWNER_URL');
// The worker's own connection to the live database: ended during the swap of a restore (it would keep the database from being renamed) and opened again.
let pool = createPool(ownerUrl, { max: 2, applicationName: 'marie-backup' });
const box = SecretBox.fromEnvironment(process.env);
const worker = new BackupWorker({
  directory: need('MARIE_BACKUP_DIR'),
  filesDirectory: need('MARIE_FILE_DIR'),
  // Optional: the exports of the old system. Without it a backup that asks for them fails with `import_not_available`.
  ...(process.env['MARIE_IMPORT_DIR'] !== undefined && process.env['MARIE_IMPORT_DIR'] !== '' && { importDirectory: process.env['MARIE_IMPORT_DIR'] }),
  databaseAdminUrl: need('MARIE_DATABASE_ADMIN_URL'),
  runner,
  keys: {
    exists: () => backupKeyExists(pool),
    encrypt: (input, output) => encryptWithStoredKey(pool, box, input, output),
    decrypt: (input, output) => decryptWithStoredKeys(pool, box, input, output),
  },
  record: (run) => recordFinishedBackup(pool, { archiveName: run.archiveName, encrypted: true, keyFingerprint: run.fingerprint }),
  keepDays: () => backupSettingKeepDays(createDatabase(pool)),
  restore: {
    shippedMigrations: shippedMigrationNames,
    openStaging: (database, oldSecretKey) => openStagingDatabase(ownerUrl, database, box, oldSecretKey),
    // The live database through the worker's own connection (it is read at call time: the pool is replaced after a swap).
    liveSetupState: async () => {
      const state = (await pool.query<{ s: string }>('SELECT auth_setup_state() AS s')).rows[0]?.s;
      // Anything that is not clearly "no user" or "abandoned setup" counts as set up.
      return state === 'none' || state === 'pending' ? state : 'complete';
    },
    openKeys: (sealed, jobId) => openRestoreKeys(box, jobId, sealed),
    isCurrentSecretKey: (key) => box.isCurrentKey(key),
    liveDatabase: {
      release: () => pool.end(),
      reopen: () => {
        pool = createPool(ownerUrl, { max: 2, applicationName: 'marie-backup' });
      },
    },
  },
});

await worker.recover();
worker.start();
console.log('Backup worker started.');

let ending = false;
const end = (): void => {
  if (ending) return;
  ending = true;
  void worker.stop().finally(() => pool.end().finally(() => process.exit(0)));
};
process.on('SIGTERM', end);
process.on('SIGINT', end);

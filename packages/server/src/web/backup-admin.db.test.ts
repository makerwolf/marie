/**
 * The operator commands of the backup key (ADR-0034) as `deploy/marie` calls them: the built `admin-main.js` over the owner role. Needs
 * MARIE_TEST_DATABASE_URL (pnpm test:db) and a built server package (`tsc -b`, which pnpm test:db runs first).
 */
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { PgBackupKeyStore, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptBackupStream, encryptBackupStream } from '../backup-crypto.js';
import { resealSecrets } from './admin.js';
import { backupKeyFingerprint } from './backup-key-service.js';
import { backupKeyAad } from './keys.js';
import { SecretBox } from './secret-box.js';

const SCRIPT = fileURLToPath(new URL('../../dist/admin-main.js', import.meta.url));
const T0 = new Date('2026-12-05T10:00:00Z');

interface Result {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
}

describe.skipIf(!databaseTestsEnabled)('the operator commands of the backup key', () => {
  let t: TestDatabase;
  let userId: string;
  let secretKey: Buffer;
  let box: SecretBox;

  const run = (args: string[], input: Buffer | undefined, env: Record<string, string> = {}): Promise<Result> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [SCRIPT, ...args], {
        env: { PATH: process.env['PATH'] ?? '', MARIE_DATABASE_OWNER_URL: t.ownerUrl, MARIE_SECRET_KEY: secretKey.toString('base64'), ...env },
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') }));
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    });

  /** What the web app does when a person creates a key (the server's service needs a session; the store and the box are the same). */
  const addKey = async (): Promise<{ key: Buffer; fingerprint: string }> => {
    const key = randomBytes(32);
    const id = randomUUID();
    const fingerprint = backupKeyFingerprint(key);
    await new PgBackupKeyStore(t.db).addKey(userId, { id, keySealed: box.seal(key, backupKeyAad(id)), fingerprint }, T0);
    return { key, fingerprint };
  };

  const decryptWith = async (archive: Buffer, key: Buffer): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    await decryptBackupStream(
      Readable.from([archive]),
      new Writable({ write: (chunk: Buffer, _enc, done) => (chunks.push(chunk), done()) }),
      [key],
    );
    return Buffer.concat(chunks);
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    secretKey = randomBytes(32);
    box = new SecretBox(secretKey);
    userId = (await createOrganization(t.db, { name: 'Org', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'op@example.test', ownerName: 'Op' })).ownerUserId;
    await t.admin.query(`INSERT INTO installation (owner_user_id) VALUES ($1)`, [userId]);
  });
  afterAll(async () => {
    await t.drop();
  });

  const archive = randomBytes(2_500_000);
  let first: { key: Buffer; fingerprint: string };
  let second: { key: Buffer; fingerprint: string };
  let encryptedByFirst: Buffer;

  it('says there is no key, with exit code 3 and nothing printed, and refuses to encrypt or decrypt without one', async () => {
    const exists = await run(['backup-key-exists'], undefined);
    expect([exists.code, exists.stdout.length, exists.stderr]).toEqual([3, 0, '']);
    const encrypt = await run(['backup-encrypt'], archive);
    expect([encrypt.code, encrypt.stdout.length]).toEqual([3, 0]);
    const decrypt = await run(['backup-decrypt'], Buffer.from('MARIEBK1whatever'));
    expect([decrypt.code, decrypt.stdout.length]).toEqual([3, 0]);
  });

  it('encrypts with the current stored key, names its fingerprint on stderr only, and the result opens with that key', async () => {
    first = await addKey();
    expect((await run(['backup-key-exists'], undefined)).code).toBe(0);
    const result = await run(['backup-encrypt'], archive);
    expect(result.code).toBe(0);
    expect(result.stderr.trim()).toBe(`key ${first.fingerprint}`);
    expect(result.stdout.subarray(0, 8).toString('ascii')).toBe('MARIEBK1');
    expect(result.stdout.includes(first.key)).toBe(false);
    expect((await decryptWith(result.stdout, first.key)).equals(archive)).toBe(true);
    encryptedByFirst = result.stdout;
  });

  it('decrypts with every stored key: an archive of the first key opens after a second key was set, and a new archive uses the second', async () => {
    second = await addKey();
    const old = await run(['backup-decrypt'], encryptedByFirst);
    expect(old.code).toBe(0);
    expect(old.stdout.equals(archive)).toBe(true);
    expect(old.stderr).toBe('');
    const fresh = await run(['backup-encrypt'], archive);
    expect(fresh.stderr.trim()).toBe(`key ${second.fingerprint}`);
    expect((await decryptWith(fresh.stdout, second.key)).equals(archive)).toBe(true);
    const back = await run(['backup-decrypt'], fresh.stdout);
    expect([back.code, back.stdout.equals(archive)]).toEqual([0, true]);
  });

  it('exits with 4 and writes nothing when no stored key opens the archive, and with a message that names no key', async () => {
    const chunks: Buffer[] = [];
    await encryptBackupStream(Readable.from([archive.subarray(0, 1000)]), new Writable({ write: (chunk: Buffer, _enc, done) => (chunks.push(chunk), done()) }), randomBytes(32));
    const result = await run(['backup-decrypt'], Buffer.concat(chunks));
    expect([result.code, result.stdout.length]).toEqual([4, 0]);
    const everything = result.stderr + (await run(['backup-encrypt'], Buffer.from('x'))).stderr;
    for (const key of [first.key, second.key]) expect(everything).not.toContain(key.toString('base64'));
  });

  // Nine runs of the command; just above 5 s on a GitHub runner.
  it('records finished backups, checks its arguments, and the status shows the last one', async () => {
    expect((await run(['backup-recorded', 'marie-2026-12-05.tar.enc', 'encrypted', second.fingerprint], undefined)).code).toBe(0);
    expect((await new PgBackupKeyStore(t.db).status()).lastBackup).toMatchObject({ encrypted: true });
    expect((await run(['backup-recorded', 'marie-2026-12-06.tar', 'unencrypted'], undefined)).code).toBe(0);
    expect((await new PgBackupKeyStore(t.db).status()).lastBackup).toMatchObject({ encrypted: false });
    const rows = (await t.admin.query(`SELECT archive_name, encrypted, key_fingerprint FROM backup_run ORDER BY seq`)).rows;
    expect(rows).toEqual([
      { archive_name: 'marie-2026-12-05.tar.enc', encrypted: true, key_fingerprint: second.fingerprint },
      { archive_name: 'marie-2026-12-06.tar', encrypted: false, key_fingerprint: null },
    ]);
    for (const bad of [['backup-recorded'], ['backup-recorded', 'x'], ['backup-recorded', 'x', 'maybe'], ['backup-recorded', 'a', 'b', 'c', 'd']]) {
      expect((await run(bad, undefined)).code, bad.join(' ')).toBe(2);
    }
    // an encrypted backup without a fingerprint, a path instead of a file name, an unencrypted one with a key
    expect((await run(['backup-recorded', 'x.tar.enc', 'encrypted'], undefined)).code).toBe(1);
    expect((await run(['backup-recorded', '../x.tar', 'unencrypted'], undefined)).code).toBe(1);
    expect((await run(['backup-recorded', 'x.tar', 'unencrypted', second.fingerprint], undefined)).code).toBe(1);
    expect(await t.admin.query(`SELECT 1 FROM backup_run`)).toMatchObject({ rowCount: 2 });
  }, 20_000);

  it('re-seals the keys after a change of the secret key, keeps the older ones, and encrypts and decrypts with the new secret key', async () => {
    const rotated = randomBytes(32);
    const env = { MARIE_SECRET_KEY: rotated.toString('base64'), MARIE_SECRET_KEY_PREVIOUS: secretKey.toString('base64') };
    // without the old key the new one opens nothing
    const lost = await run(['backup-decrypt'], encryptedByFirst, { MARIE_SECRET_KEY: rotated.toString('base64') });
    expect(lost.code).toBe(1);
    // with both configured the keys open already; reseal moves them to the new key
    expect((await run(['backup-decrypt'], encryptedByFirst, env)).stdout.equals(archive)).toBe(true);
    const resealed = await run(['reseal'], undefined, env);
    expect(resealed.code).toBe(0);
    expect(resealed.stdout.toString('utf8')).toContain('Backup keys: 2 re-sealed');
    expect((await run(['reseal'], undefined, env)).stdout.toString('utf8')).toContain('Backup keys: 0 re-sealed');
    // the old secret key is not needed any more, and the ids and the order are as before
    const alone = { MARIE_SECRET_KEY: rotated.toString('base64') };
    const result = await run(['backup-decrypt'], encryptedByFirst, alone);
    expect([result.code, result.stdout.equals(archive)]).toEqual([0, true]);
    expect((await run(['backup-encrypt'], archive, alone)).stderr.trim()).toBe(`key ${second.fingerprint}`);
    const stored = (await t.admin.query<{ fingerprint: string }>(`SELECT fingerprint FROM backup_key ORDER BY seq`)).rows.map((row) => row.fingerprint);
    expect(stored).toEqual([first.fingerprint, second.fingerprint]);
    // in process, too: the report counts the backup keys
    expect(await resealSecrets(t.ownerPool(), new SecretBox(rotated))).toMatchObject({ backupKeysResealed: 0 });
  }, 20_000);

  it('tells through its exit code whether the nightly backup takes the exports along: 3 by default, 0 once the owner switched it on', async () => {
    const ask = async () => {
      const result = await run(['backup-nightly-includes-import'], undefined);
      return [result.code, result.stdout.length, result.stderr];
    };
    expect(await ask()).toEqual([3, 0, '']);
    await new PgBackupKeyStore(t.db).setNightlyIncludeImport(userId, true, T0);
    expect(await ask()).toEqual([0, 0, '']);
    await new PgBackupKeyStore(t.db).setNightlyIncludeImport(userId, false, T0);
    expect(await ask()).toEqual([3, 0, '']);
  });

  it('prints the usage for an unknown command and needs the owner URL', async () => {
    expect((await run(['backup-nonsense'], undefined)).code).toBe(2);
    const noUrl = await run(['backup-key-exists'], undefined, { MARIE_DATABASE_OWNER_URL: '' });
    expect(noUrl.code).toBe(2);
  });
});

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openRestoreKeys, parseTypedKey, sealRestoreKeys } from './backup-restore-keys.js';
import { SecretBox } from './web/secret-box.js';

describe('the keys of a restore during setup', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  it('reads a key as typed from the sheet: base64 of 32 bytes, white space anywhere ignored', () => {
    const key = randomBytes(32);
    const text = key.toString('base64');
    expect(parseTypedKey(text)?.equals(key)).toBe(true);
    expect(parseTypedKey(`  ${text.slice(0, 10)}\n\t${text.slice(10, 30)} ${text.slice(30)}\r\n`)?.equals(key)).toBe(true);
    for (const bad of ['', 'abc', key.toString('hex'), key.subarray(0, 31).toString('base64'), `${text}A`, text.replace('=', '!'), 'A'.repeat(44), Buffer.alloc(33).toString('base64')]) {
      expect(parseTypedKey(bad), bad).toBeUndefined();
    }
  });

  it('seals for one job and one installation, and opens nowhere else', () => {
    const box = new SecretBox(randomBytes(32));
    const keys = { backupKey: randomBytes(32), secretKey: randomBytes(32) };
    const sealed = sealRestoreKeys(box, ID, keys);
    expect(sealed).not.toContain(keys.backupKey.toString('base64'));
    const opened = openRestoreKeys(box, ID, sealed);
    expect(opened.backupKey.equals(keys.backupKey) && opened.secretKey.equals(keys.secretKey)).toBe(true);
    expect(() => openRestoreKeys(box, '22222222-2222-4222-8222-222222222222', sealed)).toThrow();
    expect(() => openRestoreKeys(new SecretBox(randomBytes(32)), ID, sealed)).toThrow();
    // a previous key of the box still opens it (a key rotation between request and worker)
    const old = randomBytes(32);
    const sealedOld = sealRestoreKeys(new SecretBox(old), ID, keys);
    expect(openRestoreKeys(new SecretBox(randomBytes(32), [old]), ID, sealedOld).backupKey.equals(keys.backupKey)).toBe(true);
  });
});

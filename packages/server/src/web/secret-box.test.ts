import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretBox, SecretBoxError, parseSecretKey } from './secret-box.js';

const key = () => randomBytes(32);

describe('secret box (AES-256-GCM)', () => {
  it('seals and opens, with a new nonce every time and the key id in front', () => {
    const box = new SecretBox(key());
    const secret = randomBytes(20);
    const a = box.seal(secret, 'row:1');
    const b = box.seal(secret, 'row:1');
    expect(a.equals(b)).toBe(false);
    expect(a[0]).toBe(1);
    expect(a.subarray(1, 5).toString('hex')).toBe(box.currentKeyId);
    expect(a.length).toBe(1 + 4 + 12 + 20 + 16);
    expect(box.open(a, 'row:1').equals(secret)).toBe(true);
    expect(box.isCurrent(a)).toBe(true);
  });

  it('refuses a value moved to another row, a changed byte, a truncated value and plain text', () => {
    const box = new SecretBox(key());
    const sealed = box.seal(randomBytes(20), 'row:1');
    expect(() => box.open(sealed, 'row:2')).toThrow(SecretBoxError);
    for (const index of [0, 3, 8, 20, sealed.length - 1]) {
      const changed = Buffer.from(sealed);
      changed[index] = (changed[index] as number) ^ 0x01;
      expect(() => box.open(changed, 'row:1'), `byte ${index}`).toThrow(SecretBoxError);
    }
    expect(() => box.open(sealed.subarray(0, sealed.length - 1), 'row:1')).toThrow(SecretBoxError);
    expect(() => box.open(randomBytes(20), 'row:1')).toThrow(/not sealed/);
    expect(SecretBox.isSealed(randomBytes(20))).toBe(false);
  });

  it('does not open with another key, but opens with a key that is configured as a previous one', () => {
    const oldKey = key();
    const sealed = new SecretBox(oldKey).seal(Buffer.from('hello'), 'x');
    expect(() => new SecretBox(key()).open(sealed, 'x')).toThrow(/key that is not configured/);
    const rotated = new SecretBox(key(), [oldKey]);
    expect(rotated.open(sealed, 'x').toString()).toBe('hello');
    expect(rotated.isCurrent(sealed)).toBe(false);
    expect(rotated.isCurrent(rotated.seal(Buffer.from('hello'), 'x'))).toBe(true);
  });

  it('reads the key from the environment and explains how to make one', () => {
    const text = key().toString('base64');
    expect(SecretBox.fromEnvironment({ MARIE_SECRET_KEY: text }).currentKeyId).toBe(new SecretBox(Buffer.from(text, 'base64')).currentKeyId);
    expect(() => SecretBox.fromEnvironment({})).toThrow(/openssl rand -base64 32/);
    expect(() => SecretBox.fromEnvironment({ MARIE_SECRET_KEY: '  ' })).toThrow(/openssl rand/);
    expect(() => parseSecretKey('c2hvcnQ=')).toThrow(/32 random bytes/);
    const withPrevious = SecretBox.fromEnvironment({ MARIE_SECRET_KEY: text, MARIE_SECRET_KEY_PREVIOUS: `${key().toString('base64')}, ${key().toString('base64')}` });
    expect(withPrevious).toBeInstanceOf(SecretBox);
    expect(() => SecretBox.fromEnvironment({ MARIE_SECRET_KEY: text, MARIE_SECRET_KEY_PREVIOUS: 'nope' })).toThrow(/MARIE_SECRET_KEY_PREVIOUS/);
  });
});

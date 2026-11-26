import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PASSWORD_PARAMETERS,
  checkPasswordRules,
  hashPassword,
  needsRehash,
  parsePasswordHash,
  verifyPassword,
} from './password.js';

// Small parameters keep the tests fast; the format and the logic are the same.
const FAST = { memory: 64, passes: 1, parallelism: 1 };

describe('password hashing (Argon2id)', () => {
  it('records its parameters with the hash and verifies in both directions', async () => {
    const hash = await hashPassword('correct horse battery', FAST);
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=64,t=1,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/u);
    expect(parsePasswordHash(hash)?.parameters).toEqual(FAST);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('correct horse batterz', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
  });

  it('uses a new salt every time and normalises the password (NFKC)', async () => {
    const a = await hashPassword('same password here', FAST);
    const b = await hashPassword('same password here', FAST);
    expect(a).not.toBe(b);
    const composed = await hashPassword('passéword-long-enough', FAST);
    expect(await verifyPassword('passéword-long-enough', composed)).toBe(true);
  });

  it('ships a default of Argon2id with 64 MiB, 3 passes and one lane', () => {
    expect(DEFAULT_PASSWORD_PARAMETERS).toEqual({ memory: 65_536, passes: 3, parallelism: 1 });
  });

  it('asks for a re-hash when the stored parameters are weaker than the policy, and not otherwise', async () => {
    const weak = await hashPassword('upgrade me please!', FAST);
    expect(needsRehash(weak, DEFAULT_PASSWORD_PARAMETERS)).toBe(true);
    expect(needsRehash(weak, FAST)).toBe(false);
    expect(needsRehash(weak, { ...FAST, memory: 128 })).toBe(true);
    expect(needsRehash(weak, { ...FAST, passes: 2 })).toBe(true);
    // an old hash still verifies with the parameters it carries
    expect(await verifyPassword('upgrade me please!', weak)).toBe(true);
    expect(needsRehash('not a hash')).toBe(true);
  });

  it('never matches a malformed or absurd stored value', async () => {
    expect(await verifyPassword('anything goes here', 'plaintext')).toBe(false);
    expect(await verifyPassword('anything goes here', '$argon2id$v=19$m=99999999999,t=1,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA')).toBe(false);
    expect(parsePasswordHash('$argon2id$v=19$m=64,t=1,p=1$c2FsdA$aGFzaA')).toBeUndefined(); // salt and tag too short
  });
});

describe('password rules', () => {
  it('requires 12 to 256 characters and nothing else', () => {
    expect(checkPasswordRules('short', 'a@example.test')).toBe('too_short');
    expect(checkPasswordRules('x'.repeat(11), 'a@example.test')).toBe('too_short');
    expect(checkPasswordRules('x'.repeat(12), 'a@example.test')).toBeUndefined();
    expect(checkPasswordRules('x'.repeat(256), 'a@example.test')).toBeUndefined();
    expect(checkPasswordRules('x'.repeat(257), 'a@example.test')).toBe('too_long');
    // no composition rules: all lower case words are fine
    expect(checkPasswordRules('correct horse battery staple', 'a@example.test')).toBeUndefined();
    // characters, not bytes: twelve emoji are twelve characters
    expect(checkPasswordRules('🔐'.repeat(12), 'a@example.test')).toBeUndefined();
  });

  it('refuses the e-mail address as password, whatever its case', () => {
    expect(checkPasswordRules('Person.Name@example.test', 'person.name@example.test')).toBe('is_email');
  });
});

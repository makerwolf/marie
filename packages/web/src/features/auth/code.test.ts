import { describe, expect, it } from 'vitest';
import { normalizeCode, passwordProblem, passwordStrength } from './code';
import { groupKey } from './TotpEnrolment';

describe('codes', () => {
  it('a TOTP code typed with spaces is sent without them', () => {
    expect(normalizeCode(' 123 456 ')).toBe('123456');
  });
  it('a recovery code is sent as typed (the server accepts any spelling)', () => {
    expect(normalizeCode(' abcde-FGHIJ ')).toBe('abcde-FGHIJ');
  });
  it('the key is shown in groups of four', () => {
    expect(groupKey('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
  });
});

describe('password rules of the API', () => {
  it('12 to 256 characters, not the e-mail address', () => {
    expect(passwordProblem('short', 'a@b.test')).toBe('too_short');
    expect(passwordProblem('x'.repeat(11), '')).toBe('too_short');
    expect(passwordProblem('x'.repeat(12), '')).toBeUndefined();
    expect(passwordProblem('x'.repeat(257), '')).toBe('too_long');
    expect(passwordProblem('Maria@Example.Test', 'maria@example.test')).toBe('is_email');
  });
});

describe('strength hint (advice, not a rule)', () => {
  it('rises with length and variety', () => {
    expect(passwordStrength('')).toBe(0);
    expect(passwordStrength('abc')).toBe(0);
    expect(passwordStrength('correct horse battery staple')).toBeGreaterThanOrEqual(3);
    expect(passwordStrength('Xk9!vQ2#mLp7$wRt')).toBeGreaterThanOrEqual(3);
  });
  it('falls for repeats, sequences and common words', () => {
    expect(passwordStrength('aaaaaaaaaaaa')).toBeLessThanOrEqual(1);
    expect(passwordStrength('123456789012')).toBeLessThanOrEqual(1);
    expect(passwordStrength('passwort1234')).toBeLessThanOrEqual(1);
  });
});

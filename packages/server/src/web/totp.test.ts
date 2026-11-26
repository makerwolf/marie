import { describe, expect, it } from 'vitest';
import { base32Encode, hotp, matchTotp, otpauthUri, timeStep, totp } from './totp.js';

const SECRET = Buffer.from('12345678901234567890');

describe('HOTP (RFC 4226 appendix D)', () => {
  it('reproduces the test vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, counter) => expect(hotp(SECRET, counter)).toBe(code));
  });
});

describe('TOTP (RFC 6238 appendix B, SHA-1)', () => {
  it('reproduces the test vectors with eight digits', () => {
    const vectors: Array<[number, string]> = [
      [59, '94287082'],
      [1_111_111_109, '07081804'],
      [1_111_111_111, '14050471'],
      [1_234_567_890, '89005924'],
      [2_000_000_000, '69279037'],
      [20_000_000_000, '65353130'],
    ];
    for (const [seconds, code] of vectors) expect(totp(SECRET, new Date(seconds * 1000), 8), String(seconds)).toBe(code);
  });

  it('gives six digits by default and the step is the unix time divided by 30', () => {
    expect(totp(SECRET, new Date(59_000))).toBe('287082');
    expect(timeStep(new Date(59_000))).toBe(1);
    expect(timeStep(new Date(60_000))).toBe(2);
  });

  it('accepts the previous, current and next step and nothing else, and says which step matched', () => {
    const at = new Date(1_111_111_111 * 1000);
    const step = timeStep(at);
    for (const offset of [-1, 0, 1]) expect(matchTotp(SECRET, hotp(SECRET, step + offset), at)).toBe(step + offset);
    for (const offset of [-2, 2]) expect(matchTotp(SECRET, hotp(SECRET, step + offset), at)).toBeUndefined();
    expect(matchTotp(SECRET, '12345', at)).toBeUndefined();
    expect(matchTotp(SECRET, 'abcdef', at)).toBeUndefined();
    // a code typed with a space in the middle, as authenticator apps show it
    const code = hotp(SECRET, step);
    expect(matchTotp(SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, at)).toBe(step);
  });
});

describe('enrolment data', () => {
  it('encodes base32 as RFC 4648 does', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Encode(Buffer.from('fooba'))).toBe('MZXW6YTB');
    expect(base32Encode(SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('builds the key URI authenticator apps read', () => {
    const uri = otpauthUri({ secret: SECRET, account: 'me@example.test', issuer: 'MARIE' });
    const url = new URL(uri);
    expect(url.protocol).toBe('otpauth:');
    expect(url.host).toBe('totp');
    expect(decodeURIComponent(url.pathname)).toBe('/MARIE:me@example.test');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      issuer: 'MARIE',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
  });
});

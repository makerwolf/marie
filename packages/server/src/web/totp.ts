/**
 * TOTP, RFC 6238, with HMAC-SHA-1 (what every authenticator app supports), 30-second steps and six digits, on top of
 * HOTP (RFC 4226). Only `node:crypto`. Replay protection is the caller's: it remembers the highest accepted step per
 * user (`PgAuthStore.acceptTotpStep`), so a code is good once.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Steps either side of the current one that are accepted (clock drift of up to about 30 seconds). */
export const TOTP_WINDOW = 1;
/** 160 bits, the length RFC 4226 recommends. */
export const TOTP_SECRET_BYTES = 20;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function generateTotpSecret(): Buffer {
  return randomBytes(TOTP_SECRET_BYTES);
}

/** HOTP value (RFC 4226 section 5.3) for a counter. */
export function hotp(secret: Uint8Array, counter: number, digits = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secret).update(message).digest();
  const offset = (hmac[hmac.length - 1] as number) & 0x0f;
  const binary =
    (((hmac[offset] as number) & 0x7f) << 24) |
    ((hmac[offset + 1] as number) << 16) |
    ((hmac[offset + 2] as number) << 8) |
    (hmac[offset + 3] as number);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export const timeStep = (at: Date, period = TOTP_PERIOD_SECONDS): number => Math.floor(at.getTime() / 1000 / period);

export function totp(secret: Uint8Array, at: Date, digits = TOTP_DIGITS, period = TOTP_PERIOD_SECONDS): string {
  return hotp(secret, timeStep(at, period), digits);
}

/**
 * The time step a submitted code belongs to, within the window around `at`, or undefined. Every candidate is compared
 * (no early exit), in constant time.
 */
export function matchTotp(secret: Uint8Array, code: string, at: Date, window = TOTP_WINDOW): number | undefined {
  const submitted = Buffer.from(code.replace(/\s+/gu, ''));
  const current = timeStep(at);
  let matched: number | undefined;
  for (let step = current - window; step <= current + window; step += 1) {
    const expected = Buffer.from(hotp(secret, step));
    if (expected.length === submitted.length && timingSafeEqual(expected, submitted) && (matched === undefined || step > matched)) {
      matched = step;
    }
  }
  return matched;
}

/** The `otpauth://` URI authenticator apps read from a QR code (key URI format). The frontend renders the QR code. */
export function otpauthUri(options: { readonly secret: Uint8Array; readonly account: string; readonly issuer: string }): string {
  const label = `${encodeURIComponent(options.issuer)}:${encodeURIComponent(options.account)}`;
  const query = new URLSearchParams({
    secret: base32Encode(options.secret),
    issuer: options.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

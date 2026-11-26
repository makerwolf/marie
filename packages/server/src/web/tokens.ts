import { createHash, randomBytes, randomInt } from 'node:crypto';

/** 256 random bits as base64url: session ids, pending sign-in tokens, the setup token. */
export const newToken = (): string => randomBytes(32).toString('base64url');

/** What the database stores of a token: its SHA-256. A stolen database dump contains no usable token. */
export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

// Recovery codes: ten groups "xxxxx-xxxxx" from an alphabet without look-alike characters (10 characters = 50 bits each).
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const RECOVERY_CODE_COUNT = 10;

export function newRecoveryCode(): string {
  const pick = (): string => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)] as string;
  const group = (): string => Array.from({ length: 5 }, pick).join('');
  return `${group()}-${group()}`;
}

/** Normalises what a person typed (case, spaces, dashes) to the stored form. */
export const normaliseRecoveryCode = (code: string): string => code.toLowerCase().replace(/[\s-]+/gu, '');

export const hashRecoveryCode = (code: string): string => sha256Hex(normaliseRecoveryCode(code));

/** True if the text has the shape of a recovery code (ten characters of the alphabet, after normalising). */
export const looksLikeRecoveryCode = (code: string): boolean => /^[a-z2-9]{10}$/u.test(normaliseRecoveryCode(code));

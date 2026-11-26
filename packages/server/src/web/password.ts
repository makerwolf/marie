/**
 * Password hashing with Argon2id from `node:crypto` (`crypto.argon2`, added in Node 24.7.0; no add-on, no dependency).
 *
 * The hash is stored as a PHC-style string that carries its parameters, so they can be raised later without a
 * migration: `$argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt>$<hash>` (base64 without padding). A sign-in that
 * succeeds with weaker stored parameters than the current policy re-hashes the password (`needsRehash`).
 */
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(argon2);

export interface PasswordParameters {
  /** Memory in KiB blocks. */
  readonly memory: number;
  readonly passes: number;
  readonly parallelism: number;
}

/**
 * OWASP's Argon2id guidance lists 19 MiB with t = 2 as a minimum; this uses 64 MiB with t = 3, p = 1, which costs
 * roughly 0.1 s on a small server, and keeps the memory a thread needs (four hashes can run at once in libuv's pool)
 * modest.
 */
export const DEFAULT_PASSWORD_PARAMETERS: PasswordParameters = { memory: 65_536, passes: 3, parallelism: 1 };

const TAG_LENGTH = 32;
const SALT_LENGTH = 16;
const PREFIX = '$argon2id$v=19$';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/** NFKC-normalised, so that the same password typed on another keyboard or system hashes the same. */
const normalise = (password: string): string => password.normalize('NFKC');

export type PasswordProblem = 'too_short' | 'too_long' | 'is_email';

/**
 * The rules: at least 12 and at most 256 characters, no composition rules, and not the user's e-mail address.
 * No lookup in lists of leaked passwords: that would need an outbound call (docs/ARCHITECTURE.md 8).
 */
export function checkPasswordRules(password: string, email: string): PasswordProblem | undefined {
  const length = [...normalise(password)].length;
  if (length < PASSWORD_MIN_LENGTH) return 'too_short';
  if (length > PASSWORD_MAX_LENGTH) return 'too_long';
  if (normalise(password).toLowerCase() === email.trim().toLowerCase()) return 'is_email';
  return undefined;
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64').replace(/=+$/u, '');
const fromB64 = (text: string): Buffer => Buffer.from(text, 'base64');

export async function hashPassword(password: string, parameters: PasswordParameters = DEFAULT_PASSWORD_PARAMETERS): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const tag = await argon2Async('argon2id', {
    message: normalise(password),
    nonce: salt,
    parallelism: parameters.parallelism,
    tagLength: TAG_LENGTH,
    memory: parameters.memory,
    passes: parameters.passes,
  });
  return `${PREFIX}m=${parameters.memory},t=${parameters.passes},p=${parameters.parallelism}$${b64(salt)}$${b64(tag)}`;
}

interface Parsed {
  readonly parameters: PasswordParameters;
  readonly salt: Buffer;
  readonly tag: Buffer;
}

export function parsePasswordHash(hash: string): Parsed | undefined {
  if (!hash.startsWith(PREFIX)) return undefined;
  const parts = hash.slice(PREFIX.length).split('$');
  if (parts.length !== 3) return undefined;
  const [params, salt, tag] = parts as [string, string, string];
  const match = /^m=(\d+),t=(\d+),p=(\d+)$/u.exec(params);
  if (match === null) return undefined;
  const parsed: Parsed = {
    parameters: { memory: Number(match[1]), passes: Number(match[2]), parallelism: Number(match[3]) },
    salt: fromB64(salt),
    tag: fromB64(tag),
  };
  // A stored hash is trusted data, but refuse absurd values rather than allocate gigabytes on a corrupted row.
  const { memory, passes, parallelism } = parsed.parameters;
  if (memory < 8 * parallelism || memory > 1_048_576 || passes < 1 || passes > 20 || parallelism < 1 || parallelism > 16) return undefined;
  if (parsed.salt.length < 8 || parsed.tag.length < 16) return undefined;
  return parsed;
}

/** Constant-time check of a password against a stored hash. A malformed hash never matches (and costs one hash, like a real one). */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parsePasswordHash(stored);
  if (parsed === undefined) {
    await hashPassword(password);
    return false;
  }
  const tag = await argon2Async('argon2id', {
    message: normalise(password),
    nonce: parsed.salt,
    parallelism: parsed.parameters.parallelism,
    tagLength: parsed.tag.length,
    memory: parsed.parameters.memory,
    passes: parsed.parameters.passes,
  });
  return timingSafeEqual(tag, parsed.tag);
}

/** True when the stored hash was made with weaker (or other) parameters than `target`. */
export function needsRehash(stored: string, target: PasswordParameters = DEFAULT_PASSWORD_PARAMETERS): boolean {
  const parsed = parsePasswordHash(stored);
  if (parsed === undefined) return true;
  const { memory, passes, parallelism } = parsed.parameters;
  return memory < target.memory || passes < target.passes || parallelism !== target.parallelism;
}

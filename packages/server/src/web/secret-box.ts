/**
 * Encryption of secrets at rest (TOTP secrets, the authorization server's private signing keys) with a data-encryption
 * key from the environment: AES-256-GCM, a random 96-bit nonce per value, and associated data that names what the value
 * belongs to (so a ciphertext moved to another row fails to open).
 *
 * Layout of a sealed value: `0x01 | key id (4 bytes) | nonce (12) | ciphertext | tag (16)`. The key id is the first four
 * bytes of the SHA-256 of the key: it says which key sealed the value, so a new key can be introduced while the old one is
 * still configured (`MARIE_SECRET_KEY_PREVIOUS`), and `pnpm secrets:reseal` (owner role) re-seals the stored values.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 1;
const KEY_ID_BYTES = 4;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER = 1 + KEY_ID_BYTES + NONCE_BYTES;

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretBoxError';
  }
}

/** A key as the environment gives it: 32 random bytes, base64. */
export function parseSecretKey(text: string, name = 'MARIE_SECRET_KEY'): Buffer {
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32) {
    throw new SecretBoxError(`${name} must be 32 random bytes, base64 encoded (generate one with: openssl rand -base64 32).`);
  }
  return key;
}

const keyIdOf = (key: Buffer): Buffer => createHash('sha256').update(key).digest().subarray(0, KEY_ID_BYTES);

export class SecretBox {
  readonly #current: Buffer;
  readonly #previous: readonly Buffer[];
  readonly #keys = new Map<string, Buffer>();

  /** `previous`: keys that sealed values earlier and may still be found in the database. */
  constructor(current: Buffer, previous: readonly Buffer[] = []) {
    if (current.length !== 32) throw new SecretBoxError('The secret key must be 32 bytes.');
    this.#current = current;
    this.#previous = [...previous];
    for (const key of [current, ...previous]) this.#keys.set(keyIdOf(key).toString('hex'), key);
  }

  static fromEnvironment(env: NodeJS.ProcessEnv): SecretBox {
    const current = env['MARIE_SECRET_KEY'];
    if (current === undefined || current.trim() === '') {
      throw new SecretBoxError(
        'MARIE_SECRET_KEY is not set. MARIE encrypts TOTP secrets and signing keys with it. Generate one, keep it with your backups ' +
          'of the database (without it the encrypted values cannot be read), and set it in the environment:\n' +
          '  openssl rand -base64 32',
      );
    }
    const previous = (env['MARIE_SECRET_KEY_PREVIOUS'] ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map((part) => parseSecretKey(part, 'MARIE_SECRET_KEY_PREVIOUS'));
    return new SecretBox(parseSecretKey(current), previous);
  }

  /** A box with the same current key that opens values of `older` keys too, tried before the configured previous ones (a restore from another installation). */
  withOlderKeys(older: readonly Buffer[]): SecretBox {
    return new SecretBox(this.#current, [...older, ...this.#previous]);
  }

  /** True when `key` is the current key of this box. */
  isCurrentKey(key: Uint8Array): boolean {
    return Buffer.from(key).equals(this.#current);
  }

  get currentKeyId(): string {
    return keyIdOf(this.#current).toString('hex');
  }

  /**
   * The current secret key as the environment writes it (base64). Only the recovery sheet of the backup key may call this
   * (`BackupKeyService.create`): it is the one place where MARIE_SECRET_KEY leaves the server (ADR-0034).
   */
  currentKeyForRecoverySheet(): string {
    return this.#current.toString('base64');
  }

  seal(plaintext: Uint8Array, associatedData: string): Buffer {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#current, nonce);
    cipher.setAAD(Buffer.from(associatedData));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([Buffer.of(VERSION), keyIdOf(this.#current), nonce, body, cipher.getAuthTag()]);
  }

  /** Throws `SecretBoxError` for a value that is not sealed, was sealed with an unknown key, or was changed. */
  open(sealed: Uint8Array, associatedData: string): Buffer {
    const buffer = Buffer.from(sealed);
    if (!SecretBox.isSealed(buffer)) throw new SecretBoxError('The value is not sealed.');
    const key = this.#keys.get(buffer.subarray(1, 1 + KEY_ID_BYTES).toString('hex'));
    if (key === undefined) throw new SecretBoxError('The value was sealed with a key that is not configured (wrong MARIE_SECRET_KEY?).');
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(1 + KEY_ID_BYTES, HEADER));
      decipher.setAAD(Buffer.from(associatedData));
      decipher.setAuthTag(buffer.subarray(buffer.length - TAG_BYTES));
      return Buffer.concat([decipher.update(buffer.subarray(HEADER, buffer.length - TAG_BYTES)), decipher.final()]);
    } catch {
      throw new SecretBoxError('A sealed value does not open: it was changed, moved, or sealed with another key.');
    }
  }

  /** True when the value is sealed with the current key. */
  isCurrent(sealed: Uint8Array): boolean {
    const buffer = Buffer.from(sealed);
    return SecretBox.isSealed(buffer) && buffer.subarray(1, 1 + KEY_ID_BYTES).equals(keyIdOf(this.#current));
  }

  /** Derives a deterministic subkey from the current secret key for a distinct purpose (e.g. cookie or CSRF signing). */
  deriveKey(purpose: string, length = 32): Buffer {
    return Buffer.from(hkdfSync('sha256', this.#current, Buffer.alloc(0), Buffer.from(purpose, 'utf8'), length));
  }

  /**
   * Derives subkeys from the current key followed by any configured previous keys (deduplicated by key id),
   * so cookies and CSRF tokens stay valid across restarts and key rotation.
   */
  deriveKeys(purpose: string, length = 32): Buffer[] {
    const out: Buffer[] = [];
    const seen = new Set<string>();
    const info = Buffer.from(purpose, 'utf8');
    for (const key of [this.#current, ...this.#previous]) {
      const id = keyIdOf(key).toString('hex');
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), info, length)));
    }
    return out;
  }

  static isSealed(value: Uint8Array): boolean {
    return value.length >= HEADER + TAG_BYTES && value[0] === VERSION;
  }
}

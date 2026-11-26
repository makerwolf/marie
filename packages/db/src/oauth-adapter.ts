/**
 * PostgreSQL storage for the embedded authorization server (oidc-provider's adapter interface). This package does not
 * import the library: the adapter is a plain object with the methods the library calls, which the composition root
 * hands to `createAuthorizationServer({ adapter })`.
 *
 * What is stored: for the models that carry a bearer secret in their id (authorization codes, refresh and access
 * tokens, registration tokens, replay markers) the SHA-256 of the id, never the id, and the payload without its `jti`
 * (which is the id). A database dump therefore holds no token that can be presented. Sessions and interactions are
 * stored as they are: they are short-lived, and their cookies are signed with a key that is not in the database.
 * Access goes through the SECURITY DEFINER functions of migration 0010; `consume` is atomic.
 */
import { createHash } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/** The shape the library hands over and expects back. */
export type OAuthPayload = Record<string, unknown> & { consumed?: number };

export interface OAuthAdapter {
  upsert(id: string, payload: OAuthPayload, expiresIn?: number): Promise<void>;
  find(id: string): Promise<OAuthPayload | undefined>;
  findByUid(uid: string): Promise<OAuthPayload | undefined>;
  findByUserCode(userCode: string): Promise<OAuthPayload | undefined>;
  consume(id: string): Promise<void>;
  destroy(id: string): Promise<void>;
  revokeByGrantId(grantId: string): Promise<void>;
}

/** Models whose id is a secret the client presents. */
const HASHED_MODELS: ReadonlySet<string> = new Set([
  'AuthorizationCode',
  'RefreshToken',
  'AccessToken',
  'DeviceCode',
  'BackchannelAuthenticationRequest',
  'PreAuthorizedCode',
  'InitialAccessToken',
  'RegistrationAccessToken',
  'ReplayDetection',
]);

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

class PgOAuthAdapter implements OAuthAdapter {
  constructor(
    readonly model: string,
    readonly db: Kysely<Database>,
    readonly now: () => Date,
  ) {}

  #key(id: string): string {
    return HASHED_MODELS.has(this.model) ? sha256(id) : id;
  }

  #view(payload: OAuthPayload, consumedAt: Date | null, id?: string): OAuthPayload {
    const view: OAuthPayload = { ...payload };
    if (id !== undefined && HASHED_MODELS.has(this.model)) view['jti'] = id;
    if (consumedAt !== null) view.consumed = Math.floor(consumedAt.getTime() / 1000);
    return view;
  }

  async upsert(id: string, payload: OAuthPayload, expiresIn?: number): Promise<void> {
    const stored: OAuthPayload = { ...payload };
    if (HASHED_MODELS.has(this.model)) delete stored['jti'];
    delete stored.consumed;
    const expiresAt = expiresIn !== undefined && Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(this.now().getTime() + expiresIn * 1000) : null;
    const grantId = typeof payload['grantId'] === 'string' ? payload['grantId'] : null;
    const uid = typeof payload['uid'] === 'string' ? sha256(payload['uid']) : null;
    const userCode = typeof payload['userCode'] === 'string' ? sha256(payload['userCode']) : null;
    await sql`SELECT oauth_upsert(${this.model}, ${this.#key(id)}, ${JSON.stringify(stored)}::jsonb, ${grantId}, ${uid}, ${userCode}, ${expiresAt})`.execute(this.db);
  }

  async find(id: string): Promise<OAuthPayload | undefined> {
    const row = (await sql<{ payload: OAuthPayload; consumed_at: Date | null }>`SELECT * FROM oauth_find(${this.model}, ${this.#key(id)}, ${this.now()})`.execute(this.db)).rows[0];
    return row === undefined ? undefined : this.#view(row.payload, row.consumed_at, id);
  }

  async findByUid(uid: string): Promise<OAuthPayload | undefined> {
    const row = (await sql<{ payload: OAuthPayload; consumed_at: Date | null }>`SELECT * FROM oauth_find_by_uid(${this.model}, ${sha256(uid)}, ${this.now()})`.execute(this.db)).rows[0];
    return row === undefined ? undefined : this.#view(row.payload, row.consumed_at);
  }

  async findByUserCode(_userCode: string): Promise<OAuthPayload | undefined> {
    return undefined; // the device flow is not enabled
  }

  async consume(id: string): Promise<void> {
    const row = (await sql<{ ok: boolean }>`SELECT oauth_consume(${this.model}, ${this.#key(id)}, ${this.now()}) AS ok`.execute(this.db)).rows[0];
    // The library must not use a code or a refresh token twice, also not concurrently: only one caller gets true.
    if (row?.ok !== true) throw new Error(`${this.model} was consumed already or does not exist`);
  }

  async destroy(id: string): Promise<void> {
    await sql`SELECT oauth_destroy(${this.model}, ${this.#key(id)}, ${this.now()})`.execute(this.db);
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await sql`SELECT oauth_revoke_grant(${grantId}, ${this.now()})`.execute(this.db);
  }
}

/** The factory for the library's `adapter` option. Records of expired tokens are removed by `sweepOAuthRecords`. */
export function createPgOAuthAdapter(db: Kysely<Database>, now: () => Date = () => new Date()): (model: string) => OAuthAdapter {
  return (model) => new PgOAuthAdapter(model, db, now);
}

/** Deletes expired records. Returns how many. */
export async function sweepOAuthRecords(db: Kysely<Database>, now: Date): Promise<number> {
  return (await sql<{ n: number }>`SELECT oauth_sweep(${now}) AS n`.execute(db)).rows[0]?.n ?? 0;
}

export interface StoredSigningKey {
  readonly kid: string;
  /** AES-256-GCM sealed private JWK (JSON). */
  readonly sealedPrivateJwk: Buffer;
  readonly publicJwk: Record<string, unknown>;
  readonly createdAt: Date;
}

export class PgSigningKeyStore {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<StoredSigningKey[]> {
    const rows = (
      await sql<{ kid: string; private_jwk_sealed: Buffer; public_jwk: Record<string, unknown>; created_at: Date }>`SELECT * FROM oauth_keys_list()`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ kid: row.kid, sealedPrivateJwk: row.private_jwk_sealed, publicJwk: row.public_jwk, createdAt: row.created_at }));
  }

  async add(key: StoredSigningKey): Promise<void> {
    await sql`SELECT oauth_key_add(${key.kid}, ${key.sealedPrivateJwk}, ${JSON.stringify(key.publicJwk)}::jsonb, ${key.createdAt})`.execute(this.#db);
  }

  async retire(kid: string, now: Date): Promise<void> {
    await sql`SELECT oauth_key_retire(${kid}, ${now})`.execute(this.#db);
  }

  async reseal(kid: string, oldSealed: Buffer, newSealed: Buffer): Promise<boolean> {
    return (await sql<{ ok: boolean }>`SELECT oauth_key_reseal(${kid}, ${oldSealed}, ${newSealed}) AS ok`.execute(this.#db)).rows[0]?.ok === true;
  }
}

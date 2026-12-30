import { type AgentUploadStore, type NewAgentUpload } from '@marie/core';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The upload addresses of one organization, in the transaction of the unit of work (ADR-0073). */
export class PgAgentUploadStore implements AgentUploadStore {
  readonly #db: Transaction<Database> | Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Transaction<Database> | Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async countOpen(grantId: string, now: Date): Promise<number> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-upload:${grantId}`}, 0))`.execute(this.#db);
    const row = (
      await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM agent_upload u
        WHERE u.grant_id = ${grantId} AND u.cancelled_at IS NULL AND u.expires_at > ${now}
          AND EXISTS (SELECT 1 FROM agent_upload_file f WHERE f.upload_id = u.id AND f.used_at IS NULL)`.execute(this.#db)
    ).rows[0];
    return row?.n ?? 0;
  }

  async create(upload: NewAgentUpload): Promise<void> {
    await sql`
      INSERT INTO agent_upload (id, organization_id, grant_id, key_hash, created_at, expires_at)
      VALUES (${upload.id}, ${this.#organizationId}, ${upload.grantId}, ${Buffer.from(upload.keyHash)}, ${upload.createdAt}, ${upload.expiresAt})`.execute(this.#db);
    for (const [index, spec] of upload.files.entries()) {
      await sql`
        INSERT INTO agent_upload_file (upload_id, number, organization_id, spec)
        VALUES (${upload.id}, ${index + 1}, ${this.#organizationId}, ${JSON.stringify(spec)}::jsonb)`.execute(this.#db);
    }
  }

  async cancel(id: string, grantId: string, now: Date): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const result = await sql`
      UPDATE agent_upload SET cancelled_at = coalesce(cancelled_at, ${now}) WHERE id = ${id} AND grant_id = ${grantId}`.execute(this.#db);
    return (result.numAffectedRows ?? 0n) > 0n;
  }
}

/** What the key of an upload names, for one of its numbers. */
export interface FoundAgentUpload {
  readonly uploadId: string;
  readonly organizationId: string;
  readonly grantId: string;
  readonly oidcGrantId: string;
  readonly clientId: string;
  readonly userId: string;
  readonly spec: unknown;
  readonly usedAt: Date | null;
  readonly receiptId: string | null;
}

/** Undefined when the key is unknown, cancelled or expired, or has no such number. The grant is not checked here. */
export async function findAgentUpload(db: Kysely<Database>, keyHash: Buffer, number: number, now: Date): Promise<FoundAgentUpload | undefined> {
  const row = (
    await sql<{ upload_id: string; organization_id: string; grant_id: string; oidc_grant_id: string; client_id: string; user_id: string; spec: unknown; used_at: Date | null; receipt_id: string | null }>`
      SELECT * FROM agent_upload_find(${keyHash}, ${number}, ${now})`.execute(db)
  ).rows[0];
  return row === undefined
    ? undefined
    : { uploadId: row.upload_id, organizationId: row.organization_id, grantId: row.grant_id, oidcGrantId: row.oidc_grant_id, clientId: row.client_id, userId: row.user_id, spec: row.spec, usedAt: row.used_at, receiptId: row.receipt_id };
}

/** True for exactly one of several callers, and only while the upload is open; a claim ends by itself after five minutes. */
export async function claimAgentUpload(db: Kysely<Database>, keyHash: Buffer, number: number, now: Date): Promise<boolean> {
  return (await sql<{ ok: boolean }>`SELECT agent_upload_claim(${keyHash}, ${number}, ${now}) AS ok`.execute(db)).rows[0]?.ok ?? false;
}

/** The claim made at `claimedAt` gets five new minutes, from `now` on. False when another upload took it over, or the upload was cancelled or ended. */
export async function holdAgentUpload(db: Kysely<Database>, keyHash: Buffer, number: number, claimedAt: Date, now: Date): Promise<boolean> {
  return (await sql<{ ok: boolean }>`SELECT agent_upload_hold(${keyHash}, ${number}, ${claimedAt}, ${now}) AS ok`.execute(db)).rows[0]?.ok ?? false;
}

/** Uses the number up. False when the claim made at `claimedAt` is not the current one any more. */
export async function finishAgentUpload(db: Kysely<Database>, keyHash: Buffer, number: number, claimedAt: Date, now: Date, receiptId: string): Promise<boolean> {
  return (await sql<{ ok: boolean }>`SELECT agent_upload_finish(${keyHash}, ${number}, ${claimedAt}, ${now}, ${receiptId}) AS ok`.execute(db)).rows[0]?.ok ?? false;
}

export async function releaseAgentUpload(db: Kysely<Database>, keyHash: Buffer, number: number, claimedAt: Date): Promise<void> {
  await sql`SELECT agent_upload_release(${keyHash}, ${number}, ${claimedAt})`.execute(db);
}

/** Deletes uploads that ended more than a day ago. Returns how many. */
export async function sweepAgentUploads(db: Kysely<Database>, now: Date): Promise<number> {
  return (await sql<{ n: number }>`SELECT agent_upload_sweep(${now}) AS n`.execute(db)).rows[0]?.n ?? 0;
}

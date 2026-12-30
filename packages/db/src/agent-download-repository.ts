import { type AgentUploadStore, type NewAgentUpload } from '@marie/core';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The download addresses of one organization, in the transaction of the unit of work (ADR-0073, slice 3). */
export class PgAgentDownloadStore implements AgentUploadStore {
  readonly #db: Transaction<Database> | Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Transaction<Database> | Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async countOpen(grantId: string, now: Date): Promise<number> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`agent-download:${grantId}`}, 0))`.execute(this.#db);
    const row = (
      await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM agent_download d
        WHERE d.grant_id = ${grantId} AND d.cancelled_at IS NULL AND d.expires_at > ${now}
          AND EXISTS (SELECT 1 FROM agent_download_file f WHERE f.download_id = d.id AND f.used_at IS NULL)`.execute(this.#db)
    ).rows[0];
    return row?.n ?? 0;
  }

  async create(download: NewAgentUpload): Promise<void> {
    await sql`
      INSERT INTO agent_download (id, organization_id, grant_id, key_hash, created_at, expires_at)
      VALUES (${download.id}, ${this.#organizationId}, ${download.grantId}, ${Buffer.from(download.keyHash)}, ${download.createdAt}, ${download.expiresAt})`.execute(this.#db);
    for (const [index, spec] of download.files.entries()) {
      await sql`
        INSERT INTO agent_download_file (download_id, number, organization_id, spec)
        VALUES (${download.id}, ${index + 1}, ${this.#organizationId}, ${JSON.stringify(spec)}::jsonb)`.execute(this.#db);
    }
  }

  async cancel(id: string, grantId: string, now: Date): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const result = await sql`
      UPDATE agent_download SET cancelled_at = coalesce(cancelled_at, ${now}) WHERE id = ${id} AND grant_id = ${grantId}`.execute(this.#db);
    return (result.numAffectedRows ?? 0n) > 0n;
  }
}

/** What the key of a download names, for one of its numbers. */
export interface FoundAgentDownload {
  readonly downloadId: string;
  readonly organizationId: string;
  readonly grantId: string;
  readonly oidcGrantId: string;
  readonly clientId: string;
  readonly userId: string;
  readonly spec: unknown;
}

/** Undefined when the key is unknown, cancelled or expired, or has no such number. The grant is not checked here. */
export async function findAgentDownload(db: Kysely<Database>, keyHash: Buffer, number: number, now: Date): Promise<FoundAgentDownload | undefined> {
  const row = (
    await sql<{ download_id: string; organization_id: string; grant_id: string; oidc_grant_id: string; client_id: string; user_id: string; spec: unknown }>`
      SELECT * FROM agent_download_find(${keyHash}, ${number}, ${now})`.execute(db)
  ).rows[0];
  return row === undefined
    ? undefined
    : { downloadId: row.download_id, organizationId: row.organization_id, grantId: row.grant_id, oidcGrantId: row.oidc_grant_id, clientId: row.client_id, userId: row.user_id, spec: row.spec };
}

/** Uses the number up. True for exactly one caller, ever, and only while the download is open. */
export async function takeAgentDownload(db: Kysely<Database>, keyHash: Buffer, number: number, now: Date): Promise<boolean> {
  return (await sql<{ ok: boolean }>`SELECT agent_download_take(${keyHash}, ${number}, ${now}) AS ok`.execute(db)).rows[0]?.ok ?? false;
}

/** Deletes downloads that ended more than a day ago. Returns how many. */
export async function sweepAgentDownloads(db: Kysely<Database>, now: Date): Promise<number> {
  return (await sql<{ n: number }>`SELECT agent_download_sweep(${now}) AS n`.execute(db)).rows[0]?.n ?? 0;
}

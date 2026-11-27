import type { FileAccessEntry, FileAccessLog, FileAccessQuery, FileAccessRecord } from '@marie/files';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

interface Row {
  id: string;
  organization_id: string;
  occurred_at: Date;
  actor_type: 'user' | 'agent' | 'system';
  actor_id: string;
  on_behalf_of_user_id: string | null;
  grant_id: string | null;
  channel: 'ui' | 'api' | 'mcp' | 'mail' | 'job';
  file_id: string;
  receipt_id: string | null;
  document_id: string | null;
  kind: 'view' | 'download' | 'agent' | 'export' | 'send';
}

/** The file access log of one organization, inside the transaction of the unit of work (migration 0009). */
export class PgFileAccessLog implements FileAccessLog {
  readonly #db: Transaction<Database> | Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Transaction<Database> | Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async record(entry: FileAccessEntry): Promise<void> {
    await sql`
      INSERT INTO file_access_log (organization_id, occurred_at, actor_type, actor_id, on_behalf_of_user_id, grant_id, channel, file_id, receipt_id, document_id, kind)
      VALUES (${this.#organizationId}, now(), ${entry.actorType}, ${entry.actorId}, ${entry.onBehalfOfUserId ?? null},
              ${entry.grantId ?? null}, ${entry.channel}, ${entry.fileId}, ${entry.receiptId ?? null}, ${entry.documentId ?? null}, ${entry.kind})`.execute(this.#db);
  }

  async list(options: FileAccessQuery): Promise<readonly FileAccessRecord[]> {
    const before = options.beforeId === undefined ? sql`` : sql`AND id < ${options.beforeId}`;
    const document = options.documentId === undefined ? sql`` : sql`AND document_id = ${options.documentId}::uuid`;
    const receipt = options.receiptId === undefined ? sql`` : sql`AND receipt_id = ${options.receiptId}::uuid`;
    const kind = options.kind === undefined ? sql`` : sql`AND kind = ${options.kind}`;
    const rows = (
      await sql<Row>`
        SELECT * FROM file_access_log WHERE organization_id = ${this.#organizationId} ${before} ${document} ${receipt} ${kind}
        ORDER BY id DESC LIMIT ${options.limit}`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      occurredAt: row.occurred_at.toISOString(),
      actorType: row.actor_type,
      actorId: row.actor_id,
      ...(row.on_behalf_of_user_id !== null && { onBehalfOfUserId: row.on_behalf_of_user_id }),
      ...(row.grant_id !== null && { grantId: row.grant_id }),
      channel: row.channel,
      fileId: row.file_id,
      ...(row.receipt_id !== null && { receiptId: row.receipt_id }),
      ...(row.document_id !== null && { documentId: row.document_id }),
      kind: row.kind,
    }));
  }
}

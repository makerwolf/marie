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
  file_id: string | null;
  receipt_id: string | null;
  document_id: string | null;
  bank_statement_id: string | null;
  receipt_series_id: string | null;
  archived_invoice_id: string | null;
  archived_invoice_number: string | null;
  kind: 'view' | 'download' | 'agent' | 'export' | 'send' | 'import_context';
  actor_name: string | null;
  document_number: string | null;
  document_revision: number | null;
  receipt_label: string | null;
  bank_statement_label: string | null;
  receipt_series_name: string | null;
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
      INSERT INTO file_access_log (organization_id, occurred_at, actor_type, actor_id, on_behalf_of_user_id, grant_id, channel, file_id, receipt_id, document_id, bank_statement_id, receipt_series_id, archived_invoice_id, kind)
      VALUES (${this.#organizationId}, now(), ${entry.actorType}, ${entry.actorId}, ${entry.onBehalfOfUserId ?? null},
              ${entry.grantId ?? null}, ${entry.channel}, ${entry.fileId ?? null}, ${entry.receiptId ?? null}, ${entry.documentId ?? null}, ${entry.bankStatementId ?? null}, ${entry.receiptSeriesId ?? null}, ${entry.archivedInvoiceId ?? null}, ${entry.kind})`.execute(this.#db);
  }

  async list(options: FileAccessQuery): Promise<readonly FileAccessRecord[]> {
    const before = options.beforeId === undefined ? sql`` : sql`AND l.id < ${options.beforeId}`;
    const document = options.documentId === undefined ? sql`` : sql`AND l.document_id = ${options.documentId}::uuid`;
    const receipt = options.receiptId === undefined ? sql`` : sql`AND l.receipt_id = ${options.receiptId}::uuid`;
    const statementId = options.bankStatementId === undefined ? sql`` : sql`AND l.bank_statement_id = ${options.bankStatementId}::uuid`;
    const seriesId = options.receiptSeriesId === undefined ? sql`` : sql`AND l.receipt_series_id = ${options.receiptSeriesId}::uuid`;
    const archivedId = options.archivedInvoiceId === undefined ? sql`` : sql`AND l.archived_invoice_id = ${options.archivedInvoiceId}::uuid`;
    const kind = options.kind === undefined ? sql`` : sql`AND l.kind = ${options.kind}`;
    const subject = options.subject === undefined ? sql`` : options.subject === 'document' ? sql`AND l.document_id IS NOT NULL` : options.subject === 'bank_statement' ? sql`AND l.bank_statement_id IS NOT NULL` : options.subject === 'receipt_series' ? sql`AND l.receipt_series_id IS NOT NULL` : options.subject === 'archived_invoice' ? sql`AND l.archived_invoice_id IS NOT NULL` : sql`AND l.receipt_id IS NOT NULL`;
    const actor = options.actorId === undefined ? sql`` : sql`AND l.actor_id = ${options.actorId}`;
    const grant = options.grantId === undefined ? sql`` : sql`AND l.grant_id = ${options.grantId}`;
    const from = options.from === undefined ? sql`` : sql`AND l.occurred_at >= ${options.from}::timestamptz`;
    const to = options.to === undefined ? sql`` : sql`AND l.occurred_at < ${options.to}::timestamptz`;
    // The names are looked up for display only: a person's display name, or the client name of the agent's grant.
    const rows = (
      await sql<Row>`
        SELECT l.*,
               COALESCE(u.display_name, g.client_name) AS actor_name,
               d.number AS document_number,
               r.revision AS document_revision,
               COALESCE(rc.supplier_name, rc.document_number) AS receipt_label,
               bf.original_name AS bank_statement_label,
               rs.name AS receipt_series_name,
               ai.number AS archived_invoice_number
        FROM file_access_log l
          LEFT JOIN app_user u ON l.actor_type = 'user' AND u.id = CASE WHEN l.actor_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN l.actor_id::uuid END
          LEFT JOIN agent_grant g ON g.id = CASE WHEN l.grant_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN l.grant_id::uuid END
          LEFT JOIN document d ON d.id = l.document_id AND d.organization_id = l.organization_id
          LEFT JOIN document_revision r ON r.rendered_pdf_file_id = l.file_id AND r.organization_id = l.organization_id
          LEFT JOIN receipt rc ON rc.id = l.receipt_id AND rc.organization_id = l.organization_id
          LEFT JOIN archived_invoice ai ON ai.id = l.archived_invoice_id AND ai.organization_id = l.organization_id
          LEFT JOIN receipt_series rs ON rs.id = l.receipt_series_id AND rs.organization_id = l.organization_id
          LEFT JOIN bank_statement bs ON bs.id = l.bank_statement_id AND bs.organization_id = l.organization_id
          LEFT JOIN file bf ON bf.id = bs.file_id AND bf.organization_id = bs.organization_id
        WHERE l.organization_id = ${this.#organizationId} ${before} ${document} ${receipt} ${statementId} ${seriesId} ${archivedId} ${kind} ${subject} ${actor} ${grant} ${from} ${to}
        ORDER BY l.id DESC LIMIT ${options.limit}`.execute(this.#db)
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
      ...(row.file_id !== null && { fileId: row.file_id }),
      ...(row.receipt_id !== null && { receiptId: row.receipt_id }),
      ...(row.document_id !== null && { documentId: row.document_id }),
      ...(row.bank_statement_id !== null && { bankStatementId: row.bank_statement_id }),
      ...(row.receipt_series_id !== null && { receiptSeriesId: row.receipt_series_id }),
      ...(row.archived_invoice_id !== null && { archivedInvoiceId: row.archived_invoice_id }),
      kind: row.kind,
      ...(row.actor_name !== null && { actorName: row.actor_name }),
      ...(row.document_number !== null ? { documentNumber: row.document_number } : row.archived_invoice_number !== null ? { documentNumber: row.archived_invoice_number } : {}),
      ...(row.document_revision !== null && { documentRevision: row.document_revision }),
      ...(row.receipt_label !== null ? { receiptLabel: row.receipt_label } : row.receipt_series_name !== null ? { receiptLabel: row.receipt_series_name } : {}),
      ...(row.bank_statement_label !== null && { bankStatementLabel: row.bank_statement_label }),
    }));
  }
}

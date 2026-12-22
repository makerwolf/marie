/**
 * The access log of file content: every read of the bytes of a stored file (a human downloading it, an agent
 * calling `receipt.get_file`) is recorded as part of the unit of work that authorised the read, so a read that
 * rolls back leaves no entry and an entry never exists without the authorisation behind it. Reads are not part of the
 * bookkeeping audit chain (docs/spikes/0016-receipts-files-notes.md); this log is where they go.
 */
import { storeKey, type ActorType, type Channel } from '@marie/core';

/**
 * How the bytes of a file were read. `view`: shown inside the application (the viewer of the web app). `download`: an
 * explicit download by a person. `export`: part of an export (the complete export, an export for the tax advisor).
 * `send`: sent to someone (no sending exists yet). `agent`: fetched by an agent. Everything but `view` means the file
 * has left MARIE (ADR-0019); an agent's read always counts, whatever the kind says. `import_context`: the names and position texts of the
 * import mappings were read (ADR-0038); no file and no owner record belong to it, and the content is not part of the entry.
 */
export const FILE_ACCESS_KINDS = ['view', 'download', 'agent', 'export', 'send', 'import_context'] as const;
export type FileAccessKind = (typeof FILE_ACCESS_KINDS)[number];

export interface FileAccessEntry {
  readonly kind: FileAccessKind;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly onBehalfOfUserId?: string | undefined;
  readonly grantId?: string | undefined;
  readonly channel: Channel;
  /** Absent for the kind `import_context` only. */
  readonly fileId?: string | undefined;
  /** The record the file belongs to: exactly one of the five is set. */
  readonly receiptId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly bankStatementId?: string | undefined;
  /** The document of a receipt series (a contract). */
  readonly receiptSeriesId?: string | undefined;
  /** The PDF of an invoice in the invoice archive (ADR-0067). */
  readonly archivedInvoiceId?: string | undefined;
}

export interface FileAccessRecord extends FileAccessEntry {
  readonly id: string;
  readonly organizationId: string;
  readonly occurredAt: string;
  /** Filled by the database adapter for the screens: who (a person's name, an agent's client name) and what (document number and revision, receipt label). */
  readonly actorName?: string | undefined;
  readonly documentNumber?: string | undefined;
  readonly documentRevision?: number | undefined;
  /** For a receipt: the supplier or the number; for a file of a receipt series: the name of the series. */
  readonly receiptLabel?: string | undefined;
  /** For a bank statement file: the name the file was uploaded under. */
  readonly bankStatementLabel?: string | undefined;
}

export interface FileAccessLog {
  /** Appends an entry for the organization of the unit of work. */
  record(entry: FileAccessEntry): Promise<void>;
  /** Newest first, keyset-paged by `beforeId`. */
  list(options: FileAccessQuery): Promise<readonly FileAccessRecord[]>;
}

export interface FileAccessQuery {
  readonly limit: number;
  readonly beforeId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly receiptId?: string | undefined;
  readonly bankStatementId?: string | undefined;
  readonly receiptSeriesId?: string | undefined;
  readonly archivedInvoiceId?: string | undefined;
  readonly kind?: FileAccessKind | undefined;
  /** Only the reads of files of issued documents, of receipts, of bank statements, of receipt series, or of archived invoices. */
  readonly subject?: 'document' | 'receipt' | 'bank_statement' | 'receipt_series' | 'archived_invoice' | undefined;
  /** Only the reads by this person or agent (`actorId`; an agent's reads carry the agent's id). */
  readonly actorId?: string | undefined;
  /** Only the reads made through this agent grant (`grantId` of an entry). */
  readonly grantId?: string | undefined;
  /** From this instant on (inclusive) and before this instant (exclusive), ISO 8601. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

export const FILE_ACCESS_LOG = storeKey<FileAccessLog>('file-access-log');

/** In memory, for tests of packages that have no database. One log per instance (so per test organization). */
export class InMemoryFileAccessLog implements FileAccessLog {
  readonly #records: FileAccessRecord[] = [];
  readonly #organizationId: string;
  readonly #clock: () => Date;

  constructor(organizationId = '00000000-0000-7000-8000-000000000000', clock: () => Date = () => new Date()) {
    this.#organizationId = organizationId;
    this.#clock = clock;
  }

  async record(entry: FileAccessEntry): Promise<void> {
    const id = `00000000-0000-7000-8000-${String(this.#records.length + 1).padStart(12, '0')}`;
    this.#records.push({ ...entry, id, organizationId: this.#organizationId, occurredAt: this.#clock().toISOString() });
  }

  async list(options: FileAccessQuery): Promise<readonly FileAccessRecord[]> {
    return [...this.#records]
      .reverse()
      .filter((record) => options.beforeId === undefined || record.id < options.beforeId)
      .filter((record) => options.documentId === undefined || record.documentId === options.documentId)
      .filter((record) => options.receiptId === undefined || record.receiptId === options.receiptId)
      .filter((record) => options.bankStatementId === undefined || record.bankStatementId === options.bankStatementId)
      .filter((record) => options.receiptSeriesId === undefined || record.receiptSeriesId === options.receiptSeriesId)
      .filter((record) => options.archivedInvoiceId === undefined || record.archivedInvoiceId === options.archivedInvoiceId)
      .filter((record) => options.kind === undefined || record.kind === options.kind)
      .filter((record) => options.subject === undefined || (options.subject === 'document' ? record.documentId !== undefined : options.subject === 'bank_statement' ? record.bankStatementId !== undefined : options.subject === 'receipt_series' ? record.receiptSeriesId !== undefined : options.subject === 'archived_invoice' ? record.archivedInvoiceId !== undefined : record.receiptId !== undefined))
      .filter((record) => options.actorId === undefined || record.actorId === options.actorId)
      .filter((record) => options.grantId === undefined || record.grantId === options.grantId)
      .filter((record) => options.from === undefined || record.occurredAt >= options.from)
      .filter((record) => options.to === undefined || record.occurredAt < options.to)
      .slice(0, options.limit);
  }

  get entries(): readonly FileAccessRecord[] {
    return this.#records;
  }
}

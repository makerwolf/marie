import { searchAmountOf } from '@marie/core';
import { ARCHIVED_INVOICE_SOURCE_KIND, DOCUMENT_SOURCE_KIND, type ArchivedInvoice, type ArchivedInvoiceLine, type ArchivedInvoiceQuery, type ArchivedInvoiceRepository, type NewArchivedInvoice } from '@marie/invoicing';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import { guarded, json, uuidArray } from './invoicing-document-mappers.js';
import { naturalSortSql, sortedAfter, sortedOrder, textSortSql, type SortKeyType } from './list-sort.js';
import { noteMatches, PgRecordNotes } from './record-note.js';
import type { Database } from './schema.js';

interface Row {
  id: string;
  number: string | null;
  source_type: string;
  contact_id: string | null;
  contact_name: string | null;
  customer_name: string | null;
  buyer_address: string | null;
  issue_date: string;
  service_from: string | null;
  service_to: string | null;
  due_date: string | null;
  currency: string | null;
  net_total: number | null;
  tax_total: number | null;
  gross_total: number | null;
  header_text: string | null;
  footer_text: string | null;
  lines: ArchivedInvoiceLine[];
  file_id: string | null;
  title: string | null;
}

const toArchived = (row: Row): ArchivedInvoice => ({
  id: row.id,
  number: row.number,
  sourceType: row.source_type,
  contactId: row.contact_id,
  contactName: row.contact_name,
  customerName: row.customer_name,
  buyerAddress: row.buyer_address,
  issueDate: row.issue_date,
  serviceFrom: row.service_from,
  serviceTo: row.service_to,
  dueDate: row.due_date,
  currency: row.currency?.trim() ?? null,
  netTotal: row.net_total,
  taxTotal: row.tax_total,
  grossTotal: row.gross_total,
  headerText: row.header_text,
  footerText: row.footer_text,
  lines: row.lines,
  fileId: row.file_id,
  title: row.title,
});

/** The invoice archive of one organization (migration 0111, ADR-0067). Append-only. */
export class PgArchivedInvoiceRepository implements ArchivedInvoiceRepository {
  readonly #db: Transaction<Database> | Kysely<Database>;
  readonly #organizationId: string;
  readonly notes: PgRecordNotes;

  constructor(db: Transaction<Database> | Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
    this.notes = new PgRecordNotes(db, organizationId, 'archived_invoice_id');
  }

  create(input: NewArchivedInvoice): Promise<{ id: string; fileStored: boolean; fileShared: boolean }> {
    return guarded(async () => {
      const org = this.#organizationId;
      let fileId: string | null = null;
      if (input.pdf !== null) {
        const file = (
          await sql<{ id: string }>`
            INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
            VALUES (${org}, ${input.pdf.sha256}, ${input.pdf.size}, ${input.pdf.mimeType}, ${input.pdf.originalName}, ${input.pdf.storageKey}, 'import', ${input.pdf.retainUntil}::date)
            ON CONFLICT (organization_id, sha256) DO NOTHING RETURNING id`.execute(this.#db)
        ).rows[0];
        fileId = file?.id ?? null;
      }
      const row = (
        await sql<{ id: string }>`
          INSERT INTO archived_invoice (organization_id, number, source_type, contact_id, customer_name, buyer_address, issue_date, service_from, service_to, due_date,
            currency, net_total, tax_total, gross_total, header_text, footer_text, lines, file_id)
          VALUES (${org}, ${input.number}, ${input.sourceType}, ${input.contactId}, ${input.customerName}, ${input.buyerAddress}, ${input.issueDate}::date, ${input.serviceFrom}::date,
            ${input.serviceTo}::date, ${input.dueDate}::date, ${input.currency}, ${input.netTotal}, ${input.taxTotal}, ${input.grossTotal}, ${input.headerText}, ${input.footerText},
            ${json(input.lines)}, ${fileId})
          RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      if (input.title !== undefined && input.title !== null) await this.setTitle(row.id, input.title);
      return { id: row.id, fileStored: fileId !== null, fileShared: input.pdf !== null && fileId === null };
    });
  }

  async get(id: string): Promise<ArchivedInvoice | undefined> {
    const row = (await sql<Row>`${this.#select()} WHERE a.organization_id = ${this.#organizationId} AND a.id = ${id}::uuid`.execute(this.#db)).rows[0];
    return row === undefined ? undefined : toArchived(row);
  }

  setTitle(id: string, title: string | null, options: { readonly onlyIfNone?: boolean } = {}): Promise<boolean> {
    return guarded(async () => {
      const conflict =
        options.onlyIfNone === true
          ? sql`DO NOTHING`
          : sql`DO UPDATE SET title = excluded.title, updated_at = now(), updated_by_actor_type = app_actor_type(), updated_by_actor_id = app_actor_id()`;
      const written = await sql`
        INSERT INTO document_title (organization_id, archived_invoice_id, title) VALUES (${this.#organizationId}, ${id}::uuid, ${title})
        ON CONFLICT (organization_id, archived_invoice_id) ${conflict} RETURNING id`.execute(this.#db);
      return written.rows.length > 0;
    });
  }

  async titledIds(ids: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = (
      await sql<{ archived_invoice_id: string }>`SELECT archived_invoice_id FROM document_title WHERE organization_id = ${this.#organizationId} AND archived_invoice_id = ANY(${uuidArray(ids)})`.execute(this.#db)
    ).rows;
    return new Set(rows.map((row) => row.archived_invoice_id));
  }

  addEntries(id: string, entryIds: readonly string[]): Promise<number> {
    return guarded(async () => {
      if (entryIds.length === 0) return 0;
      const added = await sql`
        INSERT INTO archived_invoice_entry (organization_id, archived_invoice_id, journal_entry_id)
        SELECT ${this.#organizationId}, ${id}::uuid, entry_id FROM unnest(${uuidArray(entryIds)}) AS entry_id
        ON CONFLICT DO NOTHING RETURNING journal_entry_id`.execute(this.#db);
      return added.rows.length;
    });
  }

  async entryIds(id: string): Promise<readonly string[]> {
    const rows = (
      await sql<{ journal_entry_id: string }>`
        SELECT journal_entry_id FROM archived_invoice_entry WHERE organization_id = ${this.#organizationId} AND archived_invoice_id = ${id}::uuid ORDER BY journal_entry_id`.execute(this.#db)
    ).rows;
    return rows.map((row) => row.journal_entry_id);
  }

  async byEntry(entryId: string): Promise<readonly ArchivedInvoice[]> {
    const rows = (
      await sql<Row>`${this.#select()}
        JOIN archived_invoice_entry e ON e.organization_id = a.organization_id AND e.archived_invoice_id = a.id
        WHERE a.organization_id = ${this.#organizationId} AND e.journal_entry_id = ${entryId}::uuid
        ORDER BY a.issue_date, a.id`.execute(this.#db)
    ).rows;
    return rows.map(toArchived);
  }

  async list(query: ArchivedInvoiceQuery): Promise<{ rows: readonly ArchivedInvoice[]; total: number }> {
    const contact = query.contactId === undefined ? sql`` : sql`AND a.contact_id = ${query.contactId}::uuid`;
    const from = query.from === undefined ? sql`` : sql`AND a.issue_date >= ${query.from}::date`;
    const to = query.to === undefined ? sql`` : sql`AND a.issue_date <= ${query.to}::date`;
    const amountFrom = query.amountFrom === undefined ? sql`` : sql`AND abs(a.gross_total) >= ${query.amountFrom}`;
    const amountTo = query.amountTo === undefined ? sql`` : sql`AND abs(a.gross_total) <= ${query.amountTo}`;
    // One condition per word, as in the list of documents.
    const search = (query.search ?? '')
      .split(/\s+/u)
      .filter((word) => word !== '')
      .map((word) => {
        const pattern = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
        const amount = searchAmountOf(word);
        return sql`AND (${amount === undefined ? sql`false` : sql`abs(a.gross_total) = ${amount}`} OR unaccent(a.number) ILIKE unaccent(${pattern})
          OR unaccent(a.customer_name) ILIKE unaccent(${pattern}) OR unaccent(c.name) ILIKE unaccent(${pattern}) OR unaccent(a.buyer_address) ILIKE unaccent(${pattern})
          OR EXISTS (SELECT 1 FROM document_title t WHERE t.organization_id = a.organization_id AND t.archived_invoice_id = a.id AND unaccent(t.title) ILIKE unaccent(${pattern}))
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.lines) AS l WHERE unaccent(l.value->>'description') ILIKE unaccent(${pattern}))
          OR ${noteMatches('archived_invoice_id', 'a.organization_id', 'a.id', pattern)})`;
      });
    // Hidden: the source invoice is a document of MARIE too.
    const where = sql`a.organization_id = ${this.#organizationId} ${contact} ${from} ${to} ${amountFrom} ${amountTo} ${sql.join(search, sql` `)}
      AND NOT EXISTS (
        SELECT 1 FROM external_reference own
        JOIN external_reference doc ON doc.organization_id = own.organization_id AND doc.source_system = own.source_system
          AND doc.source_kind = ${DOCUMENT_SOURCE_KIND} AND doc.source_id = own.source_id AND doc.target_type = 'document'
        WHERE own.organization_id = a.organization_id AND own.source_kind = ${ARCHIVED_INVOICE_SOURCE_KIND} AND own.target_type = 'archived_invoice' AND own.target_id = a.id)`;
    const counted = (
      await sql<{ total: number }>`
        SELECT count(*)::int AS total FROM archived_invoice a LEFT JOIN contact c ON c.organization_id = a.organization_id AND c.id = a.contact_id WHERE ${where}`.execute(this.#db)
    ).rows[0] as { total: number };
    const sortBy = query.sort ?? 'date';
    const descending = query.order !== 'oldest';
    const sorted: { key: RawBuilder<unknown>; type: SortKeyType } =
      sortBy === 'date'
        ? { key: sql`a.issue_date`, type: 'date' }
        : sortBy === 'amount'
          ? { key: sql`a.gross_total::bigint`, type: 'bigint' }
          : sortBy === 'number'
            ? { key: naturalSortSql(sql`a.number`), type: 'text' }
            : { key: textSortSql(sql`coalesce(c.name, a.customer_name)`), type: 'text' };
    let after = sql``;
    if (query.afterId !== undefined) {
      const found = (await sql<{ key: string | null }>`SELECT ${sorted.key}::text AS key FROM archived_invoice a LEFT JOIN contact c ON c.organization_id = a.organization_id AND c.id = a.contact_id
        WHERE a.organization_id = ${this.#organizationId} AND a.id = ${query.afterId}::uuid`.execute(this.#db)).rows[0];
      if (found === undefined) return { rows: [], total: counted.total };
      after = sql`AND ${sortedAfter(sorted.key, sorted.type, sql`a.id`, { key: found.key, id: query.afterId }, descending)}`;
    }
    const rows = (await sql<Row>`${this.#select()} WHERE ${where} ${after} ORDER BY ${sortedOrder(sorted.key, sql`a.id`, descending)} LIMIT ${query.limit}`.execute(this.#db)).rows;
    return { rows: rows.map(toArchived), total: counted.total };
  }

  #select() {
    return sql`SELECT a.*, c.name AS contact_name,
      (SELECT t.title FROM document_title t WHERE t.organization_id = a.organization_id AND t.archived_invoice_id = a.id) AS title FROM archived_invoice a LEFT JOIN contact c ON c.organization_id = a.organization_id AND c.id = a.contact_id`;
  }
}

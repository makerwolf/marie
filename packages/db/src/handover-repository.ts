import type {
  HandoverAccountTotal,
  HandoverEntry,
  HandoverEntryLine,
  HandoverFile,
  HandoverInquiryPost,
  HandoverInvoice,
  HandoverOpenInvoice,
  HandoverOpenReceipt,
  HandoverOrganization,
  HandoverRange,
  HandoverReader,
  HandoverReceipt,
  HandoverStatement,
} from '@marie/core';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import type { Database } from './schema.js';

const iso = (date: Date): string => date.toISOString();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FileRow {
  file_id: string;
  file_name: string;
  file_size: number;
  file_sha256: string;
  file_mime: string;
}

/**
 * The reader of the handover package (ADR-0048 section 7) for one organization, in the transaction of the unit of work. Every query names the
 * organization, besides the row-level security that binds the tenant.
 */
export class PgHandoverReader implements HandoverReader {
  readonly #db: Transaction<Database> | Kysely<Database>;
  readonly #org: string;

  constructor(db: Transaction<Database> | Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#org = organizationId;
  }

  async organization(): Promise<HandoverOrganization> {
    const row = (
      await sql<{ name: string; country: string; base_currency: string; locale: string; time_zone: string }>`
        SELECT name, country, base_currency, locale, time_zone FROM organization WHERE id = ${this.#org}`.execute(this.#db)
    ).rows[0];
    if (row === undefined) throw new Error('The organization does not exist.');
    return { name: row.name, country: row.country.trim(), baseCurrency: row.base_currency.trim(), locale: row.locale, timeZone: row.time_zone };
  }

  async userName(userId: string): Promise<string | null> {
    if (!UUID.test(userId)) return null;
    const row = (await sql<{ display_name: string }>`SELECT display_name FROM app_user WHERE id = ${userId}::uuid`.execute(this.#db)).rows[0];
    return row?.display_name ?? null;
  }

  async entries(range: HandoverRange): Promise<readonly HandoverEntry[]> {
    const org = this.#org;
    const heads = (
      await sql<{
        id: string;
        sequence_no: number;
        entry_date: string;
        description: string;
        source_type: string;
        source_id: string | null;
        posted_at: Date;
        posted_by_type: string;
        posted_by_name: string | null;
        reverses_no: number | null;
        reversed_by_no: number | null;
      }>`
        SELECT e.id, e.sequence_no, e.entry_date, e.description, e.source_type, e.source_id, e.posted_at,
               e.posted_by_actor_type AS posted_by_type,
               u.display_name AS posted_by_name,
               o.sequence_no AS reverses_no,
               r.sequence_no AS reversed_by_no
        FROM journal_entry e
          LEFT JOIN app_user u ON e.posted_by_actor_type = 'user' AND u.id::text = e.posted_by_actor_id
          LEFT JOIN journal_entry o ON o.organization_id = e.organization_id AND o.id = e.reverses_entry_id
          LEFT JOIN journal_entry r ON r.organization_id = e.organization_id AND r.reverses_entry_id = e.id AND r.status = 'posted'
        WHERE e.organization_id = ${org} AND e.status = 'posted' AND e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date
        ORDER BY e.sequence_no`.execute(this.#db)
    ).rows;
    if (heads.length === 0) return [];
    const lineRows = (
      await sql<{
        entry_id: string;
        position: number;
        account_id: string;
        amount: number;
        currency: string;
        tax_code: string | null;
        tax_amount: number | null;
        tax_base_amount: number | null;
        tax_point_date: string | null;
        original_amount: number | null;
        original_currency: string | null;
        receipt_id: string | null;
        document_id: string | null;
      }>`
        SELECT l.entry_id, l.position, l.account_id, l.amount, l.currency, l.tax_code, l.tax_amount, l.tax_base_amount, l.tax_point_date, l.original_amount, l.original_currency, l.receipt_id, l.document_id
        FROM journal_line l JOIN journal_entry e ON e.organization_id = l.organization_id AND e.id = l.entry_id
        WHERE l.organization_id = ${org} AND e.status = 'posted' AND e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date
        ORDER BY l.entry_id, l.position`.execute(this.#db)
    ).rows;
    const byEntry = new Map<string, HandoverEntryLine[]>();
    for (const row of lineRows) {
      const lines = byEntry.get(row.entry_id) ?? [];
      lines.push({
        position: row.position,
        accountId: row.account_id,
        amount: row.amount,
        currency: row.currency.trim(),
        taxCode: row.tax_code,
        taxAmount: row.tax_amount,
        taxBase: row.tax_base_amount,
        taxPointDate: row.tax_point_date,
        originalAmount: row.original_amount,
        originalCurrency: row.original_currency?.trim() ?? null,
        receiptId: row.receipt_id,
        documentId: row.document_id,
      });
      byEntry.set(row.entry_id, lines);
    }
    return heads.map((row) => ({
      id: row.id,
      sequenceNo: row.sequence_no,
      entryDate: row.entry_date,
      description: row.description,
      sourceType: row.source_type,
      sourceId: row.source_id,
      postedAt: iso(row.posted_at),
      postedBy: row.posted_by_name ?? row.posted_by_type,
      reversesSequenceNo: row.reverses_no,
      reversedBySequenceNo: row.reversed_by_no,
      lines: byEntry.get(row.id) ?? [],
    }));
  }

  async accountTotals(range: HandoverRange): Promise<readonly HandoverAccountTotal[]> {
    const rows = (
      await sql<{ account_id: string; currency: string; before: number; debit: number; credit: number }>`
        SELECT l.account_id, l.currency,
               COALESCE(SUM(l.amount) FILTER (WHERE e.entry_date < ${range.from}::date), 0)::bigint AS before,
               COALESCE(SUM(l.amount) FILTER (WHERE e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date AND l.amount > 0), 0)::bigint AS debit,
               COALESCE(-SUM(l.amount) FILTER (WHERE e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date AND l.amount < 0), 0)::bigint AS credit
        FROM journal_line l JOIN journal_entry e ON e.organization_id = l.organization_id AND e.id = l.entry_id
        WHERE l.organization_id = ${this.#org} AND e.status = 'posted' AND e.entry_date <= ${range.to}::date
        GROUP BY l.account_id, l.currency`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ accountId: row.account_id, currency: row.currency.trim(), before: row.before, debit: row.debit, credit: row.credit }));
  }

  /** The ids of the receipts of the package, as a fragment. */
  #receiptIds(range: HandoverRange): RawBuilder<unknown> {
    const org = this.#org;
    return sql`
      SELECT r.id FROM receipt r
      WHERE r.organization_id = ${org} AND r.status NOT IN ('inbox', 'duplicate', 'rejected')
        AND (r.issue_date BETWEEN ${range.from}::date AND ${range.to}::date
             OR EXISTS (SELECT 1 FROM journal_entry e
                        WHERE e.organization_id = r.organization_id AND e.status = 'posted' AND e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date
                          AND ((e.source_type = 'receipt' AND e.source_id = r.id)
                               OR EXISTS (SELECT 1 FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id AND l.receipt_id = r.id))))`;
  }

  /** The ids of the issued invoices of the package, as a fragment. */
  #invoiceIds(range: HandoverRange): RawBuilder<unknown> {
    const org = this.#org;
    return sql`
      SELECT d.id FROM document d
      WHERE d.organization_id = ${org} AND d.type <> 'estimate' AND d.status <> 'draft' AND d.number IS NOT NULL
        AND (d.issue_date BETWEEN ${range.from}::date AND ${range.to}::date
             OR EXISTS (SELECT 1 FROM journal_entry e
                        WHERE e.organization_id = d.organization_id AND e.status = 'posted' AND e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date
                          AND ((e.source_type = 'document' AND e.source_id = d.id)
                               OR EXISTS (SELECT 1 FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id AND l.document_id = d.id))))`;
  }

  async receipts(range: HandoverRange): Promise<readonly HandoverReceipt[]> {
    const org = this.#org;
    const rows = (
      await sql<{
        id: string;
        document_number: string | null;
        issue_date: string | null;
        supplier_name: string | null;
        kind: string;
        direction: 'expense' | 'income';
        status: string;
        currency: string | null;
        net_total: number | null;
        tax_total: number | null;
        gross_total: number | null;
        fx_paid_base_amount: number | null;
        paid_on: string | null;
        entry_numbers: number[] | null;
      }>`
        SELECT r.id, r.document_number, r.issue_date, r.supplier_name, r.kind, r.direction, r.status, r.currency, r.net_total, r.tax_total, r.gross_total, r.fx_paid_base_amount,
               (SELECT b.entry_date FROM journal_entry b WHERE b.organization_id = r.organization_id AND b.id = r.journal_entry_id AND b.status = 'posted'
                  AND NOT EXISTS (SELECT 1 FROM journal_entry x WHERE x.organization_id = b.organization_id AND x.reverses_entry_id = b.id AND x.status = 'posted')) AS paid_on,
               (SELECT array_agg(DISTINCT e.sequence_no::int ORDER BY e.sequence_no::int) FROM journal_entry e
                 WHERE e.organization_id = r.organization_id AND e.status = 'posted'
                   AND ((e.source_type = 'receipt' AND e.source_id = r.id)
                        OR EXISTS (SELECT 1 FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id AND l.receipt_id = r.id))) AS entry_numbers
        FROM receipt r
        WHERE r.organization_id = ${org} AND r.id IN (${this.#receiptIds(range)})
        ORDER BY r.issue_date NULLS LAST, r.document_number NULLS LAST, r.id`.execute(this.#db)
    ).rows;
    const files = new Map<string, HandoverFile[]>();
    if (rows.length > 0) {
      const fileRows = (
        await sql<FileRow & { receipt_id: string; page_from: number | null; page_to: number | null }>`
          SELECT rf.receipt_id, rf.page_from, rf.page_to, f.id AS file_id, f.original_name AS file_name, f.size_bytes AS file_size, f.sha256 AS file_sha256, f.mime_type AS file_mime
          FROM receipt_file rf JOIN file f ON f.organization_id = rf.organization_id AND f.id = rf.file_id
          WHERE rf.organization_id = ${org} AND rf.receipt_id IN (${this.#receiptIds(range)})
          ORDER BY rf.receipt_id, rf.position`.execute(this.#db)
      ).rows;
      for (const row of fileRows) {
        const list = files.get(row.receipt_id) ?? [];
        list.push({ fileId: row.file_id, name: row.file_name, size: row.file_size, sha256: row.file_sha256.trim(), mimeType: row.file_mime, role: 'file', revision: null, pages: row.page_from !== null && row.page_to !== null ? { from: row.page_from, to: row.page_to } : null });
        files.set(row.receipt_id, list);
      }
    }
    return rows.map((row) => ({
      id: row.id,
      number: row.document_number,
      issueDate: row.issue_date,
      supplierName: row.supplier_name,
      kind: row.kind,
      direction: row.direction,
      status: row.status,
      currency: row.currency?.trim() ?? null,
      net: row.net_total,
      tax: row.tax_total,
      gross: row.gross_total,
      paidBase: row.fx_paid_base_amount,
      paidOn: row.paid_on,
      entryNumbers: row.entry_numbers ?? [],
      files: files.get(row.id) ?? [],
    }));
  }

  async invoices(range: HandoverRange): Promise<readonly HandoverInvoice[]> {
    const org = this.#org;
    const rows = (
      await sql<{
        id: string;
        number: string;
        type: string;
        status: string;
        issue_date: string;
        contact_name: string | null;
        contact_vat_id: string | null;
        currency: string;
        net_total: number;
        tax_total: number;
        gross_total: number;
        paid: number;
        paid_on: string | null;
        deducted: number;
        entry_numbers: number[] | null;
      }>`
        SELECT d.id, d.number, d.type, d.status, d.issue_date, c.name AS contact_name, c.vat_id AS contact_vat_id, d.currency, d.net_total, d.tax_total, d.gross_total,
               COALESCE((SELECT SUM(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted' AND p.payment_date <= ${range.to}::date), 0)::bigint AS paid,
               (SELECT MAX(p.payment_date) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted' AND p.payment_date <= ${range.to}::date) AS paid_on,
               document_deducted(d.organization_id, d.id)::bigint AS deducted,
               (SELECT array_agg(DISTINCT e.sequence_no::int ORDER BY e.sequence_no::int) FROM journal_entry e
                 WHERE e.organization_id = d.organization_id AND e.status = 'posted'
                   AND ((e.source_type = 'document' AND e.source_id = d.id)
                        OR EXISTS (SELECT 1 FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id AND l.document_id = d.id))) AS entry_numbers
        FROM document d LEFT JOIN contact c ON c.organization_id = d.organization_id AND c.id = d.contact_id
        WHERE d.organization_id = ${org} AND d.id IN (${this.#invoiceIds(range)})
        ORDER BY d.issue_date, d.number, d.id`.execute(this.#db)
    ).rows;
    const files = new Map<string, HandoverFile[]>();
    if (rows.length > 0) {
      const fileRows = (
        await sql<FileRow & { document_id: string; role: 'pdf' | 'structured'; revision: number | null }>`
          SELECT v.document_id, v.revision, v.role, f.id AS file_id, f.original_name AS file_name, f.size_bytes AS file_size, f.sha256 AS file_sha256, f.mime_type AS file_mime
          FROM (
            SELECT r.document_id, r.revision, 'pdf' AS role, r.rendered_pdf_file_id AS fid FROM document_revision r WHERE r.organization_id = ${org}
            UNION ALL
            SELECT r.document_id, r.revision, 'structured' AS role, r.structured_file_id AS fid FROM document_revision r WHERE r.organization_id = ${org} AND r.structured_file_id IS NOT NULL
            UNION ALL
            SELECT d.id AS document_id, NULL::int AS revision, 'pdf' AS role, d.rendered_pdf_file_id AS fid FROM document d
              WHERE d.organization_id = ${org} AND d.rendered_pdf_file_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM document_revision r WHERE r.organization_id = d.organization_id AND r.document_id = d.id AND r.rendered_pdf_file_id = d.rendered_pdf_file_id)
          ) v JOIN file f ON f.organization_id = ${org} AND f.id = v.fid
          WHERE v.document_id IN (${this.#invoiceIds(range)})
          ORDER BY v.document_id, v.revision NULLS LAST, v.role`.execute(this.#db)
      ).rows;
      for (const row of fileRows) {
        const list = files.get(row.document_id) ?? [];
        list.push({ fileId: row.file_id, name: row.file_name, size: row.file_size, sha256: row.file_sha256.trim(), mimeType: row.file_mime, role: row.role, revision: row.revision });
        files.set(row.document_id, list);
      }
    }
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      type: row.type,
      status: row.status,
      issueDate: row.issue_date,
      contactName: row.contact_name,
      contactVatId: row.contact_vat_id,
      currency: row.currency.trim(),
      net: row.net_total,
      tax: row.tax_total,
      gross: row.gross_total,
      paid: row.paid,
      paidOn: row.paid_on,
      deducted: row.deducted,
      entryNumbers: row.entry_numbers ?? [],
      files: files.get(row.id) ?? [],
    }));
  }

  async openReceipts(to: string): Promise<readonly HandoverOpenReceipt[]> {
    const rows = (
      await sql<{ id: string; document_number: string | null; issue_date: string | null; due_date: string | null; supplier_name: string | null; direction: 'expense' | 'income'; status: string; currency: string | null; gross_total: number | null }>`
        SELECT r.id, r.document_number, r.issue_date, r.due_date, r.supplier_name, r.direction, r.status, r.currency, r.gross_total
        FROM receipt r
        WHERE r.organization_id = ${this.#org} AND r.status NOT IN ('inbox', 'duplicate', 'rejected')
          AND COALESCE(r.issue_date, r.created_at::date) <= ${to}::date
          AND NOT EXISTS (SELECT 1 FROM journal_entry e
                          WHERE e.organization_id = r.organization_id AND e.status = 'posted' AND e.entry_date <= ${to}::date AND e.reverses_entry_id IS NULL
                            -- the entry of a tax booked before the payment (ADR-0070) does not close the receipt
                            AND NOT (e.source_type = 'receipt' AND EXISTS (SELECT 1 FROM journal_line t JOIN account a ON a.organization_id = t.organization_id AND a.id = t.account_id
                                     WHERE t.organization_id = e.organization_id AND t.entry_id = e.id AND t.tax_code IS NOT NULL AND a.system_role = 'vat_payable'))
                            AND ((e.source_type = 'receipt' AND e.source_id = r.id) OR EXISTS (SELECT 1 FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id AND l.receipt_id = r.id))
                            AND NOT EXISTS (SELECT 1 FROM journal_entry x WHERE x.organization_id = e.organization_id AND x.reverses_entry_id = e.id AND x.status = 'posted' AND x.entry_date <= ${to}::date))
        ORDER BY COALESCE(r.issue_date, r.created_at::date), r.document_number NULLS LAST, r.id`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      id: row.id,
      number: row.document_number,
      issueDate: row.issue_date,
      dueDate: row.due_date,
      supplierName: row.supplier_name,
      direction: row.direction,
      status: row.status,
      currency: row.currency?.trim() ?? null,
      gross: row.gross_total,
    }));
  }

  async openInvoices(to: string): Promise<readonly HandoverOpenInvoice[]> {
    const rows = (
      await sql<{ id: string; number: string; type: string; status: string; issue_date: string; due_date: string | null; contact_name: string | null; currency: string; gross_total: number; paid: number; deducted: number }>`
        SELECT d.id, d.number, d.type, d.status, d.issue_date, d.due_date, c.name AS contact_name, d.currency, d.gross_total,
               COALESCE((SELECT SUM(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted' AND p.payment_date <= ${to}::date), 0)::bigint AS paid,
               document_deducted(d.organization_id, d.id)::bigint AS deducted
        FROM document d LEFT JOIN contact c ON c.organization_id = d.organization_id AND c.id = d.contact_id
        WHERE d.organization_id = ${this.#org} AND d.type IN ('invoice', 'deposit_invoice', 'final_invoice') AND d.status NOT IN ('draft', 'settled') AND d.number IS NOT NULL
          AND d.issue_date <= ${to}::date AND d.gross_total > 0
          AND NOT EXISTS (SELECT 1 FROM document_link k JOIN document x ON x.organization_id = k.organization_id AND x.id = k.from_document_id
                          WHERE k.organization_id = d.organization_id AND k.to_document_id = d.id AND k.relation = 'cancels' AND x.issue_date <= ${to}::date)
          AND d.gross_total - document_deducted(d.organization_id, d.id) > COALESCE((SELECT SUM(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted' AND p.payment_date <= ${to}::date), 0)
        ORDER BY d.issue_date, d.number, d.id`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      type: row.type,
      status: row.status,
      issueDate: row.issue_date,
      dueDate: row.due_date,
      contactName: row.contact_name,
      currency: row.currency.trim(),
      gross: row.gross_total,
      paid: row.paid,
      deducted: row.deducted,
    }));
  }

  async statements(range: HandoverRange): Promise<readonly HandoverStatement[]> {
    const rows = (
      await sql<FileRow & { statement_id: string; bank_account_name: string; period_from: string | null; period_to: string | null; transaction_count: number }>`
        SELECT s.id AS statement_id, a.name AS bank_account_name, s.period_from, s.period_to, f.id AS file_id, f.original_name AS file_name, f.size_bytes AS file_size, f.sha256 AS file_sha256, f.mime_type AS file_mime,
               (SELECT COUNT(*) FROM bank_transaction t WHERE t.organization_id = s.organization_id AND t.statement_id = s.id AND t.booking_date BETWEEN ${range.from}::date AND ${range.to}::date)::bigint AS transaction_count
        FROM bank_statement s
          JOIN file f ON f.organization_id = s.organization_id AND f.id = s.file_id
          JOIN bank_account a ON a.organization_id = s.organization_id AND a.id = s.bank_account_id
        WHERE s.organization_id = ${this.#org} AND s.status = 'imported'
          AND EXISTS (SELECT 1 FROM bank_transaction t WHERE t.organization_id = s.organization_id AND t.statement_id = s.id AND t.booking_date BETWEEN ${range.from}::date AND ${range.to}::date)
        ORDER BY s.period_from NULLS LAST, s.id`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      statementId: row.statement_id,
      bankAccountName: row.bank_account_name,
      periodFrom: row.period_from,
      periodTo: row.period_to,
      transactionCount: row.transaction_count,
      fileId: row.file_id,
      name: row.file_name,
      size: row.file_size,
      sha256: row.file_sha256.trim(),
      mimeType: row.file_mime,
      role: 'file' as const,
      revision: null,
    }));
  }

  async draftEntryCount(range: HandoverRange): Promise<number> {
    const row = (
      await sql<{ n: number }>`SELECT COUNT(*)::bigint AS n FROM journal_entry WHERE organization_id = ${this.#org} AND status = 'draft' AND entry_date BETWEEN ${range.from}::date AND ${range.to}::date`.execute(this.#db)
    ).rows[0];
    return row?.n ?? 0;
  }

  async inquiryPosts(range: HandoverRange): Promise<readonly HandoverInquiryPost[]> {
    const org = this.#org;
    const rows = (
      await sql<{
        inquiry_id: string;
        subject_kind: string | null;
        subject_label: string | null;
        done: boolean;
        asking_side: 'organization' | 'advisor';
        newest_side: 'organization' | 'advisor' | null;
        author_name: string;
        side: 'organization' | 'advisor';
        sent_at: Date;
        body: string;
      }>`
        SELECT i.id AS inquiry_id, i.subject_kind,
               CASE i.subject_kind
                 WHEN 'receipt' THEN (SELECT concat_ws(' ', r.supplier_name, r.document_number) FROM receipt r WHERE r.organization_id = i.organization_id AND r.id = i.subject_id)
                 WHEN 'invoice' THEN (SELECT d.number FROM document d WHERE d.organization_id = i.organization_id AND d.id = i.subject_id)
                 WHEN 'journal_entry' THEN (SELECT '#' || e.sequence_no::text || ' ' || e.description FROM journal_entry e WHERE e.organization_id = i.organization_id AND e.id = i.subject_id)
                 WHEN 'bank_transaction' THEN (SELECT t.counterparty_name FROM bank_transaction t WHERE t.organization_id = i.organization_id AND t.id = i.subject_id)
                 WHEN 'asset' THEN (SELECT a.designation FROM fixed_asset a WHERE a.organization_id = i.organization_id AND a.id = i.subject_id)
                 WHEN 'vat_return' THEN (SELECT concat_ws(' ', f.form_key, f.period_start::text || ' - ' || f.period_end::text) FROM filing f WHERE f.organization_id = i.organization_id AND f.id = i.subject_id)
               END AS subject_label,
               (i.done_at IS NOT NULL) AS done, i.asking_side,
               (SELECT p2.side FROM inquiry_post p2 WHERE p2.organization_id = i.organization_id AND p2.inquiry_id = i.id AND p2.state = 'sent' ORDER BY p2.number DESC LIMIT 1) AS newest_side,
               u.display_name AS author_name, p.side, p.sent_at, p.body
        FROM inquiry i
          JOIN inquiry_post p ON p.organization_id = i.organization_id AND p.inquiry_id = i.id AND p.state = 'sent'
          JOIN app_user u ON u.id = p.author_id
          JOIN organization o ON o.id = i.organization_id
        WHERE i.organization_id = ${org}
          AND (
            (i.subject_kind IS NULL AND (i.created_at AT TIME ZONE o.time_zone)::date BETWEEN ${range.from}::date AND ${range.to}::date)
            OR (i.subject_kind = 'receipt' AND i.subject_id IN (${this.#receiptIds(range)}))
            OR (i.subject_kind = 'invoice' AND i.subject_id IN (${this.#invoiceIds(range)}))
            OR (i.subject_kind = 'journal_entry' AND i.subject_id IN (SELECT e.id FROM journal_entry e WHERE e.organization_id = ${org} AND e.status = 'posted' AND e.entry_date BETWEEN ${range.from}::date AND ${range.to}::date))
            OR (i.subject_kind = 'bank_transaction' AND i.subject_id IN (SELECT t.id FROM bank_transaction t JOIN bank_statement s ON s.organization_id = t.organization_id AND s.id = t.statement_id
                                                                         WHERE t.organization_id = ${org} AND s.status = 'imported' AND t.booking_date BETWEEN ${range.from}::date AND ${range.to}::date))
            OR (i.subject_kind = 'asset' AND i.subject_id IN (SELECT a.id FROM fixed_asset a WHERE a.organization_id = ${org} AND a.state <> 'void'
                                                              AND LEAST(a.acquisition_date, a.in_service_date) <= ${range.to}::date AND (a.disposal_date IS NULL OR a.disposal_date >= ${range.from}::date)))
            OR (i.subject_kind = 'vat_return' AND i.subject_id IN (SELECT f.id FROM filing f WHERE f.organization_id = ${org} AND f.status <> 'discarded' AND f.period_start <= ${range.to}::date AND f.period_end >= ${range.from}::date))
          )
        ORDER BY i.created_at, i.id, p.number`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      inquiryId: row.inquiry_id,
      subjectKind: row.subject_kind,
      subjectLabel: row.subject_label === null || row.subject_label.trim() === '' ? null : row.subject_label.trim(),
      state: row.done ? 'done' : row.newest_side !== null && row.newest_side !== row.asking_side ? 'answered' : 'open',
      authorName: row.author_name,
      side: row.side,
      sentAt: iso(row.sent_at),
      text: row.body,
    }));
  }
}

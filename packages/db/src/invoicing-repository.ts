import {
  InvoicingError,
  formatNumber,
  yearOf,
  type AllocatedNumber,
  type ActorRef,
  type DeductedByRow,
  type DocumentDeduction,
  type DocumentDiscountInput,
  type DocumentDetail,
  type DocumentFilter,
  type DocumentLineRecord,
  type DocumentLink,
  type DocumentPayment,
  type DocumentRecord,
  type DocumentRepository,
  type DocumentSummary,
  type DraftPatch,
  type FreezeInput,
  type ImportedInvoiceInput,
  type InvoiceNumberHit,
  type InvoicePolicy,
  type IssuableType,
  type PolicyChange,
  type DocumentEvent,
  type ReopenEpisode,
  type RevisionRecord,
  type NewDocumentLine,
  type NewDraft,
  type NewPayment,
  type NumberSequence,
  type DocumentDeliveryRecord,
  type NewDocumentDelivery,
  type DocumentTurnover,
  type RecapitulativeDocumentRow,
  type OpenInvoiceTotals,
} from '@marie/invoicing';
import { searchAmountOf } from '@marie/core';
import { sql, type RawBuilder } from 'kysely';
import { parseSafeInteger } from './connection.js';
import {
  type Db,
  type DeliveryRow,
  type DocumentRow,
  type EpisodeRow,
  type LineRow,
  type PaymentRow,
  type PolicyRow,
  type RevisionRow,
  type SequenceRow,
  guarded,
  jsonOrNull,
  iso,
  json,
  named,
  toDelivery,
  toEpisode,
  toLine,
  toPayment,
  toPolicyChange,
  toRecord,
  toSequence,
  uuidArray,
} from './invoicing-document-mappers.js';
import { naturalSortSql, sortedAfter, sortedOrder, textSortSql, type SortKeyType } from './list-sort.js';
import { noteMatches, PgRecordNotes } from './record-note.js';

export { translateInvoicingDbError } from './invoicing-document-mappers.js';
export * from './invoicing-master-repository.js';

const bpOf = (discount: DocumentDiscountInput | null | undefined): number | null => (discount === null || discount === undefined || !('percentBp' in discount) ? null : discount.percentBp);
const amountOf = (discount: DocumentDiscountInput | null | undefined): number | null => (discount === null || discount === undefined || !('amount' in discount) ? null : discount.amount);

export class PgDocumentRepository implements DocumentRepository {
  readonly notes: PgRecordNotes;
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
    this.notes = new PgRecordNotes(db, organizationId, 'document_id');
  }

  async #insertLines(documentId: string, lines: readonly NewDocumentLine[]): Promise<void> {
    for (const line of lines) {
      // a legacy line (ADR-0054) is written back as it is: its one text, no name
      const legacy = line.legacyText !== undefined && line.legacyText !== null;
      await sql`
        INSERT INTO document_line (organization_id, document_id, position, description, name, description_rich, quantity_milli, unit, unit_price, discount_bp, discount_amount, account_id, tax_code,
          tax_rate_bp, unit_price_net, discount_net, document_discount_net, net, tax, gross, item_id, unit_name)
        VALUES (${this.#organizationId}, ${documentId}, ${line.position}, ${legacy ? line.legacyText : null}, ${legacy ? null : line.name}, ${legacy ? null : jsonOrNull(line.description)}::jsonb, ${line.quantityMilli}, ${line.unit}, ${line.unitPrice}, ${line.discountBp}, ${line.discountAmount},
          ${line.accountId}, ${line.taxCodeKey}, ${line.rateBp}, ${line.unitPriceNet}, ${line.discountNet}, ${line.documentDiscountNet ?? 0}, ${line.net}, ${line.tax}, ${line.gross}, ${line.itemId ?? null}, ${line.unitName ?? null})`.execute(this.#db);
    }
  }

  /** The deductions of final invoices and the final invoice that settled each advance invoice, for a set of documents (ADR-0023). */
  async #withKindData(records: readonly DocumentRecord[]): Promise<DocumentRecord[]> {
    // final invoices and regular invoices carry deductions (a regular invoice only when it deducts: the query is cheap for the others)
    const finals = records.filter((record) => (record.kind === 'final' || record.kind === 'regular') && record.type === 'invoice' && record.status !== 'draft').map((record) => record.id);
    const advances = records.filter((record) => record.kind === 'advance').map((record) => record.id);
    const deductions = new Map<string, DocumentDeduction[]>();
    if (finals.length > 0) {
      const rows = (
        await sql<{ final_document_id: string; advance_document_id: string; number: string | null; issue_date: string; tax_code: string; rate_bp: number; net: number; tax: number; allocation: DocumentDeduction['allocation'] }>`
          SELECT d.final_document_id, d.advance_document_id, a.number, a.issue_date, d.tax_code, d.rate_bp, d.net, d.tax, d.allocation
          FROM document_deduction d JOIN document a ON a.organization_id = d.organization_id AND a.id = d.advance_document_id
          WHERE d.organization_id = ${this.#organizationId} AND d.final_document_id = ANY(${sql.val(finals)}::uuid[]) ORDER BY d.id`.execute(this.#db)
      ).rows;
      for (const row of rows) {
        const list = deductions.get(row.final_document_id) ?? [];
        list.push({ advanceDocumentId: row.advance_document_id, advanceNumber: row.number, advanceIssueDate: row.issue_date, taxCodeKey: row.tax_code, rateBp: row.rate_bp, net: row.net, tax: row.tax, allocation: row.allocation });
        deductions.set(row.final_document_id, list);
      }
    }
    const deductedBy = new Map<string, DeductedByRow[]>();
    if (advances.length > 0) {
      const rows = (
        await sql<{ advance_document_id: string; final_document_id: string; number: string | null; tax_code: string; rate_bp: number; net: number; tax: number }>`
          SELECT d.advance_document_id, d.final_document_id, f.number, d.tax_code, d.rate_bp, d.net, d.tax
          FROM document_deduction d JOIN document f ON f.organization_id = d.organization_id AND f.id = d.final_document_id
          WHERE d.organization_id = ${this.#organizationId} AND d.advance_document_id = ANY(${sql.val(advances)}::uuid[]) AND f.status IN ('issued', 'partly_paid', 'paid') ORDER BY d.id`.execute(this.#db)
      ).rows;
      for (const row of rows) {
        const list = deductedBy.get(row.advance_document_id) ?? [];
        list.push({ documentId: row.final_document_id, number: row.number, taxCodeKey: row.tax_code, rateBp: row.rate_bp, net: row.net, tax: row.tax });
        deductedBy.set(row.advance_document_id, list);
      }
    }
    const settledBy = new Map<string, { documentId: string; number: string | null }>();
    if (advances.length > 0) {
      const rows = (
        await sql<{ advance_id: string; final_id: string; number: string | null }>`
          SELECT l.to_document_id AS advance_id, f.id AS final_id, f.number
          FROM document_link l JOIN document f ON f.organization_id = l.organization_id AND f.id = l.from_document_id
          WHERE l.organization_id = ${this.#organizationId} AND l.relation = 'final_for' AND f.status <> 'cancelled' AND l.to_document_id = ANY(${sql.val(advances)}::uuid[])`.execute(this.#db)
      ).rows;
      for (const row of rows) settledBy.set(row.advance_id, { documentId: row.final_id, number: row.number });
    }
    return records.map((record) => ({ ...record, deductions: deductions.get(record.id) ?? [], deductedBy: deductedBy.get(record.id) ?? [], settledBy: settledBy.get(record.id) ?? null }));
  }

  createDraft(input: NewDraft): Promise<DocumentDetail> {
    return guarded(async () => {
      const row = (
        await sql<{ id: string }>`
          INSERT INTO document (organization_id, type, kind, expected_supply, advance_invoice_ids, advance_deductions, contact_id, issue_date, service_date_from, service_date_to, due_date, valid_until, currency, language, price_mode, header_text, footer_text,
            payment_terms, net_total, tax_total, gross_total, totals, discount_bp, discount_amount, discount_net, scan_to_pay, layout_ref, contact_person_id, buyer_reference)
          VALUES (${this.#organizationId}, ${input.type}, ${input.kind}, ${input.expectedSupply}, ${uuidArray(input.advanceInvoiceIds)}, ${json(input.advanceDeductions ?? [])}, ${input.contactId}, ${input.issueDate}, ${input.serviceFrom}, ${input.serviceTo}, ${input.dueDate}, ${input.validUntil}, ${input.currency}, ${input.language},
            ${input.priceMode}, ${input.headerText}, ${input.footerText}, ${input.paymentTerms}, ${input.totals.net}, ${input.totals.tax}, ${input.totals.gross}, ${json(input.totals)},
            ${bpOf(input.discount)}, ${amountOf(input.discount)}, ${input.totals.discountNet ?? 0}, ${input.scanToPay ?? null}, ${input.layoutRef ?? null}, ${input.contactPersonId ?? null}, ${input.buyerReference ?? null})
          RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      await this.#insertLines(row.id, input.lines);
      if (input.title !== undefined && input.title !== null) await this.setTitle(row.id, input.title);
      return (await this.get(row.id)) as DocumentDetail;
    });
  }

  updateDraft(id: string, patch: DraftPatch): Promise<DocumentDetail> {
    return guarded(async () => {
      const updated = await sql`
        UPDATE document SET kind = ${patch.kind}, expected_supply = ${patch.expectedSupply}, advance_invoice_ids = ${uuidArray(patch.advanceInvoiceIds)}, advance_deductions = ${json(patch.advanceDeductions ?? [])}, contact_id = ${patch.contactId}, issue_date = ${patch.issueDate}, service_date_from = ${patch.serviceFrom}, service_date_to = ${patch.serviceTo},
          due_date = ${patch.dueDate}, valid_until = ${patch.validUntil}, currency = ${patch.currency}, language = ${patch.language}, price_mode = ${patch.priceMode}, header_text = ${patch.headerText},
          footer_text = ${patch.footerText}, payment_terms = ${patch.paymentTerms}, net_total = ${patch.totals.net}, tax_total = ${patch.totals.tax},
          gross_total = ${patch.totals.gross}, totals = ${json(patch.totals)}, discount_net = ${patch.totals.discountNet ?? 0}${
            patch.contactPersonId === undefined ? sql`` : sql`, contact_person_id = ${patch.contactPersonId}`}${
            patch.buyerReference === undefined ? sql`` : sql`, buyer_reference = ${patch.buyerReference}`}${
            patch.scanToPay === undefined ? sql`` : sql`, scan_to_pay = ${patch.scanToPay}`}${
            patch.layoutRef === undefined ? sql`` : sql`, layout_ref = ${patch.layoutRef}`}${
            patch.discount === undefined ? sql`` : sql`, discount_bp = ${bpOf(patch.discount)}, discount_amount = ${amountOf(patch.discount)}`}
        WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING id`.execute(this.#db);
      if (updated.rows.length === 0) throw new InvoicingError('not_found', `No document ${id}.`);
      if (patch.lines !== undefined) {
        await sql`DELETE FROM document_line WHERE organization_id = ${this.#organizationId} AND document_id = ${id}`.execute(this.#db);
        await this.#insertLines(id, patch.lines);
      }
      if (patch.title !== undefined) await this.setTitle(id, patch.title);
      return (await this.get(id)) as DocumentDetail;
    });
  }

  discardDraft(id: string): Promise<void> {
    return guarded(async () => {
      // The conversion link of an estimate goes with the invoice draft made from it (the only link the database lets go).
      await sql`DELETE FROM document_link WHERE organization_id = ${this.#organizationId} AND to_document_id = ${id} AND relation = 'converted_to'`.execute(this.#db);
      await sql`DELETE FROM document_line WHERE organization_id = ${this.#organizationId} AND document_id = ${id}`.execute(this.#db);
      const result = await sql`DELETE FROM document WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db);
      if (result.numAffectedRows === 0n) throw new InvoicingError('not_found', `No document ${id}.`);
    });
  }

  setTitle(documentId: string, title: string | null, options: { readonly onlyIfNone?: boolean } = {}): Promise<boolean> {
    return guarded(async () => {
      const conflict =
        options.onlyIfNone === true
          ? sql`DO NOTHING`
          : sql`DO UPDATE SET title = excluded.title, updated_at = now(), updated_by_actor_type = app_actor_type(), updated_by_actor_id = app_actor_id()`;
      const written = await sql`
        INSERT INTO document_title (organization_id, document_id, title) VALUES (${this.#organizationId}, ${documentId}::uuid, ${title})
        ON CONFLICT (organization_id, document_id) ${conflict} RETURNING id`.execute(this.#db);
      return written.rows.length > 0;
    });
  }

  async titledIds(ids: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = (await sql<{ document_id: string }>`SELECT document_id FROM document_title WHERE organization_id = ${this.#organizationId} AND document_id = ANY(${uuidArray(ids)})`.execute(this.#db)).rows;
    return new Set(rows.map((row) => row.document_id));
  }

  async get(id: string, options: { readonly forUpdate?: boolean } = {}): Promise<DocumentDetail | undefined> {
    const lock = options.forUpdate === true ? sql`FOR UPDATE` : sql``;
    const row = (
      await sql<DocumentRow>`SELECT d.*, (SELECT max(r.revision) FROM document_revision r WHERE r.organization_id = d.organization_id AND r.document_id = d.id)::int AS revision,
          (SELECT t.title FROM document_title t WHERE t.organization_id = d.organization_id AND t.document_id = d.id) AS title
        FROM document d WHERE d.organization_id = ${this.#organizationId} AND d.id = ${id} ${lock}`.execute(this.#db)
    ).rows[0];
    if (row === undefined) return undefined;
    const lines = (await sql<LineRow>`SELECT * FROM document_line WHERE organization_id = ${this.#organizationId} AND document_id = ${id} ORDER BY position`.execute(this.#db)).rows;
    const payments = (await sql<PaymentRow>`SELECT * FROM document_payment WHERE organization_id = ${this.#organizationId} AND document_id = ${id} ORDER BY id`.execute(this.#db)).rows;
    const links = (
      await sql<{ from_document_id: string; to_document_id: string; relation: DocumentLink['relation']; from_number: string | null; to_number: string | null }>`
        SELECT l.from_document_id, l.to_document_id, l.relation, f.number AS from_number, t.number AS to_number
        FROM document_link l
        JOIN document f ON f.organization_id = l.organization_id AND f.id = l.from_document_id
        JOIN document t ON t.organization_id = l.organization_id AND t.id = l.to_document_id
        WHERE l.organization_id = ${this.#organizationId} AND (l.from_document_id = ${id} OR l.to_document_id = ${id}) ORDER BY l.id`.execute(this.#db)
    ).rows;
    const [record] = await this.#withKindData([toRecord(row)]);
    return {
      ...(record as DocumentRecord),
      lines: lines.map(toLine),
      payments: payments.map(toPayment),
      links: links.map((link) => ({ fromDocumentId: link.from_document_id, toDocumentId: link.to_document_id, relation: link.relation, fromNumber: link.from_number, toNumber: link.to_number })),
    };
  }

  async openTotals(on: string): Promise<readonly OpenInvoiceTotals[]> {
    const rows = (
      await sql<{ currency: string; open_count: string; open_amount: string; overdue_count: string; overdue_amount: string }>`
        SELECT s.currency,
          count(*) AS open_count,
          coalesce(sum(s.open), 0) AS open_amount,
          count(*) FILTER (WHERE s.due_date < ${on}) AS overdue_count,
          coalesce(sum(s.open) FILTER (WHERE s.due_date < ${on}), 0) AS overdue_amount
        FROM (
          SELECT d.currency, d.due_date,
            d.gross_total - document_deducted(d.organization_id, d.id)
              - coalesce((SELECT sum(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted'), 0) AS open
          FROM document d
          WHERE d.organization_id = ${this.#organizationId} AND d.type = 'invoice' AND d.status IN ('issued', 'partly_paid')
        ) s
        GROUP BY s.currency ORDER BY s.currency`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      currency: row.currency.trim(),
      openCount: parseSafeInteger(row.open_count),
      openAmount: parseSafeInteger(row.open_amount),
      overdueCount: parseSafeInteger(row.overdue_count),
      overdueAmount: parseSafeInteger(row.overdue_amount),
    }));
  }

  async turnoverByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<DocumentTurnover> {
    // The day of the supply: the last service day; an advance invoice counts when it is issued. A cancelled invoice and its cancellation document count for nothing
    // (the cancellation document is not of the type invoice). What a deduction holds of a line (document_deduction.allocation) is not a new supply.
    const day = sql`CASE WHEN d.kind = 'advance' THEN d.issue_date ELSE d.service_date_to END`;
    const rows = (
      await sql<{ year: number; month: number; account_id: string; tax_code: string; net: string; gross: string }>`
        SELECT extract(year FROM ${day})::int AS year, extract(month FROM ${day})::int AS month, l.account_id, l.tax_code,
          sum(l.net - coalesce(h.net, 0)) AS net, sum(l.gross - coalesce(h.gross, 0)) AS gross
        FROM document d
        JOIN document_line l ON l.organization_id = d.organization_id AND l.document_id = d.id
        LEFT JOIN LATERAL (
          SELECT sum((e ->> 'net')::bigint) AS net, sum((e ->> 'net')::bigint + (e ->> 'tax')::bigint) AS gross
          FROM document_deduction x CROSS JOIN LATERAL jsonb_array_elements(x.allocation) e
          WHERE x.organization_id = d.organization_id AND x.final_document_id = d.id AND (e ->> 'position')::int = l.position
        ) h ON true
        WHERE d.organization_id = ${this.#organizationId} AND d.type IN ('invoice', 'credit_note') AND d.status NOT IN ('draft', 'cancelled')
          AND d.currency = ${currency} AND ${day} >= ${range.from} AND ${day} <= ${range.to}
        GROUP BY 1, 2, l.account_id, l.tax_code
        ORDER BY 1, 2, l.account_id, l.tax_code`.execute(this.#db)
    ).rows;
    const foreign = (
      await sql<{ n: string }>`
        SELECT count(*) AS n FROM document d
        WHERE d.organization_id = ${this.#organizationId} AND d.type IN ('invoice', 'credit_note') AND d.status NOT IN ('draft', 'cancelled')
          AND d.currency <> ${currency} AND ${day} >= ${range.from} AND ${day} <= ${range.to}`.execute(this.#db)
    ).rows;
    return {
      rows: rows.map((row) => ({ year: row.year, month: row.month, accountId: row.account_id, taxCodeKey: row.tax_code, net: parseSafeInteger(row.net), gross: parseSafeInteger(row.gross) })),
      foreignCurrencyDocuments: parseSafeInteger(foreign[0]?.n ?? '0'),
    };
  }

  async recapitulativeRows(input: { readonly taxCodes: readonly string[]; readonly from: string; readonly to: string }): Promise<readonly RecapitulativeDocumentRow[]> {
    if (input.taxCodes.length === 0) return [];
    // One row per document and tax code. The cancellation document is the source of a 'cancels' link; a draft cancellation does not count. What a deduction holds of
    // a line (document_deduction.allocation) is not a new supply, as in turnoverByMonth.
    const rows = (
      await sql<{
        id: string; number: string | null; type: 'invoice' | 'credit_note'; kind: 'regular' | 'advance' | 'final'; status: string; issue_date: string; service_date_to: string; currency: string; tax_code: string;
        net: string; vat_id: string | null; customer_name: string | null; cancel_id: string | null; cancel_number: string | null; cancel_issue_date: string | null;
      }>`
        SELECT d.id, d.number, d.type, d.kind, d.status, d.issue_date, d.service_date_to, d.currency, l.tax_code,
          sum(l.net - coalesce(h.net, 0)) AS net,
          coalesce(d.contact_snapshot ->> 'vatId', c.vat_id) AS vat_id, coalesce(d.contact_snapshot ->> 'name', c.name) AS customer_name,
          x.id AS cancel_id, x.number AS cancel_number, x.issue_date AS cancel_issue_date
        FROM document d
        JOIN document_line l ON l.organization_id = d.organization_id AND l.document_id = d.id
        LEFT JOIN LATERAL (
          SELECT sum((e ->> 'net')::bigint) AS net
          FROM document_deduction y CROSS JOIN LATERAL jsonb_array_elements(y.allocation) e
          WHERE y.organization_id = d.organization_id AND y.final_document_id = d.id AND (e ->> 'position')::int = l.position
        ) h ON true
        LEFT JOIN contact c ON c.organization_id = d.organization_id AND c.id = d.contact_id
        LEFT JOIN document_link k ON k.organization_id = d.organization_id AND k.to_document_id = d.id AND k.relation = 'cancels'
        LEFT JOIN document x ON x.organization_id = k.organization_id AND x.id = k.from_document_id AND x.status <> 'draft'
        WHERE d.organization_id = ${this.#organizationId} AND d.type IN ('invoice', 'credit_note') AND d.status <> 'draft'
          AND l.tax_code = ANY(${sql.val([...input.taxCodes])}::text[])
          AND ((d.issue_date >= ${input.from} AND d.issue_date <= ${input.to}) OR (d.service_date_to >= ${input.from} AND d.service_date_to <= ${input.to})
            OR (x.issue_date >= ${input.from} AND x.issue_date <= ${input.to}))
        GROUP BY d.id, c.id, x.id, l.tax_code
        ORDER BY d.id, l.tax_code`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({
      documentId: row.id,
      number: row.number,
      type: row.type,
      kind: row.kind,
      status: row.status as RecapitulativeDocumentRow['status'],
      issueDate: row.issue_date,
      serviceTo: row.service_date_to,
      currency: row.currency.trim(),
      taxCodeKey: row.tax_code,
      net: parseSafeInteger(row.net),
      vatId: row.vat_id,
      customerName: row.customer_name,
      cancelledBy: row.cancel_id === null || row.cancel_issue_date === null ? null : { documentId: row.cancel_id, number: row.cancel_number, issueDate: row.cancel_issue_date },
    }));
  }

  /** The value a row is sorted by, as SQL over `document d`. */
  #sortKey(sort: NonNullable<DocumentFilter['sort']>, sortDate: RawBuilder<unknown>): { key: RawBuilder<unknown>; type: SortKeyType } {
    if (sort === 'date') return { key: sortDate, type: 'date' };
    if (sort === 'due') return { key: sql`d.due_date`, type: 'date' };
    if (sort === 'validUntil') return { key: sql`d.valid_until`, type: 'date' };
    if (sort === 'number') return { key: naturalSortSql(sql`d.number`), type: 'text' };
    // The name the row shows (`contactName` of the output).
    if (sort === 'name') {
      return { key: textSortSql(sql`coalesce(d.contact_snapshot->>'name', (SELECT c.name FROM contact c WHERE c.organization_id = d.organization_id AND c.id = d.contact_id), split_part(d.buyer_address, E'\\n', 1))`), type: 'text' };
    }
    if (sort === 'amount') return { key: sql`d.gross_total::bigint`, type: 'bigint' };
    // `openAmount` of the output, only where a row shows one (a reopened invoice shows as issued, with 0).
    return {
      key: sql`(CASE WHEN d.type = 'estimate' THEN NULL WHEN d.status = 'reopened' THEN 0 WHEN d.status IN ('issued', 'partly_paid') THEN d.gross_total
        - coalesce((SELECT sum(x.net + x.tax) FROM document_deduction x WHERE x.organization_id = d.organization_id AND x.final_document_id = d.id), 0)
        - coalesce((SELECT sum(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted'), 0) END)::bigint`,
      type: 'bigint',
    };
  }

  async list(filter: DocumentFilter): Promise<readonly DocumentSummary[]> {
    // A reopened invoice is still the issued invoice for clients (see `documentStatus`).
    const status = filter.status === undefined ? sql`` : filter.status === 'issued' ? sql`AND d.status IN ('issued', 'reopened')` : sql`AND d.status = ${filter.status}`;
    const overdue = filter.overdueOn === undefined ? sql`` : sql`AND d.status IN ('issued', 'partly_paid') AND d.due_date < ${filter.overdueOn}`;
    const type = filter.type === undefined ? sql`` : sql`AND d.type = ${filter.type}`;
    const kind = filter.kind === undefined ? sql`` : sql`AND d.kind = ${filter.kind}`;
    const statuses = filter.statuses === undefined ? sql`` : sql`AND d.status = ANY(${sql.val([...filter.statuses])}::text[])`;
    const types = filter.types === undefined ? sql`` : sql`AND d.type = ANY(${sql.val([...filter.types])}::text[])`;
    const expired = filter.expiredOn === undefined ? sql`` : sql`AND d.type = 'estimate' AND d.status = 'issued' AND d.valid_until < ${filter.expiredOn}`;
    const contact = filter.contactId === undefined ? sql`` : sql`AND d.contact_id = ${filter.contactId}`;
    // The date of the order and of the period (ADR-0053). `payment`: the latest posted payment, inside the period when there is one.
    const dateField = filter.dateField ?? 'issue';
    const paymentRange = sql`${filter.from === undefined ? sql`` : sql`AND p.payment_date >= ${filter.from}`} ${filter.to === undefined ? sql`` : sql`AND p.payment_date <= ${filter.to}`}`;
    const sortDate =
      dateField === 'issue'
        ? sql`d.issue_date`
        : dateField === 'supply'
          ? sql`d.service_date_to`
          : sql`(SELECT max(p.payment_date) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted' ${paymentRange})`;
    const hasPeriod = filter.from !== undefined || filter.to !== undefined;
    const period =
      !hasPeriod ? sql`` : dateField === 'payment' ? sql`AND ${sortDate} IS NOT NULL` : sql`${filter.from === undefined ? sql`` : sql`AND ${sortDate} >= ${filter.from}`} ${filter.to === undefined ? sql`` : sql`AND ${sortDate} <= ${filter.to}`}`;
    const amountFrom = filter.amountFrom === undefined ? sql`` : sql`AND abs(d.gross_total) >= ${filter.amountFrom}`;
    const amountTo = filter.amountTo === undefined ? sql`` : sql`AND abs(d.gross_total) <= ${filter.amountTo}`;
    const only = filter.ids === undefined ? sql`` : sql`AND d.id = ANY(${sql.val([...filter.ids])}::uuid[])`;
    // One condition per word: found in the number, the name of the contact or the description of any line (one query, no extra index).
    const search = (filter.search ?? '')
      .split(/\s+/u)
      .filter((word) => word !== '')
      .map((word) => {
        const pattern = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
        const amount = searchAmountOf(word);
        return sql`AND (${amount === undefined ? sql`false` : sql`abs(d.gross_total) = ${amount}`} OR unaccent(d.number) ILIKE unaccent(${pattern})
          OR unaccent(coalesce(d.contact_snapshot->>'name', (SELECT c.name FROM contact c WHERE c.organization_id = d.organization_id AND c.id = d.contact_id))) ILIKE unaccent(${pattern})
          OR unaccent(d.buyer_address) ILIKE unaccent(${pattern})
          OR EXISTS (SELECT 1 FROM document_title t WHERE t.organization_id = d.organization_id AND t.document_id = d.id AND unaccent(t.title) ILIKE unaccent(${pattern}))
          OR EXISTS (SELECT 1 FROM document_line l WHERE l.organization_id = d.organization_id AND l.document_id = d.id AND (unaccent(coalesce(l.description, l.name || ' ' || rich_text_search_text(l.description_rich))) ILIKE unaccent(${pattern})))
          OR ${noteMatches('document_id', 'd.organization_id', 'd.id', pattern)})`;
      });
    const where = sql`d.organization_id = ${this.#organizationId} ${status} ${statuses} ${overdue} ${type} ${kind} ${types} ${expired} ${contact} ${period} ${amountFrom} ${amountTo} ${only} ${sql.join(search, sql` `)}`;
    // The default: (sort date, id), newest first; a document without a date (unpaid, with `payment` and no period) comes first. Every other order
    // (ADR-0053 and the column sorts) puts a missing value last and looks the cursor up by id alone.
    const sortBy = filter.sort ?? 'date';
    const descending = filter.order !== 'oldest';
    const sorted = sortBy === 'date' && descending ? undefined : this.#sortKey(sortBy, sortDate);
    let after = sql``;
    if (filter.afterId !== undefined && sorted === undefined) {
      const found = (await sql<{ sort_date: string | null }>`SELECT ${sortDate}::text AS sort_date FROM document d WHERE ${where} AND d.id = ${filter.afterId}::uuid`.execute(this.#db)).rows[0];
      if (found === undefined) return [];
      after =
        found.sort_date === null
          ? sql`AND (${sortDate} IS NOT NULL OR d.id < ${filter.afterId}::uuid)`
          : sql`AND (${sortDate} < ${found.sort_date}::date OR (${sortDate} = ${found.sort_date}::date AND d.id < ${filter.afterId}::uuid))`;
    } else if (filter.afterId !== undefined && sorted !== undefined) {
      const found = (await sql<{ key: string | null }>`SELECT ${sorted.key}::text AS key FROM document d WHERE d.organization_id = ${this.#organizationId} AND d.id = ${filter.afterId}::uuid`.execute(this.#db)).rows[0];
      if (found === undefined) return [];
      after = sql`AND ${sortedAfter(sorted.key, sorted.type, sql`d.id`, { key: found.key, id: filter.afterId }, descending)}`;
    }
    const order = sorted === undefined ? sql`${sortDate} DESC NULLS FIRST, d.id DESC` : sortedOrder(sorted.key, sql`d.id`, descending);
    const rows = (
      await sql<DocumentRow>`
        SELECT d.*, (SELECT max(r.revision) FROM document_revision r WHERE r.organization_id = d.organization_id AND r.document_id = d.id)::int AS revision,
          coalesce((SELECT sum(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted'), 0)::bigint AS paid_amount,
          (SELECT t.title FROM document_title t WHERE t.organization_id = d.organization_id AND t.document_id = d.id) AS title
        FROM document d WHERE ${where} ${after}
        ORDER BY ${order} LIMIT ${filter.limit}`.execute(this.#db)
    ).rows;
    const records = await this.#withKindData(rows.map(toRecord));
    return records.map((record, index) => ({ ...record, paidAmount: (rows[index] as DocumentRow).paid_amount ?? 0 }));
  }

  // --- numbering -------------------------------------------------------------------------------------------------

  ensureSequence(scope: IssuableType, defaults: { pattern: string; reset: 'never' | 'yearly' }): Promise<NumberSequence> {
    return guarded(async () => {
      await sql`SELECT number_sequence_ensure(${scope}, ${defaults.pattern}, ${defaults.reset})`.execute(this.#db);
      const row = (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} AND scope = ${scope}`.execute(this.#db)).rows[0] as SequenceRow;
      return toSequence(row);
    });
  }

  async sequences(): Promise<readonly NumberSequence[]> {
    return (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} ORDER BY scope`.execute(this.#db)).rows.map(toSequence);
  }

  setSequence(scope: IssuableType, change: { pattern: string; reset: 'never' | 'yearly'; nextValue: number }): Promise<NumberSequence> {
    return guarded(async () => {
      await sql`SELECT number_sequence_set(${scope}, ${change.pattern}, ${change.reset}, ${change.nextValue})`.execute(this.#db);
      const row = (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} AND scope = ${scope}`.execute(this.#db)).rows[0] as SequenceRow;
      return toSequence(row);
    });
  }

  async peekNumber(scope: IssuableType, issueDate: string): Promise<AllocatedNumber | undefined> {
    const row = (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} AND scope = ${scope}`.execute(this.#db)).rows[0];
    if (row === undefined) return undefined;
    const year = yearOf(issueDate);
    let value = row.next_value;
    if (row.reset === 'yearly' && row.last_year !== null) {
      if (year < row.last_year) throw new InvoicingError('number_sequence_invalid', `The issue date is in ${year}, but numbers of ${row.last_year} were given out already in this series.`);
      if (year > row.last_year) value = 1;
    }
    return { sequenceId: row.id, number: formatNumber(row.pattern, value, year), value, year };
  }

  allocateNumber(scope: IssuableType, issueDate: string): Promise<AllocatedNumber> {
    return guarded(async () => {
      const row = (
        await sql<{ sequence_id: string; seq_value: number; seq_year: number; formatted: string }>`SELECT * FROM document_allocate_number(${scope}, ${issueDate}::date)`.execute(this.#db)
      ).rows[0] as { sequence_id: string; seq_value: number; seq_year: number; formatted: string };
      return { sequenceId: row.sequence_id, number: row.formatted, value: row.seq_value, year: row.seq_year };
    });
  }

  freeze(id: string, input: FreezeInput): Promise<DocumentDetail> {
    return guarded(async () => {
      const file = (
        await sql<{ id: string }>`
          INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
          VALUES (${this.#organizationId}, ${input.pdf.sha256}, ${input.pdf.size}, ${input.pdf.mimeType}, ${input.pdf.originalName}, ${input.pdf.storageKey}, 'generated', ${input.pdf.retainUntil}::date)
          RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      // A reopened final invoice is issued again with a list that may have changed: the links and the deductions of the earlier issue go first, while it is
      // still reopened (the database allows it only then), which releases the advance invoices it named.
      if (input.final !== undefined) {
        await sql`DELETE FROM document_deduction WHERE organization_id = ${this.#organizationId} AND final_document_id = ${id}`.execute(this.#db);
        await sql`DELETE FROM document_link WHERE organization_id = ${this.#organizationId} AND from_document_id = ${id} AND relation IN ('final_for', 'deducts_from')`.execute(this.#db);
      }
      // A reopened invoice keeps its number: the number columns are not written again.
      const numbering =
        input.allocation === null
          ? sql``
          : sql`number = ${input.allocation.number}, number_sequence_id = ${input.allocation.sequenceId}, sequence_value = ${input.allocation.value}, sequence_year = ${input.allocation.year},`;
      const updated = await sql`
        UPDATE document SET status = 'issued', layout_ref = NULL, ${numbering}
          ${input.final?.advanceDeductions === undefined ? sql`` : sql`advance_deductions = ${json(input.final.advanceDeductions)},`}
          organization_snapshot = ${json(input.organization)}, contact_snapshot = ${json(input.contact)}, tax_profile_snapshot = ${json(input.taxProfile)},
          legal_notes = ${json(input.legalNotes)}, rendering = ${json(input.rendering)}, acknowledged_warnings = ${json(input.acknowledgedWarnings)},
          rendered_pdf_file_id = ${file.id}, content_hash = ${input.pdf.sha256}
        WHERE organization_id = ${this.#organizationId} AND id = ${id} AND status IN ('draft', 'reopened') RETURNING id`.execute(this.#db);
      if (updated.rows.length === 0) throw new InvoicingError('wrong_status', 'Only a draft or a reopened invoice can be issued.');
      if (input.final !== undefined) {
        // the link settles each advance invoice (a trigger); the deductions follow, and a final invoice they pay in full becomes paid
        for (const advanceId of input.final.advanceIds) {
          await sql`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES (${this.#organizationId}, ${id}, ${advanceId}, ${input.final.relation ?? 'final_for'})`.execute(this.#db);
        }
        for (const row of input.final.deductions) {
          await sql`
            INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, tax_code, rate_bp, net, tax, allocation)
            VALUES (${this.#organizationId}, ${id}, ${row.advanceDocumentId}, ${row.taxCodeKey}, ${row.rateBp}, ${row.net}, ${row.tax}, ${json(row.allocation)})`.execute(this.#db);
        }
      }
      return (await this.get(id)) as DocumentDetail;
    });
  }

  importIssued(input: ImportedInvoiceInput): Promise<DocumentDetail> {
    return guarded(async () => {
      const org = this.#organizationId;
      const row = (
        await sql<{ id: string }>`
          INSERT INTO document (organization_id, type, origin, kind, buyer_address, contact_id, issue_date, service_date_from, service_date_to, due_date, currency, language, price_mode, header_text, footer_text,
            payment_terms, net_total, tax_total, gross_total, totals, discount_bp, discount_amount, discount_net)
          VALUES (${org}, ${input.type}, 'import', ${input.kind}, ${input.buyerAddress}, ${input.contactId}, ${input.issueDate}, ${input.serviceFrom}, ${input.serviceTo}, ${input.dueDate}, ${input.currency}, ${input.language},
            'net', ${input.headerText}, ${input.footerText}, NULL, ${input.totals.net}, ${input.totals.tax}, ${input.totals.gross}, ${json(input.totals)},
            ${bpOf(input.discount)}, ${amountOf(input.discount)}, ${input.totals.discountNet ?? 0})
          RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      await this.#insertLines(row.id, input.lines);
      // The original file, write-once. Bytes that another record holds already (the hash is unique) are not stored again: the invoice then has no file.
      let fileId: string | null = null;
      if (input.pdf !== null) {
        const file = (
          await sql<{ id: string }>`
            INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
            VALUES (${org}, ${input.pdf.sha256}, ${input.pdf.size}, ${input.pdf.mimeType}, ${input.pdf.originalName}, ${input.pdf.storageKey}, 'import', ${input.pdf.retainUntil}::date)
            ON CONFLICT (organization_id, sha256) DO NOTHING RETURNING id`.execute(this.#db)
        ).rows[0];
        // The same bytes held by the invoice archive only (ADR-0067): the document takes that file too, its PDF is not lost to the archive copy.
        const archived = file ?? (
          await sql<{ id: string }>`
            SELECT f.id FROM file f JOIN archived_invoice a ON a.organization_id = f.organization_id AND a.file_id = f.id
            WHERE f.organization_id = ${org} AND f.sha256 = ${input.pdf.sha256}
              AND NOT EXISTS (SELECT 1 FROM document d WHERE d.organization_id = f.organization_id AND d.rendered_pdf_file_id = f.id)`.execute(this.#db)
        ).rows[0];
        fileId = archived?.id ?? null;
      }
      await sql`
        UPDATE document SET status = 'issued', number = ${input.number}, rendered_pdf_file_id = ${fileId}, content_hash = ${fileId === null ? null : (input.pdf as { sha256: string }).sha256}
        WHERE organization_id = ${org} AND id = ${row.id} AND status = 'draft'`.execute(this.#db);
      if (input.title !== undefined && input.title !== null) await this.setTitle(row.id, input.title);
      return (await this.get(row.id)) as DocumentDetail;
    });
  }

  invoicesByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]> {
    return this.#byNumber('invoice', numbers);
  }

  cancellationsByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]> {
    return this.#byNumber('cancellation', numbers);
  }

  estimatesByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]> {
    return this.#byNumber('estimate', numbers);
  }

  async #byNumber(type: 'invoice' | 'cancellation' | 'estimate', numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]> {
    if (numbers.length === 0) return [];
    const rows = (
      await sql<{ id: string; number: string; origin: InvoiceNumberHit['origin'] }>`
        SELECT id, number, origin FROM document
        WHERE organization_id = ${this.#organizationId} AND type = ${type} AND number = ANY(${sql.val([...numbers])}::text[]) ORDER BY number`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ id: row.id, number: row.number, origin: row.origin }));
  }

  // --- policy, revisions, reopening --------------------------------------------------------------------------------

  async currentPolicy(): Promise<InvoicePolicy> {
    return (await sql<{ policy: InvoicePolicy }>`SELECT invoice_policy_current() AS policy`.execute(this.#db)).rows[0]?.policy ?? 'until_released';
  }

  setPolicy(policy: InvoicePolicy): Promise<PolicyChange> {
    return guarded(async () => {
      const previous = await this.currentPolicy();
      if (previous === policy) throw new InvoicingError('policy_unchanged', `The policy is ${policy} already.`);
      const row = (
        await sql<PolicyRow>`INSERT INTO invoice_policy_change (organization_id, policy, previous_policy) VALUES (${this.#organizationId}, ${policy}, ${previous}) RETURNING *`.execute(this.#db)
      ).rows[0] as PolicyRow;
      return toPolicyChange(row);
    });
  }

  /**
   * The names for showing who did something, keyed `type:id`: a person's display name, and for an agent (whose actor id is the
   * OAuth client id) the client name of its grant in this organization (the newest grant, if the client has several).
   */
  async #userNames(actors: readonly (ActorRef | null)[]): Promise<ReadonlyMap<string, string>> {
    const present = actors.filter((actor): actor is ActorRef => actor !== null);
    const names = new Map<string, string>();
    const userIds = [...new Set(present.filter((actor) => actor.type === 'user').map((actor) => actor.id))];
    if (userIds.length > 0) {
      const rows = (await sql<{ id: string; display_name: string }>`SELECT id::text AS id, display_name FROM app_user WHERE id::text = ANY(${sql.val(userIds)}::text[])`.execute(this.#db)).rows;
      for (const row of rows) names.set(`user:${row.id}`, row.display_name);
    }
    const clientIds = [...new Set(present.filter((actor) => actor.type === 'agent').map((actor) => actor.id))];
    if (clientIds.length > 0) {
      const rows = (
        await sql<{ client_id: string; client_name: string }>`
          SELECT DISTINCT ON (client_id) client_id, client_name FROM agent_grant
          WHERE organization_id = ${this.#organizationId} AND client_id = ANY(${sql.val(clientIds)}::text[])
          ORDER BY client_id, created_at DESC`.execute(this.#db)
      ).rows;
      for (const row of rows) names.set(`agent:${row.client_id}`, row.client_name);
    }
    return names;
  }

  async policyHistory(limit: number): Promise<readonly PolicyChange[]> {
    const rows = (await sql<PolicyRow>`SELECT * FROM invoice_policy_change WHERE organization_id = ${this.#organizationId} ORDER BY id DESC LIMIT ${limit}`.execute(this.#db)).rows;
    const changes = rows.map(toPolicyChange);
    const names = await this.#userNames(changes.map((change) => change.changedBy));
    return changes.map((change) => ({ ...change, changedBy: named(change.changedBy, names) }));
  }

  async history(documentId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly DocumentEvent[]> {
    const before = options.beforeSeq === undefined ? sql`` : sql`AND e.seq < ${options.beforeSeq}`;
    // The document an event concerns is read from its recorded input and output (the shapes of the commands' schemas). Edits of a
    // draft are left out (they are noise); edits made while the invoice is reopened count.
    const rows = (
      await sql<{ seq: number; entry: Record<string, unknown>; actor_name: string | null }>`
        SELECT e.seq, e.entry, COALESCE(u.display_name, g.client_name) AS actor_name
        FROM audit_event e
          LEFT JOIN app_user u ON e.actor_type = 'user' AND u.id = CASE WHEN e.actor_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN e.actor_id::uuid END
          LEFT JOIN agent_grant g ON g.id = CASE WHEN e.entry ->> 'grantId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (e.entry ->> 'grantId')::uuid END
        WHERE e.organization_id = ${this.#organizationId}
          AND e.command LIKE 'invoice.%'
          AND e.command NOT IN ('invoice.preview', 'invoice.validate', 'invoice.get', 'invoice.list', 'invoice.get_file', 'invoice.tax_suggestion', 'invoice.history', 'invoice.find_by_number', 'invoice.find_cancellation_by_number', 'invoice.set_note')
          AND (e.command <> 'invoice.draft.update' OR e.entry -> 'output' ->> 'reopened' = 'true')
          AND COALESCE(e.entry -> 'output' -> 'document' ->> 'id', e.entry -> 'output' -> 'original' ->> 'id', e.entry -> 'output' ->> 'id', e.entry -> 'input' ->> 'id', e.entry -> 'input' ->> 'invoiceId') = ${documentId}
          ${before}
        ORDER BY e.seq DESC LIMIT ${options.limit}`.execute(this.#db)
    ).rows;
    const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
    return rows.map((row) => {
      const entry = row.entry;
      const output = (entry['output'] ?? {}) as Record<string, unknown>;
      const input = (entry['input'] ?? {}) as Record<string, unknown>;
      const document = (output['document'] ?? output) as Record<string, unknown>;
      const episode = (output['episode'] ?? {}) as Record<string, unknown>;
      return {
        seq: Number(row.seq),
        occurredAt: String(entry['occurredAt']),
        command: String(entry['command']),
        channel: String(entry['channel']),
        actor: { type: String(entry['actorType']), id: String(entry['actorId']), name: row.actor_name },
        confirmedByUserId: text(entry['confirmedByUserId']),
        revision: typeof document['revision'] === 'number' ? document['revision'] : typeof episode['revision'] === 'number' ? episode['revision'] : null,
        reason: text(episode['reason']) ?? text(input['reason']),
        policy: text(episode['policy']),
      };
    });
  }

  async revisions(documentId: string): Promise<readonly RevisionRecord[]> {
    const rows = (
      await sql<RevisionRow & { live_left_at: Date | null; live_left_kind: string | null }>`
        SELECT r.*, l.left_at AS live_left_at, l.left_kind AS live_left_kind
        FROM document_revision r
        LEFT JOIN LATERAL document_file_left(r.organization_id, r.rendered_pdf_file_id) l ON r.superseded_at IS NULL
        WHERE r.organization_id = ${this.#organizationId} AND r.document_id = ${documentId} ORDER BY r.revision`.execute(this.#db)
    ).rows;
    const revisionRows = rows;
    const names = await this.#userNames(revisionRows.flatMap((row) => [{ type: row.issued_by_actor_type, id: row.issued_by_actor_id }, row.superseded_by_actor_type === null || row.superseded_by_actor_id === null ? null : { type: row.superseded_by_actor_type, id: row.superseded_by_actor_id }]));
    return rows.map((row) => ({
      revision: row.revision,
      number: row.number,
      issueDate: row.issue_date,
      grossTotal: row.gross_total,
      pdfFileId: row.rendered_pdf_file_id,
      structuredFileId: row.structured_file_id,
      contentHash: row.content_hash.trim(),
      issuedAt: row.issued_at.toISOString(),
      issuedBy: named({ type: row.issued_by_actor_type, id: row.issued_by_actor_id }, names),
      isCurrent: row.superseded_at === null,
      supersededAt: iso(row.superseded_at),
      supersededBy: row.superseded_by_actor_type === null || row.superseded_by_actor_id === null ? null : named({ type: row.superseded_by_actor_type, id: row.superseded_by_actor_id }, names),
      supersededByRevision: row.superseded_by_revision,
      supersedeReason: row.supersede_reason,
      supersedePolicy: row.supersede_policy,
      leftMarie:
        row.superseded_at === null
          ? row.live_left_at === null ? null : { at: row.live_left_at.toISOString(), kind: row.live_left_kind as string }
          : row.left_marie === true && row.left_marie_at !== null ? { at: row.left_marie_at.toISOString(), kind: row.left_marie_kind as string } : null,
    }));
  }

  async episodes(documentId: string): Promise<readonly ReopenEpisode[]> {
    const rows = (await sql<EpisodeRow>`SELECT * FROM document_reopen WHERE organization_id = ${this.#organizationId} AND document_id = ${documentId} ORDER BY id`.execute(this.#db)).rows;
    const episodes = rows.map(toEpisode);
    const names = await this.#userNames(episodes.flatMap((episode) => [episode.reopenedBy, episode.closedBy]));
    return episodes.map((episode) => ({ ...episode, reopenedBy: named(episode.reopenedBy, names), closedBy: episode.closedBy === null ? null : named(episode.closedBy, names) }));
  }

  reopen(documentId: string, input: { readonly reason: string | null }): Promise<ReopenEpisode> {
    return guarded(async () => {
      // The trigger locks the document, looks at the policy, the payments and the access log, and fills in what it found.
      const row = (
        await sql<EpisodeRow>`
          INSERT INTO document_reopen (organization_id, document_id, revision, reason, policy, left_marie)
          VALUES (${this.#organizationId}, ${documentId}, (SELECT max(revision) FROM document_revision WHERE organization_id = ${this.#organizationId} AND document_id = ${documentId}),
                  ${input.reason}, 'until_released', false)
          RETURNING *`.execute(this.#db)
      ).rows[0] as EpisodeRow;
      await sql`
        UPDATE document SET status = 'reopened'
        WHERE organization_id = ${this.#organizationId} AND id = ${documentId} AND (status = 'issued' OR (status = 'paid' AND kind IN ('final', 'regular')))`.execute(this.#db);
      return toEpisode(row);
    });
  }

  cancelReopen(documentId: string): Promise<DocumentDetail> {
    return guarded(async () => {
      const org = this.#organizationId;
      const episode = (await sql<EpisodeRow>`SELECT * FROM document_reopen WHERE organization_id = ${org} AND document_id = ${documentId} AND state = 'open'`.execute(this.#db)).rows[0];
      if (episode === undefined) throw new InvoicingError('not_reopened', 'The invoice is not reopened.');
      await sql`
        UPDATE document d SET contact_id = r.contact_id, issue_date = r.issue_date, service_date_from = r.service_date_from, service_date_to = r.service_date_to, due_date = r.due_date,
          currency = r.currency, language = r.language, price_mode = r.price_mode, header_text = r.header_text, footer_text = r.footer_text, payment_terms = r.payment_terms,
          net_total = r.net_total, tax_total = r.tax_total, gross_total = r.gross_total, totals = r.totals,
          discount_bp = r.discount_bp, discount_amount = r.discount_amount, discount_net = r.discount_net, contact_person_id = r.contact_person_id, buyer_reference = r.buyer_reference, layout_ref = NULL,
          advance_invoice_ids = coalesce((SELECT array_agg(l.to_document_id ORDER BY l.to_document_id) FROM document_link l WHERE l.organization_id = d.organization_id AND l.from_document_id = d.id AND l.relation = 'final_for'), '{}'),
          advance_deductions = CASE WHEN d.kind = 'regular' THEN coalesce((SELECT jsonb_agg(jsonb_build_object('advanceInvoiceId', x.advance, 'amount', x.amount) ORDER BY x.advance)
                                                                      FROM (SELECT q.advance_document_id::text AS advance, sum(q.net + q.tax)::bigint AS amount FROM document_deduction q
                                                                            WHERE q.organization_id = d.organization_id AND q.final_document_id = d.id GROUP BY q.advance_document_id) x), '[]'::jsonb) ELSE '[]'::jsonb END
        FROM document_revision r
        WHERE d.organization_id = ${org} AND d.id = ${documentId} AND r.organization_id = d.organization_id AND r.document_id = d.id AND r.revision = ${episode.revision}`.execute(this.#db);
      await sql`DELETE FROM document_line WHERE organization_id = ${org} AND document_id = ${documentId}`.execute(this.#db);
      await sql`
        INSERT INTO document_line (organization_id, document_id, position, description, name, description_rich, quantity_milli, unit, unit_price, discount_bp, discount_amount, account_id, tax_code,
          tax_rate_bp, unit_price_net, discount_net, document_discount_net, net, tax, gross, item_id, unit_name)
        SELECT ${org}, ${documentId}, l.position, l.description, l.name, l.description_rich, l.quantity_milli, l.unit, l.unit_price, l.discount_bp, l.discount_amount, l.account_id, l.tax_code,
          l.tax_rate_bp, l.unit_price_net, l.discount_net, coalesce(l.document_discount_net, 0), l.net, l.tax, l.gross, l.item_id, l.unit_name
        FROM document_revision r, jsonb_populate_recordset(NULL::document_line, r.lines) l
        WHERE r.organization_id = ${org} AND r.document_id = ${documentId} AND r.revision = ${episode.revision}`.execute(this.#db);
      await sql`UPDATE document SET status = 'issued' WHERE organization_id = ${org} AND id = ${documentId} AND status = 'reopened'`.execute(this.#db);
      await sql`
        UPDATE document SET status = document_expected_status(organization_id, id)
        WHERE organization_id = ${org} AND id = ${documentId} AND status <> document_expected_status(organization_id, id)`.execute(this.#db);
      return (await this.get(documentId)) as DocumentDetail;
    });
  }

  linkCancellation(cancellationId: string, invoiceId: string): Promise<void> {
    return guarded(async () => {
      await sql`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES (${this.#organizationId}, ${cancellationId}, ${invoiceId}, 'cancels')`.execute(this.#db);
    });
  }

  setEstimateStatus(estimateId: string, status: 'issued' | 'accepted' | 'declined'): Promise<DocumentDetail> {
    return guarded(async () => {
      const updated = await sql`
        UPDATE document SET status = ${status}
        WHERE organization_id = ${this.#organizationId} AND id = ${estimateId} AND type = 'estimate' AND status <> 'draft' RETURNING id`.execute(this.#db);
      if (updated.rows.length === 0) throw new InvoicingError('wrong_status', 'Only an issued estimate can be accepted or declined.');
      return (await this.get(estimateId)) as DocumentDetail;
    });
  }

  linkConversion(estimateId: string, invoiceDraftId: string): Promise<void> {
    return guarded(async () => {
      await sql`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES (${this.#organizationId}, ${estimateId}, ${invoiceDraftId}, 'converted_to')`.execute(this.#db);
    });
  }

  addPayment(input: NewPayment): Promise<DocumentPayment> {
    return guarded(async () => {
      const row = (
        await sql<PaymentRow>`
          INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, bank_account_id, allocation)
          VALUES (${this.#organizationId}, ${input.documentId}, ${input.journalEntryId}, ${input.paymentDate}::date, ${input.amount}, ${input.role}, ${input.bankAccountId}, ${json(input.allocation)})
          RETURNING *`.execute(this.#db)
      ).rows[0] as PaymentRow;
      return toPayment(row);
    });
  }

  async sameAsCurrentRevision(documentId: string): Promise<boolean> {
    const row = (
      await sql<{ same: boolean }>`
        SELECT (d.contact_id, d.issue_date, d.service_date_from, d.service_date_to, d.due_date, d.currency::text, d.language, d.price_mode, d.header_text, d.footer_text, d.payment_terms, d.totals, d.discount_bp, d.discount_amount, d.discount_net, d.contact_person_id, d.buyer_reference, document_lines_json(d.organization_id, d.id))
               IS NOT DISTINCT FROM
               (r.contact_id, r.issue_date, r.service_date_from, r.service_date_to, r.due_date, r.currency::text, r.language, r.price_mode, r.header_text, r.footer_text, r.payment_terms, r.totals, r.discount_bp, r.discount_amount, r.discount_net, r.contact_person_id, r.buyer_reference, r.lines)
               -- a final invoice whose list of advance invoices changed is not the revision it was reopened from
               AND (SELECT coalesce(array_agg(x ORDER BY x), '{}') FROM unnest(d.advance_invoice_ids) x)
                 IS NOT DISTINCT FROM (SELECT coalesce(array_agg(l.to_document_id ORDER BY l.to_document_id), '{}') FROM document_link l
                                       WHERE l.organization_id = d.organization_id AND l.from_document_id = d.id AND l.relation = 'final_for')
               -- a regular invoice whose deductions changed is not the revision it was reopened from
               AND (d.kind <> 'regular' OR d.advance_deductions IS NOT DISTINCT FROM coalesce((SELECT jsonb_agg(jsonb_build_object('advanceInvoiceId', x.advance, 'amount', x.amount) ORDER BY x.advance)
                                                                      FROM (SELECT q.advance_document_id::text AS advance, sum(q.net + q.tax)::bigint AS amount FROM document_deduction q
                                                                            WHERE q.organization_id = d.organization_id AND q.final_document_id = d.id GROUP BY q.advance_document_id) x), '[]'::jsonb)) AS same
        FROM document d
        JOIN document_reopen e ON e.organization_id = d.organization_id AND e.document_id = d.id AND e.state = 'open'
        JOIN document_revision r ON r.organization_id = d.organization_id AND r.document_id = d.id AND r.revision = e.revision
        WHERE d.organization_id = ${this.#organizationId} AND d.id = ${documentId}`.execute(this.#db)
    ).rows[0];
    return row?.same ?? false;
  }

  async getFile(documentId: string, revision?: number) {
    const row = (
      revision === undefined
        ? await sql<{ id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string }>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key
        FROM document d JOIN file f ON f.organization_id = d.organization_id AND f.id = d.rendered_pdf_file_id
        WHERE d.organization_id = ${this.#organizationId} AND d.id = ${documentId}`.execute(this.#db)
        : await sql<{ id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string }>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key
        FROM document_revision r JOIN file f ON f.organization_id = r.organization_id AND f.id = r.rendered_pdf_file_id
        WHERE r.organization_id = ${this.#organizationId} AND r.document_id = ${documentId} AND r.revision = ${revision}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? undefined : { id: row.id, sha256: row.sha256.trim(), size: row.size_bytes, mimeType: row.mime_type, originalName: row.original_name, storageKey: row.storage_key };
  }

  async contactPersonInUse(personId: string): Promise<boolean> {
    const org = this.#organizationId;
    const row = (await sql<{ used: boolean }>`
      SELECT EXISTS (SELECT FROM document WHERE organization_id = ${org} AND (contact_person_id = ${personId} OR contact_snapshot -> 'contactPerson' ->> 'id' = ${personId}::text))
        OR EXISTS (SELECT FROM document_revision WHERE organization_id = ${org} AND (contact_person_id = ${personId} OR contact_snapshot -> 'contactPerson' ->> 'id' = ${personId}::text)) AS used`.execute(this.#db)).rows[0];
    return row?.used ?? false;
  }

  async contactInUse(contactId: string): Promise<boolean> {
    const row = (await sql<{ used: boolean }>`SELECT EXISTS (SELECT FROM document WHERE organization_id = ${this.#organizationId} AND contact_id = ${contactId}) AS used`.execute(this.#db)).rows[0];
    return row?.used ?? false;
  }

  async addDelivery(input: NewDocumentDelivery): Promise<DocumentDeliveryRecord> {
    const row = (
      await sql<DeliveryRow>`
        INSERT INTO document_delivery (organization_id, document_id, revision, to_addresses, cc_addresses, subject, body, attachment_file_id, message_id)
        VALUES (${this.#organizationId}, ${input.documentId}, ${input.revision}, ${JSON.stringify(input.to)}::jsonb, ${JSON.stringify(input.cc)}::jsonb,
                ${input.subject}, ${input.body}, ${input.attachmentFileId}, ${input.messageId})
        RETURNING *`.execute(this.#db)
    ).rows[0] as DeliveryRow;
    return toDelivery(row);
  }

  async deliveries(documentId: string): Promise<readonly DocumentDeliveryRecord[]> {
    const rows = (await sql<DeliveryRow>`SELECT * FROM document_delivery WHERE organization_id = ${this.#organizationId} AND document_id = ${documentId} ORDER BY id DESC`.execute(this.#db)).rows;
    return rows.map(toDelivery);
  }
}

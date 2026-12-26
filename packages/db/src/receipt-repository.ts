import { searchAmountOf } from '@marie/core';
import { FileError } from '@marie/files';
import {
  EXTRACTION_FIELD_NAMES,
  ReceiptError,
  type ActorRef,
  type FileRecord,
  type ReceiptFileRecord,
  type ReceiptFileRole,
  type PageRange,
  MAX_RECEIPT_FILES,
  type ExtractionSummary,
  type NewExtractionRun,
  type NewModelRun,
  type NewRulesRun,
  type SupplierNameRecord,
  type ExtractionFieldName,
  type NewFileRecord,
  type NewImportedReceipt,
  type NewImportedSeries,
  type NewSeries,
  type NewSeriesReceipt,
  type NewSeriesVersion,
  type ReceiptSeriesVersionRecord,
  type SeriesPatch,
  type SeriesVersionLine,
  type ReceiptSeriesDetail,
  type ReceiptSeriesRecord,
  type ReceiptSeriesRef,
  type SeriesPeriodReceipt,
  type NewReceiptLine,
  type PaymentHints,
  type ReceiptDetail,
  type ReceiptEntryRef,
  type ReceiptDateField,
  type ReceiptFilter,
  type ReceiptFilterCounts,
  type ReceiptFxSnapshot,
  type ReceiptDirection,
  type WaitingReceipt,
  type ReceiptKind,
  type ReceiptLineRecord,
  type ReceiptPatch,
  type ReceiptProposal,
  type ReceiptRecord,
  DUPLICATE_CANDIDATE_LIMIT,
  normalizeDocumentNumber,
  type DuplicateCandidate,
  type DuplicateSubject,
  type ReceiptRepository,
  type ReceiptStatus,
  type ExtractionHintUse,
  type IncomeReceiptTurnover,
  receiptPaidTotal,
  type DifferenceLine,
  type SupplierHistoryReceipt,
  type SupplierKey,
  pickHistory,
} from '@marie/receipts';
import { noteMatches, PgRecordNotes } from './record-note.js';
import { parseSafeInteger } from './connection.js';
import { sql, type Kysely, type RawBuilder, type Selectable, type Updateable } from 'kysely';
import type { Database, FileTable, ReceiptLineTable, ReceiptSeriesTable, ReceiptSeriesVersionLineTable, ReceiptSeriesVersionTable, ReceiptTable } from './schema.js';

type FileRow = Selectable<FileTable>;
type ReceiptRow = Selectable<ReceiptTable>;
type LineRow = Selectable<ReceiptLineTable>;
type SeriesRow = Selectable<ReceiptSeriesTable>;
type VersionRow = Selectable<ReceiptSeriesVersionTable>;
type VersionLineRow = Selectable<ReceiptSeriesVersionLineTable>;

/** How many candidate receipts the supplier history reads before the exact comparison. */
const SUPPLIER_HISTORY_SCAN = 300;

/** A booked receipt links its entry too, so the status belongs to the condition. */
const BOOKING_DRAFT = sql<boolean>`(receipt.status = 'ready' AND receipt.journal_entry_id IS NOT NULL)`;

interface PgError extends Error {
  code?: string;
  constraint?: string;
}

/**
 * Translates a rule the receipt triggers refused into a `ReceiptError`; anything
 * else is returned unchanged. The transaction is already aborted, so the caller rethrows.
 */
export function translateReceiptDbError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const pgError = error as PgError;
  if (pgError.code === '23503' && (pgError.constraint === 'receipt_line_organization_id_account_id_fkey' || pgError.constraint === 'receipt_series_version_line_organization_id_account_id_fkey')) {
    return new ReceiptError('unknown_account', 'A line refers to an account that does not exist.');
  }
  if (pgError.code === '23505' && pgError.constraint === 'receipt_series_version_organization_id_series_id_valid_from_key') {
    return new ReceiptError('invalid_input', 'The series has a template version valid from that date already.');
  }
  if (pgError.code === '23505' && pgError.constraint === 'receipt_one_per_series_period') {
    return new ReceiptError('period_taken', 'The series has a receipt for that period already.');
  }
  const match = /^marie:([a-z_]+)/.exec(error.message);
  const message = error.message.replace(/^marie:[a-z_]+:\s*/, '');
  if (match?.[1] === 'file_pages_taken') return new ReceiptError('file_pages_taken', message);
  if (match?.[1] === 'receipt_frozen') return new ReceiptError('frozen', message);
  if (match?.[1] === 'receipt_merged') return new ReceiptError('merged_receipt', message);
  if (match?.[1] === 'receipt_transition') return new ReceiptError('wrong_status', message);
  if (match?.[1] === 'receipt_kept' && /do not change once it has made a receipt/.test(message)) return new ReceiptError('series_started', message);
  if (match?.[1] === 'receipt_kept' && /template version that a receipt names|lines of a template version that a receipt names/.test(message)) return new ReceiptError('template_in_use', message);
  return error;
}

const toActor = (type: string | null, id: string | null): ActorRef | null => (type === null || id === null ? null : { type, id });

function toFile(row: FileRow): FileRecord {
  return {
    id: row.id,
    sha256: row.sha256,
    size: row.size_bytes,
    mimeType: row.mime_type,
    originalName: row.original_name,
    storageKey: row.storage_key,
    source: row.source,
    retainUntil: row.retain_until,
    createdAt: row.created_at.toISOString(),
    createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
  };
}

type ReceiptFileRow = FileRow & { rf_role: 'page' | 'attachment'; rf_added_late: boolean; rf_added_at: Date | null; rf_page_from: number | null; rf_page_to: number | null };

function toReceiptFile(row: ReceiptFileRow): ReceiptFileRecord {
  return { ...toFile(row), role: row.rf_role, addedLate: row.rf_added_late, addedAt: row.rf_added_at === null ? null : row.rf_added_at.toISOString(), pageFrom: row.rf_page_from, pageTo: row.rf_page_to };
}

function toRecord(row: ReceiptRow, series: ReceiptSeriesRef | null, differences: readonly DifferenceLine[]): ReceiptRecord {
  return {
    id: row.id,
    status: row.status,
    origin: row.origin,
    kind: row.kind,
    direction: row.direction,
    supplierName: row.supplier_name,
    supplierVatId: row.supplier_vat_id,
    documentNumber: row.document_number,
    issueDate: row.issue_date,
    serviceDateFrom: row.service_date_from,
    serviceDateTo: row.service_date_to,
    dueDate: row.due_date,
    currency: row.currency === null ? null : row.currency.trim(),
    netTotal: row.net_total,
    taxTotal: row.tax_total,
    grossTotal: row.gross_total,
    statedTaxBase: row.stated_tax_base,
    extractionHint: row.extraction_hint,
    paymentHints: (row.payment_hints ?? {}) as PaymentHints,
    rejectedReason: row.rejected_reason,
    reviewedAt: row.reviewed_at === null ? null : row.reviewed_at.toISOString(),
    reviewedBy: toActor(row.reviewed_by_actor_type, row.reviewed_by_actor_id),
    createdAt: row.created_at.toISOString(),
    createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
    journalEntryId: row.journal_entry_id,
    owedTaxEntryId: row.owed_tax_entry_id,
    fx:
      row.fx_vat_rate === null || row.fx_vat_rate_date === null || row.fx_vat_rate_source === null || row.fx_paid_base_amount === null
        ? null
        : { vatRate: row.fx_vat_rate, vatRateDate: row.fx_vat_rate_date, vatRateSource: row.fx_vat_rate_source, paidBase: row.fx_paid_base_amount },
    series,
    seriesPeriod: row.series_period,
    paidTotal: receiptPaidTotal({ grossTotal: row.gross_total, lines: differences }),
  };
}

function toSeries(row: SeriesRow, receiptCount: number, versionCount: number): ReceiptSeriesRecord {
  return {
    id: row.id,
    name: row.name,
    supplierName: row.supplier_name,
    description: row.description,
    intervalMonths: row.interval_months,
    startDate: row.start_date,
    endDate: row.end_date,
    origin: row.origin,
    kind: row.kind,
    firstPeriod: row.first_period,
    createdAt: row.created_at.toISOString(),
    receiptCount,
    versionCount,
  };
}

function toLine(row: LineRow): ReceiptLineRecord {
  return {
    position: row.position,
    description: row.description,
    accountId: row.account_id,
    taxCodeKey: row.tax_code,
    net: row.net,
    tax: row.tax,
    rateBpSnapshot: row.rate_bp_snapshot,
    importedAsset: row.imported_asset,
    privateShareBp: row.private_share_bp,
    privateShareNote: row.private_share_note,
    paymentDifference: row.payment_difference,
    asset:
      row.asset_designation === null || row.asset_class === null || row.asset_in_service_date === null || row.asset_life_years === null
        ? null
        : {
            designation: row.asset_designation,
            assetClass: row.asset_class,
            inServiceDate: row.asset_in_service_date,
            usefulLifeYears: row.asset_life_years,
            ...(row.asset_supplier_address !== null && { supplierAddress: row.asset_supplier_address }),
          },
  };
}

const COLUMN: Record<keyof Omit<ReceiptPatch, 'paymentHints'>, keyof Updateable<ReceiptTable>> = {
  kind: 'kind',
  direction: 'direction',
  supplierName: 'supplier_name',
  supplierVatId: 'supplier_vat_id',
  documentNumber: 'document_number',
  issueDate: 'issue_date',
  serviceDateFrom: 'service_date_from',
  serviceDateTo: 'service_date_to',
  dueDate: 'due_date',
  currency: 'currency',
  netTotal: 'net_total',
  taxTotal: 'tax_total',
  grossTotal: 'gross_total',
  statedTaxBase: 'stated_tax_base',
  extractionHint: 'extraction_hint',
};

/**
 * Receipts and files inside one transaction. The tenant comes from the
 * transaction's `app.organization_id`; `organizationId` is only what the rows
 * are stamped with (row-level security rejects any other value). The status
 * of a receipt follows its entry by triggers (0007_receipts.sql), not by this class.
 */
export class PgReceiptRepository implements ReceiptRepository {
  readonly notes: PgRecordNotes;
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
    this.notes = new PgRecordNotes(db, organizationId, 'receipt_id');
  }

  async findByContent(sha256: string): Promise<ReceiptDetail | undefined> {
    return (await this.findAllByContent(sha256))[0];
  }

  async findAllByContent(sha256: string): Promise<readonly ReceiptDetail[]> {
    const rows = await this.#db
      .selectFrom('file as f')
      .innerJoin('receipt_file as rf', (join) => join.onRef('rf.file_id', '=', 'f.id').onRef('rf.organization_id', '=', 'f.organization_id'))
      .innerJoin('receipt as r', (join) => join.onRef('r.id', '=', 'rf.receipt_id').onRef('r.organization_id', '=', 'rf.organization_id'))
      .select('rf.receipt_id')
      .where('f.sha256', '=', sha256)
      .orderBy('r.created_at')
      .orderBy('r.id')
      .execute();
    const found: ReceiptDetail[] = [];
    for (const row of rows) {
      const detail = await this.get(row.receipt_id);
      if (detail !== undefined) found.push(detail);
    }
    return found;
  }

  async createFromFile(input: { file: NewFileRecord; kind: ReceiptKind; direction?: ReceiptDirection | undefined; proposal?: ReceiptProposal | undefined; extraction?: NewExtractionRun | undefined }): Promise<{ receipt: ReceiptDetail; duplicate: boolean }> {
    try {
      // ON CONFLICT waits for a concurrent transaction that stores the same bytes and then does nothing: no error, no aborted transaction.
      const file = await this.#db
        .insertInto('file')
        .values({
          organization_id: this.#organizationId,
          sha256: input.file.sha256,
          size_bytes: input.file.size,
          mime_type: input.file.mimeType,
          original_name: input.file.originalName,
          storage_key: input.file.storageKey,
          source: input.file.source,
          retain_until: input.file.retainUntil,
        })
        .onConflict((conflict) => conflict.columns(['organization_id', 'sha256']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (file === undefined) {
        const existing = await this.findByContent(input.file.sha256);
        if (existing === undefined) {
          // The bytes are stored, but not as a receipt: a bank statement or a document owns them (a file has one owner).
          throw new FileError('file_kind_conflict', 'This file is already stored as a bank statement or another document, so it cannot also be a receipt.');
        }
        return { receipt: existing, duplicate: true };
      }
      const receipt = await this.#db
        .insertInto('receipt')
        .values({ organization_id: this.#organizationId, kind: input.kind, direction: input.direction ?? 'expense', payment_hints: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.#db
        .insertInto('receipt_file')
        .values({ organization_id: this.#organizationId, receipt_id: receipt.id, file_id: file.id, position: 1 })
        .execute();
      if (input.extraction !== undefined) {
        await this.#db
          .insertInto('extraction_run')
          .values({
            organization_id: this.#organizationId,
            receipt_id: receipt.id,
            file_id: file.id,
            method: input.extraction.method,
            syntax: input.extraction.syntax,
            specification: input.extraction.specification,
            container: input.extraction.container,
            result: JSON.stringify(input.extraction.result),
            problems: JSON.stringify(input.extraction.problems),
          })
          .execute();
      }
      if (input.proposal !== undefined) {
        await this.updateHeader(receipt.id, input.proposal.patch);
        if (input.proposal.lines.length > 0) await this.replaceLines(receipt.id, input.proposal.lines);
        await this.setStatus(receipt.id, { status: 'needs_review', reviewedBy: null, rejectedReason: null });
      }
      return { receipt: (await this.get(receipt.id)) as ReceiptDetail, duplicate: false };
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async createImported(input: NewImportedReceipt): Promise<{ receipt: ReceiptDetail; fileShared: boolean }> {
    try {
      let fileId: string | undefined;
      let fileShared = false;
      if (input.file !== undefined) {
        // A file belongs to one receipt: bytes that exist already stay where they are and this receipt has no file.
        const file = await this.#db
          .insertInto('file')
          .values({
            organization_id: this.#organizationId,
            sha256: input.file.sha256,
            size_bytes: input.file.size,
            mime_type: input.file.mimeType,
            original_name: input.file.originalName,
            storage_key: input.file.storageKey,
            source: input.file.source,
            retain_until: input.file.retainUntil,
          })
          .onConflict((conflict) => conflict.columns(['organization_id', 'sha256']).doNothing())
          .returning('id')
          .executeTakeFirst();
        fileId = file?.id;
        fileShared = file === undefined;
      }
      // Born in the inbox as an imported receipt, written in full, then frozen by the move to `imported` (0008_import.sql) or, for an
      // ordinary one, released by the move to `needs_review` (0025_import_open_receipts.sql).
      const receipt = await this.#db
        .insertInto('receipt')
        .values({
          organization_id: this.#organizationId,
          origin: 'import',
          kind: input.kind,
          direction: input.direction ?? 'expense',
          supplier_name: input.supplierName,
          supplier_vat_id: input.supplierVatId,
          document_number: input.documentNumber,
          issue_date: input.issueDate,
          due_date: input.dueDate,
          service_date_from: input.serviceDateFrom ?? null,
          service_date_to: input.serviceDateTo ?? null,
          currency: input.currency,
          net_total: input.netTotal,
          tax_total: input.taxTotal,
          gross_total: input.grossTotal,
          payment_hints: JSON.stringify(input.paymentHints),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (fileId !== undefined) {
        await this.#db.insertInto('receipt_file').values({ organization_id: this.#organizationId, receipt_id: receipt.id, file_id: fileId, position: 1 }).execute();
      }
      if (input.lines.length > 0) {
        await this.#db
          .insertInto('receipt_line')
          .values(
            input.lines.map((line, index) => ({
              organization_id: this.#organizationId,
              receipt_id: receipt.id,
              position: index + 1,
              description: line.description,
              account_id: line.accountId,
              tax_code: line.taxCodeKey ?? null,
              net: line.net,
              tax: line.tax,
              rate_bp_snapshot: line.rateBp,
              imported_asset: line.importedAsset === true,
            })),
          )
          .execute();
      }
      await this.#db
        .updateTable('receipt')
        .set({ status: input.frozen === false ? 'needs_review' : 'imported' })
        .where('id', '=', receipt.id)
        .execute();
      return { receipt: (await this.get(receipt.id)) as ReceiptDetail, fileShared };
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async get(id: string): Promise<ReceiptDetail | undefined> {
    const row = await this.#db.selectFrom('receipt').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) return undefined;
    const files = await this.#db
      .selectFrom('receipt_file as rf')
      .innerJoin('file as f', (join) => join.onRef('f.id', '=', 'rf.file_id').onRef('f.organization_id', '=', 'rf.organization_id'))
      .selectAll('f')
      .select(['rf.role as rf_role', 'rf.added_late as rf_added_late', 'rf.added_at as rf_added_at', 'rf.page_from as rf_page_from', 'rf.page_to as rf_page_to'])
      .where('rf.receipt_id', '=', id)
      .orderBy('rf.position')
      .execute();
    const lines = await this.#db.selectFrom('receipt_line').selectAll().where('receipt_id', '=', id).orderBy('position').execute();
    const entries = await this.#db
      .selectFrom('journal_entry as e')
      .select(['e.id', 'e.entry_date', 'e.status', 'e.sequence_no', 'e.reverses_entry_id'])
      // Tax fields on the tax owed stand only on the entry of the tax of an unpaid purchase (ADR-0070) and on its reversal.
      .select(
        sql<boolean>`e.source_type = 'receipt' AND EXISTS (SELECT 1 FROM journal_line t JOIN account a ON a.organization_id = t.organization_id AND a.id = t.account_id
          WHERE t.organization_id = e.organization_id AND t.entry_id = e.id AND t.tax_code IS NOT NULL AND a.system_role = 'vat_payable')`.as('owed_tax'),
      )
      .where((eb) => eb.exists(eb.selectFrom('journal_line as l').select('l.id').whereRef('l.entry_id', '=', 'e.id').where('l.receipt_id', '=', id)))
      .orderBy('e.id')
      .execute();
    const refs: ReceiptEntryRef[] = entries.map((entry) => ({
      id: entry.id,
      entryDate: entry.entry_date,
      status: entry.status,
      sequenceNo: entry.sequence_no,
      reversesEntryId: entry.reverses_entry_id,
      owedTax: entry.owed_tax,
    }));
    const run = await this.#db
      .selectFrom('extraction_run')
      .select(['id', 'file_id', 'further_file_ids', 'method', 'syntax', 'specification', 'container', 'problems', 'outcome', 'provider', 'model', 'model_digest', 'provider_host', 'tokens_prompt', 'tokens_cached', 'tokens_completion', 'tokens_reasoning', 'pipeline_version', 'duration_ms', 'document_ranges', 'created_at'])
      .where('receipt_id', '=', id)
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    let extraction: ExtractionSummary | null = null;
    if (run !== undefined && run.method === 'structured' && run.syntax !== null && run.container !== null) {
      extraction = {
        method: 'structured',
        syntax: run.syntax,
        specification: run.specification,
        container: run.container,
        problems: run.problems as { code: string; message: string }[],
        fileIds: [run.file_id],
        createdAt: run.created_at.toISOString(),
      };
    } else if (run !== undefined && run.method === 'rules' && run.outcome !== null && run.pipeline_version !== null && run.duration_ms !== null) {
      const fields = await this.#db.selectFrom('extraction_field').select(['name', 'value', 'confidence', 'reasons']).where('run_id', '=', run.id).orderBy('id').execute();
      extraction = {
        method: 'rules',
        outcome: run.outcome,
        pipelineVersion: run.pipeline_version,
        durationMs: run.duration_ms,
        problems: run.problems as { code: string; message: string }[],
        fields: fields
          .map((field) => ({ name: field.name as ExtractionFieldName, value: field.value, confidence: field.confidence, reasons: field.reasons }))
          .sort((a, b) => EXTRACTION_FIELD_NAMES.indexOf(a.name) - EXTRACTION_FIELD_NAMES.indexOf(b.name)),
        fileIds: [run.file_id, ...run.further_file_ids],
        ...(Array.isArray(run.document_ranges) && run.document_ranges.length >= 2 && { documentRanges: run.document_ranges as { pageFrom: number; pageTo: number }[] }),
        createdAt: run.created_at.toISOString(),
      };
    } else if (run !== undefined && run.method === 'model' && run.outcome !== null && run.provider !== null && run.model !== null && run.pipeline_version !== null && run.duration_ms !== null) {
      const fields = await this.#db.selectFrom('extraction_field').select(['name', 'value', 'confidence', 'reasons']).where('run_id', '=', run.id).orderBy('id').execute();
      extraction = {
        method: 'model',
        outcome: run.outcome,
        provider: run.provider,
        model: run.model,
        modelDigest: run.model_digest,
        providerHost: run.provider_host,
        tokens:
          run.tokens_prompt === null && run.tokens_cached === null && run.tokens_completion === null && run.tokens_reasoning === null
            ? null
            : { prompt: run.tokens_prompt, cached: run.tokens_cached, completion: run.tokens_completion, reasoning: run.tokens_reasoning },
        pipelineVersion: run.pipeline_version,
        durationMs: run.duration_ms,
        problems: run.problems as { code: string; message: string }[],
        fields: fields
          .map((field) => ({ name: field.name as ExtractionFieldName, value: field.value, confidence: field.confidence, reasons: field.reasons }))
          .sort((a, b) => EXTRACTION_FIELD_NAMES.indexOf(a.name) - EXTRACTION_FIELD_NAMES.indexOf(b.name)),
        fileIds: [run.file_id, ...run.further_file_ids],
        createdAt: run.created_at.toISOString(),
      };
    }
    const series = row.series_id === null ? null : ((await this.#seriesRefs([row.series_id])).get(row.series_id) ?? null);
    return { ...toRecord(row, series, lines.map(toLine)), mergedIntoId: row.merged_into_id, files: files.map(toReceiptFile), lines: lines.map(toLine), entries: refs, extraction };
  }

  async incomeTurnoverByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<IncomeReceiptTurnover> {
    const day = sql`coalesce(r.service_date_to, r.issue_date)`;
    const rows = (
      await sql<{ year: number; month: number; account_id: string | null; tax_code: string | null; net: string; gross: string }>`
        SELECT extract(year FROM ${day})::int AS year, extract(month FROM ${day})::int AS month, l.account_id, l.tax_code,
          sum(l.net) AS net, sum(l.net + l.tax) AS gross
        FROM receipt r
        JOIN receipt_line l ON l.organization_id = r.organization_id AND l.receipt_id = r.id
        WHERE r.direction = 'income' AND r.status IN ('ready', 'booked', 'imported') AND (r.currency IS NULL OR r.currency = ${currency})
          AND ${day} >= ${range.from} AND ${day} <= ${range.to}
        GROUP BY 1, 2, l.account_id, l.tax_code
        ORDER BY 1, 2, l.account_id, l.tax_code`.execute(this.#db)
    ).rows;
    const foreign = (
      await sql<{ n: string }>`
        SELECT count(*) AS n FROM receipt r
        WHERE r.direction = 'income' AND r.status IN ('ready', 'booked', 'imported') AND r.currency IS NOT NULL AND r.currency <> ${currency}
          AND ${day} >= ${range.from} AND ${day} <= ${range.to}`.execute(this.#db)
    ).rows;
    return {
      rows: rows.map((row) => ({ year: row.year, month: row.month, accountId: row.account_id, taxCodeKey: row.tax_code, net: parseSafeInteger(row.net), gross: parseSafeInteger(row.gross) })),
      foreignCurrencyDocuments: parseSafeInteger(foreign[0]?.n ?? '0'),
    };
  }

  async duplicateCandidates(receipt: DuplicateSubject): Promise<readonly DuplicateCandidate[]> {
    const number = normalizeDocumentNumber(receipt.documentNumber);
    const conditions: Array<RawBuilder<boolean>> = [];
    if (number !== null) conditions.push(sql<boolean>`upper(regexp_replace(receipt.document_number, '[[:space:]]+', '', 'g')) = ${number}`);
    if (receipt.issueDate !== null && receipt.grossTotal !== null && receipt.currency !== null) {
      conditions.push(sql<boolean>`(receipt.issue_date = ${receipt.issueDate} AND receipt.gross_total = ${receipt.grossTotal} AND receipt.currency = ${receipt.currency})`);
    }
    if (conditions.length === 0) return [];
    const rows = await this.#db
      .selectFrom('receipt')
      .select(['id', 'status', 'kind', 'direction', 'supplier_name', 'supplier_vat_id', 'document_number', 'issue_date', 'gross_total', 'currency', 'series_id', 'series_period'])
      .where('direction', '=', receipt.direction)
      .where('status', 'not in', ['rejected', 'duplicate'])
      .where('id', '<>', receipt.id)
      .where(sql<boolean>`(${sql.join(conditions, sql` OR `)})`)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(DUPLICATE_CANDIDATE_LIMIT)
      .execute();
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      kind: row.kind,
      direction: row.direction,
      supplierName: row.supplier_name,
      supplierVatId: row.supplier_vat_id,
      documentNumber: row.document_number,
      issueDate: row.issue_date,
      grossTotal: row.gross_total,
      currency: row.currency,
      series: row.series_id === null ? null : { id: row.series_id },
      seriesPeriod: row.series_period,
    }));
  }

  async supplierHistory(input: { readonly direction: ReceiptDirection; readonly excludeReceiptId: string; readonly supplier: SupplierKey }): Promise<readonly SupplierHistoryReceipt[]> {
    // A cheap prefilter: the VAT id without spaces and case, or the first word of the name without accents and dots. The exact comparison is
    // `sameSupplier` in TypeScript (inside `pickHistory`), so a loose prefilter costs rows, never a wrong proposal.
    const { vatId, name } = input.supplier;
    const firstWord = name === null ? null : name.split(' ')[0];
    const conditions: Array<RawBuilder<boolean>> = [];
    if (vatId !== null) conditions.push(sql<boolean>`upper(regexp_replace(receipt.supplier_vat_id, '[\\s.\\-/]+', '', 'g')) = ${vatId}`);
    if (firstWord !== null && firstWord !== undefined) {
      const pattern = `%${firstWord.replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(sql<boolean>`replace(unaccent(lower(receipt.supplier_name)), '.', '') LIKE ${pattern}`);
    }
    if (conditions.length === 0) return [];
    const rows = await this.#db
      .selectFrom('receipt')
      .select(['id', 'issue_date', 'created_at', 'supplier_name', 'supplier_vat_id'])
      .where('status', 'in', ['booked', 'imported'])
      .where('direction', '=', input.direction)
      .where('id', '<>', input.excludeReceiptId)
      .where(sql<boolean>`(${sql.join(conditions, sql` OR `)})`)
      .orderBy(sql`issue_date DESC NULLS LAST`)
      .orderBy('created_at', 'desc')
      .limit(SUPPLIER_HISTORY_SCAN)
      .execute();
    const candidates = rows.map((row) => ({ row, history: { id: row.id, issueDate: row.issue_date, createdAt: row.created_at.toISOString(), supplierName: row.supplier_name, supplierVatId: row.supplier_vat_id, lines: [] } }));
    // the exact comparison first, then the lines of the few that remain
    const chosen = pickHistory(input.supplier, candidates.map((candidate) => candidate.history));
    if (chosen.length === 0) return [];
    const lines = await this.#db
      .selectFrom('receipt_line')
      .select(['receipt_id', 'position', 'account_id', 'tax_code', 'net', 'tax', 'description'])
      .where('receipt_id', 'in', chosen.map((receipt) => receipt.id))
      // not part of the document: it says nothing about what the supplier bills
      .where('payment_difference', '=', false)
      .orderBy('position')
      .execute();
    return chosen.map((receipt) => ({
      ...receipt,
      lines: lines.filter((line) => line.receipt_id === receipt.id).map((line) => ({ position: line.position, accountId: line.account_id, taxCodeKey: line.tax_code, net: line.net, tax: line.tax, description: line.description })),
    }));
  }

  async extractionHints(limit: number): Promise<readonly ExtractionHintUse[]> {
    const rows = await this.#db
      .selectFrom('receipt')
      .select((eb) => ['extraction_hint', eb.fn.countAll<string>().as('n'), sql<Date>`max(created_at)`.as('newest')])
      .where('extraction_hint', 'is not', null)
      .groupBy('extraction_hint')
      .orderBy('n', 'desc')
      .orderBy('newest', 'desc')
      .orderBy('extraction_hint')
      .limit(limit)
      .execute();
    return rows.map((row) => ({ text: row.extraction_hint as string, count: parseSafeInteger(row.n) }));
  }

  async listWaitingForModel(mimeTypes: readonly string[], limit: number): Promise<{ readonly total: number; readonly items: readonly WaitingReceipt[] }> {
    if (mimeTypes.length === 0) return { total: 0, items: [] };
    const waiting = this.#db
      .selectFrom('receipt as r')
      .innerJoin('receipt_file as rf', (join) => join.onRef('rf.receipt_id', '=', 'r.id').onRef('rf.organization_id', '=', 'r.organization_id').on('rf.position', '=', 1))
      .innerJoin('file as f', (join) => join.onRef('f.id', '=', 'rf.file_id').onRef('f.organization_id', '=', 'rf.organization_id'))
      .where('r.status', '=', 'inbox')
      .where('f.mime_type', 'in', [...mimeTypes])
      .where((eb) => eb.not(eb.exists(eb.selectFrom('extraction_run as x').select('x.id').whereRef('x.receipt_id', '=', 'r.id').whereRef('x.organization_id', '=', 'r.organization_id'))));
    const total = await waiting.select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow();
    const rows = await waiting.select(['r.id as receipt_id', 'f.id as file_id', 'f.storage_key', 'f.mime_type', 'rf.page_from', 'rf.page_to']).orderBy('r.id').limit(limit).execute();
    const further =
      rows.length === 0
        ? []
        : await this.#db
            .selectFrom('receipt_file as rf')
            .innerJoin('file as f', (join) => join.onRef('f.id', '=', 'rf.file_id').onRef('f.organization_id', '=', 'rf.organization_id'))
            .select(['rf.receipt_id', 'f.id as file_id', 'f.storage_key', 'f.mime_type', 'rf.page_from', 'rf.page_to'])
            .where('rf.receipt_id', 'in', rows.map((row) => row.receipt_id))
            .where('rf.role', '=', 'page')
            .where('rf.position', '>', 1)
            .where('f.mime_type', 'in', [...mimeTypes])
            .orderBy('rf.receipt_id')
            .orderBy('rf.position')
            .execute();
    return {
      total: Number(total.n),
      items: rows.map((row) => ({
        receiptId: row.receipt_id,
        fileId: row.file_id,
        storageKey: row.storage_key,
        mimeType: row.mime_type,
        pageFrom: row.page_from,
        pageTo: row.page_to,
        furtherPages: further.filter((page) => page.receipt_id === row.receipt_id).map((page) => ({ fileId: page.file_id, storageKey: page.storage_key, mimeType: page.mime_type, pageFrom: page.page_from, pageTo: page.page_to })),
      })),
    };
  }

  async countAdded(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<{ readonly total: number; readonly imported: number }> {
    const day = sql`(r.created_at AT TIME ZONE o.time_zone)::date`;
    const row = (
      await sql<{ total: string; imported: string }>`
        SELECT count(*) AS total, count(*) FILTER (WHERE r.origin = 'import') AS imported
        FROM receipt r JOIN organization o ON o.id = r.organization_id
        WHERE true ${range.from === undefined ? sql`` : sql`AND ${day} >= ${range.from}::date`} ${range.to === undefined ? sql`` : sql`AND ${day} <= ${range.to}::date`}`.execute(this.#db)
    ).rows[0];
    return { total: Number(row?.total ?? 0), imported: Number(row?.imported ?? 0) };
  }

  async countBookingDrafts(): Promise<number> {
    const row = await this.#db.selectFrom('receipt').select(sql<string>`count(*)`.as('n')).where(BOOKING_DRAFT).executeTakeFirst();
    return Number(row?.n ?? 0);
  }

  async countByStatus(): Promise<Readonly<Partial<Record<ReceiptStatus, number>>>> {
    const rows = await this.#db.selectFrom('receipt').select('status').select(sql<string>`count(*)`.as('n')).groupBy('status').execute();
    return Object.fromEntries(rows.map((row) => [row.status, Number(row.n)]));
  }

  /**
   * The date of a receipt for a date field, as SQL. A payment date of a `booked` receipt is the date of the entry it is booked with. An `imported` receipt
   * (journal_entry_id NULL) is carried by its entries on `journal_line.receipt_id`: its payment dates are the dates of the posted entries that are not
   * reversed and no reversal themselves; with a period the latest one inside it, else the latest one (as the invoices do, ADR-0053).
   */
  #dateSql(field: ReceiptDateField, filter: ReceiptFilter): RawBuilder<string | null> {
    if (field === 'issue') return sql`receipt.issue_date`;
    if (field === 'supply') return sql`coalesce(receipt.service_date_to, receipt.issue_date)`;
    const range = sql`${filter.from === undefined ? sql`` : sql`AND e.entry_date >= ${filter.from}::date`} ${filter.to === undefined ? sql`` : sql`AND e.entry_date <= ${filter.to}::date`}`;
    return sql`(CASE receipt.status
      WHEN 'booked' THEN (SELECT e.entry_date FROM journal_entry e WHERE e.id = receipt.journal_entry_id)
      WHEN 'imported' THEN (SELECT max(e.entry_date) FROM journal_entry e
        WHERE e.organization_id = receipt.organization_id AND e.status = 'posted' AND e.reverses_entry_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM journal_entry rv WHERE rv.organization_id = e.organization_id AND rv.reverses_entry_id = e.id AND rv.status = 'posted')
          AND EXISTS (SELECT 1 FROM journal_line l WHERE l.organization_id = e.organization_id AND l.entry_id = e.id AND l.receipt_id = receipt.id)
          ${range})
      END)`;
  }

  /**
   * The sort key of a list that is not sorted by date, as SQL (null: the receipt lacks the value). Text keys are folded
   * (lower case, without accents, ß as ss) and compared bytewise (`COLLATE "C"`), as the in-memory repository does.
   */
  #sortKeySql(sort: 'name' | 'number' | 'amount'): RawBuilder<string | number | null> {
    if (sort === 'amount') return sql`receipt.gross_total::bigint`;
    if (sort === 'number') return sql`(lower(NULLIF(btrim(receipt.document_number), '')) COLLATE "C")`;
    return sql`(replace(lower(unaccent(NULLIF(btrim(receipt.supplier_name), ''))), 'ß', 'ss') COLLATE "C")`;
  }

  /** One condition per word of the search, as the invoice list has it (ADR-0067 section 5). */
  #searchConditions(search: string): Array<RawBuilder<boolean>> {
    return search
      .split(/\s+/u)
      .filter((word) => word !== '')
      .map((word) => {
        const pattern = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
        const amount = searchAmountOf(word);
        return sql<boolean>`(${amount === undefined ? sql`false` : sql`abs(receipt.gross_total) = ${amount}`}
          OR unaccent(receipt.supplier_name) ILIKE unaccent(${pattern})
          OR unaccent(receipt.document_number) ILIKE unaccent(${pattern})
          OR EXISTS (SELECT 1 FROM receipt_line l WHERE l.organization_id = receipt.organization_id AND l.receipt_id = receipt.id AND unaccent(l.description) ILIKE unaccent(${pattern}))
          OR ${noteMatches('receipt_id', 'receipt.organization_id', 'receipt.id', pattern)})`;
      });
  }

  /** The conditions of a filter: status, direction, ids and search always; the period, the amount and the "lacks" conditions as asked. */
  #conditions(filter: ReceiptFilter, apply: { readonly period: boolean; readonly amount: boolean; readonly lacksDate: boolean; readonly lacksAmount: boolean }): Array<RawBuilder<boolean>> {
    const conditions: Array<RawBuilder<boolean>> = [];
    if (filter.status !== undefined) conditions.push(sql<boolean>`receipt.status = ${filter.status}`);
    if (filter.direction !== undefined) conditions.push(sql<boolean>`receipt.direction = ${filter.direction}`);
    if (filter.bookingDraft !== undefined) conditions.push(filter.bookingDraft ? BOOKING_DRAFT : sql<boolean>`NOT ${BOOKING_DRAFT}`);
    if (filter.ids !== undefined) conditions.push(filter.ids.length === 0 ? sql<boolean>`false` : sql<boolean>`receipt.id IN (${sql.join(filter.ids.map((id) => sql`${id}::uuid`))})`);
    conditions.push(...this.#searchConditions(filter.search ?? ''));
    const field = filter.dateField ?? 'issue';
    const date = this.#dateSql(field, filter);
    if (apply.period) {
      if (filter.from !== undefined) conditions.push(sql<boolean>`${date} >= ${filter.from}::date`);
      if (filter.to !== undefined) conditions.push(sql<boolean>`${date} <= ${filter.to}::date`);
    }
    if (apply.amount) {
      if (filter.amountFrom !== undefined) conditions.push(sql<boolean>`abs(receipt.gross_total) >= ${filter.amountFrom}`);
      if (filter.amountTo !== undefined) conditions.push(sql<boolean>`abs(receipt.gross_total) <= ${filter.amountTo}`);
    }
    // A receipt that is not booked yet "lacks" its payment date; a rejected, duplicate or imported one has none and does not count.
    if (apply.lacksDate) conditions.push(field === 'payment' ? sql<boolean>`(${date} IS NULL AND receipt.status IN ('inbox', 'needs_review', 'ready'))` : sql<boolean>`${date} IS NULL`);
    if (apply.lacksAmount) conditions.push(sql<boolean>`receipt.gross_total IS NULL`);
    return conditions;
  }

  async list(filter: ReceiptFilter): Promise<readonly ReceiptRecord[]> {
    const newest = filter.order === 'newest';
    const conditions = this.#conditions(filter, { period: filter.missing !== 'date', amount: filter.missing !== 'amount', lacksDate: filter.missing === 'date', lacksAmount: filter.missing === 'amount' });
    let query = this.#db.selectFrom('receipt').selectAll();
    if (conditions.length > 0) query = query.where((eb) => eb.and(conditions));
    const sort = filter.sort ?? 'date';
    if (sort !== 'date') {
      // Sorted by name, number or amount: ascending for `oldest`, descending for `newest`; a receipt without the value comes last either way.
      const descending = newest;
      const key = this.#sortKeySql(sort);
      if (filter.afterId !== undefined) {
        const cursor = await this.#db
          .selectFrom('receipt')
          .select(sql<string | null>`${key}::text`.as('key'))
          .where('id', '=', filter.afterId)
          .$if(conditions.length > 0, (qb) => qb.where((eb) => eb.and(conditions)))
          .executeTakeFirst();
        if (cursor === undefined) return [];
        const cursorKey = sort === 'amount' ? sql`${cursor.key}::bigint` : sql`${cursor.key}::text COLLATE "C"`;
        const after = cursor.key === null
          ? sql<boolean>`(${key} IS NULL AND receipt.id ${descending ? sql`<` : sql`>`} ${filter.afterId}::uuid)`
          : descending
            ? sql<boolean>`(${key} < ${cursorKey} OR (${key} = ${cursorKey} AND receipt.id < ${filter.afterId}::uuid) OR ${key} IS NULL)`
            : sql<boolean>`(${key} > ${cursorKey} OR (${key} = ${cursorKey} AND receipt.id > ${filter.afterId}::uuid) OR ${key} IS NULL)`;
        query = query.where(after);
      }
      query = query.orderBy(key, descending ? sql`DESC NULLS LAST` : sql`ASC NULLS LAST`).orderBy('id', descending ? 'desc' : 'asc');
    } else if (filter.dateField === undefined) {
      if (filter.afterId !== undefined) query = query.where('id', newest ? '<' : '>', filter.afterId);
      query = query.orderBy('id', newest ? 'desc' : 'asc');
    } else {
      const date = this.#dateSql(filter.dateField, filter);
      if (filter.afterId !== undefined) {
        // The sort key of the cursor row, under the same filter; a row the filter does not show is no cursor.
        const cursor = await this.#db
          .selectFrom('receipt')
          .select(sql<string | null>`${date}::text`.as('date'))
          .where('id', '=', filter.afterId)
          .$if(conditions.length > 0, (qb) => qb.where((eb) => eb.and(conditions)))
          .executeTakeFirst();
        if (cursor === undefined) return [];
        const after = cursor.date === null
          ? newest
            ? sql<boolean>`((${date} IS NULL AND receipt.id < ${filter.afterId}::uuid) OR ${date} IS NOT NULL)`
            : sql<boolean>`(${date} IS NULL AND receipt.id > ${filter.afterId}::uuid)`
          : newest
            ? sql<boolean>`(${date} < ${cursor.date}::date OR (${date} = ${cursor.date}::date AND receipt.id < ${filter.afterId}::uuid))`
            : sql<boolean>`(${date} > ${cursor.date}::date OR (${date} = ${cursor.date}::date AND receipt.id > ${filter.afterId}::uuid) OR ${date} IS NULL)`;
        query = query.where(after);
      }
      // Newest: no date first (unfinished work), then the latest; oldest the exact reverse.
      query = query.orderBy(date, newest ? sql`DESC NULLS FIRST` : sql`ASC NULLS LAST`).orderBy('id', newest ? 'desc' : 'asc');
    }
    const rows = await query.limit(filter.limit).execute();
    const refs = await this.#seriesRefs(rows.flatMap((row) => (row.series_id === null ? [] : [row.series_id])));
    const differences = await this.#differenceLines(rows.map((row) => row.id));
    return rows.map((row) => toRecord(row, row.series_id === null ? null : (refs.get(row.series_id) ?? null), differences.get(row.id) ?? []));
  }

  async countFiltered(filter: ReceiptFilter): Promise<ReceiptFilterCounts> {
    const hasPeriod = filter.from !== undefined || filter.to !== undefined;
    const hasAmount = filter.amountFrom !== undefined || filter.amountTo !== undefined;
    const count = async (apply: { period: boolean; amount: boolean; lacksDate: boolean; lacksAmount: boolean }) => {
      const conditions = this.#conditions(filter, apply);
      let query = this.#db.selectFrom('receipt').select(sql<string>`count(*)`.as('n'));
      if (conditions.length > 0) query = query.where((eb) => eb.and(conditions));
      return parseSafeInteger((await query.executeTakeFirstOrThrow()).n);
    };
    return {
      withoutDate: hasPeriod ? await count({ period: false, amount: true, lacksDate: true, lacksAmount: false }) : 0,
      withoutAmount: hasAmount ? await count({ period: true, amount: false, lacksDate: false, lacksAmount: true }) : 0,
    };
  }

  /** The payment-difference line of each of these receipts that has one, for the paid total of a list row. */
  async #differenceLines(ids: readonly string[]): Promise<Map<string, readonly DifferenceLine[]>> {
    if (ids.length === 0) return new Map();
    const rows = await this.#db.selectFrom('receipt_line').select(['receipt_id', 'net']).where('receipt_id', 'in', [...ids]).where('payment_difference', '=', true).execute();
    return new Map(rows.map((row) => [row.receipt_id, [{ net: row.net, paymentDifference: true }]]));
  }

  async #seriesRefs(ids: readonly string[]): Promise<Map<string, ReceiptSeriesRef>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await this.#db.selectFrom('receipt_series').select(['id', 'name']).where('id', 'in', unique).execute();
    return new Map(rows.map((row) => [row.id, { id: row.id, name: row.name }]));
  }

  async updateHeader(id: string, patch: ReceiptPatch): Promise<void> {
    const values: Updateable<ReceiptTable> = {};
    for (const [key, column] of Object.entries(COLUMN) as Array<[keyof typeof COLUMN, keyof Updateable<ReceiptTable>]>) {
      const value = patch[key];
      if (value !== undefined) (values as Record<string, unknown>)[column] = value;
    }
    if (patch.paymentHints !== undefined) values.payment_hints = JSON.stringify(patch.paymentHints);
    if (Object.keys(values).length === 0) return;
    try {
      const result = await this.#db.updateTable('receipt').set(values).where('id', '=', id).executeTakeFirst();
      if (result.numUpdatedRows === 0n) throw new ReceiptError('not_found', `No receipt ${id}.`);
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async replaceLines(id: string, lines: readonly NewReceiptLine[]): Promise<void> {
    try {
      // The hint of an import ("marked as an asset in the old system") stays with the position when the person edits the lines.
      const hints = new Set((await this.#db.selectFrom('receipt_line').select('position').where('receipt_id', '=', id).where('imported_asset', '=', true).execute()).map((row) => row.position));
      await this.#db.deleteFrom('receipt_line').where('receipt_id', '=', id).execute();
      if (lines.length === 0) return;
      await this.#db
        .insertInto('receipt_line')
        .values(
          lines.map((line, index) => ({
            organization_id: this.#organizationId,
            receipt_id: id,
            position: index + 1,
            description: line.description,
            account_id: line.accountId,
            tax_code: line.taxCodeKey,
            net: line.net,
            tax: line.tax,
            asset_designation: line.asset?.designation ?? null,
            asset_class: line.asset?.assetClass ?? null,
            asset_in_service_date: line.asset?.inServiceDate ?? null,
            asset_life_years: line.asset?.usefulLifeYears ?? null,
            asset_supplier_address: line.asset?.supplierAddress ?? null,
            imported_asset: hints.has(index + 1),
            private_share_bp: line.privateShareBp ?? 0,
            private_share_note: line.privateShareNote ?? null,
            payment_difference: line.paymentDifference === true,
          })),
        )
        .execute();
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async setStatus(
    id: string,
    change: { status: Extract<ReceiptStatus, 'inbox' | 'needs_review' | 'ready' | 'rejected'>; reviewedBy: ActorRef | null; rejectedReason: string | null },
  ): Promise<void> {
    try {
      const result = await this.#db
        .updateTable('receipt')
        .set({
          status: change.status,
          reviewed_at: change.reviewedBy === null ? null : sql<Date>`now()`,
          reviewed_by_actor_type: change.reviewedBy?.type ?? null,
          reviewed_by_actor_id: change.reviewedBy?.id ?? null,
          rejected_reason: change.rejectedReason,
        })
        .where('id', '=', id)
        .executeTakeFirst();
      if (result.numUpdatedRows === 0n) throw new ReceiptError('not_found', `No receipt ${id}.`);
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async snapshotRates(id: string, rates: readonly number[]): Promise<void> {
    try {
      for (const [index, rate] of rates.entries()) {
        await this.#db.updateTable('receipt_line').set({ rate_bp_snapshot: rate }).where('receipt_id', '=', id).where('position', '=', index + 1).execute();
      }
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async setOwedTaxEntry(id: string, entryId: string): Promise<void> {
    try {
      const result = await this.#db.updateTable('receipt').set({ owed_tax_entry_id: entryId }).where('id', '=', id).executeTakeFirst();
      if (result.numUpdatedRows === 0n) throw new ReceiptError('not_found', `No receipt ${id}.`);
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async listOwedTaxCandidates(taxCodeKeys: readonly string[]): Promise<readonly string[]> {
    if (taxCodeKeys.length === 0) return [];
    const rows = await this.#db
      .selectFrom('receipt')
      .select('receipt.id')
      .where('receipt.direction', '=', 'expense')
      .where('receipt.status', 'in', ['needs_review', 'ready'])
      .where('receipt.journal_entry_id', 'is', null)
      .where('receipt.owed_tax_entry_id', 'is', null)
      .where((eb) =>
        eb.exists(eb.selectFrom('receipt_line as l').select('l.receipt_id').whereRef('l.receipt_id', '=', 'receipt.id').where('l.tax_code', 'in', [...taxCodeKeys])),
      )
      .orderBy('receipt.id')
      .execute();
    return rows.map((row) => row.id);
  }

  async linkEntry(id: string, entryId: string, fx?: ReceiptFxSnapshot): Promise<void> {
    try {
      const result = await this.#db
        .updateTable('receipt')
        .set({
          journal_entry_id: entryId,
          ...(fx !== undefined && { fx_vat_rate: fx.vatRate, fx_vat_rate_date: fx.vatRateDate, fx_vat_rate_source: fx.vatRateSource, fx_paid_base_amount: fx.paidBase }),
        })
        .where('id', '=', id)
        .executeTakeFirst();
      if (result.numUpdatedRows === 0n) throw new ReceiptError('not_found', `No receipt ${id}.`);
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async lockForUpdate(id: string): Promise<void> {
    await this.#db.selectFrom('receipt').select('id').where('id', '=', id).forUpdate().execute();
  }

  async supplierNames(input: { readonly direction: ReceiptDirection; readonly excludeReceiptId: string; readonly limit: number }): Promise<readonly SupplierNameRecord[]> {
    const rows = await this.#db
      .selectFrom('receipt')
      .select(['supplier_name', 'supplier_vat_id'])
      .select(sql<string | null>`max(issue_date)`.as('newest_date'))
      .select(sql<Date>`max(created_at)`.as('newest_created'))
      .where('status', 'in', ['booked', 'imported'])
      .where('direction', '=', input.direction)
      .where('id', '<>', input.excludeReceiptId)
      .where('supplier_name', 'is not', null)
      .groupBy(['supplier_name', 'supplier_vat_id'])
      .orderBy(sql`max(issue_date) DESC NULLS LAST`)
      .orderBy(sql`max(created_at) DESC`)
      .limit(input.limit)
      .execute();
    return rows.flatMap((row) => (row.supplier_name === null || row.supplier_name.trim() === '' ? [] : [{ supplierName: row.supplier_name, supplierVatId: row.supplier_vat_id }]));
  }

  async structuredResult(receiptId: string): Promise<unknown | null> {
    const run = await this.#db
      .selectFrom('extraction_run')
      .select(['method', 'result'])
      .where('organization_id', '=', this.#organizationId)
      .where('receipt_id', '=', receiptId)
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    return run?.method === 'structured' ? (run.result ?? null) : null;
  }

  async modelUsageSince(since: Date): Promise<{ runs: number; prompt: number; cached: number; completion: number; reasoning: number }> {
    const row = await this.#db
      .selectFrom('extraction_run')
      .select((eb) => [
        eb.fn.countAll<string>().as('runs'),
        eb.fn.coalesce(eb.fn.sum<string>('tokens_prompt'), sql<string>`0`).as('prompt'),
        eb.fn.coalesce(eb.fn.sum<string>('tokens_cached'), sql<string>`0`).as('cached'),
        eb.fn.coalesce(eb.fn.sum<string>('tokens_completion'), sql<string>`0`).as('completion'),
        eb.fn.coalesce(eb.fn.sum<string>('tokens_reasoning'), sql<string>`0`).as('reasoning'),
      ])
      .where('organization_id', '=', this.#organizationId)
      .where('method', '=', 'model')
      .where('provider_host', 'is not', null)
      .where('created_at', '>=', since)
      .executeTakeFirstOrThrow();
    return { runs: Number(row.runs), prompt: Number(row.prompt), cached: Number(row.cached), completion: Number(row.completion), reasoning: Number(row.reasoning) };
  }

  async addModelRun(run: NewModelRun | NewRulesRun): Promise<void> {
    const byRules = run.method === 'rules';
    const inserted = await this.#db
      .insertInto('extraction_run')
      .values({
        organization_id: this.#organizationId,
        receipt_id: run.receiptId,
        file_id: run.fileId,
        method: byRules ? 'rules' : 'model',
        syntax: null,
        specification: null,
        container: null,
        result: '{}',
        problems: JSON.stringify(run.problems),
        outcome: run.outcome,
        provider: run.method === 'rules' ? null : run.provider,
        model: run.method === 'rules' ? null : run.model,
        model_digest: run.method === 'rules' ? null : run.modelDigest,
        provider_host: run.method === 'rules' ? null : (run.providerHost ?? null),
        tokens_prompt: run.method === 'rules' ? null : (run.tokens?.prompt ?? null),
        tokens_cached: run.method === 'rules' ? null : (run.tokens?.cached ?? null),
        tokens_completion: run.method === 'rules' ? null : (run.tokens?.completion ?? null),
        tokens_reasoning: run.method === 'rules' ? null : (run.tokens?.reasoning ?? null),
        pipeline_version: run.pipelineVersion,
        duration_ms: Math.round(run.durationMs),
        further_file_ids: [...(run.furtherFileIds ?? [])],
        document_ranges: run.method === 'rules' && run.documentRanges !== undefined && run.documentRanges.length >= 2 ? JSON.stringify(run.documentRanges) : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (run.fields.length > 0) {
      await this.#db
        .insertInto('extraction_field')
        .values(
          run.fields.map((field) => ({
            organization_id: this.#organizationId,
            run_id: inserted.id,
            name: field.name,
            value: JSON.stringify(field.value),
            confidence: field.confidence,
            reasons: [...field.reasons],
          })),
        )
        .execute();
    }
  }

  async getFile(receiptId: string, fileId?: string): Promise<FileRecord | undefined> {
    let query = this.#db
      .selectFrom('receipt_file as rf')
      .innerJoin('file as f', (join) => join.onRef('f.id', '=', 'rf.file_id').onRef('f.organization_id', '=', 'rf.organization_id'))
      .selectAll('f')
      .where('rf.receipt_id', '=', receiptId)
      .orderBy('rf.position')
      .limit(1);
    if (fileId !== undefined) query = query.where('f.id', '=', fileId);
    const row = await query.executeTakeFirst();
    return row === undefined ? undefined : toFile(row);
  }

  async getFileById(fileId: string): Promise<{ readonly file: FileRecord; readonly receiptId: string } | undefined> {
    const row = await this.#db
      .selectFrom('receipt_file as rf')
      .innerJoin('file as f', (join) => join.onRef('f.id', '=', 'rf.file_id').onRef('f.organization_id', '=', 'rf.organization_id'))
      .selectAll('f')
      .select('rf.receipt_id')
      .where('f.id', '=', fileId)
      .orderBy('rf.id')
      .executeTakeFirst();
    return row === undefined ? undefined : { file: toFile(row), receiptId: row.receipt_id };
  }

  async extendRetention(receiptId: string, retainUntil: string): Promise<void> {
    await this.#db
      .updateTable('file')
      .set({ retain_until: retainUntil })
      .where('id', 'in', this.#db.selectFrom('receipt_file').select('file_id').where('receipt_id', '=', receiptId))
      .where('retain_until', '<', retainUntil)
      .execute();
  }

  /** Stores the bytes of a document of a series or version as a file row; bytes that exist already stay where they are (`null`, shared). */
  async #insertOwnedFile(file: NewFileRecord): Promise<string | null> {
    const row = await this.#db
      .insertInto('file')
      .values({
        organization_id: this.#organizationId,
        sha256: file.sha256,
        size_bytes: file.size,
        mime_type: file.mimeType,
        original_name: file.originalName,
        storage_key: file.storageKey,
        source: file.source,
        retain_until: file.retainUntil,
      })
      .onConflict((conflict) => conflict.columns(['organization_id', 'sha256']).doNothing())
      .returning('id')
      .executeTakeFirst();
    return row?.id ?? null;
  }

  async createImportedSeries(input: NewImportedSeries): Promise<{ series: ReceiptSeriesRecord; fileShared: boolean }> {
    try {
      let fileId: string | null = null;
      let fileShared = false;
      if (input.file !== undefined) {
        // A file belongs to one receipt or one series: bytes that exist already stay where they are and the series has no file.
        fileId = await this.#insertOwnedFile(input.file);
        fileShared = fileId === null;
      }
      const row = await this.#db
        .insertInto('receipt_series')
        .values({
          organization_id: this.#organizationId,
          name: input.name,
          supplier_name: input.supplierName,
          description: input.description,
          interval_months: input.intervalMonths,
          start_date: input.startDate,
          end_date: input.endDate,
          origin: 'import',
          ...(input.kind !== undefined && input.firstPeriod !== undefined && { kind: input.kind, first_period: input.firstPeriod }),
          file_id: fileId,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return { series: toSeries(row, 0, 0), fileShared };
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async createSeries(input: NewSeries): Promise<ReceiptSeriesRecord> {
    try {
      const row = await this.#db
        .insertInto('receipt_series')
        .values({
          organization_id: this.#organizationId,
          name: input.name,
          supplier_name: input.supplierName,
          description: input.description,
          interval_months: input.intervalMonths,
          start_date: input.startDate,
          end_date: input.endDate,
          origin: 'manual',
          kind: input.kind,
          first_period: input.firstPeriod,
          file_id: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toSeries(row, 0, 0);
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async updateSeries(id: string, patch: SeriesPatch): Promise<void> {
    const values: Updateable<ReceiptSeriesTable> = {};
    if (patch.name !== undefined) values.name = patch.name;
    if (patch.description !== undefined) values.description = patch.description;
    if (patch.supplierName !== undefined) values.supplier_name = patch.supplierName;
    if (patch.endDate !== undefined) values.end_date = patch.endDate;
    if (patch.kind !== undefined) values.kind = patch.kind;
    if (patch.firstPeriod !== undefined) values.first_period = patch.firstPeriod;
    if (Object.keys(values).length === 0) return;
    try {
      const result = await this.#db.updateTable('receipt_series').set(values).where('id', '=', id).executeTakeFirst();
      if (result.numUpdatedRows === 0n) throw new ReceiptError('not_found', `No receipt series ${id}.`);
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async addSeriesVersion(seriesId: string, input: NewSeriesVersion): Promise<{ version: ReceiptSeriesVersionRecord; fileShared: boolean }> {
    try {
      const series = await this.#db.selectFrom('receipt_series').select('id').where('id', '=', seriesId).executeTakeFirst();
      if (series === undefined) throw new ReceiptError('not_found', `No receipt series ${seriesId}.`);
      let fileId: string | null = null;
      let fileShared = false;
      if (input.file !== undefined) {
        fileId = await this.#insertOwnedFile(input.file);
        fileShared = fileId === null;
      }
      const row = await this.#db
        .insertInto('receipt_series_version')
        .values({
          organization_id: this.#organizationId,
          series_id: seriesId,
          valid_from: input.validFrom,
          supplier_name: input.supplierName,
          supplier_vat_id: input.supplierVatId,
          currency: input.currency,
          payment_hints: JSON.stringify(input.paymentHints),
          due_days: input.dueDays,
          file_id: fileId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (input.lines.length > 0) {
        await this.#db
          .insertInto('receipt_series_version_line')
          .values(
            input.lines.map((line, index) => ({
              organization_id: this.#organizationId,
              version_id: row.id,
              position: index + 1,
              description: line.description,
              account_id: line.accountId,
              tax_code: line.taxCodeKey,
              net: line.net,
              tax: line.tax,
            })),
          )
          .execute();
      }
      const version = (await this.#versions(seriesId)).find((candidate) => candidate.id === row.id);
      return { version: version as ReceiptSeriesVersionRecord, fileShared };
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async removeSeriesVersion(seriesId: string, versionId: string): Promise<void> {
    try {
      const version = await this.#db.selectFrom('receipt_series_version').select('id').where('id', '=', versionId).where('series_id', '=', seriesId).executeTakeFirst();
      if (version === undefined) throw new ReceiptError('not_found', `The series has no template version ${versionId}.`);
      await this.#db.deleteFrom('receipt_series_version_line').where('version_id', '=', versionId).execute();
      await this.#db.deleteFrom('receipt_series_version').where('id', '=', versionId).execute();
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async #versions(seriesId: string): Promise<ReceiptSeriesVersionRecord[]> {
    const rows: VersionRow[] = await this.#db.selectFrom('receipt_series_version').selectAll().where('series_id', '=', seriesId).orderBy('valid_from').execute();
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const lines: VersionLineRow[] = await this.#db.selectFrom('receipt_series_version_line').selectAll().where('version_id', 'in', ids).orderBy('position').execute();
    const fileIds = rows.flatMap((row) => (row.file_id === null ? [] : [row.file_id]));
    const files = fileIds.length === 0 ? [] : await this.#db.selectFrom('file').selectAll().where('id', 'in', fileIds).execute();
    const counts = await this.#db
      .selectFrom('receipt')
      .select('series_version_id')
      .select(sql<string>`count(*)`.as('n'))
      .where('series_version_id', 'in', ids)
      .groupBy('series_version_id')
      .execute();
    const countBy = new Map(counts.map((count) => [count.series_version_id, Number(count.n)]));
    return rows.map((row) => {
      const file = row.file_id === null ? undefined : files.find((candidate) => candidate.id === row.file_id);
      return {
        id: row.id,
        validFrom: row.valid_from,
        supplierName: row.supplier_name,
        supplierVatId: row.supplier_vat_id,
        currency: row.currency.trim(),
        paymentHints: (row.payment_hints ?? {}) as PaymentHints,
        dueDays: row.due_days,
        lines: lines
          .filter((line) => line.version_id === row.id)
          .map((line): SeriesVersionLine => ({ position: line.position, description: line.description, accountId: line.account_id, taxCodeKey: line.tax_code, net: line.net, tax: line.tax })),
        file: file === undefined ? null : toFile(file),
        createdAt: row.created_at.toISOString(),
        createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
        receiptCount: countBy.get(row.id) ?? 0,
      };
    });
  }

  async getSeries(id: string): Promise<ReceiptSeriesDetail | undefined> {
    const row = await this.#db.selectFrom('receipt_series').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) return undefined;
    const members = await this.#db
      .selectFrom('receipt')
      .select(['id', 'issue_date', 'gross_total', 'currency', 'status', 'series_period', 'origin', 'journal_entry_id'])
      .select((eb) => eb.exists(eb.selectFrom('receipt_file as rf').select('rf.id').whereRef('rf.receipt_id', '=', 'receipt.id')).as('has_file'))
      .where('series_id', '=', id)
      .orderBy(sql`issue_date NULLS LAST`)
      .orderBy('id')
      .execute();
    const file =
      row.file_id === null ? undefined : await this.#db.selectFrom('file').selectAll().where('id', '=', row.file_id).executeTakeFirst();
    const versions = await this.#versions(id);
    return {
      ...toSeries(row, members.length, versions.length),
      file: file === undefined ? null : toFile(file),
      versions,
      receipts: members.map((member) => ({
        id: member.id,
        issueDate: member.issue_date,
        grossTotal: member.gross_total,
        currency: member.currency === null ? null : member.currency.trim(),
        status: member.status,
        seriesPeriod: member.series_period,
        origin: member.origin,
        hasFile: Boolean(member.has_file),
        hasEntry: member.journal_entry_id !== null,
      })),
    };
  }

  async listSeries(filter: { limit: number; afterId?: string | undefined }): Promise<readonly ReceiptSeriesRecord[]> {
    let query = this.#db.selectFrom('receipt_series').selectAll().orderBy('id').limit(filter.limit);
    if (filter.afterId !== undefined) query = query.where('id', '>', filter.afterId);
    const rows = await query.execute();
    if (rows.length === 0) return [];
    const counts = await this.#db
      .selectFrom('receipt')
      .select('series_id')
      .select(sql<string>`count(*)`.as('n'))
      .where('series_id', 'in', rows.map((row) => row.id))
      .groupBy('series_id')
      .execute();
    const byId = new Map(counts.map((count) => [count.series_id, Number(count.n)]));
    const versionCounts = await this.#db
      .selectFrom('receipt_series_version')
      .select('series_id')
      .select(sql<string>`count(*)`.as('n'))
      .where('series_id', 'in', rows.map((row) => row.id))
      .groupBy('series_id')
      .execute();
    const versionsBy = new Map(versionCounts.map((count) => [count.series_id, Number(count.n)]));
    return rows.map((row) => toSeries(row, byId.get(row.id) ?? 0, versionsBy.get(row.id) ?? 0));
  }

  async lockSeries(id: string): Promise<void> {
    await this.#db.selectFrom('receipt_series').select('id').where('id', '=', id).forUpdate().execute();
  }

  async joinSeries(receiptId: string, seriesId: string): Promise<'joined' | 'already'> {
    try {
      const series = await this.#db.selectFrom('receipt_series').select('id').where('id', '=', seriesId).executeTakeFirst();
      if (series === undefined) throw new ReceiptError('not_found', `No receipt series ${seriesId}.`);
      const receipt = await this.#db.selectFrom('receipt').select(['series_id']).where('id', '=', receiptId).forUpdate().executeTakeFirst();
      if (receipt === undefined) throw new ReceiptError('not_found', `No receipt ${receiptId}.`);
      if (receipt.series_id === seriesId) return 'already';
      if (receipt.series_id !== null) throw new ReceiptError('invalid_input', 'The receipt belongs to another series.');
      await this.#db.updateTable('receipt').set({ series_id: seriesId }).where('id', '=', receiptId).execute();
      return 'joined';
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async getSeriesReceiptForPeriod(seriesId: string, period: string): Promise<ReceiptDetail | undefined> {
    // A period can have two receipts: a rejected one and one that is not (migration 0070); the one that is not rejected comes first.
    const row = await this.#db
      .selectFrom('receipt')
      .select('id')
      .where('series_id', '=', seriesId)
      .where('series_period', '=', period)
      .orderBy(sql`(status = 'rejected')`)
      .orderBy('id')
      .limit(1)
      .executeTakeFirst();
    return row === undefined ? undefined : this.get(row.id);
  }

  async attachFile(receiptId: string, file: NewFileRecord, role: ReceiptFileRole = 'page'): Promise<void> {
    try {
      const stored = await this.#insertOwnedFile(file);
      if (stored === null) {
        const existing = await this.findByContent(file.sha256);
        if (existing === undefined) throw new FileError('file_kind_conflict', 'This file is already stored as a bank statement or another document, so it cannot also be a receipt.');
        throw new ReceiptError('duplicate_file', 'These bytes are stored already.');
      }
      await this.#db
        .insertInto('receipt_file')
        .values({ organization_id: this.#organizationId, receipt_id: receiptId, file_id: stored, position: (await this.#lastPosition(receiptId)) + 1, role })
        .execute();
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async #lastPosition(receiptId: string): Promise<number> {
    const row = await this.#db.selectFrom('receipt_file').select(sql<number | null>`max(position)`.as('last')).where('receipt_id', '=', receiptId).executeTakeFirst();
    return row?.last ?? 0;
  }

  async #filesOf(receiptId: string): Promise<{ id: string; file_id: string; position: number }[]> {
    return this.#db.selectFrom('receipt_file').select(['id', 'file_id', 'position']).where('receipt_id', '=', receiptId).orderBy('position').execute();
  }

  async arrangeFiles(receiptId: string, files: readonly { readonly fileId: string; readonly role: ReceiptFileRole }[]): Promise<void> {
    try {
      const held = await this.#filesOf(receiptId);
      const ids = files.map((file) => file.fileId);
      if (ids.length !== held.length || new Set(ids).size !== ids.length || ids.some((fileId) => !held.some((row) => row.file_id === fileId))) {
        throw new ReceiptError('invalid_input', 'The list must hold every file of the receipt exactly once.');
      }
      // The positions are unique only at the end of the transaction, so files can swap places.
      for (const [index, file] of files.entries()) {
        await this.#db.updateTable('receipt_file').set({ position: index + 1, role: file.role }).where('receipt_id', '=', receiptId).where('file_id', '=', file.fileId).execute();
      }
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async moveFiles(input: {
    readonly fromReceiptId: string;
    readonly toReceiptId: string;
    readonly files: readonly { readonly fileId: string; readonly role: ReceiptFileRole; readonly joinInto?: PageRange | null | undefined }[];
  }): Promise<void> {
    try {
      if (input.fromReceiptId === input.toReceiptId) throw new ReceiptError('invalid_input', 'The files already belong to this receipt.');
      const held = await this.#filesOf(input.fromReceiptId);
      if (input.files.some((file) => !held.some((row) => row.file_id === file.fileId))) throw new ReceiptError('invalid_input', 'A file does not belong to the receipt it is taken from.');
      const joined = input.files.filter((file) => file.joinInto !== undefined);
      const targetHeld = await this.#filesOf(input.toReceiptId);
      if (targetHeld.length + input.files.length - joined.length > MAX_RECEIPT_FILES) {
        throw new ReceiptError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files.`);
      }
      let position = await this.#lastPosition(input.toReceiptId);
      for (const file of input.files) {
        if (file.joinInto !== undefined) {
          // Touching ranges of one file: the link of the source goes, the link of the target takes the joined range (ADR-0066 section 2).
          const own = targetHeld.find((row) => row.file_id === file.fileId);
          if (own === undefined) throw new ReceiptError('invalid_input', 'The receipt holds no link of this file to join.');
          await this.#db.deleteFrom('receipt_file').where('receipt_id', '=', input.fromReceiptId).where('file_id', '=', file.fileId).execute();
          await this.#db
            .updateTable('receipt_file')
            .set(file.joinInto === null ? { page_from: null, page_to: null } : { page_from: file.joinInto.pageFrom, page_to: file.joinInto.pageTo })
            .where('id', '=', own.id)
            .execute();
          continue;
        }
        position += 1;
        await this.#db.updateTable('receipt_file').set({ receipt_id: input.toReceiptId, position, role: file.role }).where('receipt_id', '=', input.fromReceiptId).where('file_id', '=', file.fileId).execute();
      }
      // The files that stay are numbered from 1 again.
      const moved = new Set(input.files.map((file) => file.fileId));
      for (const [index, row] of held.filter((candidate) => !moved.has(candidate.file_id)).entries()) {
        if (row.position !== index + 1) await this.#db.updateTable('receipt_file').set({ position: index + 1 }).where('id', '=', row.id).execute();
      }
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async setFileRange(receiptId: string, fileId: string, range: PageRange | null): Promise<void> {
    try {
      const updated = await this.#db
        .updateTable('receipt_file')
        .set(range === null ? { page_from: null, page_to: null } : { page_from: range.pageFrom, page_to: range.pageTo })
        .where('receipt_id', '=', receiptId)
        .where('file_id', '=', fileId)
        .returning('id')
        .executeTakeFirst();
      if (updated === undefined) throw new ReceiptError('file_not_found', 'The receipt has no such file.');
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async linkFile(receiptId: string, fileId: string, range: PageRange, role: ReceiptFileRole = 'page'): Promise<void> {
    try {
      if ((await this.#filesOf(receiptId)).length >= MAX_RECEIPT_FILES) throw new ReceiptError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files.`);
      await this.#db
        .insertInto('receipt_file')
        .values({ organization_id: this.#organizationId, receipt_id: receiptId, file_id: fileId, position: (await this.#lastPosition(receiptId)) + 1, role, page_from: range.pageFrom, page_to: range.pageTo })
        .execute();
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async createEmptyReceipt(input: { readonly kind: ReceiptKind; readonly direction: ReceiptDirection }): Promise<string> {
    try {
      const receipt = await this.#db
        .insertInto('receipt')
        .values({ organization_id: this.#organizationId, kind: input.kind, direction: input.direction, payment_hints: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow();
      return receipt.id;
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async markMerged(receiptId: string, intoReceiptId: string, reason: string): Promise<void> {
    try {
      const row = await this.#db.selectFrom('receipt').select(['status', 'merged_into_id']).where('id', '=', receiptId).executeTakeFirst();
      if (row === undefined) throw new ReceiptError('not_found', `No receipt ${receiptId}.`);
      if (row.merged_into_id !== null) throw new ReceiptError('merged_receipt', 'This receipt was merged already.');
      await this.#db
        .updateTable('receipt')
        .set(row.status === 'rejected' ? { merged_into_id: intoReceiptId } : { status: 'rejected', rejected_reason: reason, reviewed_at: null, reviewed_by_actor_type: null, reviewed_by_actor_id: null, merged_into_id: intoReceiptId })
        .where('id', '=', receiptId)
        .execute();
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async assignToSeries(input: { receiptId: string; seriesId: string; period: string; versionId: string }): Promise<void> {
    try {
      const result = await this.#db
        .updateTable('receipt')
        .set({ series_id: input.seriesId, series_period: input.period, series_version_id: input.versionId })
        .where('id', '=', input.receiptId)
        .executeTakeFirst();
      if (result.numUpdatedRows === 0n) throw new ReceiptError('not_found', `No receipt ${input.receiptId}.`);
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async listSeriesPeriodReceipts(): Promise<readonly SeriesPeriodReceipt[]> {
    const rows = await this.#db
      .selectFrom('receipt')
      .select(['id', 'series_id', 'series_period', 'due_date', 'gross_total', 'currency', 'status'])
      .select((eb) => eb.exists(eb.selectFrom('receipt_file as rf').select('rf.id').whereRef('rf.receipt_id', '=', 'receipt.id')).as('has_file'))
      .where('series_period', 'is not', null)
      .orderBy('series_id')
      .orderBy('series_period')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      seriesId: row.series_id as string,
      period: row.series_period as string,
      dueDate: row.due_date,
      grossTotal: row.gross_total,
      currency: row.currency === null ? null : row.currency.trim(),
      status: row.status,
      hasFile: Boolean(row.has_file),
    }));
  }

  async createSeriesReceipt(input: NewSeriesReceipt): Promise<ReceiptDetail> {
    try {
      const receipt = await this.#db
        .insertInto('receipt')
        .values({
          organization_id: this.#organizationId,
          origin: 'series',
          kind: 'invoice',
          supplier_name: input.supplierName,
          supplier_vat_id: input.supplierVatId,
          issue_date: input.issueDate,
          due_date: input.dueDate,
          currency: input.currency,
          net_total: input.netTotal,
          tax_total: input.taxTotal,
          gross_total: input.grossTotal,
          payment_hints: JSON.stringify(input.paymentHints),
          series_id: input.seriesId,
          series_period: input.period,
          series_version_id: input.versionId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (input.lines.length > 0) {
        await this.#db
          .insertInto('receipt_line')
          .values(
            input.lines.map((line, index) => ({
              organization_id: this.#organizationId,
              receipt_id: receipt.id,
              position: index + 1,
              description: line.description,
              account_id: line.accountId,
              tax_code: line.taxCodeKey,
              net: line.net,
              tax: line.tax,
            })),
          )
          .execute();
      }
      await this.setStatus(receipt.id, { status: 'needs_review', reviewedBy: null, rejectedReason: null });
      return (await this.get(receipt.id)) as ReceiptDetail;
    } catch (error) {
      throw translateReceiptDbError(error);
    }
  }

  async getSeriesFile(seriesId: string, versionId?: string): Promise<FileRecord | undefined> {
    if (versionId !== undefined) {
      const row = await this.#db
        .selectFrom('receipt_series_version as v')
        .innerJoin('file as f', (join) => join.onRef('f.id', '=', 'v.file_id').onRef('f.organization_id', '=', 'v.organization_id'))
        .selectAll('f')
        .where('v.series_id', '=', seriesId)
        .where('v.id', '=', versionId)
        .executeTakeFirst();
      return row === undefined ? undefined : toFile(row);
    }
    const own = await this.#db
      .selectFrom('receipt_series as s')
      .innerJoin('file as f', (join) => join.onRef('f.id', '=', 's.file_id').onRef('f.organization_id', '=', 's.organization_id'))
      .selectAll('f')
      .where('s.id', '=', seriesId)
      .executeTakeFirst();
    if (own !== undefined) return toFile(own);
    const newest = await this.#db
      .selectFrom('receipt_series_version as v')
      .innerJoin('file as f', (join) => join.onRef('f.id', '=', 'v.file_id').onRef('f.organization_id', '=', 'v.organization_id'))
      .selectAll('f')
      .where('v.series_id', '=', seriesId)
      .orderBy('v.valid_from', 'desc')
      .limit(1)
      .executeTakeFirst();
    return newest === undefined ? undefined : toFile(newest);
  }

  async extendSeriesRetention(seriesId: string, retainUntil: string): Promise<void> {
    await this.#db
      .updateTable('file')
      .set({ retain_until: retainUntil })
      .where((eb) =>
        eb.or([
          eb('id', 'in', this.#db.selectFrom('receipt_series').select('file_id').where('id', '=', seriesId).where('file_id', 'is not', null)),
          eb('id', 'in', this.#db.selectFrom('receipt_series_version').select('file_id').where('series_id', '=', seriesId).where('file_id', 'is not', null)),
        ]),
      )
      .where('retain_until', '<', retainUntil)
      .execute();
  }
}

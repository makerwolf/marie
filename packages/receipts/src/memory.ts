import { randomUUID } from 'node:crypto';
import type { InMemoryLedgerRepository } from '@marie/ledger';
import {
  ReceiptError,
  type ActorRef,
  type FileRecord,
  type ExtractionSummary,
  type NewExtractionRun,
  type NewModelRun,
  type NewFileRecord,
  type ReceiptProposal,
  type NewImportedReceipt,
  type NewImportedSeries,
  type ReceiptSeriesDetail,
  type ReceiptSeriesRecord,
  type NewReceiptLine,
  type ReceiptDetail,
  type ReceiptEntryRef,
  type ReceiptFilter,
  type ReceiptFxSnapshot,
  type ReceiptPatch,
  type ReceiptRecord,
  type ReceiptRepository,
  type ReceiptStatus,
  type ReceiptKind,
  type ReceiptLineRecord,
} from './repository.js';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface StoredSeries {
  record: Omit<ReceiptSeriesRecord, 'receiptCount'>;
  fileId: string | null;
}

interface Stored {
  record: Mutable<ReceiptRecord>;
  fileIds: string[];
  lines: ReceiptLineRecord[];
  extraction: ExtractionSummary | null;
}

/**
 * Receipts over plain arrays for fast unit tests and demos. It applies the same
 * rules as the database (a booked receipt and one with a booking draft are
 * frozen; the status follows the entry) but has no transactions and no tenants.
 *
 * In the database a trigger moves the receipt along with its entry (posting an
 * entry books the receipt; discarding the draft or reversing the posted entry
 * releases it). Here the same rules are applied when the receipt is read, given
 * the ledger repository that holds the entries: the state cannot drift, because
 * it is derived each time.
 */
export class InMemoryReceiptRepository implements ReceiptRepository {
  readonly #receipts: Stored[] = [];
  readonly #files = new Map<string, FileRecord>();
  readonly #series: StoredSeries[] = [];
  readonly #ledger: InMemoryLedgerRepository | undefined;
  /** Who created what; tests set it. The database takes it from the transaction. */
  actor: ActorRef = { type: 'user', id: 'in-memory-user' };

  constructor(ledger?: InMemoryLedgerRepository) {
    this.#ledger = ledger;
  }

  async #sync(stored: Stored): Promise<void> {
    const record = stored.record;
    if (this.#ledger === undefined || record.journalEntryId === null) return;
    const entry = await this.#ledger.getEntry(record.journalEntryId);
    if (entry === undefined) {
      record.journalEntryId = null; // the draft was discarded
      record.fx = null;
      return;
    }
    if (entry.status !== 'posted') return;
    const entries = await this.#ledger.listEntries({ limit: Number.MAX_SAFE_INTEGER });
    const reversed = entries.some((other) => other.reversesEntryId === entry.id && other.status === 'posted');
    if (reversed) {
      record.status = 'ready';
      record.journalEntryId = null;
      record.fx = null;
    } else {
      record.status = 'booked';
    }
  }

  async #find(id: string): Promise<Stored | undefined> {
    const stored = this.#receipts.find((candidate) => candidate.record.id === id);
    if (stored !== undefined) await this.#sync(stored);
    return stored;
  }

  async #entriesOf(id: string): Promise<ReceiptEntryRef[]> {
    if (this.#ledger === undefined) return [];
    const result: ReceiptEntryRef[] = [];
    for (const summary of await this.#ledger.listEntries({ limit: Number.MAX_SAFE_INTEGER })) {
      const entry = await this.#ledger.getEntry(summary.id);
      if (entry?.lines.some((line) => line.receiptId === id)) {
        result.push({ id: entry.id, entryDate: entry.entryDate, status: entry.status, sequenceNo: entry.sequenceNo, reversesEntryId: entry.reversesEntryId });
      }
    }
    return result;
  }

  async #detail(stored: Stored): Promise<ReceiptDetail> {
    return {
      ...stored.record,
      files: stored.fileIds.map((fileId) => this.#files.get(fileId) as FileRecord),
      lines: stored.lines,
      entries: await this.#entriesOf(stored.record.id),
      extraction: stored.extraction,
    };
  }

  #require(stored: Stored | undefined, id: string): Stored {
    if (stored === undefined) throw new ReceiptError('not_found', `No receipt ${id}.`);
    return stored;
  }

  #assertNotFrozen(stored: Stored): void {
    if (stored.record.status === 'imported') throw new ReceiptError('frozen', 'An imported receipt cannot be changed.');
    if (stored.record.status === 'booked' || stored.record.journalEntryId !== null) {
      throw new ReceiptError('frozen', 'The receipt is booked or has a booking draft; discard the draft (or reverse the entry) before changing it.');
    }
  }

  async findByContent(sha256: string): Promise<ReceiptDetail | undefined> {
    const file = [...this.#files.values()].find((candidate) => candidate.sha256 === sha256);
    if (file === undefined) return undefined;
    const stored = this.#receipts.find((candidate) => candidate.fileIds.includes(file.id));
    if (stored === undefined) return undefined;
    await this.#sync(stored);
    return this.#detail(stored);
  }

  async createFromFile(input: { file: NewFileRecord; kind: ReceiptKind; proposal?: ReceiptProposal | undefined; extraction?: NewExtractionRun | undefined }): Promise<{ receipt: ReceiptDetail; duplicate: boolean }> {
    const existing = await this.findByContent(input.file.sha256);
    if (existing !== undefined) return { receipt: existing, duplicate: true };
    const file: FileRecord = { ...input.file, id: randomUUID(), createdAt: new Date().toISOString(), createdBy: this.actor };
    this.#files.set(file.id, file);
    const stored: Stored = {
      record: {
        id: randomUUID(),
        status: 'inbox',
        origin: 'capture',
        kind: input.kind,
        supplierName: null,
        supplierVatId: null,
        documentNumber: null,
        issueDate: null,
        serviceDateFrom: null,
        serviceDateTo: null,
        dueDate: null,
        currency: null,
        netTotal: null,
        taxTotal: null,
        grossTotal: null,
        paymentHints: {},
        rejectedReason: null,
        reviewedAt: null,
        reviewedBy: null,
        createdAt: new Date().toISOString(),
        createdBy: this.actor,
        journalEntryId: null,
        fx: null,
        series: null,
      },
      fileIds: [file.id],
      lines: [],
      extraction:
        input.extraction === undefined
          ? null
          : {
              method: input.extraction.method,
              syntax: input.extraction.syntax,
              specification: input.extraction.specification,
              container: input.extraction.container,
              problems: input.extraction.problems,
              createdAt: new Date().toISOString(),
            },
    };
    if (input.proposal !== undefined) {
      Object.assign(stored.record, Object.fromEntries(Object.entries(input.proposal.patch).filter(([, value]) => value !== undefined)));
      stored.lines = input.proposal.lines.map((line, index) => ({ position: index + 1, ...line, rateBpSnapshot: null, importedAsset: false }));
      stored.record.status = 'needs_review';
    }
    this.#receipts.push(stored);
    return { receipt: await this.#detail(stored), duplicate: false };
  }

  async createImported(input: NewImportedReceipt): Promise<{ receipt: ReceiptDetail; fileShared: boolean }> {
    let fileId: string | undefined;
    let fileShared = false;
    if (input.file !== undefined) {
      if ([...this.#files.values()].some((candidate) => candidate.sha256 === input.file?.sha256)) {
        fileShared = true;
      } else {
        const file: FileRecord = { ...input.file, id: randomUUID(), createdAt: new Date().toISOString(), createdBy: this.actor };
        this.#files.set(file.id, file);
        fileId = file.id;
      }
    }
    const stored: Stored = {
      record: {
        id: randomUUID(),
        status: input.frozen === false ? 'needs_review' : 'imported',
        origin: 'import',
        kind: input.kind,
        supplierName: input.supplierName,
        supplierVatId: input.supplierVatId,
        documentNumber: input.documentNumber,
        issueDate: input.issueDate,
        serviceDateFrom: input.serviceDateFrom ?? null,
        serviceDateTo: input.serviceDateTo ?? null,
        dueDate: input.dueDate,
        currency: input.currency,
        netTotal: input.netTotal,
        taxTotal: input.taxTotal,
        grossTotal: input.grossTotal,
        paymentHints: input.paymentHints,
        rejectedReason: null,
        reviewedAt: null,
        reviewedBy: null,
        createdAt: new Date().toISOString(),
        createdBy: this.actor,
        journalEntryId: null,
        fx: null,
        series: null,
      },
      fileIds: fileId === undefined ? [] : [fileId],
      extraction: null,
      lines: input.lines.map((line, index) => ({ position: index + 1, description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey ?? null, net: line.net, tax: line.tax, rateBpSnapshot: line.rateBp, asset: null, importedAsset: line.importedAsset === true })),
    };
    this.#receipts.push(stored);
    return { receipt: await this.#detail(stored), fileShared };
  }

  async get(id: string): Promise<ReceiptDetail | undefined> {
    const stored = await this.#find(id);
    return stored === undefined ? undefined : this.#detail(stored);
  }

  async countByStatus(): Promise<Readonly<Partial<Record<ReceiptStatus, number>>>> {
    for (const stored of this.#receipts) await this.#sync(stored);
    const counts: Partial<Record<ReceiptStatus, number>> = {};
    for (const stored of this.#receipts) counts[stored.record.status] = (counts[stored.record.status] ?? 0) + 1;
    return counts;
  }

  async list(filter: ReceiptFilter): Promise<readonly ReceiptRecord[]> {
    for (const stored of this.#receipts) await this.#sync(stored);
    const ordered = filter.order === 'newest' ? [...this.#receipts].reverse() : this.#receipts;
    const start = filter.afterId === undefined ? 0 : ordered.findIndex((candidate) => candidate.record.id === filter.afterId) + 1;
    return ordered
      .slice(start)
      .filter((stored) => filter.status === undefined || stored.record.status === filter.status)
      .slice(0, filter.limit)
      .map((stored) => ({ ...stored.record }));
  }

  async updateHeader(id: string, patch: ReceiptPatch): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    this.#assertNotFrozen(stored);
    const record = stored.record;
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (key === 'paymentHints') record.paymentHints = value as ReceiptRecord['paymentHints'];
      else (record as unknown as Record<string, unknown>)[key] = value;
    }
  }

  async replaceLines(id: string, lines: readonly NewReceiptLine[]): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    this.#assertNotFrozen(stored);
    const before = stored.lines;
    stored.lines = lines.map((line, index) => ({ position: index + 1, ...line, rateBpSnapshot: null, importedAsset: before[index]?.importedAsset === true }));
  }

  async setStatus(
    id: string,
    change: { status: Extract<ReceiptStatus, 'inbox' | 'needs_review' | 'ready' | 'rejected'>; reviewedBy: ActorRef | null; rejectedReason: string | null },
  ): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    // A receipt with a booking draft stays `ready`; only its entry moves it on.
    if (stored.record.status === 'imported') throw new ReceiptError('frozen', 'An imported receipt cannot be changed.');
    if (stored.record.status === 'booked' || stored.record.journalEntryId !== null) {
      throw new ReceiptError('frozen', 'The receipt is booked or has a booking draft; discard the draft (or reverse the entry) before changing it.');
    }
    stored.record.status = change.status;
    stored.record.reviewedBy = change.reviewedBy;
    stored.record.reviewedAt = change.reviewedBy === null ? null : new Date().toISOString();
    stored.record.rejectedReason = change.rejectedReason;
  }

  async snapshotRates(id: string, rates: readonly number[]): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    this.#assertNotFrozen(stored);
    stored.lines = stored.lines.map((line, index) => ({ ...line, rateBpSnapshot: rates[index] ?? null }));
  }

  async linkEntry(id: string, entryId: string, fx?: ReceiptFxSnapshot): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    this.#assertNotFrozen(stored);
    if (stored.record.status !== 'ready') throw new ReceiptError('wrong_status', 'Only a ready receipt can be linked to an entry.');
    stored.record.journalEntryId = entryId;
    stored.record.fx = fx ?? null;
  }

  async getFile(receiptId: string, fileId?: string): Promise<FileRecord | undefined> {
    const stored = this.#receipts.find((candidate) => candidate.record.id === receiptId);
    const wanted = fileId ?? stored?.fileIds[0];
    if (stored === undefined || wanted === undefined || !stored.fileIds.includes(wanted)) return undefined;
    return this.#files.get(wanted);
  }

  async getFileById(fileId: string): Promise<{ readonly file: FileRecord; readonly receiptId: string } | undefined> {
    const file = this.#files.get(fileId);
    const stored = this.#receipts.find((candidate) => candidate.fileIds.includes(fileId));
    return file === undefined || stored === undefined ? undefined : { file, receiptId: stored.record.id };
  }

  async lockForUpdate(): Promise<void> {
    // no transactions, no concurrent writers
  }

  async addModelRun(run: NewModelRun): Promise<void> {
    const stored = this.#require(await this.#find(run.receiptId), run.receiptId);
    if (!stored.fileIds.includes(run.fileId)) throw new ReceiptError('file_not_found', 'No such file.');
    stored.extraction = {
      method: 'model',
      outcome: run.outcome,
      provider: run.provider,
      model: run.model,
      modelDigest: run.modelDigest,
      pipelineVersion: run.pipelineVersion,
      durationMs: run.durationMs,
      problems: run.problems,
      fields: run.fields.map((field) => ({ ...field, reasons: [...field.reasons] })),
      createdAt: new Date().toISOString(),
    };
  }

  async extendRetention(receiptId: string, retainUntil: string): Promise<void> {
    const stored = this.#receipts.find((candidate) => candidate.record.id === receiptId);
    for (const fileId of stored?.fileIds ?? []) {
      const file = this.#files.get(fileId);
      if (file !== undefined && file.retainUntil < retainUntil) this.#files.set(fileId, { ...file, retainUntil });
    }
  }
  #seriesRecord(stored: StoredSeries): ReceiptSeriesRecord {
    return { ...stored.record, receiptCount: this.#receipts.filter((candidate) => candidate.record.series?.id === stored.record.id).length };
  }

  async createImportedSeries(input: NewImportedSeries): Promise<{ series: ReceiptSeriesRecord; fileShared: boolean }> {
    let fileId: string | null = null;
    let fileShared = false;
    if (input.file !== undefined) {
      if ([...this.#files.values()].some((candidate) => candidate.sha256 === input.file?.sha256)) {
        fileShared = true;
      } else {
        const file: FileRecord = { ...input.file, id: randomUUID(), createdAt: new Date().toISOString(), createdBy: this.actor };
        this.#files.set(file.id, file);
        fileId = file.id;
      }
    }
    const stored: StoredSeries = {
      record: {
        id: randomUUID(),
        name: input.name,
        supplierName: input.supplierName,
        description: input.description,
        intervalMonths: input.intervalMonths,
        startDate: input.startDate,
        endDate: input.endDate,
        origin: 'import',
        createdAt: new Date().toISOString(),
      },
      fileId,
    };
    this.#series.push(stored);
    return { series: this.#seriesRecord(stored), fileShared };
  }

  async getSeries(id: string): Promise<ReceiptSeriesDetail | undefined> {
    const stored = this.#series.find((candidate) => candidate.record.id === id);
    if (stored === undefined) return undefined;
    const members = this.#receipts.filter((candidate) => candidate.record.series?.id === id);
    for (const member of members) await this.#sync(member);
    const receipts = members
      .map((member) => ({ id: member.record.id, issueDate: member.record.issueDate, grossTotal: member.record.grossTotal, currency: member.record.currency, status: member.record.status }))
      .sort((a, b) => (a.issueDate ?? '9999-12-31').localeCompare(b.issueDate ?? '9999-12-31') || a.id.localeCompare(b.id));
    return { ...this.#seriesRecord(stored), file: stored.fileId === null ? null : (this.#files.get(stored.fileId) ?? null), receipts };
  }

  async listSeries(filter: { limit: number; afterId?: string | undefined }): Promise<readonly ReceiptSeriesRecord[]> {
    const start = filter.afterId === undefined ? 0 : this.#series.findIndex((candidate) => candidate.record.id === filter.afterId) + 1;
    return this.#series.slice(start, start + filter.limit).map((stored) => this.#seriesRecord(stored));
  }

  async joinSeries(receiptId: string, seriesId: string): Promise<'joined' | 'already'> {
    const stored = this.#require(await this.#find(receiptId), receiptId);
    const series = this.#series.find((candidate) => candidate.record.id === seriesId);
    if (series === undefined) throw new ReceiptError('not_found', `No receipt series ${seriesId}.`);
    if (stored.record.series?.id === seriesId) return 'already';
    if (stored.record.series !== null) throw new ReceiptError('invalid_input', 'The receipt belongs to another series.');
    if (stored.record.origin !== 'import') throw new ReceiptError('invalid_input', 'Only a receipt that an import made joins a receipt series.');
    stored.record.series = { id: series.record.id, name: series.record.name };
    return 'joined';
  }

  async getSeriesFile(seriesId: string): Promise<FileRecord | undefined> {
    const stored = this.#series.find((candidate) => candidate.record.id === seriesId);
    return stored?.fileId === null || stored === undefined ? undefined : this.#files.get(stored.fileId as string);
  }
}

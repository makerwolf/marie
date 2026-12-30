import { randomUUID } from 'node:crypto';
import { InMemoryRecordNotes, searchAmountOf } from '@marie/core';
import { DUPLICATE_CANDIDATE_LIMIT, normalizeDocumentNumber, type DuplicateCandidate, type DuplicateSubject } from './duplicates.js';
import { LedgerError, type InMemoryLedgerRepository } from '@marie/ledger';
import {
  ReceiptError,
  type ActorRef,
  type FileRecord,
  type ReceiptFileRecord,
  type ReceiptFileRole,
  type PageRange,
  MAX_RECEIPT_FILES,
  type ExtractionSummary,
  type RunTokens,
  type NewExtractionRun,
  type NewModelRun,
  type NewRulesRun,
  type SupplierNameRecord,
  type NewFileRecord,
  type ReceiptProposal,
  type NewImportedReceipt,
  type NewImportedSeries,
  type NewSeries,
  type NewSeriesReceipt,
  type NewSeriesVersion,
  type PaymentHints,
  type ReceiptSeriesVersionRecord,
  type SeriesPatch,
  type SeriesVersionLine,
  type ReceiptSeriesDetail,
  type ReceiptSeriesRecord,
  type SeriesPeriodReceipt,
  type NewReceiptLine,
  type ReceiptDetail,
  type ReceiptEntryRef,
  type ReceiptDateField,
  type ReceiptFilter,
  type ReceiptFilterCounts,
  type ReceiptFxSnapshot,
  type ReceiptPatch,
  type ReceiptRecord,
  documentLines,
  receiptPaidTotal,
  type ReceiptRepository,
  type ReceiptStatus,
  type ReceiptDirection,
  type ReceiptKind,
  type ReceiptLineRecord,
  type ExtractionHintUse,
  type IncomeReceiptTurnover,
  type IncomeReceiptTurnoverRow,
  type WaitingReceipt,
} from './repository.js';
import { pickHistory, type SupplierHistoryReceipt, type SupplierKey } from './supplier-history.js';

/** Folded for the search as PostgreSQL's `unaccent` and `ILIKE` compare: no case, no accents, ß as ss. */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/gu, 'ss');

/** Every word of the search occurs in the supplier, the document number, a line or the note; a word that reads as an amount also matches the gross total. */
function matchesSearch(record: Pick<ReceiptRecord, 'supplierName' | 'documentNumber' | 'grossTotal'>, lines: readonly ReceiptLineRecord[], note: string | null, search: string): boolean {
  const words = search.split(/\s+/u).filter((word) => word !== '');
  if (words.length === 0) return true;
  const texts = [record.supplierName ?? '', record.documentNumber ?? '', ...lines.map((line) => line.description), note ?? ''].map(fold);
  return words.every((word) => {
    const amount = searchAmountOf(word);
    return (amount !== undefined && record.grossTotal !== null && Math.abs(record.grossTotal) === amount) || texts.some((text) => text.includes(fold(word)));
  });
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface StoredVersion {
  id: string;
  validFrom: string;
  supplierName: string | null;
  supplierVatId: string | null;
  currency: string;
  paymentHints: PaymentHints;
  dueDays: number;
  lines: SeriesVersionLine[];
  fileId: string | null;
  createdAt: string;
  createdBy: ActorRef;
}

interface StoredSeries {
  record: Mutable<Omit<ReceiptSeriesRecord, 'receiptCount' | 'versionCount'>>;
  fileId: string | null;
  versions: StoredVersion[];
}

const hasBookingDraft = (record: { readonly status: ReceiptStatus; readonly journalEntryId: string | null }): boolean => record.status === 'ready' && record.journalEntryId !== null;

interface Stored {
  record: Mutable<Omit<ReceiptRecord, 'paidTotal'>>;
  /** The period and the template version of a receipt a series made (ADR-0044). */
  seriesPeriod?: string;
  seriesVersionId?: string;
  fileIds: string[];
  /** The receipt that took the files of this rejected one (ADR-0065). */
  mergedIntoId?: string;
  lines: ReceiptLineRecord[];
  extraction: ExtractionSummary | null;
  /** Of the latest run when it is a run of the rules that stands in for a billed model: what was billed (the columns a model run has too). */
  rulesBilled?: { readonly providerHost: string; readonly tokens: RunTokens | null; readonly createdAt: string } | undefined;
  /** The parsed e-invoice of the structured run, as PostgreSQL keeps it (JSON). */
  structuredResult?: unknown;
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
  /** Role and lateness of each file on the receipt that holds it (the table `receipt_file`). */
  readonly #fileMeta = new Map<string, { role: ReceiptFileRole; addedLate: boolean; addedAt: string }>();
  /** The pages of a file that belong to a receipt (the table `receipt_file`, ADR-0066), by `receiptId|fileId`; a link without an entry is the whole file. */
  readonly #ranges = new Map<string, PageRange>();
  readonly #series: StoredSeries[] = [];
  readonly #ledger: InMemoryLedgerRepository | undefined;
  /** Who created what; tests set it. The database takes it from the transaction. */
  actor: ActorRef = { type: 'user', id: 'in-memory-user' };

  readonly notes = new InMemoryRecordNotes();

  constructor(ledger?: InMemoryLedgerRepository) {
    this.#ledger = ledger;
    ledger?.useReceiptNotes(this.notes);
    // the twin of the trigger of migration 0113
    ledger?.addReversalGuard(async (entry) => {
      for (const stored of this.#receipts) {
        if (stored.record.owedTaxEntryId !== entry.id) continue;
        await this.#sync(stored);
        if (stored.record.journalEntryId !== null) {
          throw new LedgerError('owed_tax_in_use', 'The receipt of this tax has a booking of its payment; reverse or discard that one first.');
        }
      }
    });
  }

  async #sync(stored: Stored): Promise<void> {
    const record = stored.record;
    if (this.#ledger === undefined) return;
    if (record.owedTaxEntryId !== null && (await this.#reversed(record.owedTaxEntryId))) record.owedTaxEntryId = null;
    if (record.journalEntryId === null) return;
    const entry = await this.#ledger.getEntry(record.journalEntryId);
    if (entry === undefined) {
      record.journalEntryId = null; // the draft was discarded
      record.fx = null;
      return;
    }
    if (entry.status !== 'posted') return;
    if (await this.#reversed(entry.id)) {
      record.status = 'ready';
      record.journalEntryId = null;
      record.fx = null;
    } else {
      record.status = 'booked';
    }
  }

  async #reversed(entryId: string): Promise<boolean> {
    const entries = await (this.#ledger as InMemoryLedgerRepository).listEntries({ limit: Number.MAX_SAFE_INTEGER });
    return entries.some((other) => other.reversesEntryId === entryId && other.status === 'posted');
  }

  async #find(id: string): Promise<Stored | undefined> {
    const stored = this.#receipts.find((candidate) => candidate.record.id === id);
    if (stored !== undefined) await this.#sync(stored);
    return stored;
  }

  async #entriesOf(id: string): Promise<ReceiptEntryRef[]> {
    if (this.#ledger === undefined) return [];
    const result: ReceiptEntryRef[] = [];
    const payable = new Set((await this.#ledger.listAccounts({ activeOnly: false })).filter((account) => account.systemRole === 'vat_payable').map((account) => account.id));
    for (const summary of await this.#ledger.listEntries({ limit: Number.MAX_SAFE_INTEGER })) {
      const entry = await this.#ledger.getEntry(summary.id);
      if (entry?.lines.some((line) => line.receiptId === id)) {
        result.push({ id: entry.id, entryDate: entry.entryDate, status: entry.status, sequenceNo: entry.sequenceNo, reversesEntryId: entry.reversesEntryId, owedTax: entry.sourceType === 'receipt' && entry.lines.some((line) => line.tax !== undefined && payable.has(line.accountId)) });
      }
    }
    return result;
  }

  /** The record as it is read: with what the payment moves, computed from the lines. */
  #record(stored: Stored): ReceiptRecord {
    return { ...stored.record, paidTotal: receiptPaidTotal({ grossTotal: stored.record.grossTotal, lines: stored.lines }) };
  }

  async #detail(stored: Stored): Promise<ReceiptDetail> {
    return {
      ...this.#record(stored),
      mergedIntoId: stored.mergedIntoId ?? null,
      files: stored.fileIds.map((fileId): ReceiptFileRecord => {
        const range = this.#ranges.get(`${stored.record.id}|${fileId}`);
        return { ...(this.#files.get(fileId) as FileRecord), ...(this.#fileMeta.get(fileId) as { role: ReceiptFileRole; addedLate: boolean; addedAt: string }), pageFrom: range?.pageFrom ?? null, pageTo: range?.pageTo ?? null };
      }),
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
    if (stored.record.status === 'booked' || stored.record.journalEntryId !== null || stored.record.owedTaxEntryId !== null) {
      throw new ReceiptError('frozen', 'The receipt is booked, has a booking draft or has its tax booked; discard the draft (or reverse the entry) before changing it.');
    }
  }

  async findByContent(sha256: string): Promise<ReceiptDetail | undefined> {
    return (await this.findAllByContent(sha256))[0];
  }

  async findAllByContent(sha256: string): Promise<readonly ReceiptDetail[]> {
    const file = [...this.#files.values()].find((candidate) => candidate.sha256 === sha256);
    if (file === undefined) return [];
    const found: ReceiptDetail[] = [];
    for (const stored of this.#receipts.filter((candidate) => candidate.fileIds.includes(file.id))) {
      await this.#sync(stored);
      found.push(await this.#detail(stored));
    }
    return found;
  }

  async createFromFile(input: { file: NewFileRecord; kind: ReceiptKind; direction?: ReceiptDirection | undefined; proposal?: ReceiptProposal | undefined; extraction?: NewExtractionRun | undefined }): Promise<{ receipt: ReceiptDetail; duplicate: boolean }> {
    const existing = await this.findByContent(input.file.sha256);
    if (existing !== undefined) return { receipt: existing, duplicate: true };
    const file: FileRecord = { ...input.file, id: randomUUID(), createdAt: new Date().toISOString(), createdBy: this.actor };
    this.#files.set(file.id, file);
    this.#fileMeta.set(file.id, { role: 'page', addedLate: false, addedAt: new Date().toISOString() });
    const stored: Stored = {
      record: {
        id: randomUUID(),
        status: 'inbox',
        origin: 'capture',
        kind: input.kind,
        direction: input.direction ?? 'expense',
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
        statedTaxBase: null,
        extractionHint: null,
        paymentHints: {},
        rejectedReason: null,
        reviewedAt: null,
        reviewedBy: null,
        createdAt: new Date().toISOString(),
        createdBy: this.actor,
        journalEntryId: null,
        owedTaxEntryId: null,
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
              fileIds: [file.id],
              createdAt: new Date().toISOString(),
            },
      ...(input.extraction !== undefined && { structuredResult: JSON.parse(JSON.stringify(input.extraction.result)) as unknown }),
    };
    if (input.proposal !== undefined) {
      Object.assign(stored.record, Object.fromEntries(Object.entries(input.proposal.patch).filter(([, value]) => value !== undefined)));
      stored.lines = input.proposal.lines.map((line, index) => ({ position: index + 1, ...line, rateBpSnapshot: null, importedAsset: false, privateShareBp: 0, privateShareNote: null, paymentDifference: false }));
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
        this.#fileMeta.set(file.id, { role: 'page', addedLate: false, addedAt: new Date().toISOString() });
        fileId = file.id;
      }
    }
    const stored: Stored = {
      record: {
        id: randomUUID(),
        status: input.frozen === false ? 'needs_review' : 'imported',
        origin: 'import',
        kind: input.kind,
        direction: input.direction ?? 'expense',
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
        statedTaxBase: null,
        extractionHint: null,
        paymentHints: input.paymentHints,
        rejectedReason: null,
        reviewedAt: null,
        reviewedBy: null,
        createdAt: new Date().toISOString(),
        createdBy: this.actor,
        journalEntryId: null,
        owedTaxEntryId: null,
        fx: null,
        series: null,
      },
      fileIds: fileId === undefined ? [] : [fileId],
      extraction: null,
      lines: input.lines.map((line, index) => ({ position: index + 1, description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey ?? null, net: line.net, tax: line.tax, rateBpSnapshot: line.rateBp, asset: null, importedAsset: line.importedAsset === true, privateShareBp: 0, privateShareNote: null, paymentDifference: false })),
    };
    this.#receipts.push(stored);
    return { receipt: await this.#detail(stored), fileShared };
  }

  async get(id: string): Promise<ReceiptDetail | undefined> {
    const stored = await this.#find(id);
    return stored === undefined ? undefined : this.#detail(stored);
  }

  async incomeTurnoverByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<IncomeReceiptTurnover> {
    for (const stored of this.#receipts) await this.#sync(stored);
    const sums = new Map<string, IncomeReceiptTurnoverRow>();
    let foreignCurrencyDocuments = 0;
    for (const { record, lines } of this.#receipts) {
      if (record.direction !== 'income' || !['ready', 'booked', 'imported'].includes(record.status)) continue;
      const day = record.serviceDateTo ?? record.issueDate;
      if (day === null || day < range.from || day > range.to) continue;
      if (record.currency !== null && record.currency !== currency) {
        foreignCurrencyDocuments += 1;
        continue;
      }
      const year = Number(day.slice(0, 4));
      const month = Number(day.slice(5, 7));
      for (const line of lines) {
        const key = `${year}|${month}|${line.accountId ?? ''}|${line.taxCodeKey ?? ''}`;
        const known = sums.get(key);
        sums.set(key, { year, month, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: (known?.net ?? 0) + line.net, gross: (known?.gross ?? 0) + line.net + line.tax });
      }
    }
    return { rows: [...sums.values()].sort((a, b) => a.year - b.year || a.month - b.month || ((a.accountId ?? '') < (b.accountId ?? '') ? -1 : 1) || ((a.taxCodeKey ?? '') < (b.taxCodeKey ?? '') ? -1 : 1)), foreignCurrencyDocuments };
  }

  async duplicateCandidates(receipt: DuplicateSubject): Promise<readonly DuplicateCandidate[]> {
    const number = normalizeDocumentNumber(receipt.documentNumber);
    const valuesSet = receipt.issueDate !== null && receipt.grossTotal !== null && receipt.currency !== null;
    const found: Stored['record'][] = [];
    for (const stored of this.#receipts) {
      await this.#sync(stored);
      const { record } = stored;
      if (record.id === receipt.id || record.direction !== receipt.direction || record.status === 'rejected' || record.status === 'duplicate') continue;
      const sameNumber = number !== null && normalizeDocumentNumber(record.documentNumber) === number;
      const sameValues = valuesSet && record.issueDate === receipt.issueDate && record.grossTotal === receipt.grossTotal && record.currency === receipt.currency;
      if (sameNumber || sameValues) found.push(record);
    }
    found.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1));
    return found.slice(0, DUPLICATE_CANDIDATE_LIMIT).map((record) => ({
      id: record.id,
      status: record.status,
      kind: record.kind,
      direction: record.direction,
      supplierName: record.supplierName,
      supplierVatId: record.supplierVatId,
      documentNumber: record.documentNumber,
      issueDate: record.issueDate,
      grossTotal: record.grossTotal,
      currency: record.currency,
      series: record.series === null ? null : { id: record.series.id },
      seriesPeriod: this.#receipts.find((stored) => stored.record.id === record.id)?.seriesPeriod ?? null,
    }));
  }

  async supplierHistory(input: { readonly direction: ReceiptDirection; readonly excludeReceiptId: string; readonly supplier: SupplierKey }): Promise<readonly SupplierHistoryReceipt[]> {
    const candidates: SupplierHistoryReceipt[] = [];
    for (const stored of this.#receipts) {
      await this.#sync(stored);
      const { record, lines } = stored;
      if ((record.status !== 'booked' && record.status !== 'imported') || record.direction !== input.direction || record.id === input.excludeReceiptId) continue;
      candidates.push({
        id: record.id,
        issueDate: record.issueDate,
        createdAt: record.createdAt,
        supplierName: record.supplierName,
        supplierVatId: record.supplierVatId,
        lines: documentLines(lines).map((line) => ({ position: line.position, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax, description: line.description })),
      });
    }
    return pickHistory(input.supplier, candidates);
  }

  async structuredResult(receiptId: string): Promise<unknown | null> {
    const stored = await this.#find(receiptId);
    return stored?.extraction?.method === 'structured' ? (stored.structuredResult ?? null) : null;
  }

  async extractionHints(limit: number): Promise<readonly ExtractionHintUse[]> {
    const groups = new Map<string, { count: number; newest: string }>();
    for (const { record } of this.#receipts) {
      if (record.extractionHint === null) continue;
      const known = groups.get(record.extractionHint);
      groups.set(record.extractionHint, { count: (known?.count ?? 0) + 1, newest: known !== undefined && known.newest > record.createdAt ? known.newest : record.createdAt });
    }
    return [...groups.entries()]
      .sort(([a, x], [b, y]) => y.count - x.count || (x.newest < y.newest ? 1 : x.newest > y.newest ? -1 : 0) || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, limit)
      .map(([text, group]) => ({ text, count: group.count }));
  }

  async listWaitingForModel(mimeTypes: readonly string[], limit: number): Promise<{ readonly total: number; readonly items: readonly WaitingReceipt[] }> {
    const waiting: WaitingReceipt[] = [];
    for (const stored of this.#receipts) {
      await this.#sync(stored);
      const file = stored.fileIds[0] === undefined ? undefined : this.#files.get(stored.fileIds[0]);
      if (stored.record.status !== 'inbox' || stored.extraction !== null || file === undefined || !mimeTypes.includes(file.mimeType)) continue;
      const furtherPages = stored.fileIds
        .slice(1)
        .map((fileId) => this.#files.get(fileId) as FileRecord)
        .filter((candidate) => this.#fileMeta.get(candidate.id)?.role === 'page' && mimeTypes.includes(candidate.mimeType))
        .map((candidate) => {
          const range = this.#ranges.get(`${stored.record.id}|${candidate.id}`);
          return { fileId: candidate.id, storageKey: candidate.storageKey, mimeType: candidate.mimeType, pageFrom: range?.pageFrom ?? null, pageTo: range?.pageTo ?? null };
        });
      const own = this.#ranges.get(`${stored.record.id}|${file.id}`);
      waiting.push({ receiptId: stored.record.id, fileId: file.id, storageKey: file.storageKey, mimeType: file.mimeType, pageFrom: own?.pageFrom ?? null, pageTo: own?.pageTo ?? null, furtherPages });
    }
    return { total: waiting.length, items: waiting.slice(0, limit) };
  }

  async countAdded(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<{ readonly total: number; readonly imported: number }> {
    const added = this.#receipts.filter(({ record }) => {
      const day = record.createdAt.slice(0, 10);
      return (range.from === undefined || day >= range.from) && (range.to === undefined || day <= range.to);
    });
    return { total: added.length, imported: added.filter(({ record }) => record.origin === 'import').length };
  }

  async countBookingDrafts(): Promise<number> {
    for (const stored of this.#receipts) await this.#sync(stored);
    return this.#receipts.filter((stored) => hasBookingDraft(stored.record)).length;
  }

  async countByStatus(): Promise<Readonly<Partial<Record<ReceiptStatus, number>>>> {
    for (const stored of this.#receipts) await this.#sync(stored);
    const counts: Partial<Record<ReceiptStatus, number>> = {};
    for (const stored of this.#receipts) counts[stored.record.status] = (counts[stored.record.status] ?? 0) + 1;
    return counts;
  }

  /**
   * The date of a receipt for a date field; null when it has none. A payment date of a booked receipt is the date of the entry it is booked with. An
   * imported receipt has no entry link: its payment dates are the dates of the posted entries that carry it on a line and are not reversed and no
   * reversal themselves; with a period the latest one inside it, else the latest one.
   */
  async #dateOf(stored: Stored, field: ReceiptDateField, filter: ReceiptFilter): Promise<string | null> {
    const record = stored.record;
    if (field === 'issue') return record.issueDate;
    if (field === 'supply') return record.serviceDateTo ?? record.issueDate;
    if (this.#ledger === undefined) return null;
    if (record.status === 'imported') {
      const summaries = await this.#ledger.listEntries({ limit: Number.MAX_SAFE_INTEGER });
      const reversed = new Set(summaries.filter((other) => other.status === 'posted' && other.reversesEntryId !== null).map((other) => other.reversesEntryId));
      let latest: string | null = null;
      for (const summary of summaries) {
        if (summary.status !== 'posted' || summary.reversesEntryId !== null || reversed.has(summary.id)) continue;
        const entry = await this.#ledger.getEntry(summary.id);
        if (entry === undefined || !entry.lines.some((line) => line.receiptId === record.id)) continue;
        if ((filter.from !== undefined && entry.entryDate < filter.from) || (filter.to !== undefined && entry.entryDate > filter.to)) continue;
        if (latest === null || entry.entryDate > latest) latest = entry.entryDate;
      }
      return latest;
    }
    if (record.status !== 'booked' || record.journalEntryId === null) return null;
    return (await this.#ledger.getEntry(record.journalEntryId))?.entryDate ?? null;
  }

  /** The receipts that pass the filter, in the order of the list, each with its date for the field (null: none). */
  async #selected(filter: ReceiptFilter, apply: { readonly period: boolean; readonly amount: boolean; readonly lacksDate: boolean; readonly lacksAmount: boolean }) {
    for (const stored of this.#receipts) await this.#sync(stored);
    const field = filter.dateField ?? 'issue';
    const chosen: Array<{ stored: Stored; index: number; date: string | null }> = [];
    for (const [index, stored] of this.#receipts.entries()) {
      const record = stored.record;
      if (filter.status !== undefined && record.status !== filter.status) continue;
      if (filter.direction !== undefined && record.direction !== filter.direction) continue;
      if (filter.bookingDraft !== undefined && hasBookingDraft(record) !== filter.bookingDraft) continue;
      if (filter.ids !== undefined && !filter.ids.includes(record.id)) continue;
      if (!matchesSearch(record, stored.lines, this.notes.text(record.id), filter.search ?? '')) continue;
      const date = await this.#dateOf(stored, field, filter);
      if (apply.period && (filter.from !== undefined || filter.to !== undefined)) {
        if (date === null || (filter.from !== undefined && date < filter.from) || (filter.to !== undefined && date > filter.to)) continue;
      }
      if (apply.amount && (filter.amountFrom !== undefined || filter.amountTo !== undefined)) {
        const gross = record.grossTotal === null ? null : Math.abs(record.grossTotal);
        if (gross === null || (filter.amountFrom !== undefined && gross < filter.amountFrom) || (filter.amountTo !== undefined && gross > filter.amountTo)) continue;
      }
      // A receipt that is not booked yet "lacks" its payment date; a rejected, duplicate or imported one has none and does not count.
      if (apply.lacksDate && !(date === null && (field !== 'payment' || ['inbox', 'needs_review', 'ready'].includes(record.status)))) continue;
      if (apply.lacksAmount && record.grossTotal !== null) continue;
      chosen.push({ stored, index, date });
    }
    return chosen;
  }

  async list(filter: ReceiptFilter): Promise<readonly ReceiptRecord[]> {
    const newest = filter.order === 'newest';
    const chosen = await this.#selected(filter, { period: filter.missing !== 'date', amount: filter.missing !== 'amount', lacksDate: filter.missing === 'date', lacksAmount: filter.missing === 'amount' });
    // Oldest: date ascending, none last; newest the exact reverse. Ties by order of entry in the same direction.
    const sort = filter.sort ?? 'date';
    if (sort !== 'date') {
      const keyOf = (candidate: (typeof chosen)[number]): string | number | null => {
        const record = candidate.stored.record;
        if (sort === 'amount') return record.grossTotal;
        if (sort === 'number') return record.documentNumber?.trim() ? record.documentNumber.trim().toLowerCase() : null;
        const name = record.supplierName?.trim();
        return name ? name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss') : null;
      };
      // A receipt without the value comes last in both directions; ties (and the missing ones among themselves) by id in the direction of the order.
      const sign = newest ? -1 : 1;
      const sorted = chosen.sort((a, b) => {
        const ka = keyOf(a);
        const kb = keyOf(b);
        if (ka === null && kb !== null) return 1;
        if (ka !== null && kb === null) return -1;
        if (ka !== null && kb !== null && ka !== kb) return (ka < kb ? -1 : 1) * sign;
        return (a.stored.record.id < b.stored.record.id ? -1 : 1) * sign;
      });
      let from = 0;
      if (filter.afterId !== undefined) {
        const at = sorted.findIndex((candidate) => candidate.stored.record.id === filter.afterId);
        if (at < 0) return [];
        from = at + 1;
      }
      return sorted.slice(from, from + filter.limit).map((candidate) => this.#record(candidate.stored));
    }
    const compare = (a: (typeof chosen)[number], b: (typeof chosen)[number]) => {
      if (filter.dateField !== undefined && a.date !== b.date) {
        if (a.date === null) return 1;
        if (b.date === null) return -1;
        return a.date < b.date ? -1 : 1;
      }
      return a.index - b.index;
    };
    const ordered = chosen.sort((a, b) => (newest ? compare(b, a) : compare(a, b)));
    let start = 0;
    if (filter.afterId !== undefined) {
      // With a date field the cursor is looked up under the same filter; without one it is any receipt.
      const at = filter.dateField === undefined ? this.#receipts.findIndex((candidate) => candidate.record.id === filter.afterId) : ordered.findIndex((candidate) => candidate.stored.record.id === filter.afterId);
      if (at < 0) return [];
      if (filter.dateField === undefined) {
        return ordered.filter((candidate) => (newest ? candidate.index < at : candidate.index > at)).slice(0, filter.limit).map((candidate) => this.#record(candidate.stored));
      }
      start = at + 1;
    }
    return ordered.slice(start, start + filter.limit).map((candidate) => this.#record(candidate.stored));
  }

  async countFiltered(filter: ReceiptFilter): Promise<ReceiptFilterCounts> {
    const hasPeriod = filter.from !== undefined || filter.to !== undefined;
    const hasAmount = filter.amountFrom !== undefined || filter.amountTo !== undefined;
    const withoutDate = hasPeriod ? (await this.#selected(filter, { period: false, amount: true, lacksDate: true, lacksAmount: false })).length : 0;
    const withoutAmount = hasAmount ? (await this.#selected(filter, { period: true, amount: false, lacksDate: false, lacksAmount: true })).length : 0;
    return { withoutDate, withoutAmount };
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
    stored.lines = lines.map((line, index) => ({ position: index + 1, ...line, rateBpSnapshot: null, importedAsset: before[index]?.importedAsset === true, privateShareBp: line.privateShareBp ?? 0, privateShareNote: line.privateShareNote ?? null, paymentDifference: line.paymentDifference === true }));
  }

  async setStatus(
    id: string,
    change: { status: Extract<ReceiptStatus, 'inbox' | 'needs_review' | 'ready' | 'rejected'>; reviewedBy: ActorRef | null; rejectedReason: string | null },
  ): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    // A receipt with a booking draft stays `ready`; only its entry moves it on.
    if (stored.record.status === 'imported') throw new ReceiptError('frozen', 'An imported receipt cannot be changed.');
    if (stored.record.status === 'booked' || stored.record.journalEntryId !== null || stored.record.owedTaxEntryId !== null) {
      throw new ReceiptError('frozen', 'The receipt is booked, has a booking draft or has its tax booked; discard the draft (or reverse the entry) before changing it.');
    }
    if (stored.mergedIntoId !== undefined && change.status !== 'rejected') throw new ReceiptError('merged_receipt', 'A merged receipt cannot be reopened; split a file off the receipt that took them instead.');
    if (stored.record.status === 'rejected' && change.status !== 'rejected' && stored.seriesPeriod !== undefined && this.#holdsPeriod(stored)) {
      throw new ReceiptError('period_taken', 'Another receipt holds the period of this receipt.');
    }
    stored.record.status = change.status;
    stored.record.reviewedBy = change.reviewedBy;
    stored.record.reviewedAt = change.reviewedBy === null ? null : new Date().toISOString();
    stored.record.rejectedReason = change.rejectedReason;
  }

  async snapshotRates(id: string, rates: readonly number[]): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    // The rate is the one thing a receipt with its tax booked still takes: with the booking of its payment.
    if (stored.record.status === 'booked' || stored.record.status === 'imported' || stored.record.journalEntryId !== null) this.#assertNotFrozen(stored);
    stored.lines = stored.lines.map((line, index) => ({ ...line, rateBpSnapshot: rates[index] ?? null }));
  }

  async linkEntry(id: string, entryId: string, fx?: ReceiptFxSnapshot): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    if (stored.record.status === 'booked' || stored.record.journalEntryId !== null) this.#assertNotFrozen(stored);
    if (stored.record.status !== 'ready') throw new ReceiptError('wrong_status', 'Only a ready receipt can be linked to an entry.');
    stored.record.journalEntryId = entryId;
    stored.record.fx = fx ?? null;
  }

  async setOwedTaxEntry(id: string, entryId: string): Promise<void> {
    const stored = this.#require(await this.#find(id), id);
    this.#assertNotFrozen(stored);
    if (stored.record.status !== 'ready') throw new ReceiptError('wrong_status', 'Only a ready receipt has its tax booked.');
    stored.record.owedTaxEntryId = entryId;
  }

  async listOwedTaxCandidates(taxCodeKeys: readonly string[]): Promise<readonly string[]> {
    for (const stored of this.#receipts) await this.#sync(stored);
    return this.#receipts
      .filter(
        ({ record, lines }) =>
          record.direction === 'expense' &&
          (record.status === 'needs_review' || record.status === 'ready') &&
          record.journalEntryId === null &&
          record.owedTaxEntryId === null &&
          lines.some((line) => line.taxCodeKey !== null && taxCodeKeys.includes(line.taxCodeKey)),
      )
      .map(({ record }) => record.id);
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

  async addModelRun(run: NewModelRun | NewRulesRun): Promise<void> {
    const stored = this.#require(await this.#find(run.receiptId), run.receiptId);
    if (!stored.fileIds.includes(run.fileId)) throw new ReceiptError('file_not_found', 'No such file.');
    const further = run.furtherFileIds ?? [];
    if (further.some((fileId) => !stored.fileIds.includes(fileId))) throw new ReceiptError('file_not_found', 'No such file.');
    const fileIds = [run.fileId, ...further];
    const fields = run.fields.map((field) => ({ ...field, reasons: [...field.reasons] }));
    stored.rulesBilled = run.method === 'rules' && run.providerHost != null ? { providerHost: run.providerHost, tokens: run.tokens ?? null, createdAt: new Date().toISOString() } : undefined;
    stored.extraction =
      run.method === 'rules'
        ? { method: 'rules', outcome: run.outcome, pipelineVersion: run.pipelineVersion, durationMs: run.durationMs, problems: run.problems, fields, fileIds, ...(run.documentRanges !== undefined && run.documentRanges.length >= 2 && { documentRanges: run.documentRanges.map((range) => ({ ...range })) }), createdAt: new Date().toISOString() }
        : {
            method: 'model',
            outcome: run.outcome,
            provider: run.provider,
            model: run.model,
            modelDigest: run.modelDigest,
            providerHost: run.providerHost ?? null,
            tokens: run.tokens ?? null,
            pipelineVersion: run.pipelineVersion,
            durationMs: run.durationMs,
            problems: run.problems,
            fields,
            fileIds,
            createdAt: new Date().toISOString(),
          };
  }

  async modelUsageSince(since: Date): Promise<{ runs: number; prompt: number; cached: number; completion: number; reasoning: number }> {
    const total = { runs: 0, prompt: 0, cached: 0, completion: 0, reasoning: 0 };
    for (const stored of this.#receipts) {
      const run = stored.extraction?.method === 'model' ? stored.extraction : stored.rulesBilled;
      if (run === undefined || run.providerHost == null || new Date(run.createdAt) < since) continue;
      total.runs += 1;
      total.prompt += run.tokens?.prompt ?? 0;
      total.cached += run.tokens?.cached ?? 0;
      total.completion += run.tokens?.completion ?? 0;
      total.reasoning += run.tokens?.reasoning ?? 0;
    }
    return total;
  }

  async supplierNames(input: { readonly direction: ReceiptDirection; readonly excludeReceiptId: string; readonly limit: number }): Promise<readonly SupplierNameRecord[]> {
    const rows: { name: string; vat: string | null; issueDate: string; createdAt: string }[] = [];
    for (const stored of this.#receipts) {
      await this.#sync(stored);
      const { record } = stored;
      if ((record.status !== 'booked' && record.status !== 'imported') || record.direction !== input.direction || record.id === input.excludeReceiptId) continue;
      if (record.supplierName === null || record.supplierName.trim() === '') continue;
      rows.push({ name: record.supplierName, vat: record.supplierVatId, issueDate: record.issueDate ?? '', createdAt: record.createdAt });
    }
    rows.sort((a, b) => (a.issueDate !== b.issueDate ? (a.issueDate < b.issueDate ? 1 : -1) : a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    const seen = new Set<string>();
    const result: SupplierNameRecord[] = [];
    for (const row of rows) {
      const key = `${row.name}\n${row.vat ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ supplierName: row.name, supplierVatId: row.vat });
      if (result.length >= input.limit) break;
    }
    return result;
  }

  async extendRetention(receiptId: string, retainUntil: string): Promise<void> {
    const stored = this.#receipts.find((candidate) => candidate.record.id === receiptId);
    for (const fileId of stored?.fileIds ?? []) {
      const file = this.#files.get(fileId);
      if (file !== undefined && file.retainUntil < retainUntil) this.#files.set(fileId, { ...file, retainUntil });
    }
  }
  #seriesRecord(stored: StoredSeries): ReceiptSeriesRecord {
    return { ...stored.record, receiptCount: this.#receipts.filter((candidate) => candidate.record.series?.id === stored.record.id).length, versionCount: stored.versions.length };
  }

  #requireSeries(id: string): StoredSeries {
    const stored = this.#series.find((candidate) => candidate.record.id === id);
    if (stored === undefined) throw new ReceiptError('not_found', `No receipt series ${id}.`);
    return stored;
  }

  /** Stores the bytes of a document as a file; bytes that exist already stay where they are (`null`, shared). */
  #storeFile(input: NewFileRecord): string | null {
    if ([...this.#files.values()].some((candidate) => candidate.sha256 === input.sha256)) return null;
    const file: FileRecord = { ...input, id: randomUUID(), createdAt: new Date().toISOString(), createdBy: this.actor };
    this.#files.set(file.id, file);
    return file.id;
  }

  async createImportedSeries(input: NewImportedSeries): Promise<{ series: ReceiptSeriesRecord; fileShared: boolean }> {
    let fileId: string | null = null;
    let fileShared = false;
    if (input.file !== undefined) {
      fileId = this.#storeFile(input.file);
      fileShared = fileId === null;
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
        kind: input.kind ?? null,
        firstPeriod: input.firstPeriod ?? null,
        createdAt: new Date().toISOString(),
      },
      fileId,
      versions: [],
    };
    this.#series.push(stored);
    return { series: this.#seriesRecord(stored), fileShared };
  }

  async createSeries(input: NewSeries): Promise<ReceiptSeriesRecord> {
    const stored: StoredSeries = {
      record: {
        id: randomUUID(),
        name: input.name,
        supplierName: input.supplierName,
        description: input.description,
        intervalMonths: input.intervalMonths,
        startDate: input.startDate,
        endDate: input.endDate,
        origin: 'manual',
        kind: input.kind,
        firstPeriod: input.firstPeriod,
        createdAt: new Date().toISOString(),
      },
      fileId: null,
      versions: [],
    };
    this.#series.push(stored);
    return this.#seriesRecord(stored);
  }

  async updateSeries(id: string, patch: SeriesPatch): Promise<void> {
    const stored = this.#requireSeries(id);
    const changesGrid = (patch.kind !== undefined && patch.kind !== stored.record.kind) || (patch.firstPeriod !== undefined && patch.firstPeriod !== stored.record.firstPeriod);
    if (changesGrid && this.#receipts.some((candidate) => candidate.record.series?.id === id && candidate.seriesPeriod !== undefined)) {
      throw new ReceiptError('series_started', 'The kind and the first period of a receipt series do not change once it has made a receipt.');
    }
    if (patch.endDate !== undefined && patch.endDate !== null && patch.endDate < stored.record.startDate) throw new ReceiptError('invalid_input', 'endDate is before startDate.');
    if (patch.name !== undefined) stored.record.name = patch.name;
    if (patch.description !== undefined) stored.record.description = patch.description;
    if (patch.supplierName !== undefined) stored.record.supplierName = patch.supplierName;
    if (patch.endDate !== undefined) stored.record.endDate = patch.endDate;
    if (patch.kind !== undefined) stored.record.kind = patch.kind;
    if (patch.firstPeriod !== undefined) stored.record.firstPeriod = patch.firstPeriod;
    for (const member of this.#receipts) {
      if (member.record.series?.id === id) member.record.series = { id, name: stored.record.name };
    }
  }

  async addSeriesVersion(seriesId: string, input: NewSeriesVersion): Promise<{ version: ReceiptSeriesVersionRecord; fileShared: boolean }> {
    const stored = this.#requireSeries(seriesId);
    if (stored.versions.some((candidate) => candidate.validFrom === input.validFrom)) {
      throw new ReceiptError('invalid_input', 'The series has a template version valid from that date already.');
    }
    let fileId: string | null = null;
    let fileShared = false;
    if (input.file !== undefined) {
      fileId = this.#storeFile(input.file);
      fileShared = fileId === null;
    }
    const version: StoredVersion = {
      id: randomUUID(),
      validFrom: input.validFrom,
      supplierName: input.supplierName,
      supplierVatId: input.supplierVatId,
      currency: input.currency,
      paymentHints: input.paymentHints,
      dueDays: input.dueDays,
      lines: input.lines.map((line, index) => ({ position: index + 1, ...line })),
      fileId,
      createdAt: new Date().toISOString(),
      createdBy: this.actor,
    };
    stored.versions.push(version);
    stored.versions.sort((a, b) => a.validFrom.localeCompare(b.validFrom));
    return { version: this.#versionRecord(version), fileShared };
  }

  #versionRecord(version: StoredVersion): ReceiptSeriesVersionRecord {
    const { fileId, ...rest } = version;
    return {
      ...rest,
      file: fileId === null ? null : (this.#files.get(fileId) ?? null),
      receiptCount: this.#receipts.filter((candidate) => candidate.seriesVersionId === version.id).length,
    };
  }

  async removeSeriesVersion(seriesId: string, versionId: string): Promise<void> {
    const stored = this.#requireSeries(seriesId);
    const index = stored.versions.findIndex((candidate) => candidate.id === versionId);
    if (index < 0) throw new ReceiptError('not_found', `The series has no template version ${versionId}.`);
    if (this.#receipts.some((candidate) => candidate.seriesVersionId === versionId)) {
      throw new ReceiptError('template_in_use', 'A template version that a receipt names is never deleted.');
    }
    stored.versions.splice(index, 1);
  }

  async getSeries(id: string): Promise<ReceiptSeriesDetail | undefined> {
    const stored = this.#series.find((candidate) => candidate.record.id === id);
    if (stored === undefined) return undefined;
    const members = this.#receipts.filter((candidate) => candidate.record.series?.id === id);
    for (const member of members) await this.#sync(member);
    const receipts = members
      .map((member) => ({
        id: member.record.id,
        issueDate: member.record.issueDate,
        grossTotal: member.record.grossTotal,
        currency: member.record.currency,
        status: member.record.status,
        seriesPeriod: member.seriesPeriod ?? null,
        origin: member.record.origin,
        hasFile: member.fileIds.length > 0,
        hasEntry: member.record.journalEntryId !== null,
      }))
      .sort((a, b) => (a.issueDate ?? '9999-12-31').localeCompare(b.issueDate ?? '9999-12-31') || a.id.localeCompare(b.id));
    return {
      ...this.#seriesRecord(stored),
      file: stored.fileId === null ? null : (this.#files.get(stored.fileId) ?? null),
      versions: stored.versions.map((version) => this.#versionRecord(version)),
      receipts,
    };
  }

  async listSeries(filter: { limit: number; afterId?: string | undefined }): Promise<readonly ReceiptSeriesRecord[]> {
    const start = filter.afterId === undefined ? 0 : this.#series.findIndex((candidate) => candidate.record.id === filter.afterId) + 1;
    return this.#series.slice(start, start + filter.limit).map((stored) => this.#seriesRecord(stored));
  }

  async lockSeries(): Promise<void> {
    // no transactions, no concurrent writers
  }

  async joinSeries(receiptId: string, seriesId: string): Promise<'joined' | 'already'> {
    const stored = this.#require(await this.#find(receiptId), receiptId);
    const series = this.#requireSeries(seriesId);
    if (stored.record.series?.id === seriesId) return 'already';
    if (stored.record.series !== null) throw new ReceiptError('invalid_input', 'The receipt belongs to another series.');
    stored.record.series = { id: series.record.id, name: series.record.name };
    return 'joined';
  }

  /** Another receipt of the same series holds the period of `stored` (it is not rejected). */
  #holdsPeriod(stored: Stored): boolean {
    return this.#receipts.some(
      (candidate) => candidate !== stored && candidate.record.series?.id === stored.record.series?.id && candidate.seriesPeriod === stored.seriesPeriod && candidate.record.status !== 'rejected',
    );
  }

  async getSeriesReceiptForPeriod(seriesId: string, period: string): Promise<ReceiptDetail | undefined> {
    const holders = this.#receipts.filter((candidate) => candidate.record.series?.id === seriesId && candidate.seriesPeriod === period);
    const stored = holders.find((candidate) => candidate.record.status !== 'rejected') ?? holders[0];
    return stored === undefined ? undefined : this.get(stored.record.id);
  }

  #isFrozen(stored: Stored): boolean {
    return stored.record.status === 'booked' || stored.record.status === 'imported' || stored.record.journalEntryId !== null || stored.record.owedTaxEntryId !== null;
  }

  async attachFile(receiptId: string, file: NewFileRecord, role: ReceiptFileRole = 'page'): Promise<void> {
    const stored = this.#require(await this.#find(receiptId), receiptId);
    if ([...this.#files.values()].some((candidate) => candidate.sha256 === file.sha256)) {
      throw new ReceiptError('duplicate_file', 'These bytes are stored already.');
    }
    const record: FileRecord = { ...file, id: randomUUID(), createdAt: new Date().toISOString(), createdBy: this.actor };
    this.#files.set(record.id, record);
    this.#fileMeta.set(record.id, { role, addedLate: this.#isFrozen(stored), addedAt: new Date().toISOString() });
    stored.fileIds.push(record.id);
  }

  async arrangeFiles(receiptId: string, files: readonly { readonly fileId: string; readonly role: ReceiptFileRole }[]): Promise<void> {
    const stored = this.#require(await this.#find(receiptId), receiptId);
    this.#assertNotFrozen(stored);
    const ids = files.map((file) => file.fileId);
    if (ids.length !== stored.fileIds.length || new Set(ids).size !== ids.length || ids.some((fileId) => !stored.fileIds.includes(fileId))) {
      throw new ReceiptError('invalid_input', 'The list must hold every file of the receipt exactly once.');
    }
    for (const file of files) {
      const meta = this.#fileMeta.get(file.fileId);
      if (meta !== undefined) meta.role = file.role;
    }
    stored.fileIds = ids;
  }

  /** Whether another receipt holds pages of the file that `range` (null: the whole file) would share (the guard of migration 0109). */
  #assertPagesFree(receiptId: string, fileId: string, range: PageRange | null): void {
    for (const other of this.#receipts) {
      if (other.record.id === receiptId || !other.fileIds.includes(fileId)) continue;
      const held = this.#ranges.get(`${other.record.id}|${fileId}`);
      if (range === null || held === undefined || (held.pageFrom <= range.pageTo && held.pageTo >= range.pageFrom)) {
        throw new ReceiptError('file_pages_taken', 'Another receipt holds some of these pages of the file already.');
      }
    }
  }

  async moveFiles(input: {
    readonly fromReceiptId: string;
    readonly toReceiptId: string;
    readonly files: readonly { readonly fileId: string; readonly role: ReceiptFileRole; readonly joinInto?: PageRange | null | undefined }[];
  }): Promise<void> {
    const from = this.#require(await this.#find(input.fromReceiptId), input.fromReceiptId);
    const to = this.#require(await this.#find(input.toReceiptId), input.toReceiptId);
    if (from === to) throw new ReceiptError('invalid_input', 'The files already belong to this receipt.');
    this.#assertNotFrozen(from);
    if (input.files.some((file) => !from.fileIds.includes(file.fileId))) throw new ReceiptError('invalid_input', 'A file does not belong to the receipt it is taken from.');
    const joined = input.files.filter((file) => file.joinInto !== undefined);
    if (to.fileIds.length + input.files.length - joined.length > MAX_RECEIPT_FILES) throw new ReceiptError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files.`);
    const late = this.#isFrozen(to);
    if (late && joined.length > 0) throw new ReceiptError('frozen', 'The pages of a booked receipt cannot change.');
    for (const file of input.files) {
      const fromKey = `${from.record.id}|${file.fileId}`;
      if (file.joinInto !== undefined) {
        if (!to.fileIds.includes(file.fileId)) throw new ReceiptError('invalid_input', 'The receipt holds no link of this file to join.');
        this.#ranges.delete(fromKey);
        from.fileIds = from.fileIds.filter((fileId) => fileId !== file.fileId);
        if (file.joinInto === null) this.#ranges.delete(`${to.record.id}|${file.fileId}`);
        else this.#ranges.set(`${to.record.id}|${file.fileId}`, { ...file.joinInto });
        continue;
      }
      if (to.fileIds.includes(file.fileId)) throw new ReceiptError('file_pages_taken', 'The receipt holds this file already; join the ranges (joinInto).');
      const previous = this.#fileMeta.get(file.fileId);
      this.#fileMeta.set(file.fileId, { role: file.role, addedLate: late, addedAt: late ? new Date().toISOString() : (previous?.addedAt ?? new Date().toISOString()) });
      const range = this.#ranges.get(fromKey);
      this.#ranges.delete(fromKey);
      if (range !== undefined) this.#ranges.set(`${to.record.id}|${file.fileId}`, range);
      from.fileIds = from.fileIds.filter((fileId) => fileId !== file.fileId);
      to.fileIds.push(file.fileId);
    }
  }

  async setFileRange(receiptId: string, fileId: string, range: PageRange | null): Promise<void> {
    const stored = this.#require(await this.#find(receiptId), receiptId);
    this.#assertNotFrozen(stored);
    if (!stored.fileIds.includes(fileId)) throw new ReceiptError('file_not_found', 'The receipt has no such file.');
    this.#assertPagesFree(receiptId, fileId, range);
    if (range === null) this.#ranges.delete(`${receiptId}|${fileId}`);
    else this.#ranges.set(`${receiptId}|${fileId}`, { pageFrom: range.pageFrom, pageTo: range.pageTo });
  }

  async linkFile(receiptId: string, fileId: string, range: PageRange, role: ReceiptFileRole = 'page'): Promise<void> {
    const stored = this.#require(await this.#find(receiptId), receiptId);
    if (!this.#files.has(fileId)) throw new ReceiptError('file_not_found', 'No such file.');
    if (stored.fileIds.length >= MAX_RECEIPT_FILES) throw new ReceiptError('too_many_files', `A receipt holds at most ${MAX_RECEIPT_FILES} files.`);
    this.#assertPagesFree(receiptId, fileId, range);
    stored.fileIds.push(fileId);
    this.#ranges.set(`${receiptId}|${fileId}`, { pageFrom: range.pageFrom, pageTo: range.pageTo });
    if (!this.#fileMeta.has(fileId)) this.#fileMeta.set(fileId, { role, addedLate: this.#isFrozen(stored), addedAt: new Date().toISOString() });
  }

  async createEmptyReceipt(input: { readonly kind: ReceiptKind; readonly direction: ReceiptDirection }): Promise<string> {
    const created = await this.createFromFile({ file: { sha256: randomUUID(), size: 0, mimeType: 'application/octet-stream', originalName: '', storageKey: '', source: 'upload', retainUntil: '1970-01-01' }, ...input });
    const stored = this.#require(this.#receipts.find((candidate) => candidate.record.id === created.receipt.id), created.receipt.id);
    for (const fileId of stored.fileIds) {
      this.#files.delete(fileId);
      this.#fileMeta.delete(fileId);
    }
    stored.fileIds = [];
    return stored.record.id;
  }

  async markMerged(receiptId: string, intoReceiptId: string, reason: string): Promise<void> {
    const stored = this.#require(await this.#find(receiptId), receiptId);
    this.#require(await this.#find(intoReceiptId), intoReceiptId);
    if (receiptId === intoReceiptId) throw new ReceiptError('invalid_input', 'A receipt cannot be merged into itself.');
    if (stored.mergedIntoId !== undefined) throw new ReceiptError('merged_receipt', 'This receipt was merged already.');
    this.#assertNotFrozen(stored);
    if (stored.record.status !== 'rejected') {
      stored.record.status = 'rejected';
      stored.record.rejectedReason = reason;
      stored.record.reviewedBy = null;
      stored.record.reviewedAt = null;
    }
    stored.mergedIntoId = intoReceiptId;
  }

  async assignToSeries(input: { readonly receiptId: string; readonly seriesId: string; readonly period: string; readonly versionId: string }): Promise<void> {
    const stored = this.#require(await this.#find(input.receiptId), input.receiptId);
    const series = this.#requireSeries(input.seriesId);
    if (stored.record.series !== null || stored.seriesPeriod !== undefined) throw new ReceiptError('invalid_input', 'The receipt belongs to a series already.');
    if (stored.record.status === 'booked' || stored.record.status === 'imported' || stored.record.status === 'rejected' || stored.record.journalEntryId !== null || stored.record.owedTaxEntryId !== null || stored.fileIds.length === 0) {
      throw new ReceiptError('frozen', 'Only a receipt with a file that is not booked, rejected or imported takes a period of a series.');
    }
    if (!series.versions.some((version) => version.id === input.versionId)) throw new ReceiptError('invalid_input', 'The template version belongs to another series.');
    const taken = this.#receipts.some((candidate) => candidate.record.series?.id === input.seriesId && candidate.seriesPeriod === input.period && candidate.record.status !== 'rejected');
    if (taken) throw new ReceiptError('period_taken', 'The series has a receipt for that period already.');
    stored.record.series = { id: series.record.id, name: series.record.name };
    stored.seriesPeriod = input.period;
    stored.record.seriesPeriod = input.period;
    stored.seriesVersionId = input.versionId;
  }

  async listSeriesPeriodReceipts(): Promise<readonly SeriesPeriodReceipt[]> {
    const result: SeriesPeriodReceipt[] = [];
    for (const stored of this.#receipts) {
      await this.#sync(stored);
      if (stored.seriesPeriod === undefined || stored.record.series === null) continue;
      result.push({
        id: stored.record.id,
        seriesId: stored.record.series.id,
        period: stored.seriesPeriod,
        dueDate: stored.record.dueDate,
        grossTotal: stored.record.grossTotal,
        currency: stored.record.currency,
        status: stored.record.status,
        hasFile: stored.fileIds.length > 0,
      });
    }
    return result;
  }

  async createSeriesReceipt(input: NewSeriesReceipt): Promise<ReceiptDetail> {
    const series = this.#requireSeries(input.seriesId);
    if (this.#receipts.some((candidate) => candidate.record.series?.id === input.seriesId && candidate.seriesPeriod === input.period && candidate.record.status !== 'rejected')) {
      throw new ReceiptError('invalid_input', 'The series has a receipt for that period already.');
    }
    const stored: Stored = {
      record: {
        id: randomUUID(),
        status: 'needs_review',
        origin: 'series',
        kind: 'invoice',
        direction: 'expense',
        supplierName: input.supplierName,
        supplierVatId: input.supplierVatId,
        documentNumber: null,
        issueDate: input.issueDate,
        serviceDateFrom: null,
        serviceDateTo: null,
        dueDate: input.dueDate,
        currency: input.currency,
        netTotal: input.netTotal,
        taxTotal: input.taxTotal,
        grossTotal: input.grossTotal,
        statedTaxBase: null,
        extractionHint: null,
        paymentHints: input.paymentHints,
        rejectedReason: null,
        reviewedAt: null,
        reviewedBy: null,
        createdAt: new Date().toISOString(),
        createdBy: this.actor,
        journalEntryId: null,
        owedTaxEntryId: null,
        fx: null,
        series: { id: series.record.id, name: series.record.name },
        seriesPeriod: input.period,
      },
      seriesPeriod: input.period,
      seriesVersionId: input.versionId,
      fileIds: [],
      extraction: null,
      lines: input.lines.map((line, index) => ({ position: index + 1, description: line.description, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: line.net, tax: line.tax, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null, paymentDifference: false })),
    };
    this.#receipts.push(stored);
    return this.#detail(stored);
  }

  async getSeriesFile(seriesId: string, versionId?: string): Promise<FileRecord | undefined> {
    const stored = this.#series.find((candidate) => candidate.record.id === seriesId);
    if (stored === undefined) return undefined;
    if (versionId !== undefined) {
      const fileId = stored.versions.find((candidate) => candidate.id === versionId)?.fileId;
      return fileId === null || fileId === undefined ? undefined : this.#files.get(fileId);
    }
    if (stored.fileId !== null) return this.#files.get(stored.fileId);
    const newest = [...stored.versions].reverse().find((candidate) => candidate.fileId !== null);
    return newest?.fileId === null || newest === undefined ? undefined : this.#files.get(newest.fileId as string);
  }

  async extendSeriesRetention(seriesId: string, retainUntil: string): Promise<void> {
    const stored = this.#requireSeries(seriesId);
    const ids = [stored.fileId, ...stored.versions.map((version) => version.fileId)].filter((candidate): candidate is string => candidate !== null);
    for (const fileId of ids) {
      const file = this.#files.get(fileId);
      if (file !== undefined && file.retainUntil < retainUntil) this.#files.set(fileId, { ...file, retainUntil });
    }
  }
}

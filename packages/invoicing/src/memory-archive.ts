/** The invoice archive in memory, for tests and the in-memory server. */
import { InMemoryRecordNotes, naturalSortKey, searchAmountOf, sortedPage, textSortKey } from '@marie/core';
import type { ImportRepository } from '@marie/ledger';
import { DOCUMENT_SOURCE_KIND, type ArchivedInvoice, type ArchivedInvoiceQuery, type ArchivedInvoiceRepository, type NewArchivedInvoice } from './archive.js';
import { foldInvoicingSearch as fold } from './memory.js';

export interface MemoryArchiveOptions {
  readonly newId?: () => string;
  /** The name of the contact today. */
  readonly contactName?: (contactId: string) => Promise<string | null>;
  /** Whether the source invoice of this row is also a document of MARIE (the database joins the external references). */
  readonly isDocument?: (id: string) => Promise<boolean>;
}

export interface InMemoryArchive extends ArchivedInvoiceRepository {
  /** The notes of the archived invoices an entry is a payment of. */
  noteTextsOfEntry(entryId: string): string[];
  /** The file of an archived invoice, for the file locator. */
  locate(fileId: string): { readonly archivedInvoiceId: string; readonly file: NonNullable<NewArchivedInvoice['pdf']> & { readonly id: string } } | undefined;
}

/** `isDocument` from the external references of an import. */
export const isImportedDocument =
  (imports: ImportRepository) =>
  async (archivedInvoiceId: string): Promise<boolean> => {
    const own = await imports.findReferenceByTarget({ targetType: 'archived_invoice', targetId: archivedInvoiceId });
    if (own === undefined) return false;
    return (await imports.findReference({ sourceSystem: own.sourceSystem, sourceKind: DOCUMENT_SOURCE_KIND, sourceId: own.sourceId }))?.targetType === 'document';
  };

export function createInMemoryArchive(options: MemoryArchiveOptions = {}): InMemoryArchive {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const rows = new Map<string, ArchivedInvoice>();
  const entries = new Map<string, string[]>();
  /** A row with null: removed by a person. */
  const titles = new Map<string, string | null>();
  const files = new Map<string, { archivedInvoiceId: string; file: NonNullable<NewArchivedInvoice['pdf']> & { id: string } }>();

  const named = async (row: ArchivedInvoice): Promise<ArchivedInvoice> => ({ ...row, title: titles.get(row.id) ?? null, contactName: row.contactId === null ? null : ((await options.contactName?.(row.contactId)) ?? null) });

  const matches = (row: ArchivedInvoice, query: ArchivedInvoiceQuery): boolean => {
    if (query.contactId !== undefined && row.contactId !== query.contactId) return false;
    if (query.from !== undefined && row.issueDate < query.from) return false;
    if (query.to !== undefined && row.issueDate > query.to) return false;
    const amount = row.grossTotal === null ? null : Math.abs(row.grossTotal);
    if (query.amountFrom !== undefined && (amount === null || amount < query.amountFrom)) return false;
    if (query.amountTo !== undefined && (amount === null || amount > query.amountTo)) return false;
    if (query.search === undefined) return true;
    const texts = [row.number ?? '', row.customerName ?? '', row.contactName ?? '', row.buyerAddress ?? '', row.title ?? '', ...row.lines.map((line) => line.description), notes.text(row.id) ?? ''].map(fold);
    return fold(query.search)
      .split(/\s+/)
      .filter((word) => word !== '')
      .every((word) => (searchAmountOf(word) !== undefined && amount === searchAmountOf(word)) || texts.some((text) => text.includes(word)));
  };

  const notes = new InMemoryRecordNotes();

  return {
    notes,
    noteTextsOfEntry: (entryId) => [...entries].flatMap(([id, linked]) => (linked.includes(entryId) ? (notes.text(id) ?? []) : [])),
    async create(input) {
      const { pdf, title, ...fields } = input;
      const id = newId();
      const shared = pdf !== null && [...files.values()].some((found) => found.file.sha256 === pdf.sha256);
      const fileId = pdf === null || shared ? null : newId();
      rows.set(id, { ...fields, id, contactName: null, title: null, fileId });
      if (title !== undefined && title !== null) titles.set(id, title);
      if (pdf !== null && fileId !== null) files.set(fileId, { archivedInvoiceId: id, file: { ...pdf, id: fileId } });
      return { id, fileStored: fileId !== null, fileShared: shared };
    },
    async get(id) {
      const row = rows.get(id);
      return row === undefined ? undefined : named(row);
    },
    async setTitle(id, title, { onlyIfNone = false } = {}) {
      if (!rows.has(id) || (onlyIfNone && titles.has(id))) return false;
      titles.set(id, title);
      return true;
    },
    async titledIds(ids) {
      return new Set(ids.filter((id) => titles.has(id)));
    },
    async addEntries(id, entryIds) {
      const linked = entries.get(id) ?? [];
      const added = [...new Set(entryIds)].filter((entryId) => !linked.includes(entryId));
      entries.set(id, [...linked, ...added]);
      return added.length;
    },
    async entryIds(id) {
      return entries.get(id) ?? [];
    },
    async byEntry(entryId) {
      return Promise.all([...rows.values()].filter((row) => entries.get(row.id)?.includes(entryId) === true).map(named));
    },
    async list(query) {
      const found: ArchivedInvoice[] = [];
      for (const row of rows.values()) {
        const full = await named(row);
        if (matches(full, query) && !((await options.isDocument?.(row.id)) ?? false)) found.push(full);
      }
      const sortBy = query.sort ?? 'date';
      const descending = query.order !== 'oldest';
      if (sortBy !== 'date' || !descending) {
        const keyOf = (row: ArchivedInvoice) => (sortBy === 'date' ? row.issueDate : sortBy === 'amount' ? row.grossTotal : sortBy === 'number' ? naturalSortKey(row.number) : textSortKey(row.contactName ?? row.customerName));
        const stored = query.afterId === undefined ? undefined : rows.get(query.afterId);
        if (query.afterId !== undefined && stored === undefined) return { rows: [], total: found.length };
        const cursor = stored === undefined ? undefined : await named(stored);
        const keyed = found.map((row) => ({ id: row.id, key: keyOf(row), row }));
        return { rows: sortedPage(keyed, { descending, limit: query.limit, after: cursor === undefined ? undefined : { id: cursor.id, key: keyOf(cursor) } }), total: found.length };
      }
      found.sort((a, b) => (a.issueDate !== b.issueDate ? (a.issueDate < b.issueDate ? 1 : -1) : a.id < b.id ? 1 : -1));
      let start = 0;
      if (query.afterId !== undefined) {
        const after = found.findIndex((row) => row.id === query.afterId);
        start = after < 0 ? found.length : after + 1;
      }
      return { rows: found.slice(start, start + query.limit), total: found.length };
    },
    locate: (fileId) => files.get(fileId),
  };
}

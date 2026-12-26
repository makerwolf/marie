/**
 * In-memory implementations of the invoicing repositories, for fast tests of the commands. They keep the rules the
 * database enforces by trigger where a command can reach them (drafts only are edited, issued documents are frozen,
 * numbers are consecutive), but have no transactions: a failing command can leave earlier writes behind. The status of
 * an invoice follows its payments the way the database triggers make it follow the journal: through `entryState`.
 */
import { InMemoryRecordNotes, naturalSortKey, searchAmountOf, sortedPage, textSortKey, type SortKeyValue } from '@marie/core';
import { richTextToPlain } from '@marie/richtext';
import { InvoicingError } from './errors.js';
import type { DocumentLayoutRepository, FontRepository } from './layouts.js';
import { createInMemoryArchive, type InMemoryArchive } from './memory-archive.js';
import { createInMemoryFonts } from './memory-fonts.js';
import { createInMemoryLayouts } from './memory-layouts.js';
import type { DocumentDeliveryRecord, MailSettingsRecord, MailSettingsRepository } from './mail.js';
import { formatNumber, parsePattern, yearOf, type SequenceReset } from './numbering.js';
import { DEFAULT_INVOICE_POLICY } from './repository.js';
import type { DocumentDiscountInput } from './totals.js';
import type {
  ActorRef,
  AllocatedNumber,
  ContactFields,
  ContactPersonRecord,
  ContactRecord,
  ContactRepository,
  ItemFields,
  ItemRecord,
  ItemRepository,
  DocumentDetail,
  DocumentLineRecord,
  DocumentPayment,
  DocumentRecord,
  DocumentRepository,
  DocumentStatus,
  DocumentTotals,
  DocumentSummary,
  DocumentTurnoverRow,
  RecapitulativeDocumentRow,
  NewDeduction,
  InvoicePolicy,
  LeftMarie,
  PolicyChange,
  ReopenEpisode,
  RevisionRecord,
  ImportedInvoiceInput,
  InvoiceNumberHit,
  IssuableType,
  NumberSequence,
  LogoFile,
  OrganizationProfile,
  OrganizationProfileRepository,
  PaymentState,
  DeductedByRow,
} from './repository.js';
import { receivedBelow, receivedByRate } from './deductions.js';

// Accent- and case-insensitive text for searches (the database side uses `unaccent`).
// "ß" becomes "ss" as `unaccent` does; it has no decomposition, so NFD leaves it alone.
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/gu, 'ss');
export { fold as foldInvoicingSearch };

export interface MemoryOptions {
  /** Where an entry stands in the journal; the in-memory tests wire the in-memory ledger in here. */
  readonly entryState: (entryId: string) => Promise<PaymentState | 'gone'>;
  readonly actor?: ActorRef;
  readonly clock?: () => Date;
  /** A generator for ids; the default makes ordered UUID-shaped strings. */
  readonly newId?: () => string;
  /** Whether the source invoice of an archived row is also a document of MARIE (the archive list then hides it). */
  readonly archivedIsDocument?: (archivedInvoiceId: string) => Promise<boolean>;
  /** What the numbering of a pattern is checked against; the country module's constraints. */
  readonly constraints: Parameters<typeof parsePattern>[2];
  /** When a file of a revision first left MARIE, from the file access log; the in-memory tests wire their log in here. */
  readonly leftMarie?: (fileId: string) => Promise<LeftMarie | null>;
}

let counter = 0;
const defaultId = (): string => {
  counter += 1;
  return `00000000-0000-7000-8000-${String(counter).padStart(12, '0')}`;
};

interface StoredDocument {
  record: DocumentRecord;
  lines: DocumentLineRecord[];
  payments: Array<Omit<DocumentPayment, 'state'>>;
  file: { id: string; sha256: string; size: number; mimeType: string; originalName: string; storageKey: string } | undefined;
  revisions: StoredRevision[];
  episodes: ReopenEpisode[];
  /** Final invoices: the deductions of the last issue (the database keeps them in `document_deduction`). */
  deductions: NewDeduction[];
}

/** A revision as the database keeps it: the frozen content, plus the supersession mark once there is one. */
interface StoredRevision {
  record: Omit<RevisionRecord, 'isCurrent'>;
  frozen: { record: DocumentRecord; lines: DocumentLineRecord[] };
  file: { id: string; sha256: string; size: number; mimeType: string; originalName: string; storageKey: string };
}

interface StoredSequence extends NumberSequence {
  issued: Array<{ year: number; value: number }>;
}

export interface InMemoryInvoicing {
  readonly profiles: OrganizationProfileRepository;
  readonly contacts: ContactRepository;
  readonly items: ItemRepository;
  readonly documents: DocumentRepository;
  readonly archive: InMemoryArchive;
  readonly mailSettings: MailSettingsRepository;
  readonly layouts: DocumentLayoutRepository;
  readonly fonts: FontRepository;
  /**
   * The in-memory twin of `document_payment_guard` for the step posted -> reversed (0044, 0071, 0074): what stops the reversal of the entry
   * because of an invoice payment or refund it holds, in the order of the trigger; undefined when nothing does. The server's in-memory
   * composition hands it to the in-memory ledger as its reversal guard.
   */
  readonly paymentReversalBlocker: (entryId: string) => Promise<PaymentReversalBlocker | undefined>;
  /** The notes of the invoices and archived invoices an entry carries; the composition hands it to the in-memory ledger. */
  readonly invoiceNoteTexts: (entry: { readonly id: string; readonly sourceType: string; readonly sourceId?: string | undefined; readonly lines: readonly { readonly documentId?: string | undefined }[] }) => string[];
}

export interface PaymentReversalBlocker {
  readonly code: 'settled_by_final_invoice' | 'refund_of_cancelled_invoice' | 'overrefund' | 'advance_credit_held';
  readonly message: string;
}

/** The columns of a document that hold the discount on the whole document (ADR-0037). */
function discountFields(discount: DocumentDiscountInput | null, totals: DocumentTotals): Pick<DocumentRecord, 'discountBp' | 'discountAmount' | 'discountNet'> {
  return {
    discountBp: discount !== null && 'percentBp' in discount ? discount.percentBp : null,
    discountAmount: discount !== null && 'amount' in discount ? discount.amount : null,
    discountNet: totals.discountNet ?? 0,
  };
}

export function createInMemoryInvoicing(options: MemoryOptions): InMemoryInvoicing {
  const id = options.newId ?? defaultId;
  const now = options.clock ?? (() => new Date());
  const actor = options.actor ?? { type: 'user', id: 'test-user' };
  const profileRows: OrganizationProfile[] = [];
  const logoFiles = new Map<string, LogoFile>();
  const contactRows = new Map<string, ContactRecord>();
  const personRows = new Map<string, ContactPersonRecord>();
  const personMatches = (contactId: string, needle: string): boolean =>
    [...personRows.values()].some(
      (person) => person.contactId === contactId && person.archivedAt === null && [person.name, person.department, person.email].some((value) => fold(value ?? '').includes(needle)),
    );
  const personOf = (personId: string): ContactPersonRecord => {
    const person = personRows.get(personId);
    if (person === undefined) throw new InvoicingError('contact_person_not_found', `No contact person ${personId}.`);
    return person;
  };
  const itemRows = new Map<string, ItemRecord>();
  const documentRows = new Map<string, StoredDocument>();
  const sequenceRows = new Map<IssuableType, StoredSequence>();
  const links: Array<{ from: string; to: string; relation: 'cancels' | 'converted_to' | 'final_for' | 'deducts_from' }> = [];
  const policyChanges: PolicyChange[] = [];
  const deliveryRows: DocumentDeliveryRecord[] = [];
  const noLeft = async (): Promise<LeftMarie | null> => null;
  const leftOf = options.leftMarie ?? noLeft;

  const layouts = createInMemoryLayouts({ id, now, actor });
  const fonts = createInMemoryFonts({ id, now, actor });
  const profiles: OrganizationProfileRepository = {
    current: async () => profileRows.at(-1),
    replace: async (fields) => {
      const profile: OrganizationProfile = { ...fields, id: id(), validFrom: now().toISOString(), createdBy: actor };
      profileRows.push(profile);
      return profile;
    },
    history: async () => [...profileRows].reverse(),
    registerLogoFile: async (file) => {
      const known = [...logoFiles.values()].find((candidate) => candidate.sha256 === file.sha256);
      if (known !== undefined) return known.id;
      const created = { id: id(), sha256: file.sha256, size: file.size, mimeType: file.mimeType, storageKey: file.storageKey };
      logoFiles.set(created.id, created);
      return created.id;
    },
    logoFile: async (fileId) => logoFiles.get(fileId),
    isLogo: async (fileId) => profileRows.some((profile) => profile.logoFileId === fileId) || (await layouts.isLogo(fileId)),
  };

  const contacts: ContactRepository = {
    async create(fields: ContactFields) {
      const stamp = now().toISOString();
      const record: ContactRecord = { ...fields, id: id(), archivedAt: null, createdAt: stamp, updatedAt: stamp };
      contactRows.set(record.id, record);
      return record;
    },
    async update(contactId, fields) {
      const existing = contactRows.get(contactId);
      if (existing === undefined) throw new InvoicingError('contact_not_found', `No contact ${contactId}.`);
      const record: ContactRecord = { ...existing, ...fields, updatedAt: now().toISOString() };
      contactRows.set(contactId, record);
      return record;
    },
    get: async (contactId) => contactRows.get(contactId),
    async setArchived(contactId, archived) {
      const existing = contactRows.get(contactId);
      if (existing === undefined) throw new InvoicingError('contact_not_found', `No contact ${contactId}.`);
      const record: ContactRecord = { ...existing, archivedAt: archived ? now().toISOString() : null };
      contactRows.set(contactId, record);
      return record;
    },
    async list(filter) {
      const needle = filter.search === undefined ? undefined : fold(filter.search);
      const found = [...contactRows.values()]
        .filter((contact) => filter.includeArchived || contact.archivedAt === null)
        .filter((contact) => filter.isCustomer === undefined || contact.isCustomer === filter.isCustomer)
        .filter((contact) => filter.isSupplier === undefined || contact.isSupplier === filter.isSupplier)
        .filter((contact) => needle === undefined || fold(contact.name).includes(needle) || fold(contact.vatId ?? '').includes(needle) || personMatches(contact.id, needle));
      const keyOf = (contact: ContactRecord) => textSortKey(filter.sort === 'vatId' ? contact.vatId : filter.sort === 'place' ? contact.city : contact.name);
      const cursor = filter.after === undefined ? undefined : contactRows.get(filter.after.id);
      if (filter.after !== undefined && cursor === undefined) return [];
      const rows = found.map((contact) => ({ id: contact.id, key: keyOf(contact), row: contact }));
      return sortedPage(rows, { descending: filter.order === 'newest', limit: filter.limit, after: cursor === undefined ? undefined : { id: cursor.id, key: keyOf(cursor) } });
    },
    async persons(contactId, includeArchived) {
      const label = (person: ContactPersonRecord): string => (person.name ?? person.department ?? '').toLowerCase();
      return [...personRows.values()]
        .filter((person) => person.contactId === contactId && (includeArchived || person.archivedAt === null))
        .sort((a, b) => (label(a) === label(b) ? (a.id < b.id ? -1 : 1) : label(a) < label(b) ? -1 : 1));
    },
    getPerson: async (personId) => personRows.get(personId),
    async createPerson(contactId, fields) {
      const stamp = now().toISOString();
      const record: ContactPersonRecord = { ...fields, id: id(), contactId, archivedAt: null, createdAt: stamp, updatedAt: stamp };
      personRows.set(record.id, record);
      return record;
    },
    async updatePerson(personId, fields) {
      const record: ContactPersonRecord = { ...personOf(personId), ...fields, updatedAt: now().toISOString() };
      personRows.set(personId, record);
      return record;
    },
    async setPersonArchived(personId, archived) {
      const existing = personOf(personId);
      const record: ContactPersonRecord = { ...existing, archivedAt: archived ? (existing.archivedAt ?? now().toISOString()) : null };
      personRows.set(personId, record);
      return record;
    },
    async deletePerson(personId) {
      personRows.delete(personOf(personId).id);
    },
  };

  const itemInUse = (itemId: string): boolean => [...documentRows.values()].some((stored) => stored.lines.some((line) => line.itemId === itemId));
  const items: ItemRepository = {
    async create(fields: ItemFields) {
      if (fields.number !== null && [...itemRows.values()].some((item) => item.number === fields.number)) {
        throw new InvoicingError('item_number_taken', `Another item has the number ${fields.number}.`);
      }
      const stamp = now().toISOString();
      const record: ItemRecord = { ...fields, id: id(), archivedAt: null, version: 1, createdAt: stamp, updatedAt: stamp };
      itemRows.set(record.id, record);
      return record;
    },
    async update(itemId, fields, expectedVersion) {
      const existing = itemRows.get(itemId);
      if (existing === undefined) throw new InvoicingError('item_not_found', `No item ${itemId}.`);
      if (existing.version !== expectedVersion) {
        throw new InvoicingError('item_version_conflict', `The item is at version ${existing.version}, not ${expectedVersion}. Read it again (item.get) and repeat the change.`);
      }
      if (fields.number !== null && [...itemRows.values()].some((item) => item.id !== itemId && item.number === fields.number)) {
        throw new InvoicingError('item_number_taken', `Another item has the number ${fields.number}.`);
      }
      const record: ItemRecord = { ...existing, ...fields, version: existing.version + 1, updatedAt: now().toISOString() };
      itemRows.set(itemId, record);
      return record;
    },
    get: async (itemId) => itemRows.get(itemId),
    async setArchived(itemId, archived) {
      const existing = itemRows.get(itemId);
      if (existing === undefined) throw new InvoicingError('item_not_found', `No item ${itemId}.`);
      if ((existing.archivedAt !== null) === archived) return existing;
      const record: ItemRecord = { ...existing, archivedAt: archived ? now().toISOString() : null, version: existing.version + 1, updatedAt: now().toISOString() };
      itemRows.set(itemId, record);
      return record;
    },
    async delete(itemId) {
      if (!itemRows.has(itemId)) throw new InvoicingError('item_not_found', `No item ${itemId}.`);
      if (itemInUse(itemId)) throw new InvoicingError('item_in_use', 'A document line uses this item. Archive it instead (item.archive).');
      itemRows.delete(itemId);
    },
    inUse: async (itemId) => itemInUse(itemId),
    async list(filter) {
      const needle = filter.search === undefined ? undefined : fold(filter.search);
      return [...itemRows.values()]
        .filter((item) => filter.includeArchived || item.archivedAt === null)
        .filter((item) => needle === undefined || [item.number ?? '', item.name, richTextToPlain(item.description)].some((text) => fold(text).includes(needle)))
        .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
        .filter((item) => filter.after === undefined || item.name > filter.after.name || (item.name === filter.after.name && item.id > filter.after.id))
        .slice(0, filter.limit);
    },
  };

  async function paymentsOf(stored: StoredDocument): Promise<DocumentPayment[]> {
    const payments: DocumentPayment[] = [];
    for (const payment of stored.payments) {
      const state = await options.entryState(payment.journalEntryId);
      if (state === 'gone') continue;
      payments.push({ ...payment, state });
    }
    return payments;
  }

  const paidOf = (payments: readonly DocumentPayment[]): number => payments.filter((payment) => payment.state === 'posted').reduce((sum, payment) => sum + payment.amount, 0);
  const deductedOf = (stored: StoredDocument): number => stored.deductions.reduce((sum, row) => sum + row.net + row.tax, 0);

  /** What issued, not cancelled invoices have deducted from an advance invoice (a reopened invoice does not count: its deductions are released until it is issued again). */
  function deductedByOf(advanceId: string): DeductedByRow[] {
    const rows: DeductedByRow[] = [];
    for (const stored of documentRows.values()) {
      if (stored.record.status !== 'issued') continue;
      for (const row of stored.deductions) {
        if (row.advanceDocumentId === advanceId) rows.push({ documentId: stored.record.id, number: stored.record.number, taxCodeKey: row.taxCodeKey, rateBp: row.rateBp, net: row.net, tax: row.tax });
      }
    }
    return rows;
  }

  /** The issued final invoice (not cancelled) that names the advance invoice, if any: it settles it. */
  function holderOf(advanceId: string): StoredDocument | undefined {
    for (const link of links) {
      if (link.relation !== 'final_for' || link.to !== advanceId) continue;
      const final = documentRows.get(link.from);
      if (final !== undefined && final.record.status !== 'cancelled') return final;
    }
    return undefined;
  }

  async function statusOf(stored: StoredDocument, payments: readonly DocumentPayment[]): Promise<DocumentStatus> {
    const { record } = stored;
    if (record.type === 'estimate' || record.status === 'draft' || record.status === 'cancelled' || record.status === 'reopened') return record.status;
    if (record.kind === 'advance' && holderOf(record.id) !== undefined) return 'settled';
    const paid = paidOf(payments);
    const deducted = deductedOf(stored);
    return (paid > 0 || deducted > 0) && paid + deducted >= record.grossTotal ? 'paid' : paid <= 0 ? 'issued' : 'partly_paid';
  }

  function deductionsOf(stored: StoredDocument): DocumentDetail['deductions'] {
    return stored.deductions.map((row) => ({
      ...row,
      advanceNumber: documentRows.get(row.advanceDocumentId)?.record.number ?? null,
      advanceIssueDate: documentRows.get(row.advanceDocumentId)?.record.issueDate ?? '',
    }));
  }

  function settledByOf(stored: StoredDocument): DocumentRecord['settledBy'] {
    const holder = stored.record.kind === 'advance' ? holderOf(stored.record.id) : undefined;
    return holder === undefined ? null : { documentId: holder.record.id, number: holder.record.number };
  }

  async function detail(stored: StoredDocument): Promise<DocumentDetail> {
    const payments = await paymentsOf(stored);
    const status = await statusOf(stored, payments);
    const documentId = stored.record.id;
    return {
      ...stored.record,
      status,
      revision: stored.revisions.length,
      settledBy: settledByOf(stored),
      deductions: deductionsOf(stored),
      deductedBy: stored.record.kind === 'advance' ? deductedByOf(stored.record.id) : [],
      lines: stored.lines,
      payments,
      links: links
        .filter((link) => link.from === documentId || link.to === documentId)
        .map((link) => ({
          fromDocumentId: link.from,
          toDocumentId: link.to,
          relation: link.relation,
          fromNumber: documentRows.get(link.from)?.record.number ?? null,
          toNumber: documentRows.get(link.to)?.record.number ?? null,
        })),
    };
  }

  function draftOf(documentId: string): StoredDocument {
    const stored = documentRows.get(documentId);
    if (stored === undefined) throw new InvoicingError('not_found', `No document ${documentId}.`);
    if (stored.record.status !== 'draft' && stored.record.status !== 'reopened') throw new InvoicingError('frozen', 'An issued document cannot be changed.');
    return stored;
  }

  function nextOf(sequence: StoredSequence, issueDate: string): { value: number; year: number } {
    const year = yearOf(issueDate);
    if (sequence.reset === 'yearly' && sequence.lastYear !== null) {
      if (year < sequence.lastYear) throw new InvoicingError('number_sequence_invalid', `The issue date is in ${year}, but numbers of ${sequence.lastYear} were given out already in this series.`);
      if (year > sequence.lastYear) return { value: 1, year };
    }
    return { value: sequence.nextValue, year };
  }

  function byNumber(type: 'invoice' | 'cancellation' | 'estimate', numbers: readonly string[]): InvoiceNumberHit[] {
    const hits: InvoiceNumberHit[] = [];
    for (const stored of documentRows.values()) {
      if (stored.record.type === type && stored.record.number !== null && numbers.includes(stored.record.number)) hits.push({ id: stored.record.id, number: stored.record.number, origin: stored.record.origin });
    }
    return hits.sort((a, b) => (a.number < b.number ? -1 : 1));
  }

  /** Documents that have a title or had one removed (ADR-0068). */
  const titledDocuments = new Set<string>();

  const documentNotes = new InMemoryRecordNotes();

  const documents: DocumentRepository = {
    notes: documentNotes,
    async createDraft(input) {
      if (!contactRows.has(input.contactId)) throw new InvoicingError('contact_not_found', `No contact ${input.contactId}.`);
      const { lines, totals, discount, title, ...header } = input;
      const record: DocumentRecord = {
        ...header,
        contactPersonId: header.contactPersonId ?? null,
        buyerReference: header.buyerReference ?? null,
        title: title ?? null,
        scanToPay: header.scanToPay ?? null,
        layoutRef: header.layoutRef ?? null,
        ...discountFields(discount ?? null, totals),
        id: id(),
        status: 'draft',
        origin: 'marie',
        settledBy: null,
        deductions: [],
        deductedBy: [],
        advanceDeductions: [...(input.advanceDeductions ?? [])],
        buyerAddress: null,
        number: null,
        netTotal: totals.net,
        taxTotal: totals.tax,
        grossTotal: totals.gross,
        totals,
        organizationSnapshot: null,
        contactSnapshot: null,
        taxProfileSnapshot: null,
        legalNotes: null,
        rendering: null,
        acknowledgedWarnings: null,
        renderedPdfFileId: null,
        contentHash: null,
        issuedAt: null,
        issuedBy: null,
        revision: 0,
        createdAt: now().toISOString(),
        createdBy: actor,
      };
      const stored: StoredDocument = { record, lines: [...lines], payments: [], file: undefined, revisions: [], episodes: [], deductions: [] };
      documentRows.set(record.id, stored);
      if (record.title !== null) titledDocuments.add(record.id);
      return detail(stored);
    },

    async updateDraft(documentId, patch) {
      const stored = draftOf(documentId);
      const { lines, totals, discount, scanToPay, layoutRef, title, ...header } = patch;
      if (title !== undefined) {
        stored.record = { ...stored.record, title };
        titledDocuments.add(documentId);
      }
      if (!contactRows.has(header.contactId)) throw new InvoicingError('contact_not_found', `No contact ${header.contactId}.`);
      const { advanceDeductions: _ignored, contactPersonId, buyerReference, ...headerFields } = header;
      stored.record = { ...stored.record, ...(contactPersonId !== undefined && { contactPersonId }), ...(buyerReference !== undefined && { buyerReference }) };
      stored.record = { ...stored.record, ...headerFields, ...(scanToPay !== undefined && { scanToPay }), ...(layoutRef !== undefined && { layoutRef }), ...(discount !== undefined && discountFields(discount, totals)), discountNet: totals.discountNet ?? 0, totals, netTotal: totals.net, taxTotal: totals.tax, grossTotal: totals.gross };
      stored.record = { ...stored.record, advanceDeductions: [...(header.advanceDeductions ?? stored.record.advanceDeductions)] };
      if (lines !== undefined) stored.lines = [...lines];
      return detail(stored);
    },

    async discardDraft(documentId) {
      if (draftOf(documentId).record.status === 'reopened') throw new InvoicingError('number_consumed', 'A reopened invoice keeps its number; issue it again or restore it, it cannot be discarded.');
      // The conversion link of an estimate goes with the invoice draft made from it.
      for (let index = links.length - 1; index >= 0; index -= 1) {
        const link = links[index] as (typeof links)[number];
        if (link.to === documentId && link.relation === 'converted_to') links.splice(index, 1);
      }
      documentRows.delete(documentId);
      titledDocuments.delete(documentId);
      documentNotes.delete(documentId);
    },

    async setTitle(documentId, title, { onlyIfNone = false } = {}) {
      const stored = documentRows.get(documentId);
      if (stored === undefined || (onlyIfNone && titledDocuments.has(documentId))) return false;
      stored.record = { ...stored.record, title };
      titledDocuments.add(documentId);
      return true;
    },

    async titledIds(ids) {
      return new Set(ids.filter((documentId) => titledDocuments.has(documentId)));
    },

    async get(documentId) {
      const stored = documentRows.get(documentId);
      return stored === undefined ? undefined : detail(stored);
    },

    async openTotals(on) {
      const totals = new Map<string, { currency: string; openCount: number; openAmount: number; overdueCount: number; overdueAmount: number }>();
      for (const stored of documentRows.values()) {
        const { record } = stored;
        if (record.type !== 'invoice') continue;
        const payments = await paymentsOf(stored);
        const status = await statusOf(stored, payments);
        if (status !== 'issued' && status !== 'partly_paid') continue;
        const open = record.grossTotal - deductedOf(stored) - paidOf(payments);
        const entry = totals.get(record.currency) ?? { currency: record.currency, openCount: 0, openAmount: 0, overdueCount: 0, overdueAmount: 0 };
        entry.openCount += 1;
        entry.openAmount += open;
        if (record.dueDate !== null && record.dueDate < on) {
          entry.overdueCount += 1;
          entry.overdueAmount += open;
        }
        totals.set(record.currency, entry);
      }
      return [...totals.values()].sort((a, b) => (a.currency < b.currency ? -1 : 1));
    },

    async turnoverByMonth(range, currency) {
      const sums = new Map<string, DocumentTurnoverRow>();
      let foreignCurrencyDocuments = 0;
      for (const stored of documentRows.values()) {
        const { record } = stored;
        if ((record.type !== 'invoice' && record.type !== 'credit_note') || record.status === 'draft' || record.status === 'cancelled') continue;
        const day = record.kind === 'advance' ? record.issueDate : record.serviceTo;
        if (day < range.from || day > range.to) continue;
        if (record.currency !== currency) {
          foreignCurrencyDocuments += 1;
          continue;
        }
        const year = Number(day.slice(0, 4));
        const month = Number(day.slice(5, 7));
        for (const line of stored.lines) {
          const held = stored.deductions.flatMap((row) => row.allocation).filter((share) => share.position === line.position);
          const net = line.net - held.reduce((total, share) => total + share.net, 0);
          const gross = line.gross - held.reduce((total, share) => total + share.net + share.tax, 0);
          const key = `${year}|${month}|${line.accountId}|${line.taxCodeKey}`;
          const known = sums.get(key);
          sums.set(key, { year, month, accountId: line.accountId, taxCodeKey: line.taxCodeKey, net: (known?.net ?? 0) + net, gross: (known?.gross ?? 0) + gross });
        }
      }
      return { rows: [...sums.values()].sort((a, b) => a.year - b.year || a.month - b.month || (a.accountId < b.accountId ? -1 : 1) || (a.taxCodeKey < b.taxCodeKey ? -1 : 1)), foreignCurrencyDocuments };
    },

    async recapitulativeRows(input) {
      const result: RecapitulativeDocumentRow[] = [];
      const within = (day: string): boolean => day >= input.from && day <= input.to;
      for (const stored of documentRows.values()) {
        const { record } = stored;
        if ((record.type !== 'invoice' && record.type !== 'credit_note') || record.status === 'draft') continue;
        const link = links.find((candidate) => candidate.relation === 'cancels' && candidate.to === record.id);
        const cancelling = link === undefined ? undefined : documentRows.get(link.from)?.record;
        const cancelledBy = cancelling === undefined || cancelling.status === 'draft' ? null : { documentId: cancelling.id, number: cancelling.number, issueDate: cancelling.issueDate };
        if (!within(record.issueDate) && !within(record.serviceTo) && !(cancelledBy !== null && within(cancelledBy.issueDate))) continue;
        const contact = record.contactId === null ? undefined : contactRows.get(record.contactId);
        const sums = new Map<string, number>();
        for (const line of stored.lines) {
          if (!input.taxCodes.includes(line.taxCodeKey)) continue;
          const held = stored.deductions.flatMap((row) => row.allocation).filter((share) => share.position === line.position);
          sums.set(line.taxCodeKey, (sums.get(line.taxCodeKey) ?? 0) + line.net - held.reduce((total, share) => total + share.net, 0));
        }
        for (const [taxCodeKey, net] of sums) {
          result.push({
            documentId: record.id,
            number: record.number,
            type: record.type,
            kind: record.kind,
            status: record.status,
            issueDate: record.issueDate,
            serviceTo: record.serviceTo,
            currency: record.currency,
            taxCodeKey,
            net,
            vatId: record.contactSnapshot?.vatId ?? contact?.vatId ?? null,
            customerName: record.contactSnapshot?.name ?? contact?.name ?? null,
            cancelledBy,
          });
        }
      }
      return result.sort((a, b) => (a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : a.taxCodeKey < b.taxCodeKey ? -1 : 1));
    },

    async list(filter) {
      const words = fold(filter.search ?? '').split(/\s+/u).filter(Boolean);
      const dateField = filter.dateField ?? 'issue';
      const matches: Array<{ summary: DocumentSummary; sortDate: string | null }> = [];
      const sortBy = filter.sort ?? 'date';
      const descending = filter.order !== 'oldest';
      const todaysOrder = sortBy === 'date' && descending;
      // The date of the order and of the period (ADR-0053); `payment`: the latest posted payment, inside the period when there is one.
      const sortDateOf = (stored: StoredDocument, payments: readonly DocumentPayment[]): string | null => {
        if (dateField === 'issue') return stored.record.issueDate;
        if (dateField === 'supply') return stored.record.serviceTo;
        const days = payments.filter((payment) => payment.state === 'posted' && (filter.from === undefined || payment.paymentDate >= filter.from) && (filter.to === undefined || payment.paymentDate <= filter.to)).map((payment) => payment.paymentDate);
        return days.length === 0 ? null : days.reduce((latest, day) => (day > latest ? day : latest));
      };
      for (const stored of documentRows.values()) {
        const payments = await paymentsOf(stored);
        const status = await statusOf(stored, payments);
        const { record } = stored;
        if (filter.status !== undefined && status !== filter.status && !(filter.status === 'issued' && status === 'reopened')) continue;
        if (filter.overdueOn !== undefined && !((status === 'issued' || status === 'partly_paid') && record.dueDate !== null && record.dueDate < filter.overdueOn)) continue;
        if (filter.type !== undefined && record.type !== filter.type) continue;
        if (filter.kind !== undefined && record.kind !== filter.kind) continue;
        if (filter.statuses !== undefined && !filter.statuses.includes(status)) continue;
        if (filter.types !== undefined && !filter.types.includes(record.type)) continue;
        if (filter.expiredOn !== undefined && !(record.type === 'estimate' && status === 'issued' && record.validUntil !== null && record.validUntil < filter.expiredOn)) continue;
        if (filter.contactId !== undefined && record.contactId !== filter.contactId) continue;
        const sortDate = sortDateOf(stored, payments);
        if (filter.from !== undefined || filter.to !== undefined) {
          if (sortDate === null) continue;
          if (filter.from !== undefined && sortDate < filter.from) continue;
          if (filter.to !== undefined && sortDate > filter.to) continue;
        }
        if (filter.amountFrom !== undefined && Math.abs(record.grossTotal) < filter.amountFrom) continue;
        if (filter.amountTo !== undefined && Math.abs(record.grossTotal) > filter.amountTo) continue;
        if (filter.ids !== undefined && !filter.ids.includes(record.id)) continue;
        if (words.length > 0) {
          const contactName = record.contactSnapshot?.name ?? (record.contactId === null ? undefined : contactRows.get(record.contactId)?.name) ?? '';
          const texts = [record.number ?? '', contactName, record.buyerAddress ?? '', record.title ?? '', ...stored.lines.flatMap((line) => [line.name, richTextToPlain(line.description), line.legacyText ?? '']), documentNotes.text(record.id) ?? ''].map(fold);
          if (!words.every((word) => (searchAmountOf(word) !== undefined && Math.abs(record.grossTotal) === searchAmountOf(word)) || texts.some((text) => text.includes(word)))) continue;
        }
        matches.push({ summary: { ...record, status, revision: stored.revisions.length, settledBy: settledByOf(stored), deductions: deductionsOf(stored), deductedBy: record.kind === 'advance' ? deductedByOf(record.id) : [], paidAmount: paidOf(payments) }, sortDate });
      }
      if (!todaysOrder) {
        // A missing value comes last in both directions; the cursor is looked up among all documents, one that left the filter included.
        const keyOf = async (stored: StoredDocument): Promise<SortKeyValue> => {
          const { record } = stored;
          if (sortBy === 'date') return sortDateOf(stored, await paymentsOf(stored));
          if (sortBy === 'due') return record.dueDate;
          if (sortBy === 'validUntil') return record.validUntil;
          if (sortBy === 'number') return naturalSortKey(record.number);
          if (sortBy === 'name') return textSortKey(record.contactSnapshot?.name ?? (record.contactId === null ? null : contactRows.get(record.contactId)?.name) ?? record.buyerAddress?.split('\n')[0]);
          if (sortBy === 'amount') return record.grossTotal;
          // `openAmount` of the output, only where a row shows one (a reopened invoice shows as issued, with 0).
          const payments = await paymentsOf(stored);
          const status = await statusOf(stored, payments);
          if (record.type === 'estimate') return null;
          if (status === 'reopened') return 0;
          return status === 'issued' || status === 'partly_paid' ? record.grossTotal - deductedOf(stored) - paidOf(payments) : null;
        };
        const cursor = filter.afterId === undefined ? undefined : documentRows.get(filter.afterId);
        if (filter.afterId !== undefined && cursor === undefined) return [];
        const rows = await Promise.all(matches.map(async (match) => ({ id: match.summary.id, key: await keyOf(documentRows.get(match.summary.id) as StoredDocument), row: match.summary })));
        return sortedPage(rows, { descending, limit: filter.limit, after: cursor === undefined ? undefined : { id: cursor.record.id, key: await keyOf(cursor) } });
      }
      // Newest first by (sort date, id); a document without a date comes first.
      matches.sort((a, b) => {
        if (a.sortDate !== b.sortDate) return a.sortDate === null ? -1 : b.sortDate === null ? 1 : a.sortDate < b.sortDate ? 1 : -1;
        return a.summary.id < b.summary.id ? 1 : a.summary.id > b.summary.id ? -1 : 0;
      });
      let start = 0;
      if (filter.afterId !== undefined) {
        const index = matches.findIndex((match) => match.summary.id === filter.afterId);
        if (index < 0) return [];
        start = index + 1;
      }
      return matches.slice(start, start + filter.limit).map((match) => match.summary);
    },

    async ensureSequence(scope, defaults: { pattern: string; reset: SequenceReset }) {
      const existing = sequenceRows.get(scope);
      if (existing !== undefined) return existing;
      parsePattern(defaults.pattern, defaults.reset, options.constraints);
      const sequence: StoredSequence = { id: id(), scope, pattern: defaults.pattern, nextValue: 1, reset: defaults.reset, lastYear: null, issued: [] };
      sequenceRows.set(scope, sequence);
      return sequence;
    },

    sequences: async () => [...sequenceRows.values()],

    async setSequence(scope, change) {
      const sequence = sequenceRows.get(scope);
      if (sequence === undefined) throw new InvoicingError('number_sequence_invalid', 'The sequence does not exist yet.');
      const highest = sequence.issued.filter((entry) => change.reset === 'never' || entry.year === sequence.lastYear).reduce((max, entry) => Math.max(max, entry.value), 0);
      if (change.nextValue <= highest) {
        throw new InvoicingError('number_sequence_invalid', `The next value must be above the last number issued (${highest}).`);
      }
      const next: StoredSequence = { ...sequence, pattern: change.pattern, reset: change.reset, nextValue: change.nextValue };
      sequenceRows.set(scope, next);
      return next;
    },

    async peekNumber(scope, issueDate) {
      const sequence = sequenceRows.get(scope);
      if (sequence === undefined) return undefined;
      const { value, year } = nextOf(sequence, issueDate);
      return { sequenceId: sequence.id, number: formatNumber(sequence.pattern, value, year), value, year };
    },

    async allocateNumber(scope, issueDate): Promise<AllocatedNumber> {
      const sequence = sequenceRows.get(scope);
      if (sequence === undefined) throw new InvoicingError('number_sequence_invalid', 'The sequence does not exist yet.');
      const { value, year } = nextOf(sequence, issueDate);
      const number = formatNumber(sequence.pattern, value, year);
      if ([...documentRows.values()].some((stored) => stored.record.type === scope && stored.record.number === number)) {
        throw new InvoicingError('number_conflict', `The number ${number} exists already (an invoice of another system has it); set the next value of the sequence above it (number_sequence.set).`);
      }
      sequenceRows.set(scope, { ...sequence, issued: [...sequence.issued, { year, value }], nextValue: value + 1, lastYear: year });
      return { sequenceId: sequence.id, number, value, year };
    },

    async freeze(documentId, input) {
      const stored = draftOf(documentId);
      const reissue = stored.record.status === 'reopened';
      if (reissue && stored.record.contentHash === input.pdf.sha256) throw new InvoicingError('nothing_changed', 'Nothing changed; restore the invoice instead of issuing it again.');
      const fileId = id();
      if (input.final !== undefined) {
        const relation = input.final.relation ?? 'final_for';
        // the links and the deductions of an earlier issue go (a reopened final invoice is issued again with a list that may have changed)
        for (let index = links.length - 1; index >= 0; index -= 1) {
          const link = links[index] as (typeof links)[number];
          if ((link.relation === 'final_for' || link.relation === 'deducts_from') && link.from === documentId) links.splice(index, 1);
        }
        stored.deductions = [];
        for (const advanceId of input.final.advanceIds) {
          const advance = documentRows.get(advanceId);
          if (advance === undefined || advance.record.kind !== 'advance') throw new InvoicingError('advance_invoice_invalid', relation === 'final_for' ? 'A final invoice settles advance invoices only.' : 'An invoice deducts advance invoices only.');
          if (relation === 'final_for' && holderOf(advanceId) !== undefined) throw new InvoicingError('advance_taken', 'Another final invoice that is not cancelled settles this advance invoice.');
          const advanceStatus = await statusOf(advance, await paymentsOf(advance));
          if (advanceStatus !== 'issued' && advanceStatus !== 'partly_paid' && advanceStatus !== 'paid') throw new InvoicingError('advance_invoice_invalid', `Only an issued advance invoice can be settled (this one is ${advanceStatus}).`);
          if (advance.record.contactId !== stored.record.contactId || advance.record.currency !== stored.record.currency) throw new InvoicingError('advance_invoice_invalid', 'The advance invoice and the final invoice must have the same contact and currency.');
          if ((await paymentsOf(advance)).some((payment) => payment.state === 'draft')) throw new InvoicingError('advance_has_draft_payment', 'A payment of the advance invoice is still a draft entry.');
          links.push({ from: documentId, to: advanceId, relation });
        }
        stored.deductions = input.final.deductions.map((row) => ({ ...row, allocation: [...row.allocation] }));
        if (relation === 'deducts_from') {
          stored.record = { ...stored.record, advanceDeductions: [...(input.final.advanceDeductions ?? [])] };
          // what issued invoices deduct from an advance invoice never exceeds what was received on it (the database checks it at the commit)
          for (const advanceId of input.final.advanceIds) {
            const advance = documentRows.get(advanceId) as StoredDocument;
            const live = [...deductedByOf(advanceId), ...stored.deductions.filter((row) => row.advanceDocumentId === advanceId).map((row) => ({ taxCodeKey: row.taxCodeKey, rateBp: row.rateBp, net: row.net, tax: row.tax }))];
            if (receivedBelow(receivedByRate(advance.lines, await paymentsOf(advance)), live)) throw new InvoicingError('validation_failed', 'The deductions of the invoices are more than was received on the advance invoice.');
          }
        }
      }
      stored.file = { id: fileId, ...input.pdf };
      stored.record = {
        ...stored.record,
        status: 'issued',
        layoutRef: null,
        number: input.allocation === null ? stored.record.number : input.allocation.number,
        organizationSnapshot: { ...input.organization },
        contactSnapshot: input.contact,
        taxProfileSnapshot: input.taxProfile,
        legalNotes: input.legalNotes,
        rendering: input.rendering,
        acknowledgedWarnings: input.acknowledgedWarnings,
        renderedPdfFileId: fileId,
        contentHash: input.pdf.sha256,
        issuedAt: now().toISOString(),
        issuedBy: actor,
      };
      const revisionNumber = stored.revisions.length + 1;
      const episode = stored.episodes.find((candidate) => candidate.state === 'open');
      if (reissue && episode !== undefined) {
        const superseded = stored.revisions[episode.revision - 1] as StoredRevision;
        superseded.record = {
          ...superseded.record,
          supersededAt: now().toISOString(),
          supersededBy: actor,
          supersededByRevision: revisionNumber,
          supersedeReason: episode.reason,
          supersedePolicy: episode.policy,
          leftMarie: episode.leftMarie,
        };
        stored.episodes = stored.episodes.map((candidate) => (candidate === episode ? { ...candidate, state: 'reissued' as const, closedAt: now().toISOString(), closedBy: actor } : candidate));
      }
      stored.revisions.push({
        record: {
          revision: revisionNumber,
          number: stored.record.number as string,
          issueDate: stored.record.issueDate,
          grossTotal: stored.record.grossTotal,
          pdfFileId: fileId,
          structuredFileId: null,
          contentHash: input.pdf.sha256,
          issuedAt: stored.record.issuedAt as string,
          issuedBy: actor,
          supersededAt: null,
          supersededBy: null,
          supersededByRevision: null,
          supersedeReason: null,
          supersedePolicy: null,
          leftMarie: null,
        },
        frozen: { record: { ...stored.record }, lines: [...stored.lines] },
        file: { id: fileId, ...input.pdf },
      });
      return detail(stored);
    },

    async importIssued(input: ImportedInvoiceInput) {
      if (input.contactId !== null && !contactRows.has(input.contactId)) throw new InvoicingError('contact_not_found', `No contact ${input.contactId}.`);
      if ([...documentRows.values()].some((stored) => stored.record.type === input.type && stored.record.number === input.number)) {
        throw new InvoicingError('number_conflict', 'A document with this number exists already in this series. Set the next value of the sequence above it (number_sequence.set).');
      }
      // the same bytes are held by one file only
      const shared = input.pdf !== null && [...documentRows.values()].some((stored) => stored.file?.sha256 === input.pdf?.sha256);
      const fileId = input.pdf === null || shared ? null : id();
      const file = fileId === null || input.pdf === null ? undefined : { id: fileId, ...input.pdf };
      const stamp = now().toISOString();
      const record: DocumentRecord = {
        id: id(),
        type: input.type,
        status: 'issued',
        number: input.number,
        origin: 'import',
        kind: input.kind,
        expectedSupply: null,
        advanceInvoiceIds: [],
        advanceDeductions: [],
        settledBy: null,
        deductions: [],
        deductedBy: [],
        contactId: input.contactId,
        contactPersonId: null,
        buyerReference: null,
        buyerAddress: input.buyerAddress,
        issueDate: input.issueDate,
        serviceFrom: input.serviceFrom,
        serviceTo: input.serviceTo,
        dueDate: input.dueDate,
        validUntil: null,
        currency: input.currency,
        language: input.language,
        priceMode: 'net',
        headerText: input.headerText,
        footerText: input.footerText,
        paymentTerms: null,
        title: input.title ?? null,
        scanToPay: null,
        layoutRef: null,
        ...discountFields(input.discount ?? null, input.totals),
        netTotal: input.totals.net,
        taxTotal: input.totals.tax,
        grossTotal: input.totals.gross,
        totals: input.totals,
        organizationSnapshot: null,
        contactSnapshot: null,
        taxProfileSnapshot: null,
        legalNotes: null,
        rendering: null,
        acknowledgedWarnings: null,
        renderedPdfFileId: fileId,
        contentHash: file?.sha256 ?? null,
        issuedAt: stamp,
        issuedBy: actor,
        revision: file === undefined ? 0 : 1,
        createdAt: stamp,
        createdBy: actor,
      };
      const stored: StoredDocument = { record, lines: [...input.lines], payments: [], file, revisions: [], episodes: [], deductions: [] };
      if (record.title !== null) titledDocuments.add(record.id);
      if (file !== undefined) {
        stored.revisions.push({
          record: {
            revision: 1,
            number: input.number,
            issueDate: input.issueDate,
            grossTotal: input.totals.gross,
            pdfFileId: file.id,
            structuredFileId: null,
            contentHash: file.sha256,
            issuedAt: stamp,
            issuedBy: actor,
            supersededAt: null,
            supersededBy: null,
            supersededByRevision: null,
            supersedeReason: null,
            supersedePolicy: null,
            leftMarie: null,
          },
          frozen: { record: { ...record }, lines: [...input.lines] },
          file,
        });
      }
      documentRows.set(record.id, stored);
      return detail(stored);
    },

    invoicesByNumber: async (numbers) => byNumber('invoice', numbers),
    cancellationsByNumber: async (numbers) => byNumber('cancellation', numbers),
    estimatesByNumber: async (numbers) => byNumber('estimate', numbers),

    currentPolicy: async () => policyChanges.at(-1)?.policy ?? DEFAULT_INVOICE_POLICY,

    async setPolicy(policy: InvoicePolicy) {
      const previous = policyChanges.at(-1)?.policy ?? DEFAULT_INVOICE_POLICY;
      if (previous === policy) throw new InvoicingError('policy_unchanged', `The policy is ${policy} already.`);
      const change: PolicyChange = { policy, previousPolicy: previous, changedAt: now().toISOString(), changedBy: actor };
      policyChanges.push(change);
      return change;
    },

    policyHistory: async (limit) => [...policyChanges].reverse().slice(0, limit),

    // The in-memory store has no audit log of its own: the history is the database's.
    history: async () => [],

    async revisions(documentId) {
      const stored = documentRows.get(documentId);
      if (stored === undefined) throw new InvoicingError('not_found', `No document ${documentId}.`);
      const result: RevisionRecord[] = [];
      for (const revision of stored.revisions) {
        const isCurrent = revision.record.revision === stored.revisions.length;
        result.push({ ...revision.record, isCurrent, leftMarie: isCurrent ? await leftOf(revision.file.id) : revision.record.leftMarie });
      }
      return result;
    },

    episodes: async (documentId) => [...(documentRows.get(documentId)?.episodes ?? [])],

    async reopen(documentId, input) {
      const stored = documentRows.get(documentId);
      if (stored === undefined) throw new InvoicingError('not_found', `No document ${documentId}.`);
      const payments = await paymentsOf(stored);
      const status = await statusOf(stored, payments);
      const revision = stored.revisions.at(-1);
      if (status === 'settled') throw new InvoicingError('settled_by_final_invoice', 'An advance invoice that a final invoice settles cannot be reopened.');
      if (deductedByOf(documentId).length > 0) throw new InvoicingError('advance_deducted', 'Invoices deduct from this advance invoice; correct them first.');
      if (!(status === 'issued' || (status === 'paid' && (stored.record.kind === 'final' || stored.deductions.length > 0))) || revision === undefined) throw new InvoicingError('wrong_status', `Only an issued invoice can be reopened (it is ${status}).`);
      if (payments.some((payment) => payment.state !== 'reversed')) throw new InvoicingError('has_payments', 'Payments are recorded on the invoice; reverse them first.');
      const policy = policyChanges.at(-1)?.policy ?? DEFAULT_INVOICE_POLICY;
      const left = await leftOf(revision.file.id);
      if (policy === 'strict') throw new InvoicingError('policy_strict', 'The invoice policy is strict.');
      if (left !== null && policy === 'until_released') throw new InvoicingError('left_marie', `The invoice has left MARIE (${left.kind}).`);
      if (left !== null && (input.reason === null || input.reason.trim() === '')) throw new InvoicingError('reason_required', 'A reason is required to reopen an invoice that has left MARIE.');
      const episode: ReopenEpisode = {
        id: id(),
        documentId,
        revision: revision.record.revision,
        reopenedAt: now().toISOString(),
        reopenedBy: actor,
        reason: input.reason,
        policy,
        leftMarie: left,
        state: 'open',
        closedAt: null,
        closedBy: null,
      };
      stored.episodes.push(episode);
      stored.record = { ...stored.record, status: 'reopened' };
      return episode;
    },

    async cancelReopen(documentId) {
      const stored = documentRows.get(documentId);
      const episode = stored?.episodes.find((candidate) => candidate.state === 'open');
      if (stored === undefined || episode === undefined) throw new InvoicingError('not_reopened', 'The invoice is not reopened.');
      const revision = stored.revisions[episode.revision - 1] as StoredRevision;
      for (const advanceId of new Set(stored.deductions.map((row) => row.advanceDocumentId))) {
        // restored, the invoice deducts again: what is left of the advance invoice has to cover it
        const advance = documentRows.get(advanceId) as StoredDocument;
        const live = [...deductedByOf(advanceId), ...stored.deductions.filter((row) => row.advanceDocumentId === advanceId)];
        if (receivedBelow(receivedByRate(advance.lines, await paymentsOf(advance)), live)) throw new InvoicingError('advance_credit_held', 'What is left of an advance invoice no longer covers the deductions of this invoice; it cannot be restored.');
      }
      // the title is not part of a revision (ADR-0068): it stays as it is now
      stored.record = { ...revision.frozen.record, status: 'issued', title: stored.record.title };
      stored.lines = [...revision.frozen.lines];
      stored.file = revision.file;
      stored.episodes = stored.episodes.map((candidate) => (candidate === episode ? { ...candidate, state: 'cancelled' as const, closedAt: now().toISOString(), closedBy: actor } : candidate));
      return detail(stored);
    },

    async linkCancellation(cancellationId, invoiceId) {
      const original = documentRows.get(invoiceId);
      if (original === undefined) throw new InvoicingError('not_found', `No document ${invoiceId}.`);
      if (deductedByOf(invoiceId).length > 0) throw new InvoicingError('advance_deducted', 'Invoices deduct from this advance invoice; correct them first.');
      if ((await statusOf(original, await paymentsOf(original))) === 'settled') throw new InvoicingError('settled_by_final_invoice', 'An advance invoice that a final invoice settles cannot be cancelled.');
      const rows = (await paymentsOf(original)).filter((row) => row.state !== 'reversed');
      if (rows.some((row) => row.state === 'draft') || rows.reduce((sum, row) => sum + row.amount, 0) !== 0) {
        throw new InvoicingError('has_payments', 'Payments are recorded on the invoice; reverse them first (or pay back what was paid in full).');
      }
      const cancellation = documentRows.get(cancellationId);
      if (cancellation?.record.origin === 'import' && original.record.origin !== 'import') throw new InvoicingError('not_imported', 'A cancellation document issued in another system can only cancel an invoice that was issued in another system.');
      links.push({ from: cancellationId, to: invoiceId, relation: 'cancels' });
      original.record = { ...original.record, status: 'cancelled' };
    },

    async setEstimateStatus(estimateId, status) {
      const stored = documentRows.get(estimateId);
      if (stored === undefined) throw new InvoicingError('not_found', `No document ${estimateId}.`);
      if (stored.record.type !== 'estimate' || stored.record.status === 'draft') throw new InvoicingError('wrong_status', 'Only an issued estimate can be accepted or declined.');
      stored.record = { ...stored.record, status };
      return detail(stored);
    },

    async linkConversion(estimateId, invoiceDraftId) {
      const estimate = documentRows.get(estimateId);
      const target = documentRows.get(invoiceDraftId);
      if (estimate === undefined || target === undefined) throw new InvoicingError('not_found', 'No such document.');
      // the database guard (0058): two documents of the old system are linked whatever the status of the invoice (issued or later) and of the estimate
      const imported = estimate.record.origin === 'import' && target.record.origin === 'import';
      if (estimate.record.type !== 'estimate' || target.record.type !== 'invoice') throw new InvoicingError('wrong_status', 'An issued or accepted estimate is converted to an invoice draft.');
      if (imported) {
        if (estimate.record.status === 'draft' || target.record.status === 'draft') throw new InvoicingError('wrong_status', 'An estimate of the old system is linked to an issued invoice of the old system.');
      } else if ((estimate.record.status !== 'issued' && estimate.record.status !== 'accepted') || target.record.status !== 'draft') {
        throw new InvoicingError('wrong_status', 'An issued or accepted estimate is converted to an invoice draft.');
      }
      links.push({ from: estimateId, to: invoiceDraftId, relation: 'converted_to' });
    },

    async addPayment(input) {
      const stored = documentRows.get(input.documentId);
      if (stored === undefined) throw new InvoicingError('not_found', `No document ${input.documentId}.`);
      // the database triggers (0011, 0020) enforce the same: a refund goes on a paid or partly paid invoice and stays within what is paid
      const existing = await paymentsOf(stored);
      const status = await statusOf(stored, existing);
      if (status === 'settled') throw new InvoicingError('settled_by_final_invoice', 'A final invoice settles this advance invoice; nothing is paid or paid back on it any more.');
      if (input.amount < 0) {
        const refundable = existing.filter((row) => row.state === 'posted' || (row.state === 'draft' && row.amount < 0)).reduce((sum, row) => sum + row.amount, 0);
        if (status !== 'partly_paid' && status !== 'paid') throw new InvoicingError('wrong_status', 'A refund is recorded on a partly paid or paid invoice.');
        if (refundable + input.amount < 0) throw new InvoicingError('overrefund', `The refund (${-input.amount}) is more than the posted payments less refunds cover (${refundable}).`);
        const held = deductedByOf(input.documentId);
        if (held.length > 0) {
          const counted = existing.filter((row) => row.state === 'posted' || (row.state === 'draft' && row.amount < 0)).map((row) => ({ state: 'posted' as const, allocation: row.allocation }));
          if (receivedBelow(receivedByRate(stored.lines, [...counted, { state: 'posted' as const, allocation: input.allocation }]), held)) {
            throw new InvoicingError('advance_credit_held', 'Invoices deduct from this advance invoice: only what is left of it can be paid back.');
          }
        }
      } else if (status !== 'issued' && status !== 'partly_paid') {
        throw new InvoicingError('wrong_status', 'A payment is recorded on an issued, unpaid or partly paid invoice.');
      }
      const payment = { id: id(), documentId: input.documentId, journalEntryId: input.journalEntryId, paymentDate: input.paymentDate, amount: input.amount, role: input.role, bankAccountId: input.bankAccountId, allocation: input.allocation, createdAt: now().toISOString() };
      stored.payments.push(payment);
      return { ...payment, state: 'draft' as const };
    },

    getFile: async (documentId, revision) => {
      const stored = documentRows.get(documentId);
      return revision === undefined ? stored?.file : stored?.revisions[revision - 1]?.file;
    },

    async sameAsCurrentRevision(documentId) {
      const stored = documentRows.get(documentId);
      const episode = stored?.episodes.find((candidate) => candidate.state === 'open');
      if (stored === undefined || episode === undefined) return false;
      const frozen = (stored.revisions[episode.revision - 1] as StoredRevision).frozen;
      const header = (record: DocumentRecord) => [record.contactId, record.issueDate, record.serviceFrom, record.serviceTo, record.dueDate, record.currency, record.language, record.priceMode, record.headerText, record.footerText, record.paymentTerms, record.totals, record.discountBp, record.discountAmount, record.contactPersonId ?? null, record.buyerReference ?? null];
      const named = (record: DocumentRecord) => JSON.stringify([[...record.advanceInvoiceIds].sort(), record.advanceDeductions]);
      return JSON.stringify(header(stored.record)) === JSON.stringify(header(frozen.record)) && JSON.stringify(stored.lines) === JSON.stringify(frozen.lines) && named(stored.record) === named(frozen.record);
    },

    async contactPersonInUse(personId) {
      const names = (record: DocumentRecord): boolean => record.contactPersonId === personId || record.contactSnapshot?.contactPerson?.id === personId;
      return [...documentRows.values()].some((stored) => names(stored.record) || stored.revisions.some((revision) => names(revision.frozen.record)));
    },

    async contactInUse(contactId) {
      return [...documentRows.values()].some((stored) => stored.record.contactId === contactId);
    },

    async addDelivery(input) {
      const delivery: DocumentDeliveryRecord = { ...input, to: [...input.to], cc: [...input.cc], id: id(), sentAt: now().toISOString(), sentBy: actor };
      deliveryRows.push(delivery);
      return delivery;
    },

    deliveries: async (documentId) => deliveryRows.filter((delivery) => delivery.documentId === documentId).reverse(),
  };

  let mailRow: MailSettingsRecord | undefined;
  const mailSettings: MailSettingsRepository = {
    current: async () => mailRow,
    save: async (fields, passwordSealed) => {
      mailRow = { ...fields, passwordSealed, updatedAt: now().toISOString() };
      return mailRow;
    },
  };

  async function paymentReversalBlocker(entryId: string): Promise<PaymentReversalBlocker | undefined> {
    for (const stored of documentRows.values()) {
      const all = await paymentsOf(stored);
      for (const payment of all.filter((row) => row.journalEntryId === entryId && row.state === 'posted')) {
        if ((await statusOf(stored, all)) === 'settled') {
          return { code: 'settled_by_final_invoice', message: 'A final invoice settles this advance invoice; its payments stay as they are.' };
        }
        if (payment.amount < 0 && stored.record.status === 'cancelled') {
          return { code: 'refund_of_cancelled_invoice', message: 'The invoice was cancelled after this refund; its refund cannot be reversed.' };
        }
        if (payment.amount > 0) {
          const counted = all.filter((row) => row.state === 'posted' || (row.state === 'draft' && row.amount < 0));
          if (counted.reduce((sum, row) => sum + row.amount, 0) - payment.amount < 0) {
            return { code: 'overrefund', message: 'This payment was paid back (in part) already; reverse the refund first.' };
          }
          const held = deductedByOf(stored.record.id);
          if (stored.record.kind === 'advance' && held.length > 0) {
            const staying = counted.filter((row) => row.id !== payment.id).map((row) => ({ state: 'posted' as const, allocation: row.allocation }));
            if (receivedBelow(receivedByRate(stored.lines, staying), held)) {
              return { code: 'advance_credit_held', message: 'Invoices deduct from this advance invoice; this payment cannot be reversed while what they deducted is more than what would stay received.' };
            }
          }
        }
      }
    }
    return undefined;
  }

  const archive = createInMemoryArchive({
    newId: id,
    contactName: async (contactId) => contactRows.get(contactId)?.name ?? null,
    ...(options.archivedIsDocument !== undefined && { isDocument: options.archivedIsDocument }),
  });

  const invoiceNoteTexts: InMemoryInvoicing['invoiceNoteTexts'] = (entry) => {
    const carried = new Set<string | undefined>(entry.lines.map((line) => line.documentId));
    if (entry.sourceType === 'document') carried.add(entry.sourceId);
    for (const stored of documentRows.values()) if (stored.payments.some((payment) => payment.journalEntryId === entry.id)) carried.add(stored.record.id);
    return [...[...carried].flatMap((documentId) => (documentId === undefined ? [] : (documentNotes.text(documentId) ?? []))), ...archive.noteTextsOfEntry(entry.id)];
  };

  return { profiles, contacts, items, documents, archive, mailSettings, layouts, fonts, paymentReversalBlocker, invoiceNoteTexts };
}

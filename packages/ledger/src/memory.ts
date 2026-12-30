import { randomUUID } from 'node:crypto';
import { InMemoryRecordNotes, sortedPage, textSortKey, type SortKeyValue, type Actor } from '@marie/core';
import { balancedPerCurrency } from './balance.js';
import {
  type Filing,
  type FilingActor,
  type FilingDetail,
  type FilingFilter,
  type FilingRepository,
  type NewExternalFiling,
  type NewFiling,
} from './filing-repository.js';
import type { ExternalReference, ImportRepository, ImportRun, NewExternalReference } from './imports.js';
import {
  LedgerError,
  type BankAccount,
  type BankAccountChanges,
  type BankAccountRepository,
  type NewBankAccount,
  type SeamConflicts,
  type Account,
  type AccountLine,
  type AccountMovement,
  type CashReceiptRow,
  type DirectIncomeRow,
  type EntrySourceType,
  type EntryStatus,
  type MoneyFlowDay,
  type MoneyFlowQuery,
  type NewAccount,
  type DebitTotal,
  type EntryFilter,
  type FiscalYear,
  type AgentDraft,
  type EntryMaker,
  type EntrySearchText,
  type JournalEntry,
  type JournalEntrySummary,
  type LedgerRepository,
  type LinePosition,
  type NonDeductibleTaxLine,
  type VatLine,
  type NewDraft,
  type NewTaxProfilePeriod,
  type OrganizationInfo,
  type OrganizationRepository,
  type TaxProfilePeriod,
  type TaxLineRecord,
  type TaxProfileRepository,
} from './repository.js';

/**
 * Repository over plain arrays for fast unit tests and demos. It applies the
 * same business rules as the database (balance, post once, reverse once) but
 * has no transactions, no tenants and no closed fiscal periods. Given the
 * filing repository it shares a unit of work with, it applies the lock of
 * filed periods as well.
 */
export class InMemoryLedgerRepository implements LedgerRepository {
  readonly #accounts: Account[] = [];
  readonly #entries: JournalEntry[] = [];
  readonly #filings: InMemoryFilingRepository | undefined;
  readonly #years = new Map<number, FiscalYear>();
  #lastSequenceNo = 0;
  readonly #reversalGuards: Array<(entry: JournalEntry) => Promise<void>> = [];

  /**
   * What the database triggers of other areas refuse when an entry is reversed (the payment guard of invoices): the composition root
   * hands in a function that throws a `LedgerError`. Runs before the reversal draft exists.
   */
  addReversalGuard(guard: (entry: JournalEntry) => Promise<void>): void {
    this.#reversalGuards.push(guard);
  }

  readonly #makers = new Map<string, EntryMaker>();
  readonly #currentActor: (() => Actor | undefined) | undefined;

  /** `currentActor`: who is acting, for the maker of an entry; the database takes it from the transaction. */
  constructor(filings?: InMemoryFilingRepository, currentActor?: () => Actor | undefined) {
    this.#filings = filings;
    this.#currentActor = currentActor;
  }

  async getEntryMaker(id: string): Promise<EntryMaker | undefined> {
    return this.#entries.some((entry) => entry.id === id) ? this.#makers.get(id) : undefined;
  }

  /** Knows its accounts only: receipts, invoices and bank movements live in other stores. */
  async searchTextOf(entryIds: readonly string[]): Promise<ReadonlyMap<string, EntrySearchText>> {
    const names = new Map((await this.listAccounts({ activeOnly: false })).map((account) => [account.id, account.name]));
    return new Map(
      this.#entries
        .filter((entry) => entryIds.includes(entry.id))
        .map((entry) => [entry.id, { text: [entry.sequenceNo, ...entry.lines.map((line) => names.get(line.accountId))].filter((part) => part !== undefined).join('\n'), amounts: [] }]),
    );
  }

  async listAgentDrafts(grantIds: readonly string[]): Promise<readonly AgentDraft[]> {
    return this.#entries.flatMap((entry) => {
      const maker = this.#makers.get(entry.id);
      if (entry.status !== 'draft' || maker?.actorType !== 'agent' || maker.grantId === null || !grantIds.includes(maker.grantId)) return [];
      return [{ entry, maker }];
    });
  }

  /** Refuses an entry with a tax line in the period of a submitted filing (the in-memory twin of the posting trigger). */
  #assertNotFiled(entry: Pick<JournalEntry, 'entryDate' | 'lines'>): void {
    if (this.#filings === undefined) return;
    for (const line of entry.lines) {
      if (line.tax === undefined) continue;
      const date = line.tax.pointDate ?? entry.entryDate;
      const filing = this.#filings.submittedCovering(date);
      if (filing !== undefined) {
        if (filing.origin === 'external') {
        throw new LedgerError('period_filed', `The tax period ${filing.periodStart} to ${filing.periodEnd} was filed in another system on ${filing.submittedOn ?? 'an unknown date'}; a line with tax point ${date} cannot be posted unless that record is withdrawn.`);
      }
      throw new LedgerError('period_filed', `The tax period ${filing.periodStart} to ${filing.periodEnd} was filed (${filing.formKey}); a line with tax point ${date} cannot be posted. Start a correction first (an error); a credit note or refund is booked with its own date instead (ADR-0021).`);
      }
    }
  }

  /** The in-memory twin of the posting trigger: no posting into a closed fiscal year. */
  #assertYearOpen(entryDate: string): void {
    const year = Number(entryDate.slice(0, 4));
    if (this.#years.get(year)?.status === 'closed') throw new LedgerError('period_closed', `Fiscal period ${year} is closed.`);
  }

  async listFiscalYears(): Promise<readonly FiscalYear[]> {
    return [...this.#years.values()].sort((a, b) => a.year - b.year);
  }

  async postedEntryYears(): Promise<readonly number[]> {
    return [...new Set(this.#entries.filter((entry) => entry.status === 'posted').map((entry) => Number(entry.entryDate.slice(0, 4))))].sort((a, b) => a - b);
  }

  async closeFiscalYear(year: number, options: { readonly imported: boolean; readonly closedAt?: string; readonly closedBy?: { readonly type: string; readonly id: string } }): Promise<FiscalYear> {
    const existing = this.#years.get(year);
    if (existing?.status === 'closed') {
      if (existing.imported === options.imported) return existing;
      throw new LedgerError('year_already_closed', `Fiscal year ${year} is closed already.`);
    }
    const closed: FiscalYear = { year, status: 'closed', imported: options.imported, closedAt: options.closedAt ?? null, closedBy: options.closedBy ?? null };
    this.#years.set(year, closed);
    return closed;
  }

  async createAccount(input: NewAccount): Promise<Account> {
    if (this.#accounts.some((account) => account.key === input.key)) {
      throw new LedgerError('duplicate_account_key', `Account key "${input.key}" already exists.`);
    }
    if (input.templateKey !== undefined && this.#accounts.some((account) => account.templateKey === input.templateKey)) {
      throw new LedgerError('duplicate_template_key', `Template key "${input.templateKey}" is already installed.`);
    }
    if (input.systemRole !== undefined && this.#accounts.some((account) => account.systemRole === input.systemRole)) {
      throw new LedgerError('duplicate_system_role', `System role "${input.systemRole}" is already taken.`);
    }
    if (input.parentId !== undefined && !this.#accounts.some((account) => account.id === input.parentId)) {
      throw new LedgerError('unknown_account', `No parent account ${input.parentId}.`);
    }
    const account: Account = {
      id: randomUUID(),
      key: input.key,
      name: input.name,
      kind: input.kind,
      active: true,
      templateKey: input.templateKey ?? null,
      systemRole: input.systemRole ?? null,
      defaultTaxCode: input.defaultTaxCode ?? null,
      deductibleBp: input.deductibleBp ?? 10_000,
      visibleInSimpleMode: input.visibleInSimpleMode ?? true,
      parentId: input.parentId ?? null,
      imported: input.imported ?? false,
      reportsAs: input.reportsAs ?? null,
      defaultPrivateShareBp: null,
      defaultPrivateShareNote: null,
    };
    this.#accounts.push(account);
    return account;
  }

  async listAccounts(filter: { activeOnly: boolean }): Promise<readonly Account[]> {
    return this.#accounts
      .filter((account) => !filter.activeOnly || account.active)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  async setAccountActive(id: string, active: boolean): Promise<Account> {
    const index = this.#accounts.findIndex((account) => account.id === id);
    const found = this.#accounts[index];
    if (found === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    const updated = { ...found, active };
    this.#accounts[index] = updated;
    return updated;
  }

  async setDefaultTaxCode(id: string, taxCode: string | null): Promise<Account> {
    const index = this.#accounts.findIndex((account) => account.id === id);
    const found = this.#accounts[index];
    if (found === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    const updated = { ...found, defaultTaxCode: taxCode };
    this.#accounts[index] = updated;
    return updated;
  }

  async setReportCategory(id: string, reportsAs: string | null): Promise<Account> {
    const index = this.#accounts.findIndex((account) => account.id === id);
    const found = this.#accounts[index];
    if (found === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    const updated = { ...found, reportsAs };
    this.#accounts[index] = updated;
    return updated;
  }

  async setDefaultPrivateShare(id: string, share: { readonly bp: number; readonly note: string | null } | null): Promise<Account> {
    const index = this.#accounts.findIndex((account) => account.id === id);
    const found = this.#accounts[index];
    if (found === undefined) throw new LedgerError('unknown_account', `No account ${id}.`);
    const updated = { ...found, defaultPrivateShareBp: share?.bp ?? null, defaultPrivateShareNote: share?.note ?? null };
    this.#accounts[index] = updated;
    return updated;
  }

  async createDraft(input: NewDraft, reversesEntryId: string | null = null): Promise<JournalEntry> {
    for (const line of input.lines) {
      const account = this.#accounts.find((candidate) => candidate.id === line.accountId);
      if (account === undefined) throw new LedgerError('unknown_account', `No account ${line.accountId}.`);
      // Reversals must mirror the original entry account-for-account even if an account was archived since posting.
      if (reversesEntryId === null && !account.active) throw new LedgerError('inactive_account', `Account ${account.key} is archived.`);
    }
    if (!balancedPerCurrency(input.lines)) throw new LedgerError('unbalanced', 'Lines must sum to zero per currency.');
    const entry: JournalEntry = {
      id: randomUUID(),
      entryDate: input.entryDate,
      description: input.description,
      sourceType: input.sourceType,
      ...(input.sourceId !== undefined && { sourceId: input.sourceId }),
      status: 'draft',
      sequenceNo: null,
      postedAt: null,
      reversesEntryId,
      reversedByEntryId: null,
      lines: input.lines,
    };
    this.#entries.push(entry);
    const actor = this.#currentActor?.();
    this.#makers.set(entry.id, { actorType: actor?.type ?? null, actorId: actor?.id ?? null, grantId: actor?.grantId ?? null, program: actor?.program ?? null, model: actor?.model ?? null, createdAt: new Date().toISOString() });
    return entry;
  }

  readonly notes = new InMemoryRecordNotes();
  #receiptNotes: InMemoryRecordNotes | undefined;

  /** The in-memory receipt store says where the notes of receipts are (for the journal search and `hasReceiptNote`). */
  useReceiptNotes(notes: InMemoryRecordNotes): void {
    this.#receiptNotes = notes;
  }

  #invoiceNoteTexts: (entry: JournalEntry) => string[] = () => [];

  /** The in-memory invoicing stores say which notes of invoices an entry carries. */
  useInvoiceNotes(texts: (entry: JournalEntry) => string[]): void {
    this.#invoiceNoteTexts = texts;
  }

  async entriesWithInvoiceNote(entryIds: readonly string[]): Promise<ReadonlySet<string>> {
    const wanted = new Set(entryIds);
    return new Set(this.#entries.filter((entry) => wanted.has(entry.id) && this.#invoiceNoteTexts(entry).length > 0).map((entry) => entry.id));
  }

  #receiptNoteTexts(entry: JournalEntry): string[] {
    return entry.lines.flatMap((line) => (line.receiptId === undefined ? [] : (this.#receiptNotes?.text(line.receiptId) ?? [])));
  }

  async entriesWithReceiptNote(entryIds: readonly string[]): Promise<ReadonlySet<string>> {
    const wanted = new Set(entryIds);
    return new Set(this.#entries.filter((entry) => wanted.has(entry.id) && this.#receiptNoteTexts(entry).length > 0).map((entry) => entry.id));
  }

  #matchesText(entry: JournalEntry, search: NonNullable<EntryFilter['text']>): boolean {
    const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/gu, 'ss');
    const texts = [entry.description, String(entry.sequenceNo ?? ''), this.notes.text(entry.id) ?? '', ...(search.receiptNotes ? this.#receiptNoteTexts(entry) : []), ...(search.invoiceNotes ? this.#invoiceNoteTexts(entry) : [])].map(fold);
    const totals = new Map<string, number>();
    for (const line of entry.lines) if (line.amount > 0) totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.amount);
    return search.words.every((word) => texts.some((text) => text.includes(fold(word.text))) || (word.amount !== undefined && [...totals.values()].includes(word.amount)));
  }

  async discardDraft(id: string): Promise<{ id: string }> {
    const index = this.#entries.findIndex((entry) => entry.id === id);
    const entry = this.#entries[index];
    if (entry === undefined) throw new LedgerError('not_found', `No journal entry ${id}.`);
    if (entry.status !== 'draft') throw new LedgerError('not_a_draft', 'Only drafts can be discarded.');
    this.#entries.splice(index, 1);
    this.notes.delete(id);
    return { id };
  }

  /** The stored entry with `reversedByEntryId` derived from the posted entries that point at it. */
  #view<T extends { readonly id: string; readonly reversedByEntryId: string | null }>(entry: T): T {
    const reversal = this.#entries.find((candidate) => candidate.status === 'posted' && candidate.reversesEntryId === entry.id);
    return reversal === undefined ? entry : { ...entry, reversedByEntryId: reversal.id };
  }

  async getEntry(id: string): Promise<JournalEntry | undefined> {
    const entry = this.#entries.find((candidate) => candidate.id === id);
    return entry === undefined ? undefined : this.#view(entry);
  }

  async debitTotals(entryIds: readonly string[]): Promise<ReadonlyMap<string, readonly DebitTotal[]>> {
    const result = new Map<string, DebitTotal[]>();
    for (const entry of this.#entries) {
      if (!entryIds.includes(entry.id)) continue;
      const totals = new Map<string, number>();
      for (const line of entry.lines) if (line.amount > 0) totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.amount);
      if (totals.size > 0) result.set(entry.id, [...totals].map(([currency, amount]) => ({ currency, amount })));
    }
    return result;
  }

  #debitInRange(entry: { readonly lines: readonly { readonly amount: number; readonly currency: string }[] }, filter: EntryFilter): boolean {
    if (filter.amountFrom === undefined && filter.amountTo === undefined) return true;
    const totals = new Map<string, number>();
    for (const line of entry.lines) if (line.amount > 0) totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.amount);
    return [...totals.values()].some((total) => (filter.amountFrom === undefined || total >= filter.amountFrom) && (filter.amountTo === undefined || total <= filter.amountTo));
  }

  /** The entries in the order of `filter.sort`, the cursor looked up among all entries. */
  #sortedEntries(filter: EntryFilter & { readonly sort: NonNullable<EntryFilter['sort']> }): readonly JournalEntrySummary[] {
    const keyOf = (entry: JournalEntry): SortKeyValue => {
      if (filter.sort === 'date') return entry.entryDate;
      if (filter.sort === 'number') return entry.sequenceNo;
      if (filter.sort === 'description') return textSortKey(entry.description);
      const totals = new Map<string, number>();
      for (const line of entry.lines) if (line.amount > 0) totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.amount);
      return totals.size === 0 ? null : Math.max(...totals.values());
    };
    const cursor = filter.afterId === undefined ? undefined : this.#entries.find((entry) => entry.id === filter.afterId);
    if (filter.afterId !== undefined && cursor === undefined) return [];
    const { afterId: _afterId, sort: _sort, ...rest } = filter;
    const rows = this.#entries.filter((entry) => this.#matches(entry, rest)).map((entry) => ({ id: entry.id, key: keyOf(entry), row: entry }));
    return sortedPage(rows, { descending: filter.order === 'newest' || filter.order === 'date', limit: filter.limit, after: cursor === undefined ? undefined : { id: cursor.id, key: keyOf(cursor) } }).map((entry) => this.#summary(entry));
  }

  async listEntries(filter: EntryFilter): Promise<readonly JournalEntrySummary[]> {
    if (filter.sort !== undefined) return this.#sortedEntries({ ...filter, sort: filter.sort });
    const ordered =
      filter.order === 'date'
        ? [...this.#entries].sort((a, b) => (a.entryDate === b.entryDate ? (a.id < b.id ? 1 : -1) : a.entryDate < b.entryDate ? 1 : -1))
        : filter.order === 'newest'
          ? [...this.#entries].reverse()
          : this.#entries;
    const start = filter.afterId === undefined ? 0 : ordered.findIndex((entry) => entry.id === filter.afterId) + 1;
    return ordered
      .slice(start)
      .filter((entry) => this.#matches(entry, filter))
      .slice(0, filter.limit)
      .map((entry) => this.#summary(entry));
  }

  #matches(entry: JournalEntry, filter: EntryFilter): boolean {
    return (
      (filter.status === undefined || entry.status === filter.status) &&
      (filter.from === undefined || entry.entryDate >= filter.from) &&
      (filter.to === undefined || entry.entryDate <= filter.to) &&
      (filter.sourceType === undefined || entry.sourceType === filter.sourceType) &&
      (filter.sourceId === undefined || entry.sourceId === filter.sourceId) &&
      (filter.ids === undefined || filter.ids.includes(entry.id)) &&
      (filter.text === undefined || this.#matchesText(entry, filter.text)) &&
      this.#debitInRange(entry, filter)
    );
  }

  #summary(entry: JournalEntry): JournalEntrySummary {
    const { lines: _lines, ...summary } = this.#view(entry);
    return summary;
  }

  async accountMovements(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<readonly AccountMovement[]> {
    const sums = new Map<string, AccountMovement>();
    for (const entry of this.#entries) {
      if (entry.status !== 'posted') continue;
      if ((range.from !== undefined && entry.entryDate < range.from) || (range.to !== undefined && entry.entryDate > range.to)) continue;
      for (const line of entry.lines) {
        const key = `${line.accountId}|${line.currency}`;
        const known = sums.get(key);
        sums.set(key, { accountId: line.accountId, currency: line.currency, balance: (known?.balance ?? 0) + line.amount });
      }
    }
    return [...sums.values()];
  }

  async moneyFlowByDay(query: MoneyFlowQuery): Promise<readonly MoneyFlowDay[]> {
    const money = new Set(query.moneyAccountIds);
    const without = new Set(query.withoutAccountIds ?? []);
    const days = new Map<string, { moneyIn: number; moneyOut: number }>();
    for (const entry of this.#entries) {
      if (entry.status !== 'posted' || entry.sourceType === 'opening') continue;
      if ((query.from !== undefined && entry.entryDate < query.from) || (query.to !== undefined && entry.entryDate > query.to)) continue;
      const lines = entry.lines.filter((line) => line.currency === query.currency);
      if (!lines.some((line) => money.has(line.accountId))) continue;
      const net = lines.filter((line) => money.has(line.accountId) || without.has(line.accountId)).reduce((sum, line) => sum + line.amount, 0);
      if (net === 0) continue;
      const day = days.get(entry.entryDate) ?? { moneyIn: 0, moneyOut: 0 };
      const reversal = (entry.reversesEntryId ?? null) !== null;
      if (net > 0 !== reversal) day.moneyIn += net;
      else day.moneyOut -= net;
      days.set(entry.entryDate, day);
    }
    return [...days].map(([date, day]) => ({ date, ...day })).sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  async accountLines(accountIds: readonly string[], range: { readonly from: string; readonly to: string }): Promise<readonly AccountLine[]> {
    const result: AccountLine[] = [];
    for (const entry of this.#entries) {
      if (entry.status !== 'posted' || entry.entryDate < range.from || entry.entryDate > range.to) continue;
      entry.lines.forEach((line, index) => {
        if (!accountIds.includes(line.accountId)) return;
        result.push({
          entryId: entry.id,
          entryDate: entry.entryDate,
          description: entry.description,
          sourceType: entry.sourceType,
          sourceId: entry.sourceId ?? null,
          sequenceNo: entry.sequenceNo ?? 0,
          position: index + 1,
          accountId: line.accountId,
          amount: line.amount,
          currency: line.currency,
          purpose: line.purpose ?? null,
          receiptId: line.receiptId ?? null,
          documentId: line.documentId ?? null,
        });
      });
    }
    return result.sort((a, b) => (a.entryDate === b.entryDate ? a.sequenceNo - b.sequenceNo || a.position - b.position : a.entryDate < b.entryDate ? -1 : 1));
  }

  async accountLinesPage(
    accountIds: readonly string[],
    range: { readonly from: string; readonly to: string },
    page: { readonly limit: number; readonly after?: LinePosition | undefined; readonly currency?: string | undefined },
  ): Promise<{ readonly lines: readonly AccountLine[]; readonly total: number }> {
    const all = (await this.accountLines(accountIds, range)).filter((line) => page.currency === undefined || line.currency === page.currency);
    const after = page.after;
    const rest =
      after === undefined
        ? all
        : all.filter(
            (line) =>
              line.entryDate > after.entryDate ||
              (line.entryDate === after.entryDate && (line.sequenceNo > after.sequenceNo || (line.sequenceNo === after.sequenceNo && line.position > after.position))),
          );
    return { lines: rest.slice(0, page.limit), total: all.length };
  }

  async vatLines(range: { readonly from: string; readonly to: string }): Promise<readonly VatLine[]> {
    const roles = this.#vatRoles();
    const lines = await this.accountLines([...roles.keys()], range);
    const entries = new Map(this.#entries.map((entry) => [entry.id, entry]));
    return lines
      .filter((line) => line.sourceType !== 'opening')
      .map((line) => ({ ...line, entryHasTax: entries.get(line.entryId)?.lines.some((candidate) => candidate.tax !== undefined) ?? false, role: roles.get(line.accountId) as VatLine['role'] }));
  }

  #vatRoles(): Map<string, VatLine['role']> {
    return new Map(this.#accounts.flatMap((a) => (a.systemRole === 'vat_payable' || a.systemRole === 'vat_input' || a.systemRole === 'owed_tax' ? [[a.id, a.systemRole] as const] : [])));
  }

  async nonDeductibleTaxLines(range: { readonly from: string; readonly to: string }): Promise<readonly NonDeductibleTaxLine[]> {
    const expenseIds = this.#accounts.filter((a) => a.kind === 'expense').map((a) => a.id);
    const entries = new Map(this.#entries.map((entry) => [entry.id, entry]));
    const roles = this.#vatRoles();
    const result: NonDeductibleTaxLine[] = [];
    for (const line of await this.accountLines(expenseIds, range)) {
      if (line.sourceType === 'opening') continue;
      const all = entries.get(line.entryId)?.lines ?? [];
      const own = all[line.position - 1];
      const next = all[line.position];
      const tax = own?.tax;
      const entryHasInputVat = all.some((other) => roles.get(other.accountId) === 'vat_input' && other.amount !== 0);
      if (tax === undefined) {
        if (next !== undefined && roles.get(next.accountId) === 'owed_tax' && next.amount === -line.amount) result.push({ ...line, nonDeductibleTax: line.amount, source: 'waited', taxCode: null, entryHasInputVat });
      } else if (tax.amount !== 0) {
        const source = line.amount === tax.baseAmount + tax.amount ? 'gross' : own?.original !== undefined ? 'foreign' : undefined;
        if (source !== undefined) result.push({ ...line, nonDeductibleTax: tax.amount, source, taxCode: tax.code, entryHasInputVat });
      }
    }
    return result;
  }

  async vatMovements(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<readonly AccountMovement[]> {
    const vatIds = this.#vatRoles();
    const sums = new Map<string, AccountMovement>();
    for (const entry of this.#entries) {
      if (entry.status !== 'posted' || entry.sourceType === 'opening') continue;
      if ((range.from !== undefined && entry.entryDate < range.from) || (range.to !== undefined && entry.entryDate > range.to)) continue;
      for (const line of entry.lines) {
        if (!vatIds.has(line.accountId)) continue;
        const key = `${line.accountId}|${line.currency}`;
        const known = sums.get(key);
        sums.set(key, { accountId: line.accountId, currency: line.currency, balance: (known?.balance ?? 0) + line.amount });
      }
    }
    return [...sums.values()];
  }

  async directIncomeByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<readonly DirectIncomeRow[]> {
    const incomeIds = new Set(this.#accounts.filter((a) => a.kind === 'income').map((a) => a.id));
    const sums = new Map<string, { row: DirectIncomeRow }>();
    for (const entry of this.#entries) {
      if (entry.status !== 'posted' || ['document', 'receipt', 'fixed_asset', 'opening'].includes(entry.sourceType)) continue;
      if (entry.entryDate < range.from || entry.entryDate > range.to) continue;
      // an imported entry that names a receipt or a document is counted through that receipt or document
      if (entry.lines.some((line) => line.receiptId !== undefined || line.documentId !== undefined)) continue;
      for (const line of entry.lines) {
        if (!incomeIds.has(line.accountId) || line.currency !== currency) continue;
        const year = Number(entry.entryDate.slice(0, 4));
        const month = Number(entry.entryDate.slice(5, 7));
        const taxCode = line.tax?.code ?? null;
        const key = `${year}|${month}|${line.accountId}|${taxCode ?? ''}`;
        const known = sums.get(key)?.row;
        // The tax is signed as on the document: a reversal negates amount and tax together, so no branch on the sign of the amount.
        const tax = line.tax === undefined ? 0 : line.tax.amount;
        sums.set(key, { row: { year, month, accountId: line.accountId, taxCode, net: (known?.net ?? 0) - line.amount, gross: (known?.gross ?? 0) - line.amount + tax } });
      }
    }
    return [...sums.values()].map((entry) => entry.row).sort((a, b) => a.year - b.year || a.month - b.month || (a.accountId < b.accountId ? -1 : 1));
  }

  async cashReceiptsByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<readonly CashReceiptRow[]> {
    const cashIds = new Set(this.#accounts.filter((a) => a.systemRole === 'cash').map((a) => a.id));
    const incomeIds = new Set(this.#accounts.filter((a) => a.kind === 'income').map((a) => a.id));
    const sums = new Map<string, CashReceiptRow>();
    for (const entry of this.#entries) {
      if (entry.status !== 'posted' || entry.entryDate < range.from || entry.entryDate > range.to) continue;
      if (!entry.lines.some((line) => incomeIds.has(line.accountId))) continue;
      for (const line of entry.lines) {
        if (!cashIds.has(line.accountId) || line.currency !== currency) continue;
        const year = Number(entry.entryDate.slice(0, 4));
        const month = Number(entry.entryDate.slice(5, 7));
        const key = `${year}|${month}`;
        sums.set(key, { year, month, amount: (sums.get(key)?.amount ?? 0) + line.amount });
      }
    }
    return [...sums.values()].sort((a, b) => a.year - b.year || a.month - b.month);
  }

  async earliestPostedEntryDate(sourceType: EntrySourceType): Promise<string | null> {
    const dates = this.#entries.filter((entry) => entry.status === 'posted' && entry.sourceType === sourceType).map((entry) => entry.entryDate);
    return dates.length === 0 ? null : dates.reduce((a, b) => (a < b ? a : b));
  }

  async countEntries(status: EntryStatus): Promise<number> {
    return this.#entries.filter((entry) => entry.status === status).length;
  }

  async latestTaxedPostedEntryDate(): Promise<string | null> {
    const dates = this.#entries
      .filter((entry) => entry.status === 'posted' && entry.sourceType !== 'import' && entry.lines.some((line) => line.tax !== undefined))
      .map((entry) => entry.entryDate);
    return dates.length === 0 ? null : dates.reduce((a, b) => (a > b ? a : b));
  }

  async listTaxLines(range: { from: string; to: string }): Promise<readonly TaxLineRecord[]> {
    const records: TaxLineRecord[] = [];
    const vatInputId = this.#accounts.find((candidate) => candidate.systemRole === 'vat_input')?.id;
    for (const entry of this.#entries) {
      // Imported entries keep their original tax information but never feed a filing.
      if (entry.status !== 'posted' || entry.sequenceNo === null || entry.sourceType === 'import') continue;
      const entryHasInputVat = vatInputId !== undefined && entry.lines.some((candidate) => candidate.accountId === vatInputId && candidate.amount !== 0);
      entry.lines.forEach((line, index) => {
        if (line.tax === undefined) return;
        const date = line.tax.pointDate ?? entry.entryDate;
        if (date < range.from || date > range.to) return;
        const account = this.#accounts.find((candidate) => candidate.id === line.accountId);
        if (account === undefined) return;
        records.push({
          entryId: entry.id,
          sequenceNo: entry.sequenceNo as number,
          entryDate: entry.entryDate,
          entryDescription: entry.description,
          lineId: `${entry.id}:${index + 1}`,
          position: index + 1,
          accountId: account.id,
          accountKey: account.key,
          accountKind: account.kind,
          amount: line.amount,
          taxCode: line.tax.code,
          rateBp: line.tax.rateBp,
          baseAmount: line.tax.baseAmount,
          taxAmount: line.tax.amount,
          taxPointDate: line.tax.pointDate ?? null,
          originalCurrency: line.original?.currency ?? null,
          entryHasInputVat,
        });
      });
    }
    return records.sort((a, b) => a.sequenceNo - b.sequenceNo || a.position - b.position);
  }

  async postEntry(id: string): Promise<JournalEntry> {
    const index = this.#entries.findIndex((entry) => entry.id === id);
    const entry = this.#entries[index];
    if (entry === undefined) throw new LedgerError('not_found', `No journal entry ${id}.`);
    if (entry.status !== 'draft') throw new LedgerError('not_a_draft', 'Only drafts can be posted.');
    this.#assertNotFiled(entry);
    this.#assertYearOpen(entry.entryDate);
    const posted: JournalEntry = {
      ...entry,
      status: 'posted',
      sequenceNo: ++this.#lastSequenceNo,
      postedAt: new Date().toISOString(),
    };
    this.#entries[index] = posted;
    return this.#view(posted);
  }

  async reverseEntry(id: string, options: { entryDate?: string; description?: string }): Promise<JournalEntry> {
    const original = await this.getEntry(id);
    if (original === undefined) throw new LedgerError('not_found', `No journal entry ${id}.`);
    if (original.status !== 'posted') throw new LedgerError('not_posted', 'Only posted entries can be reversed.');
    if (original.reversesEntryId !== null) {
      throw new LedgerError('reversal_not_reversible', 'A reversal cannot be reversed; book the original again instead.');
    }
    if (this.#entries.some((entry) => entry.reversesEntryId === id)) {
      throw new LedgerError('already_reversed', 'This entry was already reversed.');
    }
    // Checked before the draft exists: this repository has no transaction to roll back. The year of the original counts as well as the year of the
    // reversal: its effects reach back into the original's year (the twin of the trigger of migration 0086).
    this.#assertYearOpen(original.entryDate);
    this.#assertYearOpen(options.entryDate ?? original.entryDate);
    this.#assertNotFiled({ entryDate: options.entryDate ?? original.entryDate, lines: original.lines.map(mirror) });
    for (const guard of this.#reversalGuards) await guard(original);
    const draft = await this.createDraft(
      {
        entryDate: options.entryDate ?? original.entryDate,
        description: options.description ?? `Reversal: ${original.description}`,
        sourceType: original.sourceType,
        ...(original.sourceId !== undefined && { sourceId: original.sourceId }),
        lines: original.lines.map(mirror),
      },
      id,
    );
    return this.postEntry(draft.id);
  }

  async lockLedger(): Promise<void> {
    // In-memory store runs sequentially within a single event-loop turn.
  }
}

function mirror(line: JournalEntry['lines'][number]): JournalEntry['lines'][number] {
  const { tax, original, ...rest } = line;
  return {
    ...rest,
    amount: -line.amount,
    ...(tax !== undefined && { tax: { ...tax, baseAmount: -tax.baseAmount, amount: -tax.amount } }),
    ...(original !== undefined && { original: { ...original, amount: -original.amount } }),
  };
}

/** Tax profile periods over a plain array; applies the same overlap rule as the exclusion constraint of the database. */
export class InMemoryTaxProfileRepository implements TaxProfileRepository {
  #periods: TaxProfilePeriod[] = [];

  async list(): Promise<readonly TaxProfilePeriod[]> {
    return [...this.#periods].sort((a, b) => (a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0));
  }

  async at(date: string): Promise<TaxProfilePeriod | undefined> {
    return this.#periods.find((p) => p.validFrom <= date && (p.validTo === null || date < p.validTo));
  }

  async insert(period: NewTaxProfilePeriod): Promise<TaxProfilePeriod> {
    // The new period is open-ended, so it overlaps every period that has not ended before it starts.
    if (this.#periods.some((p) => p.validTo === null || p.validTo > period.validFrom)) {
      throw new LedgerError('tax_profile_overlap', 'The tax profile period overlaps an existing one.');
    }
    const created: TaxProfilePeriod = { ...period, id: randomUUID(), validTo: null };
    this.#periods.push(created);
    return created;
  }

  async close(id: string, validTo: string): Promise<TaxProfilePeriod> {
    const index = this.#periods.findIndex((p) => p.id === id);
    const found = this.#periods[index];
    if (found === undefined) throw new LedgerError('not_found', `No tax profile period ${id}.`);
    if (validTo <= found.validFrom) throw new LedgerError('tax_profile_invalid', 'A period must end after it starts.');
    const closed = { ...found, validTo };
    this.#periods[index] = closed;
    return closed;
  }
}

export class InMemoryOrganizationRepository implements OrganizationRepository {
  readonly #info: OrganizationInfo;

  constructor(info: OrganizationInfo) {
    this.#info = info;
  }

  async get(): Promise<OrganizationInfo> {
    return this.#info;
  }
}


/** Filings over plain arrays; applies the same transition rules as the triggers of the database. */
export class InMemoryFilingRepository implements FilingRepository {
  readonly #filings: FilingDetail[] = [];

  async lockLedger(): Promise<void> {
    // No concurrency here.
  }

  /** The submitted filing whose period contains the date, if any. */
  submittedCovering(date: string): Filing | undefined {
    return this.#filings.find((filing) => filing.status === 'submitted' && filing.periodStart <= date && date <= filing.periodEnd);
  }

  async create(input: NewFiling): Promise<FilingDetail> {
    if (this.#filings.some((f) => f.formKey === input.formKey && f.periodStart === input.periodStart && f.periodEnd === input.periodEnd && (f.status === 'prepared' || f.status === 'submitted'))) {
      throw new LedgerError('filing_wrong_status', 'The period already has a prepared or submitted filing.');
    }
    const filing: FilingDetail = {
      id: randomUUID(),
      formKey: input.formKey,
      formVersion: input.formVersion,
      periodKind: input.periodKind,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      status: 'prepared',
      origin: 'marie',
      preparedAt: new Date().toISOString(),
      preparedBy: input.actor,
      submittedOn: null,
      markedSubmittedAt: null,
      markedSubmittedBy: null,
      submissionReference: null,
      supersededAt: null,
      discardedAt: null,
      correctsFilingId: input.correctsFilingId,
      note: null,
      withdrawnReason: null,
      parameters: input.diagnostics.parameters ?? {},
      lines: input.lines,
      summary: input.summary,
      diagnostics: input.diagnostics,
    };
    this.#filings.push(filing);
    return filing;
  }

  async createExternal(input: NewExternalFiling): Promise<Filing> {
    if (this.#filings.some((f) => f.formKey === input.formKey && f.status === 'submitted' && f.periodStart <= input.periodEnd && input.periodStart <= f.periodEnd)) {
      throw new LedgerError('filing_wrong_status', 'A submitted filing of this form already covers part of the period.');
    }
    if (this.#filings.some((f) => f.formKey === input.formKey && f.periodStart === input.periodStart && f.periodEnd === input.periodEnd && f.status === 'prepared')) {
      throw new LedgerError('filing_wrong_status', 'The period already has a prepared filing.');
    }
    const now = new Date().toISOString();
    const filing: FilingDetail = {
      id: randomUUID(),
      formKey: input.formKey,
      formVersion: input.formVersion,
      periodKind: input.periodKind,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      status: 'submitted',
      origin: 'external',
      preparedAt: now,
      preparedBy: input.actor,
      submittedOn: input.submittedOn,
      markedSubmittedAt: now,
      markedSubmittedBy: input.actor,
      submissionReference: input.reference ?? null,
      supersededAt: null,
      discardedAt: null,
      correctsFilingId: null,
      note: input.note ?? null,
      withdrawnReason: null,
      lines: [],
      summary: [],
      diagnostics: { problems: [], warnings: [] },
    };
    this.#filings.push(filing);
    return withoutLines(filing);
  }

  async get(id: string): Promise<FilingDetail | undefined> {
    return this.#filings.find((filing) => filing.id === id);
  }

  async list(filter: FilingFilter): Promise<readonly Filing[]> {
    const start = filter.afterId === undefined ? 0 : this.#filings.findIndex((filing) => filing.id === filter.afterId) + 1;
    return this.#filings
      .slice(start)
      .filter(
        (filing) =>
          (filter.status === undefined || filing.status === filter.status) &&
          (filter.formKey === undefined || filing.formKey === filter.formKey) &&
          (filter.from === undefined || filing.periodEnd >= filter.from) &&
          (filter.to === undefined || filing.periodStart <= filter.to),
      )
      .slice(0, filter.limit)
      .map(withoutLines);
  }

  async overlapping(formKey: string, from: string, to: string): Promise<readonly Filing[]> {
    return this.#filings.filter((f) => f.formKey === formKey && f.periodStart <= to && from <= f.periodEnd).map(withoutLines);
  }

  #transition(id: string, from: Filing['status'], patch: Partial<FilingDetail>): Filing {
    const index = this.#filings.findIndex((filing) => filing.id === id);
    const found = this.#filings[index];
    if (found === undefined) throw new LedgerError('not_found', `No filing ${id}.`);
    if (found.status !== from) throw new LedgerError('filing_wrong_status', `The filing is ${found.status}, not ${from}.`);
    const updated: FilingDetail = { ...found, ...patch };
    this.#filings[index] = updated;
    return withoutLines(updated);
  }

  async discard(id: string): Promise<Filing> {
    return this.#transition(id, 'prepared', { status: 'discarded', discardedAt: new Date().toISOString() });
  }

  async markSubmitted(id: string, input: { submittedOn: string; reference?: string | undefined; actor: FilingActor }): Promise<Filing> {
    return this.#transition(id, 'prepared', {
      status: 'submitted',
      submittedOn: input.submittedOn,
      markedSubmittedAt: new Date().toISOString(),
      markedSubmittedBy: input.actor,
      submissionReference: input.reference ?? null,
    });
  }

  async supersede(id: string): Promise<Filing> {
    if (this.#filings.find((filing) => filing.id === id)?.origin === 'external') {
      throw new LedgerError('filing_wrong_status', 'A period filed in another system cannot be superseded.');
    }
    return this.#transition(id, 'submitted', { status: 'superseded', supersededAt: new Date().toISOString() });
  }

  async withdrawExternal(id: string, reason: string): Promise<Filing> {
    if (this.#filings.find((filing) => filing.id === id)?.origin === 'marie') {
      throw new LedgerError('filing_wrong_status', 'Only a record of a period filed in another system can be withdrawn.');
    }
    return this.#transition(id, 'submitted', { status: 'discarded', discardedAt: new Date().toISOString(), withdrawnReason: reason });
  }
}

function withoutLines(filing: FilingDetail): Filing {
  const { lines: _lines, summary: _summary, diagnostics: _diagnostics, ...rest } = filing;
  return rest;
}

/** Import runs and external references over plain arrays; applies the same uniqueness rules as the database. */
export class InMemoryImportRepository implements ImportRepository {
  readonly #runs: ImportRun[] = [];
  readonly #references: ExternalReference[] = [];
  /** Who starts runs; tests set it. The database takes it from the transaction. */
  actor: { type: string; id: string } = { type: 'user', id: 'in-memory-user' };

  async startRun(input: { sourceSystem: string; cutoverDate: string; manifestSha256?: string | undefined; closedThroughYear?: number | null | undefined }): Promise<ImportRun> {
    this.#runs.forEach((run, index) => {
      if (run.sourceSystem === input.sourceSystem && run.status === 'running') this.#runs[index] = { ...run, status: 'abandoned', finishedAt: new Date().toISOString() };
    });
    const run: ImportRun = {
      id: randomUUID(),
      sourceSystem: input.sourceSystem,
      cutoverDate: input.cutoverDate,
      status: 'running',
      startedAt: new Date().toISOString(),
      startedBy: this.actor,
      finishedAt: null,
      counts: {},
      manifestSha256: input.manifestSha256 ?? null,
      closedThroughYear: input.closedThroughYear ?? null,
    };
    this.#runs.push(run);
    return run;
  }

  async finishRun(id: string, input: { status: 'completed' | 'failed'; counts: Readonly<Record<string, unknown>> }): Promise<ImportRun> {
    const index = this.#runs.findIndex((run) => run.id === id);
    const found = this.#runs[index];
    if (found === undefined) throw new LedgerError('unknown_import_run', `No import run ${id}.`);
    if (found.status !== 'running') throw new LedgerError('import_conflict', 'A finished import run cannot be changed.');
    const finished: ImportRun = { ...found, status: input.status, counts: input.counts, finishedAt: new Date().toISOString() };
    this.#runs[index] = finished;
    return finished;
  }

  async listRuns(filter: { sourceSystem?: string | undefined; limit: number }): Promise<readonly ImportRun[]> {
    return this.#runs
      .filter((run) => filter.sourceSystem === undefined || run.sourceSystem === filter.sourceSystem)
      .slice()
      .reverse()
      .slice(0, filter.limit);
  }

  async findReference(ref: { sourceSystem: string; sourceKind: string; sourceId: string }): Promise<ExternalReference | undefined> {
    return this.#references.find((r) => r.sourceSystem === ref.sourceSystem && r.sourceKind === ref.sourceKind && r.sourceId === ref.sourceId);
  }

  async findReferenceByTarget(target: { targetType: ExternalReference['targetType']; targetId: string }): Promise<ExternalReference | undefined> {
    return this.#references.find((r) => r.targetType === target.targetType && r.targetId === target.targetId);
  }

  async addReference(input: NewExternalReference): Promise<ExternalReference> {
    if ((await this.findReference(input)) !== undefined || this.#references.some((r) => r.targetType === input.targetType && r.targetId === input.targetId)) {
      throw new LedgerError('import_conflict', 'This source record, or the record made from it, has an external reference already.');
    }
    const reference: ExternalReference = {
      id: randomUUID(),
      sourceSystem: input.sourceSystem,
      sourceKind: input.sourceKind,
      sourceId: input.sourceId,
      sourceNumber: input.sourceNumber ?? null,
      sourceFingerprint: input.sourceFingerprint ?? null,
      targetType: input.targetType,
      targetId: input.targetId,
    };
    this.#references.push(reference);
    return reference;
  }

  async listReferences(filter: { sourceSystem: string; sourceKind?: string | undefined; afterId?: string | undefined; limit: number }): Promise<readonly ExternalReference[]> {
    const start = filter.afterId === undefined ? 0 : this.#references.findIndex((r) => r.id === filter.afterId) + 1;
    return this.#references
      .slice(start)
      .filter((r) => r.sourceSystem === filter.sourceSystem && (filter.sourceKind === undefined || r.sourceKind === filter.sourceKind))
      .slice(0, filter.limit);
  }
}

export class InMemoryBankAccountRepository implements BankAccountRepository {
  readonly #accounts: BankAccount[] = [];
  readonly #seamProbe: (bankAccountId: string, seam: string | null) => Promise<SeamConflicts>;

  /** The statements live in another store: tests that need the seam rules wire the bank statements in as `seamProbe`. */
  constructor(seamProbe: (bankAccountId: string, seam: string | null) => Promise<SeamConflicts> = async () => ({ oldSystemAfter: 0, fileOnOrBefore: 0, oldSystemStatements: 0 })) {
    this.#seamProbe = seamProbe;
  }

  async seamConflicts(id: string, seam: string | null): Promise<SeamConflicts> {
    return this.#seamProbe(id, seam);
  }

  async list(): Promise<readonly BankAccount[]> {
    return [...this.#accounts];
  }

  async get(id: string): Promise<BankAccount | undefined> {
    return this.#accounts.find((account) => account.id === id);
  }

  async insert(input: NewBankAccount): Promise<BankAccount> {
    if (input.iban !== null && this.#accounts.some((account) => account.iban === input.iban)) {
      throw new LedgerError('duplicate_iban', 'Another bank account has this IBAN.');
    }
    if (this.#accounts.some((account) => account.ledgerAccountId === input.ledgerAccountId)) {
      throw new LedgerError('bank_account_invalid', 'Another bank account books to this ledger account.');
    }
    const created: BankAccount = { ...input, seamDate: input.seamDate ?? null, id: randomUUID(), csvMapping: null, active: true, createdAt: new Date().toISOString() };
    this.#accounts.push(created);
    return created;
  }

  async update(id: string, changes: BankAccountChanges): Promise<BankAccount> {
    const index = this.#accounts.findIndex((account) => account.id === id);
    const found = this.#accounts[index];
    if (found === undefined) throw new LedgerError('unknown_bank_account', `No bank account ${id}.`);
    if (changes.iban !== null && this.#accounts.some((account) => account.id !== id && account.iban === changes.iban)) {
      throw new LedgerError('duplicate_iban', 'Another bank account has this IBAN.');
    }
    const updated = { ...found, ...changes };
    this.#accounts[index] = updated;
    return updated;
  }

  async setCsvMapping(id: string, mapping: Readonly<Record<string, unknown>>): Promise<BankAccount> {
    const index = this.#accounts.findIndex((account) => account.id === id);
    const found = this.#accounts[index];
    if (found === undefined) throw new LedgerError('unknown_bank_account', `No bank account ${id}.`);
    const updated: BankAccount = { ...found, csvMapping: structuredClone(mapping) };
    this.#accounts[index] = updated;
    return updated;
  }
}

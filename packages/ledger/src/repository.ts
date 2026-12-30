/**
 * What the ledger commands need from persistence. The database package
 * implements these interfaces inside a transaction; `memory.ts` implements
 * them for fast tests. Amounts are integer minor units (docs/DATA_MODEL.md 1).
 */
import type { RecordNotes } from '@marie/core';
import { DomainError, storeKey } from '@marie/core';

export type AccountKind = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
export type EntryStatus = 'draft' | 'posted';
export type EntrySourceType = 'manual' | 'allocation' | 'receipt' | 'document' | 'fixed_asset' | 'opening' | 'import';

export interface Account {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly kind: AccountKind;
  readonly active: boolean;
  /** Key in the chart template the account was installed from; null for accounts the user made. */
  readonly templateKey: string | null;
  /** What the posting rules look for (e.g. the bank account); at most one account per role. */
  readonly systemRole: string | null;
  /** Tax code proposed for bookings on this account. The ledger never interprets it. */
  readonly defaultTaxCode: string | null;
  /** Share of the expense that is deductible for income tax, in basis points; 10000 is fully. */
  readonly deductibleBp: number;
  /** System accounts are hidden from cash-basis users. */
  readonly visibleInSimpleMode: boolean;
  readonly parentId: string | null;
  /** True for an account that came in with an import: it keeps its original name and is archived after the import. */
  readonly imported: boolean;
  /**
   * The template key of a category of the country that the annual report counts this account under (ADR-0051), set by a person for an
   * account that has no template key of its own. Null: not assigned.
   */
  readonly reportsAs: string | null;
  /**
   * The private share a receipt line gets when this expense category is chosen (ADR-0051, slice 3), in basis points (1 to 10000); null: none.
   * A default only: a receipt line stores its own share.
   */
  readonly defaultPrivateShareBp: number | null;
  /** How that share was found; only with a share. */
  readonly defaultPrivateShareNote: string | null;
}

/** What `createAccount` takes; everything but key, name and kind has a default. */
export interface NewAccount {
  readonly key: string;
  readonly name: string;
  readonly kind: AccountKind;
  readonly templateKey?: string | undefined;
  readonly systemRole?: string | undefined;
  readonly defaultTaxCode?: string | undefined;
  readonly deductibleBp?: number | undefined;
  readonly visibleInSimpleMode?: boolean | undefined;
  readonly parentId?: string | undefined;
  /** Only an import sets this. */
  readonly imported?: boolean | undefined;
  readonly reportsAs?: string | undefined;
}

export interface TaxSnapshot {
  /** Stable key owned by a country module; the ledger never interprets it. */
  readonly code: string;
  /** Rate applied, in basis points (2000 = 20 %). */
  readonly rateBp: number;
  readonly baseAmount: number;
  readonly amount: number;
  readonly pointDate?: string | undefined;
}

/** An amount as it stood on a document in a foreign currency. */
export interface OriginalAmount {
  /** Signed minor units of `currency`. */
  readonly amount: number;
  readonly currency: string;
}

/** Income tax and its ancillary charges are private; the purpose keeps them apart on the private account. `private_share`: the private part of a receipt line (ADR-0051). */
export type LinePurpose = 'income_tax' | 'income_tax_charges' | 'private_share';

export interface JournalLine {
  readonly accountId: string;
  /** Signed minor units: positive = debit, negative = credit. */
  readonly amount: number;
  readonly currency: string;
  readonly tax?: TaxSnapshot | undefined;
  /**
   * What the line was in the currency of the document, when that is not the currency of the ledger (ADR-0026): signed as
   * the tax base of the line. Absent for a line in the base currency.
   */
  readonly original?: OriginalAmount | undefined;
  readonly contactId?: string | undefined;
  readonly receiptId?: string | undefined;
  readonly documentId?: string | undefined;
  /** What a line on the private account stands for when it comes from the tax account (migration 0054); absent on every other line. */
  readonly purpose?: LinePurpose | undefined;
}

export interface JournalEntry {
  readonly id: string;
  readonly entryDate: string;
  readonly description: string;
  readonly sourceType: EntrySourceType;
  readonly status: EntryStatus;
  /** Gapless per organization, set when posted. */
  readonly sequenceNo: number | null;
  readonly postedAt: string | null;
  readonly reversesEntryId: string | null;
  /** The id of the posted entry that reverses this one; null while nothing does. */
  readonly reversedByEntryId: string | null;
  /** The record the entry was made from; for `sourceType` `receipt` the receipt's id. */
  readonly sourceId?: string | undefined;
  readonly lines: readonly JournalLine[];
}

/** Who made an entry. `actorType` is null for entries made before it was stored (ADR-0074); `grantId` only for an agent. */
export interface EntryMaker {
  readonly actorType: string | null;
  readonly actorId: string | null;
  readonly grantId: string | null;
  /** The agent's program and language model as they called themselves; null when not told. */
  readonly program: string | null;
  readonly model: string | null;
  readonly createdAt: string;
}

export interface AgentDraft {
  readonly entry: JournalEntry;
  readonly maker: EntryMaker;
}

export interface FiscalYear {
  readonly year: number;
  readonly status: 'open' | 'closed';
  /** The year was imported as booked and closed at once; no filings are computed for it. */
  readonly imported: boolean;
  /** When the year was closed; null where the store does not know. */
  readonly closedAt: string | null;
  /** Who closed it (actor type and id, nothing resolved); null where the store does not know. */
  readonly closedBy: { readonly type: string; readonly id: string } | null;
}

/**
 * A tax-relevant line of a posted entry, with what a return needs to place it
 * and to show where its amount comes from.
 */
export interface TaxLineRecord {
  readonly entryId: string;
  /** Gapless number of the posted entry. */
  readonly sequenceNo: number;
  readonly entryDate: string;
  readonly entryDescription: string;
  readonly lineId: string;
  /** Position of the line inside its entry, from 1. */
  readonly position: number;
  readonly accountId: string;
  readonly accountKey: string;
  readonly accountKind: AccountKind;
  /** The signed amount of the journal line itself, minor units. */
  readonly amount: number;
  readonly taxCode: string;
  readonly rateBp: number;
  readonly baseAmount: number;
  readonly taxAmount: number;
  /** Null for a line that was stored without one (it cannot be placed in a period). */
  readonly taxPointDate: string | null;
  /** Present when the line was booked from a foreign-currency document (ADR-0026): `amount` is the payment share, not `baseAmount`. */
  readonly originalCurrency?: string | null | undefined;
  /** Whether the posted entry carries a non-zero line on the `vat_input` system account (evidence of input-tax deduction for foreign-currency lines). */
  readonly entryHasInputVat?: boolean | undefined;
}

/**
 * Income of one month as posted by entries that no document or receipt stands behind (a booking without a document, a year imported as
 * closed): the signed sum of the lines on income accounts, credits as positive. `gross` adds the tax the lines carry.
 */
export interface DirectIncomeRow {
  readonly year: number;
  readonly month: number;
  readonly accountId: string;
  /** The tax code of the line; null where the line carries none. */
  readonly taxCode: string | null;
  readonly net: number;
  readonly gross: number;
}

/** Money that came into the system account `cash` in one month by entries that also book income. */
export interface CashReceiptRow {
  readonly year: number;
  readonly month: number;
  readonly amount: number;
}

export type JournalEntrySummary = Omit<JournalEntry, 'lines'>;

export interface NewDraft {
  readonly entryDate: string;
  readonly description: string;
  readonly sourceType: EntrySourceType;
  /** The record the entry is made from; for a receipt, the receipt's id. */
  readonly sourceId?: string | undefined;
  readonly lines: readonly JournalLine[];
}

export interface EntryFilter {
  readonly status?: EntryStatus;
  readonly from?: string;
  readonly to?: string;
  readonly limit: number;
  /** Keyset cursor: only entries after this one in the chosen order. */
  readonly afterId?: string;
  /**
   * `oldest` (default): by creation, oldest first. `newest`: the reverse; the cursor then pages towards older entries.
   * `date`: by entry date, newest first, equal dates by creation, newest first; the cursor is the last entry of the
   * previous page and the position is the stable pair (entry date, id).
   */
  readonly order?: 'oldest' | 'newest' | 'date';
  /**
   * Sorted by a column instead: `order` then only says the direction (`oldest` ascending, `newest` and `date` descending). `number` is the sequence number
   * (a draft has none), `description` as text (empty is missing), `amount` the largest debit total of the entry in any one currency. A missing value comes
   * last in both directions, ties go by id in the direction of the order.
   */
  readonly sort?: 'date' | 'number' | 'description' | 'amount';
  /** Only entries of this source type, and of this source record (`sourceId`). */
  readonly sourceType?: EntrySourceType;
  readonly sourceId?: string;
  /**
   * Text search: every word must occur in the description, the sequence number or the note, with `receiptNotes` also in the note of a receipt the
   * entry carries, with `invoiceNotes` of an invoice or archived invoice; a word with `amount` also matches a debit total in any currency.
   */
  readonly text?: { readonly words: readonly { readonly text: string; readonly amount?: number | undefined }[]; readonly receiptNotes: boolean; readonly invoiceNotes: boolean };
  /** Only these entries (at most 500; the filter "with an open inquiry"). */
  readonly ids?: readonly string[];
  /** Only entries whose debit total (in any one currency) lies in this range, minor units, both inclusive. */
  readonly amountFrom?: number;
  readonly amountTo?: number;
}

/** What posted entries moved on one account in one currency: the signed sum of the lines (debit positive). */
export interface AccountMovement {
  readonly accountId: string;
  readonly currency: string;
  readonly balance: number;
}

/** Which movements `moneyFlowByDay` reads. */
export interface MoneyFlowQuery {
  /** Entry dates, both inclusive; a bound that is left out is open. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly currency: string;
  /** The ledger accounts that hold the money (bank accounts, the cash box). An entry counts by its net change of them, so a transfer between two of them counts for nothing. */
  readonly moneyAccountIds: readonly string[];
  /** Lines on these accounts are taken out of the entry's amount (private money); an entry without a line on a money account counts for nothing anyway. */
  readonly withoutAccountIds?: readonly string[] | undefined;
}

/** What came in and went out on one day, minor units. A reversal is taken off the side of the entry it reverses, so a value can be negative. */
export interface MoneyFlowDay {
  readonly date: string;
  readonly moneyIn: number;
  readonly moneyOut: number;
}

/** One line of a posted entry on a chosen account, with what the entry says about where it came from. */
export interface AccountLine {
  readonly entryId: string;
  readonly entryDate: string;
  readonly description: string;
  readonly sourceType: EntrySourceType;
  readonly sourceId: string | null;
  readonly sequenceNo: number;
  readonly position: number;
  readonly accountId: string;
  readonly amount: number;
  readonly currency: string;
  readonly purpose: LinePurpose | null;
  readonly receiptId: string | null;
  readonly documentId: string | null;
}

/**
 * A line on the system account `vat_payable`, `vat_input` or `owed_tax` of a posted entry. The VAT lines carry no tax fields themselves (the category lines
 * of the entry do, `posting.ts`): `entryHasTax` tells whether any line of the entry has them, that is whether the entry is a sale or a purchase
 * (true) rather than a payment to or a credit from the tax office (false).
 */
export interface VatLine extends AccountLine {
  readonly entryHasTax: boolean;
  readonly role: 'vat_payable' | 'vat_input' | 'owed_tax';
}

/**
 * A line on an expense account of a posted entry that may hold tax which was not deducted. What it is, the annual report decides, which knows
 * the tax codes. `source` says how the store found it (amounts are signed as the line: a reversal or a credit note is negative):
 *  - `gross`: the amount equals the base plus the tax of its tax fields (`posting.ts`, "D category net + tax"); `nonDeductibleTax` is that tax;
 *  - `foreign`: a document in a foreign currency whose amount is the money that moved and does not tell; `entryHasInputVat` says whether the
 *    entry deducted any input tax;
 *  - `waited`: tax owed as the recipient that waited on the system account `owed_tax` for the payment: the line has no tax fields and the next
 *    line of the entry takes the same amount off that account; `nonDeductibleTax` is the whole line.
 */
export interface NonDeductibleTaxLine extends AccountLine {
  readonly nonDeductibleTax: number;
  readonly source: 'gross' | 'foreign' | 'waited';
  readonly taxCode: string | null;
  readonly entryHasInputVat: boolean;
}

/** The position after which a page of lines continues: the order is entry date, sequence number, position. */
export interface LinePosition {
  readonly entryDate: string;
  readonly sequenceNo: number;
  readonly position: number;
}

/** What an entry is worth: the sum of its debit lines per currency. */
export interface DebitTotal {
  readonly currency: string;
  readonly amount: number;
}

export type LedgerErrorCode =
  | 'duplicate_account_key'
  | 'duplicate_template_key'
  | 'duplicate_system_role'
  | 'unknown_account'
  | 'unknown_receipt'
  | 'inactive_account'
  | 'not_found'
  | 'not_a_draft'
  | 'not_posted'
  | 'unbalanced'
  | 'already_reversed'
  | 'reversal_not_reversible'
  | 'overrefund'
  | 'settled_by_final_invoice'
  | 'refund_of_cancelled_invoice'
  | 'advance_credit_held'
  | 'period_closed'
  | 'period_filed'
  | 'filing_wrong_status'
  | 'tax_profile_overlap'
  | 'profit_vat_treatment_change_unsupported'
  | 'profit_vat_treatment_change_mid_year'
  | 'tax_profile_invalid'
  | 'tax_profile_missing'
  | 'organization_missing'
  | 'year_already_closed'
  | 'close_blocked'
  | 'close_check_open'
  | 'import_conflict'
  | 'unknown_import_run'
  | 'unknown_import_draft'
  | 'unknown_bank_account'
  | 'bank_account_inactive'
  | 'bank_account_needs_bank_role'
  | 'bank_account_invalid'
  | 'seam_in_use'
  | 'invalid_iban'
  | 'duplicate_iban'
  | 'no_bank_ledger_account'
  | 'fx_rate_missing'
  | 'fx_rate_invalid'
  | 'opening_date_required'
  | 'opening_date_invalid'
  | 'opening_date_conflict'
  | 'opening_changed'
  | 'opening_account_missing'
  | 'owed_tax_account_missing'
  | 'carry_over_date_missing'
  | 'period_not_before_carry_over'
  | 'vat_carry_over_overlap'
  | 'vehicle_not_found'
  | 'vehicle_name_empty'
  | 'vehicle_period_invalid'
  | 'vehicle_cost_invalid'
  | 'assets_not_supported'
  | 'pdf_not_available'
  | 'render_failed'
  | 'unknown_asset_class'
  | 'asset_life_too_short'
  | 'asset_on_credit_note'
  | 'capitalise_required'
  | 'asset_account_missing'
  | 'asset_not_found'
  | 'depreciation_too_early'
  | 'depreciation_account_missing'
  | 'depreciation_missing'
  | 'asset_has_depreciation'
  | 'asset_disposed'
  | 'disposal_kind_not_supported'
  | 'asset_not_active'
  | 'asset_already_disposed'
  | 'asset_not_disposed'
  | 'disposal_before_in_service'
  | 'disposal_before_acquisition'
  | 'disposal_proceeds_invalid'
  | 'depreciation_after_disposal'
  | 'disposal_account_missing'
  | 'take_over_date_invalid'
  | 'remaining_value_invalid'
  | 'remaining_life_missing'
  | 'asset_not_taken_over'
  | 'candidate_not_found'
  | 'candidate_taken_over'
  | 'candidate_dismissed'
  | 'account_cannot_be_archived'
  | 'account_is_system'
  | 'account_has_template_category'
  | 'unknown_report_category'
  | 'report_category_kind_mismatch'
  | 'private_share_default_not_expense'
  | 'private_share_note_without_share'
  | 'no_annual_report'
  | 'tax_office_charges_missing'
  | 'outside_knowledge'
  | 'owed_tax_in_use';

/** A business rule refused the command. The unit of work rolls back and the executor reports a `domain_error`. */
export class LedgerError extends DomainError<LedgerErrorCode> {
  constructor(code: LedgerErrorCode, message: string) {
    super(code, message);
    this.name = 'LedgerError';
  }
}

/** What the search under "Freigaben" finds an entry by, apart from the entry itself: names of its accounts, its documents and bank movements. */
export interface EntrySearchText {
  readonly text: string;
  /** Totals of its documents and amounts of its bank movements, without sign, in minor units. */
  readonly amounts: readonly number[];
}

/** Transaction-scoped repository; every call is implicitly scoped to the organization of the unit of work. */
export interface LedgerRepository {
  /** The notes of journal entries (ADR-0075). */
  readonly notes: RecordNotes;
  /** Which of these entries carry a receipt that has a note. One query. */
  entriesWithReceiptNote(entryIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** Which of these entries carry an invoice or archived invoice that has a note. One query. */
  entriesWithInvoiceNote(entryIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** The search text of these entries; one that no longer exists is left out. Each part of `include` is read only when set. */
  searchTextOf(entryIds: readonly string[], include: { readonly receipts: boolean; readonly invoices: boolean; readonly bank: boolean }): Promise<ReadonlyMap<string, EntrySearchText>>;
  /** `forUpdate` locks the entry until the unit of work ends. */
  getEntryMaker(id: string, options?: { readonly forUpdate?: boolean }): Promise<EntryMaker | undefined>;
  /** The open drafts made under one of these agent grants, oldest first. */
  listAgentDrafts(grantIds: readonly string[]): Promise<readonly AgentDraft[]>;
  createAccount(input: NewAccount): Promise<Account>;
  /** Sorted by key. */
  listAccounts(filter: { activeOnly: boolean }): Promise<readonly Account[]>;
  setAccountActive(id: string, active: boolean): Promise<Account>;
  /** Sets the default tax code of an account (null clears it). Used by a template install that adds a default to an account that has none. */
  setDefaultTaxCode(id: string, taxCode: string | null): Promise<Account>;
  /** Sets the category the annual report counts the account under (null clears it). The command checks the key; this only stores it. */
  setReportCategory(id: string, reportsAs: string | null): Promise<Account>;
  /** Sets or (null) removes the default private share of an account; the command checks that the account is an expense category. */
  setDefaultPrivateShare(id: string, share: { readonly bp: number; readonly note: string | null } | null): Promise<Account>;

  /** Stores a draft; every referenced account must exist and be active. */
  createDraft(input: NewDraft): Promise<JournalEntry>;
  discardDraft(id: string): Promise<{ id: string }>;
  getEntry(id: string): Promise<JournalEntry | undefined>;
  listEntries(filter: EntryFilter): Promise<readonly JournalEntrySummary[]>;
  /** The debit totals per currency of the given entries (an entry without a debit line is absent). One query, not one per entry. */
  debitTotals(entryIds: readonly string[]): Promise<ReadonlyMap<string, readonly DebitTotal[]>>;
  /**
   * The signed sum of the lines of posted entries per account and currency, over the entry dates in `[from, to]` (a bound that is
   * left out is open). A reversal is a posted entry of its own and nets the original out. Accounts without a line are absent.
   */
  accountMovements(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<readonly AccountMovement[]>;
  /**
   * Money in and out per entry date, oldest first, from posted entries without the source type `opening`. A day on which nothing moved is absent.
   */
  moneyFlowByDay(query: MoneyFlowQuery): Promise<readonly MoneyFlowDay[]>;
  /** The lines on the given accounts of posted entries whose entry date lies in `[from, to]`, by entry date, sequence number and position. */
  accountLines(accountIds: readonly string[], range: { readonly from: string; readonly to: string }): Promise<readonly AccountLine[]>;
  /**
   * One page of `accountLines` (same order), `limit` lines after `after` (only those in `currency` when given), and the number of lines of the whole range. Postgres answers it with a keyset
   * query, not an offset.
   */
  accountLinesPage(
    accountIds: readonly string[],
    range: { readonly from: string; readonly to: string },
    page: { readonly limit: number; readonly after?: LinePosition | undefined; readonly currency?: string | undefined },
  ): Promise<{ readonly lines: readonly AccountLine[]; readonly total: number }>;
  /**
   * Every line of posted entries (without the entries of source type `opening`) on the system accounts `vat_payable` and `vat_input` whose entry date
   * lies in `[from, to]`, by entry date, sequence number and position. The annual report nets them per entry (ADR-0051).
   */
  vatLines(range: { readonly from: string; readonly to: string }): Promise<readonly VatLine[]>;
  /**
   * The lines on accounts of the kind expense of posted entries (without the source type `opening`) whose entry date lies in `[from, to]` and
   * that may hold tax which was not deducted (see `NonDeductibleTaxLine`). By entry date, sequence number and position. The annual report
   * takes it out of the category under the gross treatment (ADR-0051, ADR-0070).
   */
  nonDeductibleTaxLines(range: { readonly from: string; readonly to: string }): Promise<readonly NonDeductibleTaxLine[]>;
  /**
   * Like `accountMovements`, but only for the system accounts `vat_payable`, `vat_input` and `owed_tax`, and without the entries of source
   * type `opening` (the VAT carried over from the old system). Used by the profit calculation under the gross treatment.
   */
  vatMovements(range: { readonly from?: string | undefined; readonly to?: string | undefined }): Promise<readonly AccountMovement[]>;
  /**
   * Income by month (the entry date) from posted entries whose source is neither a document nor a receipt nor a fixed asset nor an opening balance, on accounts of
   * the kind income, in `currency`, per account and tax code. Aggregated by the store; the threshold monitors read it (ADR-0051, slice 4).
   */
  directIncomeByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<readonly DirectIncomeRow[]>;
  /**
   * What was debited to the system account `cash` by month (the entry date) in posted entries that also have a line on an account of the kind income, in
   * `currency`: the money received in cash. A refund in cash comes out negative. Without a `cash` account: empty.
   */
  cashReceiptsByMonth(range: { readonly from: string; readonly to: string }, currency: string): Promise<readonly CashReceiptRow[]>;
  /** Entry date of the earliest posted entry of this source type, or null. */
  earliestPostedEntryDate(sourceType: EntrySourceType): Promise<string | null>;
  /** How many entries have this status (one count query). */
  countEntries(status: EntryStatus): Promise<number>;
  /**
   * Date of the latest posted entry that has a line with tax fields, or null.
   * A tax profile may not start on or before it: those entries were booked under the old profile.
   */
  latestTaxedPostedEntryDate(): Promise<string | null>;
  /**
   * The lines with tax fields of posted entries whose tax point date lies in
   * `[from, to]` (inclusive), plus those without a tax point date whose entry
   * date does, ordered by entry sequence number and position.
   */
  listTaxLines(range: { from: string; to: string }): Promise<readonly TaxLineRecord[]>;
  /** The fiscal years that have a row, oldest first. A year without a row is open. */
  listFiscalYears(): Promise<readonly FiscalYear[]>;
  /**
   * Closes a year for good: nothing can be posted into it any more, and it never opens again. `imported` marks a year
   * that came from another system, for which no filings are computed. Closing a closed year again with the same mark
   * changes nothing; with another mark it is refused (`year_already_closed`).
   */
  closeFiscalYear(year: number, options: { readonly imported: boolean; readonly closedAt?: string; readonly closedBy?: { readonly type: string; readonly id: string } }): Promise<FiscalYear>;
  /** The calendar years (ascending) in which a posted entry is dated. */
  postedEntryYears(): Promise<readonly number[]>;
  /** Draft to posted: assigns the gapless sequence number. */
  postEntry(id: string): Promise<JournalEntry>;
  /** Creates the mirrored entry and posts it. An entry can be reversed only once. */
  reverseEntry(id: string, options: { entryDate?: string; description?: string }): Promise<JournalEntry>;
  /** Takes the organization's ledger lock for this transaction so concurrent postings and checks queue up. */
  lockLedger(): Promise<void>;
}

export interface AuditVerification {
  readonly eventCount: number;
  /** Sequence number of the first event that breaks the chain, or null if intact. */
  readonly firstBrokenSeq: number | null;
}

/** Walks the audit chain of the current organization. */
export interface AuditVerifier {
  verifyChain(): Promise<AuditVerification>;
}

export const LEDGER_STORE = storeKey<LedgerRepository>('ledger');
export const AUDIT_VERIFIER = storeKey<AuditVerifier>('audit-verifier');

export type VatBasis = 'cash' | 'accrual';
export type VatFilingFrequency = 'monthly' | 'quarterly' | 'none';
export type ProfitMethod = 'cash_basis' | 'double_entry';
export type ProfitVatTreatment = 'gross' | 'net';

/** The tax status of an organization for a range of dates: `[validFrom, validTo)`, validTo null = open end. */
export interface TaxProfilePeriod {
  readonly id: string;
  readonly validFrom: string;
  readonly validTo: string | null;
  /** Key owned by the country module of the organization. */
  readonly vatScheme: string;
  readonly vatBasis: VatBasis;
  readonly vatFilingFrequency: VatFilingFrequency;
  readonly profitMethod: ProfitMethod;
  readonly profitVatTreatment: ProfitVatTreatment;
  readonly flatRateScheme: string | null;
}

export type NewTaxProfilePeriod = Omit<TaxProfilePeriod, 'id' | 'validTo'>;

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface TaxProfileRepository {
  /** All periods, oldest first. */
  list(): Promise<readonly TaxProfilePeriod[]>;
  /** The period that contains the date, if any. */
  at(date: string): Promise<TaxProfilePeriod | undefined>;
  /** Inserts an open-ended period. Throws `tax_profile_overlap` if it overlaps an existing one. */
  insert(period: NewTaxProfilePeriod): Promise<TaxProfilePeriod>;
  /** Sets the end (exclusive) of an open period. */
  close(id: string, validTo: string): Promise<TaxProfilePeriod>;
}

/** What the booking commands need to know about the organization itself. */
export interface OrganizationInfo {
  readonly id: string;
  /** Selects the country module. */
  readonly country: string;
  readonly baseCurrency: string;
  /** The name of the organization (printed on reports); absent in the in-memory fixtures. */
  readonly name?: string | undefined;
}

export interface OrganizationRepository {
  /** The organization of the unit of work; undefined if it does not exist. */
  get(): Promise<OrganizationInfo | undefined>;
}

export const TAX_PROFILE_STORE = storeKey<TaxProfileRepository>('tax-profile');
export const ORGANIZATION_STORE = storeKey<OrganizationRepository>('organization');

/**
 * A bank account of the organization (ADR-0020): a current account, a card or a PayPal account. It books to one asset
 * account of the chart; the first bank account to the account with the system role `bank`.
 */
export interface BankAccount {
  readonly id: string;
  readonly name: string;
  /** Upper case, no spaces; null for an account without one (card, PayPal). */
  readonly iban: string | null;
  readonly currency: string;
  /** The asset account the movements of this bank account are booked on. */
  readonly ledgerAccountId: string;
  /** Transactions before this date are out of scope for the statement import. */
  readonly startDate: string;
  /**
   * The seam (ADR-0022, section 5): transactions of an old system (statement format `sevdesk`) lie on or before it, bank
   * files (camt.053, CSV) after it. Null: no old system's transactions on this bank account.
   */
  readonly seamDate: string | null;
  /** How a CSV statement is read; written by the statement import after a successful CSV import, null until then. Opaque to the ledger. */
  readonly csvMapping: Readonly<Record<string, unknown>> | null;
  readonly active: boolean;
  readonly createdAt: string;
}

export interface NewBankAccount {
  readonly name: string;
  readonly iban: string | null;
  readonly currency: string;
  readonly ledgerAccountId: string;
  readonly startDate: string;
  readonly seamDate?: string | null;
}

export interface BankAccountChanges {
  readonly name: string;
  readonly iban: string | null;
  readonly startDate: string;
  readonly seamDate: string | null;
  readonly active: boolean;
}

/**
 * What a seam date would break on a bank account, counted over the statements that are not discarded: transactions of an old
 * system after the seam, bank file transactions on or before it, and the statements of an old system at all (they need a seam).
 */
export interface SeamConflicts {
  readonly oldSystemAfter: number;
  readonly fileOnOrBefore: number;
  readonly oldSystemStatements: number;
}

/** Transaction-scoped; implicitly scoped to the organization of the unit of work. */
export interface BankAccountRepository {
  /** Oldest first: the first one is the account of the system role `bank`. */
  list(): Promise<readonly BankAccount[]>;
  get(id: string): Promise<BankAccount | undefined>;
  insert(input: NewBankAccount): Promise<BankAccount>;
  /** Throws `unknown_bank_account` when there is none; a taken IBAN is `duplicate_iban`. */
  update(id: string, changes: BankAccountChanges): Promise<BankAccount>;
  /** Saves how CSV statements of this account are read (an object the ledger does not interpret). Throws `unknown_bank_account` when there is none. */
  setCsvMapping(id: string, mapping: Readonly<Record<string, unknown>>): Promise<BankAccount>;
  /** What the seam `seam` (null: none) would break on this bank account; read only. */
  seamConflicts(id: string, seam: string | null): Promise<SeamConflicts>;
}

export type PaymentRoleName = 'bank' | 'cash' | 'private';

export const BANK_ACCOUNT_STORE = storeKey<BankAccountRepository>('bank-account');

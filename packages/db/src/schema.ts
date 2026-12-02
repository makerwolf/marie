/**
 * Kysely view of the schema in `migrations/`. Written by hand and kept in step
 * with the SQL; the integration tests fail when they drift. bigint columns are
 * read as safe integers (see `connection.ts`), dates as `YYYY-MM-DD` strings.
 */
import type { ColumnType, Generated } from 'kysely';

type Created = Generated<Date>;
/** A column the database fills and nobody writes. */
type Derived<T> = ColumnType<T, never, never>;

export interface OrganizationTable {
  id: Generated<string>;
  name: string;
  legal_form: string | null;
  country: string;
  base_currency: string;
  locale: Generated<string>;
  time_zone: Generated<string>;
  settings: Generated<unknown>;
  created_at: Created;
}

export interface AppUserTable {
  id: Generated<string>;
  email: string;
  display_name: string;
  created_at: Created;
}

export interface MembershipTable {
  id: Generated<string>;
  organization_id: string;
  user_id: string;
  role: 'owner' | 'member' | 'accountant_readonly';
  created_at: Created;
}

export interface TaxProfilePeriodTable {
  id: Generated<string>;
  organization_id: string;
  valid_from: string;
  valid_to: string | null;
  vat_scheme: string;
  vat_basis: 'cash' | 'accrual';
  vat_filing_frequency: 'monthly' | 'quarterly' | 'none';
  profit_method: 'cash_basis' | 'double_entry';
  profit_vat_treatment: 'gross' | 'net';
  flat_rate_scheme: string | null;
  created_at: Created;
}

export interface AgentGrantTable {
  id: Generated<string>;
  organization_id: string;
  client_id: string;
  client_name: string;
  granted_by_user_id: string;
  scopes: string[];
  confirmation_policy: Generated<unknown>;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Created;
}

export interface AuditHeadTable {
  organization_id: string;
  last_seq: number;
  last_hash: string;
}

export interface AuditEventTable {
  id: Generated<string>;
  organization_id: string;
  seq: number;
  prev_hash: string;
  hash: string;
  entry: ColumnType<unknown, string, never>;
  recorded_at: Created;
  command: Derived<string>;
  actor_type: Derived<string>;
  actor_id: Derived<string>;
}

export interface AccountTable {
  id: Generated<string>;
  organization_id: string;
  key: string;
  name: string;
  kind: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  active: Generated<boolean>;
  created_at: Created;
  template_key: string | null;
  system_role: string | null;
  default_tax_code: string | null;
  deductible_bp: Generated<number>;
  visible_in_simple_mode: Generated<boolean>;
  parent_id: string | null;
  origin: Generated<'native' | 'import'>;
}

export interface FiscalPeriodTable {
  id: Generated<string>;
  organization_id: string;
  year: number;
  status: Generated<'open' | 'closed'>;
  imported: Generated<boolean>;
  closed_at: Date | null;
  closed_by_actor_type: string | null;
  closed_by_actor_id: string | null;
  created_at: Created;
}

export interface JournalHeadTable {
  organization_id: string;
  last_sequence_no: number;
}

export interface JournalEntryTable {
  id: Generated<string>;
  organization_id: string;
  entry_date: string;
  description: string;
  source_type: Generated<string>;
  source_id: string | null;
  status: Generated<'draft' | 'posted'>;
  reverses_entry_id: string | null;
  fiscal_period_id: string | null;
  sequence_no: number | null;
  posted_at: Date | null;
  posted_by_actor_type: string | null;
  posted_by_actor_id: string | null;
  created_by_actor_id: Generated<string | null>;
  created_at: Created;
}

export interface JournalLineTable {
  id: Generated<string>;
  organization_id: string;
  entry_id: string;
  position: number;
  account_id: string;
  amount: number;
  currency: string;
  tax_code: string | null;
  tax_rate_bp: number | null;
  tax_base_amount: number | null;
  tax_amount: number | null;
  tax_point_date: string | null;
  original_amount: number | null;
  original_currency: string | null;
  contact_id: string | null;
  receipt_id: string | null;
  document_id: string | null;
  created_at: Created;
}

export interface PendingActionTable {
  id: string;
  organization_id: string;
  command: string;
  input: ColumnType<unknown, string, never>;
  preview: ColumnType<unknown, string | null, never>;
  requested_by: ColumnType<unknown, string, never>;
  requested_by_grant_id: Derived<string | null>;
  channel: 'ui' | 'api' | 'mcp' | 'mail' | 'job';
  requested_at: Date;
  status: 'pending' | 'approved' | 'rejected';
  decided_by_user_id: string | null;
  decided_at: Date | null;
  created_at: Created;
}

export interface FilingTable {
  id: Generated<string>;
  organization_id: string;
  form_key: string;
  form_version: string;
  period_kind: 'month' | 'quarter';
  period_start: string;
  period_end: string;
  status: Generated<'prepared' | 'submitted' | 'superseded' | 'discarded'>;
  /** `external`: the person says the period was filed in another system (0026); no lines. */
  origin: Generated<'marie' | 'external'>;
  external_note: string | null;
  withdrawn_reason: string | null;
  prepared_at: Created;
  prepared_by_actor_type: string;
  prepared_by_actor_id: string;
  submitted_on: string | null;
  /** Set by the database when the status becomes `submitted`. */
  marked_submitted_at: ColumnType<Date | null, never, never>;
  marked_submitted_by_actor_type: string | null;
  marked_submitted_by_actor_id: string | null;
  submission_reference: string | null;
  superseded_at: ColumnType<Date | null, never, never>;
  discarded_at: ColumnType<Date | null, never, never>;
  corrects_filing_id: string | null;
  summary: ColumnType<unknown, string, never>;
  diagnostics: ColumnType<unknown, string, never>;
}

export interface FilingLineTable {
  id: Generated<string>;
  organization_id: string;
  filing_id: string;
  position: number;
  line_key: string;
  label: string | null;
  amount: number;
  origin: 'ledger' | 'derived';
}

export interface FilingLineSourceTable {
  id: Generated<string>;
  organization_id: string;
  filing_line_id: string;
  ordinal: number;
  journal_line_id: string;
  side: 'output' | 'input';
  amount_type: 'base' | 'tax';
  amount: number;
}

export interface FileTable {
  id: Generated<string>;
  organization_id: string;
  sha256: string;
  size_bytes: number;
  mime_type: string;
  original_name: string;
  storage_key: string;
  source: 'upload' | 'mail' | 'camera' | 'watched_folder' | 'mcp' | 'generated' | 'import';
  retain_until: string;
  created_at: Created;
  /** Filled by the database from the actor of the transaction. */
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface ReceiptTable {
  id: Generated<string>;
  organization_id: string;
  status: Generated<'inbox' | 'needs_review' | 'ready' | 'booked' | 'duplicate' | 'rejected' | 'imported'>;
  origin: Generated<'capture' | 'import'>;
  kind: Generated<'invoice' | 'till_receipt' | 'credit_note' | 'other'>;
  supplier_name: string | null;
  supplier_vat_id: string | null;
  document_number: string | null;
  issue_date: string | null;
  service_date_from: string | null;
  service_date_to: string | null;
  due_date: string | null;
  currency: string | null;
  net_total: number | null;
  tax_total: number | null;
  gross_total: number | null;
  payment_hints: ColumnType<unknown, string, string>;
  rejected_reason: string | null;
  reviewed_at: Date | null;
  reviewed_by_actor_type: string | null;
  reviewed_by_actor_id: string | null;
  journal_entry_id: string | null;
  /** The booking snapshot of a foreign-currency receipt (0033); numeric comes back as text. */
  fx_vat_rate: string | null;
  fx_vat_rate_date: string | null;
  fx_vat_rate_source: 'ecb' | 'manual' | null;
  fx_paid_base_amount: number | null;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

/** What a reader or a model found in the file of a receipt (0040, 0041); written once. A model run has no syntax and no container. */
export interface ExtractionRunTable {
  id: Generated<string>;
  organization_id: string;
  receipt_id: string;
  file_id: string;
  method: 'structured' | 'model';
  syntax: 'cii' | 'ubl' | 'ebinterface' | null;
  specification: string | null;
  container: 'xml' | 'pdf' | null;
  result: ColumnType<unknown, string, string>;
  problems: ColumnType<unknown, string, string>;
  outcome: 'applied' | 'not_applied' | 'failed' | null;
  provider: string | null;
  model: string | null;
  model_digest: string | null;
  pipeline_version: string | null;
  duration_ms: number | null;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

/** One value a model run proposed (0041); written once. */
export interface ExtractionFieldTable {
  id: Generated<string>;
  organization_id: string;
  run_id: string;
  name: string;
  value: ColumnType<unknown, string, string>;
  confidence: number | null;
  reasons: string[];
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface VatCarryOverTable {
  id: Generated<string>;
  organization_id: string;
  period_kind: 'month' | 'quarter';
  period_start: string;
  period_end: string;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface FxRateTable {
  id: Generated<string>;
  organization_id: string;
  currency: string;
  rate_date: string;
  source: 'ecb' | 'manual';
  rate: string;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
  updated_at: Created;
  updated_by_actor_type: Generated<string>;
  updated_by_actor_id: Generated<string>;
}

export interface ReceiptFileTable {
  id: Generated<string>;
  organization_id: string;
  receipt_id: string;
  file_id: string;
  position: number;
}

export interface ReceiptLineTable {
  id: Generated<string>;
  organization_id: string;
  receipt_id: string;
  position: number;
  description: string;
  account_id: string | null;
  tax_code: string | null;
  net: number;
  tax: Generated<number>;
  rate_bp_snapshot: number | null;
  /** The asset choice of the line (0035): all four set, or none; the address is optional. */
  asset_designation: string | null;
  asset_class: string | null;
  asset_in_service_date: string | null;
  asset_life_years: number | null;
  asset_supplier_address: string | null;
  /** The old system marked the position as an asset (0038, set by receipt.import). */
  imported_asset: Generated<boolean>;
}

export interface FixedAssetTable {
  id: Generated<string>;
  organization_id: string;
  designation: string;
  asset_class: string;
  supplier_name: string | null;
  supplier_address: string | null;
  acquisition_date: string;
  in_service_date: string;
  cost: number;
  useful_life_years: number;
  method: Generated<'straight_line'>;
  receipt_id: string | null;
  receipt_line_position: number | null;
  journal_entry_id: string | null;
  /** Set by the insert from the status of the entry. */
  state: 'draft' | 'active' | 'void';
  disposal_date: string | null;
  disposal_kind: 'sold' | 'scrapped' | 'withdrawn' | null;
  disposal_proceeds: number | null;
  disposal_book_value: number | null;
  disposal_depreciation_entry_id: string | null;
  disposal_book_value_entry_id: string | null;
  carried_over_on: string | null;
  carried_over_value: number | null;
  remaining_life_half_years: number | null;
  import_candidate_key: string | null;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface AssetCandidateDismissalTable {
  organization_id: string;
  candidate_key: string;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface ImportRunTable {
  id: Generated<string>;
  organization_id: string;
  source_system: string;
  cutover_date: string;
  status: Generated<'running' | 'completed' | 'failed' | 'abandoned'>;
  started_at: Created;
  started_by_actor_type: Generated<string>;
  started_by_actor_id: Generated<string>;
  finished_at: Date | null;
  counts: ColumnType<unknown, string, string>;
  manifest_sha256: string | null;
  closed_through_year: number | null;
}

export interface ImportDraftTable {
  id: Generated<string>;
  organization_id: string;
  source_system: string;
  export_name: string | null;
  manifest_sha256: string | null;
  cutover_date: string | null;
  closed_through_year: number | null;
  closed_through_chosen: Generated<boolean>;
  assume_base_currency: Generated<boolean>;
  bank_mapping: ColumnType<unknown, string | null, string | null>;
  account_mapping: ColumnType<unknown, string | null, string | null>;
  invoice_mapping: ColumnType<unknown, string | null, string | null>;
  version: Generated<number>;
  created_at: Created;
  updated_at: Generated<Date>;
  updated_by_actor_type: Generated<string>;
  updated_by_actor_id: Generated<string>;
}

export interface ImportDecisionTable {
  id: Generated<string>;
  organization_id: string;
  draft_id: string;
  source_kind: 'voucher' | 'invoice';
  source_id: string;
  reason: string;
  choice: 'leave_out' | 'as_receipt_for_review';
  decided_by_actor_type: Generated<string>;
  decided_by_actor_id: Generated<string>;
  decided_at: Generated<Date>;
}

export interface ExternalReferenceTable {
  id: Generated<string>;
  organization_id: string;
  source_system: string;
  source_kind: string;
  source_id: string;
  source_number: string | null;
  source_fingerprint: string | null;
  target_type: 'account' | 'receipt' | 'journal_entry' | 'bank_account' | 'contact' | 'document';
  target_id: string;
  import_run_id: string | null;
  created_at: Created;
}

export interface BankAccountTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  iban: string | null;
  currency: string;
  ledger_account_id: string;
  start_date: string;
  seam_date: string | null;
  csv_mapping: unknown;
  active: Generated<boolean>;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
  updated_at: Derived<Date>;
  updated_by_actor_type: Derived<string>;
  updated_by_actor_id: Derived<string>;
}

export interface BankStatementTable {
  id: Generated<string>;
  organization_id: string;
  bank_account_id: string;
  file_id: string;
  format: 'camt.053.001.02' | 'camt.053.001.08' | 'csv' | 'sevdesk';
  source_account_ref: string | null;
  period_from: string | null;
  period_to: string | null;
  opening_balance: number | null;
  closing_balance: number | null;
  entry_count: number | null;
  added_count: number | null;
  duplicate_count: number | null;
  skipped_pending: number | null;
  skipped_before_seam: number | null;
  skipped_after_seam: number | null;
  status: Generated<'uploaded' | 'imported' | 'discarded'>;
  warnings: Generated<unknown>;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
  /** Filled by the guard when the status becomes discarded. */
  discarded_at: Derived<Date | null>;
  discarded_by_actor_type: Derived<string | null>;
  discarded_by_actor_id: Derived<string | null>;
}

export interface BankTransactionTable {
  id: Generated<string>;
  organization_id: string;
  bank_account_id: string;
  statement_id: string;
  dedupe_key: string;
  booking_date: string;
  value_date: string | null;
  amount: number;
  currency: string;
  counterparty_name: string | null;
  counterparty_iban: string | null;
  remittance: string | null;
  end_to_end_id: string | null;
  bank_reference: string | null;
  details: unknown;
  ignored_reason: string | null;
  ignored_at: Date | null;
  ignored_by_actor_type: string | null;
  ignored_by_actor_id: string | null;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
}

export interface BankMatchTable {
  id: Generated<string>;
  organization_id: string;
  transaction_id: string;
  journal_entry_id: string;
  amount: number;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
}

export interface Database {
  organization: OrganizationTable;
  app_user: AppUserTable;
  membership: MembershipTable;
  tax_profile_period: TaxProfilePeriodTable;
  agent_grant: AgentGrantTable;
  audit_head: AuditHeadTable;
  audit_event: AuditEventTable;
  account: AccountTable;
  bank_account: BankAccountTable;
  bank_statement: BankStatementTable;
  bank_transaction: BankTransactionTable;
  bank_match: BankMatchTable;
  fx_rate: FxRateTable;
  vat_carry_over: VatCarryOverTable;
  fiscal_period: FiscalPeriodTable;
  journal_head: JournalHeadTable;
  journal_entry: JournalEntryTable;
  journal_line: JournalLineTable;
  pending_action: PendingActionTable;
  filing: FilingTable;
  filing_line: FilingLineTable;
  filing_line_source: FilingLineSourceTable;
  file: FileTable;
  receipt: ReceiptTable;
  receipt_file: ReceiptFileTable;
  receipt_line: ReceiptLineTable;
  extraction_run: ExtractionRunTable;
  extraction_field: ExtractionFieldTable;
  fixed_asset: FixedAssetTable;
  asset_candidate_dismissal: AssetCandidateDismissalTable;
  import_run: ImportRunTable;
  import_draft: ImportDraftTable;
  import_decision: ImportDecisionTable;
  external_reference: ExternalReferenceTable;
}

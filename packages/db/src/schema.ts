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
  remember_days: number | null;
  theme_choice: string | null;
  created_at: Created;
}

export interface UserThemeTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  theme: unknown;
  created_at: Created;
}

export interface MembershipTable {
  id: Generated<string>;
  organization_id: string;
  user_id: string;
  role: 'owner' | 'member' | 'advisor_reads' | 'advisor_books';
  expires_at: Date | null;
  ended_at: Date | null;
  agents_allowed: Generated<boolean>;
  created_at: Created;
}

export interface MemberActivitySeenTable {
  organization_id: string;
  viewer_user_id: string;
  membership_id: string;
  seen_seq: number;
  updated_at: Date;
}

export interface InquiryTable {
  id: Generated<string>;
  organization_id: string;
  asked_by: string;
  asking_side: 'organization' | 'advisor';
  subject_kind: 'receipt' | 'invoice' | 'estimate' | 'journal_entry' | 'bank_transaction' | 'asset' | 'vat_return' | null;
  subject_id: string | null;
  created_at: Date;
  done_at: Date | null;
  done_by: string | null;
}

export interface InquiryPostTable {
  id: Generated<string>;
  organization_id: string;
  inquiry_id: string;
  author_id: string;
  side: 'organization' | 'advisor';
  body: string;
  state: 'draft' | 'sent';
  number: number | null;
  created_at: Date;
  sent_at: Date | null;
  grant_id: string | null;
}

export interface InquiryReadMarkTable {
  organization_id: string;
  user_id: string;
  inquiry_id: string;
  seen_number: number;
  updated_at: Date;
}

export interface InquiryMailMarkTable {
  organization_id: string;
  user_id: string;
  mailed_through: Date;
  updated_at: Date;
}

export interface InquiryNotifyTable {
  organization_id: string;
  side: 'organization' | 'advisor';
  notified_at: Date;
}

export interface InvitationTable {
  id: Generated<string>;
  organization_id: string;
  email: string;
  display_name: string;
  role: 'member' | 'advisor_reads' | 'advisor_books';
  agents_allowed: boolean;
  membership_expires_at: Date | null;
  token_hash: Buffer;
  created_by: string;
  created_at: Created;
  expires_at: Date;
  accepted_at: Date | null;
  accepted_user_id: string | null;
  revoked_at: Date | null;
}

export interface InvitationEnrolmentTable {
  invitation_id: string;
  user_id: string;
  password_hash: string;
  pending_secret: Buffer;
  created_at: Date;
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
  scopes: Generated<string[]>;
  confirmation_policy: Generated<unknown>;
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Created;
  oidc_grant_id: string | null;
  last_used_at: Date | null;
  auto_approve: Generated<string[]>;
  programs: Generated<string[]>;
}

export interface AgentUploadTable {
  id: Generated<string>;
  organization_id: string;
  grant_id: string;
  key_hash: Buffer;
  created_at: Date;
  expires_at: Date;
  cancelled_at: Date | null;
}

export interface AgentUploadFileTable {
  upload_id: string;
  number: number;
  organization_id: string;
  spec: ColumnType<unknown, string, never>;
  claimed_at: Date | null;
  used_at: Date | null;
  receipt_id: string | null;
}

export interface AgentDownloadTable {
  id: Generated<string>;
  organization_id: string;
  grant_id: string;
  key_hash: Buffer;
  created_at: Date;
  expires_at: Date;
  cancelled_at: Date | null;
}

export interface AgentDownloadFileTable {
  download_id: string;
  number: number;
  organization_id: string;
  spec: ColumnType<unknown, string, never>;
  used_at: Date | null;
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
  reports_as: string | null;
  default_private_share_bp: number | null;
  default_private_share_note: string | null;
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
  created_by_actor_type: Generated<string | null>;
  created_by_grant_id: Generated<string | null>;
  created_by_agent_program: Generated<string | null>;
  created_by_agent_model: Generated<string | null>;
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
  purpose: string | null;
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
  reason: ColumnType<string | null, string | null, never>;
  decline_note: string | null;
  origin: ColumnType<'request' | 'draft', 'request' | 'draft' | undefined, never>;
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
  origin: Generated<'capture' | 'import' | 'series'>;
  kind: Generated<'invoice' | 'till_receipt' | 'credit_note' | 'other' | 'self_billing'>;
  /** Money paid out or money received (0072, ADR-0045). */
  direction: Generated<'expense' | 'income'>;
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
  stated_tax_base: number | null;
  /** The receipt that took the files of this rejected one (0107, ADR-0065). */
  merged_into_id: string | null;
  /** The person's hint for the assigning step of the model reading (0093); at most 200 characters. */
  extraction_hint: string | null;
  payment_hints: ColumnType<unknown, string, string>;
  rejected_reason: string | null;
  reviewed_at: Date | null;
  reviewed_by_actor_type: string | null;
  reviewed_by_actor_id: string | null;
  journal_entry_id: string | null;
  /** The posted entry of the tax the recipient owes, booked before the payment (0113). */
  owed_tax_entry_id: Generated<string | null>;
  /** The receipt series the receipt belongs to (0068); set once. */
  series_id: string | null;
  /** The period (a date of the series' grid) and the template version a receipt of a series was made for (0069); set at insert only. */
  series_period: string | null;
  series_version_id: string | null;
  /** The booking snapshot of a foreign-currency receipt (0033); numeric comes back as text. */
  fx_vat_rate: string | null;
  fx_vat_rate_date: string | null;
  fx_vat_rate_source: 'ecb' | 'manual' | 'import' | null;
  fx_paid_base_amount: number | null;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

/** The template of recurring receipts: of another system (0068) or made in MARIE (0069). Name, description, supplier, end, kind and first period change; the rest is written once. */
export interface ReceiptSeriesTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  supplier_name: string | null;
  description: string | null;
  interval_months: number;
  start_date: string;
  end_date: string | null;
  origin: 'import' | 'manual';
  file_id: string | null;
  /** `per_period`: one document per period; `standing`: one document for all periods; null: no template, makes nothing (0069). */
  kind: 'per_period' | 'standing' | null;
  first_period: string | null;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
}

/** The template of a series from a date on (0069); insert only, deleted only while no receipt names it. */
export interface ReceiptSeriesVersionTable {
  id: Generated<string>;
  organization_id: string;
  series_id: string;
  valid_from: string;
  supplier_name: string | null;
  supplier_vat_id: string | null;
  currency: string;
  payment_hints: ColumnType<unknown, string, string>;
  due_days: number;
  file_id: string | null;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
}

export interface ReceiptSeriesVersionLineTable {
  id: Generated<string>;
  organization_id: string;
  version_id: string;
  position: number;
  description: string;
  account_id: string | null;
  tax_code: string | null;
  net: number;
  tax: Generated<number>;
}

/** What a reader or a model found in the file of a receipt (0040, 0041); written once. A model run has no syntax and no container. */
export interface ExtractionRunTable {
  id: Generated<string>;
  organization_id: string;
  receipt_id: string;
  file_id: string;
  method: 'structured' | 'model' | 'rules';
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
  /** The host of an OpenAI-compatible provider that answered, and the token counts it reported (0103). */
  provider_host: string | null;
  tokens_prompt: number | null;
  tokens_cached: number | null;
  tokens_completion: number | null;
  tokens_reasoning: number | null;
  /** The page files after the first that the run read (0107). */
  further_file_ids: Generated<string[]>;
  /** The documents the run found in the file, as a proposal (0109, ADR-0066): [{pageFrom, pageTo}, ...], at least two. */
  document_ranges: ColumnType<unknown, string | null, string | null>;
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

export interface AdvisorChartTable {
  organization_id: string;
  program: string;
  file_name: string | null;
  uploaded_at: Created;
  uploaded_by_actor_type: Generated<string>;
  uploaded_by_actor_id: Generated<string>;
}

export interface AdvisorChartAccountTable {
  organization_id: string;
  number: number;
  name: string;
}

export interface AdvisorAccountAssignmentTable {
  id: Generated<string>;
  organization_id: string;
  account_id: string;
  tax_code: string | null;
  number: number;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface BookingFileRunTable {
  id: Generated<string>;
  organization_id: string;
  period_from: string;
  period_to: string;
  with_assets: boolean;
  last_entry_number: number;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface VehicleTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  kind: 'passenger_car' | 'zero_emission' | 'light_truck' | 'motorcycle';
  acquisition_cost_gross: number | null;
  used_from: string;
  used_until: string | null;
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
  /** 0107: a page is read with the others, an attachment is only kept (ADR-0065). */
  role: Generated<'page' | 'attachment'>;
  /** Null for a file stored before 0107. */
  added_at: Generated<Date | null>;
  /** Set by the database when the file was added to a frozen receipt. */
  added_late: Generated<boolean>;
  /** 0109: the pages of the file that belong to the receipt (1-based, inclusive); both null: the whole file (ADR-0066). */
  page_from: number | null;
  page_to: number | null;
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
  /** The private share of the line (0082): basis points, 0 to 10000; the note says how it was found. */
  private_share_bp: Generated<number>;
  private_share_note: string | null;
  payment_difference: Generated<boolean>;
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
  disposal_kind: 'sold' | 'scrapped' | 'returned' | 'withdrawn' | null;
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

export interface AssetCandidateDetailTable {
  organization_id: string;
  candidate_key: string;
  designation: string | null;
  asset_number: string | null;
  acquisition_date: ColumnType<string | null, string | null, string | null>;
  cost: number | null;
  useful_life_years: number | null;
  sale_date: ColumnType<string | null, string | null, string | null>;
  remaining_value: number | null;
  updated_at: Generated<Date>;
  updated_by_actor_type: Generated<string>;
  updated_by_actor_id: Generated<string>;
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
  foreign_currency_open_years: 'as_booked' | 'marie' | null;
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
  target_type: 'account' | 'receipt' | 'journal_entry' | 'bank_account' | 'contact' | 'document' | 'item' | 'receipt_series' | 'archived_invoice' | 'contact_person' | 'contact_person_kept';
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

export interface BankFetchKeyTable {
  organization_id: string;
  provider: 'yaxi';
  key_id: string;
  secret_sealed: Buffer;
  set_at: Derived<Date>;
  set_by_actor_type: Derived<string>;
  set_by_actor_id: Derived<string>;
}

export interface BankErsteConnectTable {
  organization_id: string;
  environment: 'sandbox' | 'production';
  client_id: string;
  certificate_until: string;
  secret_sealed: Buffer;
  set_at: Derived<Date>;
  set_by_actor_type: Derived<string>;
  set_by_actor_id: Derived<string>;
}

export interface ExtractionSettingTable {
  organization_id: string;
  state: 'off' | 'ollama' | 'openai_compatible';
  url: string | null;
  model: string | null;
  trusted_network: Generated<boolean>;
  reasoning_effort: string | null;
  external_consent: ColumnType<unknown, string | null, string | null>;
  external_consent_at: Date | null;
  external_consent_by: string | null;
  updated_at: Derived<Date>;
  updated_by_actor_type: Derived<string>;
  updated_by_actor_id: Derived<string>;
}

/** The token of the organization's account at an OpenAI-compatible provider (0103); sealed. */
export interface ExtractionTokenTable {
  organization_id: string;
  token_sealed: Buffer;
  set_at: Derived<Date>;
  set_by_actor_type: Derived<string>;
  set_by_actor_id: Derived<string>;
}

/** How the organization calculates (0130, ADR-0079). */
export interface CalculationSettingTable {
  organization_id: string;
  state: 'off' | 'on';
  provider: 'ollama' | 'openai_compatible' | null;
  url: string | null;
  trusted_network: Generated<boolean>;
  model: string | null;
  reasoning_effort: string | null;
  send: Generated<string[]>;
  send_host: string | null;
  consent: ColumnType<unknown, string | null, string | null>;
  consent_at: Date | null;
  consent_by: string | null;
  surcharge_bp: Generated<number>;
  reserve_bp: Generated<number>;
  rules: Generated<string[]>;
  updated_at: Derived<Date>;
  updated_by_actor_type: Derived<string>;
  updated_by_actor_id: Derived<string>;
}

export interface CalculationTable {
  id: Generated<string>;
  organization_id: string;
  title: string | null;
  told: string;
  version: Generated<number>;
  lines: ColumnType<unknown, string | undefined, string>;
  removed: ColumnType<unknown, string | undefined, string>;
  left_out: Generated<string[]>;
  questions: ColumnType<unknown, string | undefined, string>;
  told_total: number | null;
  surcharge_bp: number;
  reserve_bp: number;
  estimate_id: string | null;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
  updated_at: Created;
}

/** One question of the calculator to a model (0130). */
export interface CalculationRunTable {
  id: Generated<string>;
  organization_id: string;
  calculation_id: string | null;
  state: Generated<'waiting' | 'working' | 'done' | 'failed'>;
  requested_by: string;
  starts: Generated<number>;
  failure: string | null;
  provider: string | null;
  host: string | null;
  model: string | null;
  prompt_version: string | null;
  sent: Generated<string[]>;
  items_sent: Generated<number>;
  items_total: Generated<number>;
  tokens_in: Generated<number>;
  tokens_out: Generated<number>;
  duration_ms: number | null;
  created_at: Created;
  finished_at: Date | null;
}

export interface OrganizationSetupTable {
  organization_id: string;
  origin: 'sevdesk' | 'new' | null;
  list_dismissed: Generated<boolean>;
  updated_at: Derived<Date>;
  updated_by_actor_type: Derived<string>;
  updated_by_actor_id: Derived<string>;
}

export interface BankConnectionTable {
  id: Generated<string>;
  organization_id: string;
  bank_account_id: string;
  provider: 'yaxi' | 'erste_connect';
  provider_bank_id: string;
  bank_name: string;
  iban: string;
  currency: string;
  connection_sealed: Buffer | null;
  status: 'active' | 'needs_person' | 'ended';
  fetched_from: string;
  consent_until: string;
  last_day: string | null;
  last_fetch_at: Date | null;
  last_fetch_result: string | null;
  last_booking_date: string | null;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
  updated_at: Derived<Date>;
  updated_by_actor_type: Derived<string>;
  updated_by_actor_id: Derived<string>;
  ended_at: Derived<Date | null>;
  ended_by_actor_type: Derived<string | null>;
  ended_by_actor_id: Derived<string | null>;
}

export interface BankStatementTable {
  id: Generated<string>;
  organization_id: string;
  bank_account_id: string;
  file_id: string;
  format: 'camt.053.001.02' | 'camt.053.001.08' | 'csv' | 'sevdesk' | 'fetched';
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
  entry_reference: string | null;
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
  automatic: Generated<boolean>;
  created_at: Created;
  created_by_actor_type: Derived<string>;
  created_by_actor_id: Derived<string>;
}

export interface BankSettingTable {
  organization_id: string;
  auto_book_clear: boolean;
  auto_book_transfers: boolean;
  updated_at: Derived<Date>;
  updated_by_actor_type: Derived<string>;
  updated_by_actor_id: Derived<string>;
}

export interface OrganizationProfileTable {
  id: Generated<string>;
  organization_id: string;
  valid_from: Generated<Date>;
  superseded_at: Date | null;
  legal_name: string;
  address_line1: string;
  address_line2: string | null;
  postal_code: string;
  city: string;
  country: string;
  vat_id: string | null;
  tax_number: string | null;
  email: string | null;
  phone: string | null;
  web: string | null;
  bank_account_holder: string | null;
  iban: string | null;
  bic: string | null;
  company_register_number: string | null;
  invoice_footer_text: string | null;
  default_payment_days: number | null;
  default_income_account_id: string | null;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
  logo_file_id: string | null;
  scan_to_pay: Generated<boolean>;
  private_ibans: Generated<string[]>;
  invoice_contact_name: string | null;
}

export interface DocumentLayoutTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  is_standard: Generated<boolean>;
  deleted_at: Date | null;
  created_at: Generated<Date>;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface OrganizationLogoFileTable {
  organization_id: string;
  file_id: string;
  created_at: Generated<Date>;
}

export interface DocumentLayoutVersionTable {
  id: Generated<string>;
  organization_id: string;
  layout_id: string;
  version_no: number;
  layout: unknown;
  logo_file_id: string | null;
  letter_paper_file_id: string | null;
  letter_paper_following_file_id: string | null;
  extra_image_file_ids: Generated<unknown>;
  created_at: Generated<Date>;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface LayoutFontTable {
  id: Generated<string>;
  organization_id: string;
  name: string;
  regular_file_id: string;
  bold_file_id: string | null;
  italic_file_id: string | null;
  bold_italic_file_id: string | null;
  scripts: string[];
  tabular_figures: boolean;
  fs_type: number;
  licence_confirmed_by_actor_type: Generated<string>;
  licence_confirmed_by_actor_id: Generated<string>;
  licence_confirmed_at: Generated<Date>;
  deleted_at: Date | null;
  created_at: Generated<Date>;
}

export interface ContactTable {
  id: Generated<string>;
  organization_id: string;
  kind: 'company' | 'person';
  name: string;
  address_line1: string | null;
  address_line2: string | null;
  postal_code: string | null;
  city: string | null;
  country: string | null;
  email: string | null;
  phone: string | null;
  vat_id: string | null;
  is_customer: Generated<boolean>;
  is_supplier: Generated<boolean>;
  default_payment_days: number | null;
  default_language: 'de-AT' | 'en' | null;
  default_layout_ref: string | null;
  e_invoice_consent: Generated<boolean>;
  e_invoice_consent_date: string | null;
  notes: string | null;
  archived_at: Date | null;
  created_at: Created;
  updated_at: Generated<Date>;
  is_business: boolean;
  e_invoice_address: string | null;
  e_invoice_address_scheme: string | null;
  buyer_reference: string | null;
}

export interface ContactPersonTable {
  id: Generated<string>;
  organization_id: string;
  contact_id: string;
  name: string | null;
  department: string | null;
  function: string | null;
  email: string | null;
  phone: string | null;
  for_invoices: Generated<boolean>;
  for_estimates: Generated<boolean>;
  notes: string | null;
  archived_at: Date | null;
  created_at: Created;
  updated_at: Generated<Date>;
}

export interface ItemTable {
  id: Generated<string>;
  organization_id: string;
  number: string | null;
  name: string;
  description: unknown;
  unit: 'piece' | 'hour' | 'day' | 'month' | 'flat' | 'km' | 'set' | 'minute' | 'week' | 'year' | 'm' | 'lfm' | 'm2' | 'm3' | 'g' | 'kg' | 't' | 'l' | 'own';
  /** The name of the unit `own`; null with every other unit. */
  unit_name: string | null;
  unit_price_net: number;
  account_id: string | null;
  tax_code_key: string | null;
  archived_at: Date | null;
  version: Generated<number>;
  created_at: Created;
  updated_at: Generated<Date>;
}

export interface NumberSequenceTable {
  id: Generated<string>;
  organization_id: string;
  scope: 'estimate' | 'invoice' | 'deposit_invoice' | 'final_invoice' | 'credit_note' | 'cancellation';
  pattern: string;
  next_value: Generated<number>;
  reset: 'never' | 'yearly';
  last_year: number | null;
  created_at: Created;
}

export interface DocumentTable {
  id: Generated<string>;
  organization_id: string;
  type: 'estimate' | 'invoice' | 'deposit_invoice' | 'final_invoice' | 'credit_note' | 'cancellation';
  status: Generated<'draft' | 'issued' | 'partly_paid' | 'paid' | 'cancelled' | 'reopened' | 'accepted' | 'declined' | 'expired' | 'settled'>;
  number: string | null;
  number_sequence_id: string | null;
  sequence_value: number | null;
  sequence_year: number | null;
  contact_id: string | null;
  issue_date: string;
  service_date_from: string;
  service_date_to: string;
  due_date: string | null;
  currency: string;
  language: 'de-AT' | 'en';
  price_mode: 'net' | 'gross';
  header_text: string | null;
  footer_text: string | null;
  payment_terms: string | null;
  net_total: number;
  tax_total: number;
  gross_total: number;
  totals: ColumnType<unknown, string, string>;
  organization_snapshot: ColumnType<unknown, string | null, string | null>;
  contact_snapshot: ColumnType<unknown, string | null, string | null>;
  tax_profile_snapshot: ColumnType<unknown, string | null, string | null>;
  legal_notes: ColumnType<unknown, string | null, string | null>;
  rendering: ColumnType<unknown, string | null, string | null>;
  acknowledged_warnings: ColumnType<unknown, string | null, string | null>;
  rendered_pdf_file_id: string | null;
  content_hash: string | null;
  issued_at: Date | null;
  issued_by_actor_type: string | null;
  issued_by_actor_id: string | null;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
  valid_until: string | null;
  origin: Generated<'marie' | 'import'>;
  buyer_address: string | null;
  kind: Generated<'regular' | 'advance' | 'final'>;
  expected_supply: 'dated' | 'none_agreed' | null;
  advance_invoice_ids: Generated<string[]>;
  advance_deductions: ColumnType<unknown, string | undefined, string>;
  discount_bp: number | null;
  discount_amount: number | null;
  discount_net: Generated<number>;
  scan_to_pay: boolean | null;
  layout_ref: string | null;
  contact_person_id: string | null;
  buyer_reference: string | null;
}

export interface DocumentLineTable {
  id: Generated<string>;
  organization_id: string;
  document_id: string;
  position: number;
  /** Legacy lines (before migration 0090): the one text, with no `name`. */
  description: string | null;
  name: string | null;
  description_rich: unknown;
  quantity_milli: number;
  unit: 'piece' | 'hour' | 'day' | 'month' | 'flat' | 'km' | 'set' | 'minute' | 'week' | 'year' | 'm' | 'lfm' | 'm2' | 'm3' | 'g' | 'kg' | 't' | 'l' | 'own';
  /** The name of the unit `own`; null with every other unit. */
  unit_name: string | null;
  unit_price: number;
  discount_bp: number | null;
  discount_amount: number | null;
  account_id: string;
  tax_code: string;
  tax_rate_bp: number;
  unit_price_net: number;
  discount_net: number;
  net: number;
  tax: number;
  gross: number;
  item_id: string | null;
  document_discount_net: Generated<number>;
}

export interface DocumentLinkTable {
  id: Generated<string>;
  organization_id: string;
  from_document_id: string;
  to_document_id: string;
  relation: 'converted_to' | 'corrects' | 'cancels' | 'deposit_for' | 'final_for' | 'deducts_from';
  created_at: Created;
}

export interface DocumentPaymentTable {
  id: Generated<string>;
  organization_id: string;
  document_id: string;
  journal_entry_id: string;
  payment_date: string;
  amount: number;
  role: 'bank' | 'cash';
  state: Generated<'draft' | 'posted' | 'reversed'>;
  allocation: ColumnType<unknown, string, string>;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
  bank_account_id: string | null;
}

export interface DocumentDeductionTable {
  id: Generated<string>;
  organization_id: string;
  final_document_id: string;
  advance_document_id: string;
  rate_bp: number;
  net: number;
  tax: number;
  allocation: ColumnType<unknown, string, string>;
  created_at: Created;
  tax_code: string;
}

export interface DocumentRevisionTable {
  id: Generated<string>;
  organization_id: string;
  document_id: string;
  revision: number;
  number: string;
  contact_id: string | null;
  issue_date: string;
  service_date_from: string;
  service_date_to: string;
  due_date: string | null;
  currency: string;
  language: 'de-AT' | 'en';
  price_mode: 'net' | 'gross';
  header_text: string | null;
  footer_text: string | null;
  payment_terms: string | null;
  net_total: number;
  tax_total: number;
  gross_total: number;
  totals: ColumnType<unknown, string, string>;
  lines: ColumnType<unknown, string, string>;
  organization_snapshot: ColumnType<unknown, string | null, string | null>;
  contact_snapshot: ColumnType<unknown, string | null, string | null>;
  tax_profile_snapshot: ColumnType<unknown, string | null, string | null>;
  legal_notes: ColumnType<unknown, string | null, string | null>;
  rendering: ColumnType<unknown, string | null, string | null>;
  acknowledged_warnings: ColumnType<unknown, string | null, string | null>;
  rendered_pdf_file_id: string;
  structured_file_id: string | null;
  content_hash: string;
  issued_at: Date;
  issued_by_actor_type: string;
  issued_by_actor_id: string;
  superseded_at: Date | null;
  superseded_by_actor_type: string | null;
  superseded_by_actor_id: string | null;
  superseded_by_revision: number | null;
  supersede_reason: string | null;
  supersede_policy: 'strict' | 'until_released' | 'with_warning' | null;
  left_marie: boolean | null;
  left_marie_at: Date | null;
  left_marie_kind: string | null;
  valid_until: string | null;
  origin: Generated<'marie' | 'import'>;
  discount_bp: number | null;
  discount_amount: number | null;
  discount_net: Generated<number>;
  contact_person_id: string | null;
  buyer_reference: string | null;
}

export interface DocumentReopenTable {
  id: Generated<string>;
  organization_id: string;
  document_id: string;
  revision: number;
  reopened_at: Created;
  reopened_by_actor_type: Generated<string>;
  reopened_by_actor_id: Generated<string>;
  reason: string | null;
  policy: 'strict' | 'until_released' | 'with_warning';
  left_marie: boolean;
  left_marie_at: Date | null;
  left_marie_kind: string | null;
  state: Generated<'open' | 'cancelled' | 'reissued'>;
  closed_at: Date | null;
  closed_by_actor_type: string | null;
  closed_by_actor_id: string | null;
}

export interface DocumentDeliveryTable {
  id: Generated<string>;
  organization_id: string;
  document_id: string;
  revision: number;
  to_addresses: ColumnType<unknown, string, string>;
  cc_addresses: ColumnType<unknown, string, string>;
  subject: string;
  body: string;
  attachment_file_id: string;
  message_id: string;
  sent_at: Created;
  sent_by_actor_type: Generated<string>;
  sent_by_actor_id: Generated<string>;
}

export interface InvoicePolicyChangeTable {
  id: Generated<string>;
  organization_id: string;
  policy: 'strict' | 'until_released' | 'with_warning';
  previous_policy: 'strict' | 'until_released' | 'with_warning';
  changed_at: Created;
  changed_by_actor_type: Generated<string>;
  changed_by_actor_id: Generated<string>;
}

export interface MailSettingsTable {
  organization_id: string;
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  username: string | null;
  password_sealed: Buffer | null;
  from_name: string;
  from_address: string;
  reply_to: string | null;
  bcc_self: Generated<boolean>;
  updated_at: Generated<Date>;
  updated_by_actor_type: Generated<string>;
  updated_by_actor_id: Generated<string>;
}

export interface ArchivedInvoiceTable {
  id: Generated<string>;
  organization_id: string;
  number: string | null;
  source_type: string;
  contact_id: string | null;
  customer_name: string | null;
  buyer_address: string | null;
  issue_date: ColumnType<string, string, never>;
  service_from: ColumnType<string | null, string | null, never>;
  service_to: ColumnType<string | null, string | null, never>;
  due_date: ColumnType<string | null, string | null, never>;
  currency: string | null;
  net_total: ColumnType<number | null, number | null, never>;
  tax_total: ColumnType<number | null, number | null, never>;
  gross_total: ColumnType<number | null, number | null, never>;
  header_text: string | null;
  footer_text: string | null;
  lines: ColumnType<unknown, string, never>;
  file_id: string | null;
  created_at: Created;
  created_by_actor_type: Generated<string>;
  created_by_actor_id: Generated<string>;
}

export interface ArchivedInvoiceEntryTable {
  organization_id: string;
  archived_invoice_id: string;
  journal_entry_id: string;
  created_at: Created;
}

export interface DocumentTitleTable {
  id: Generated<string>;
  organization_id: string;
  document_id: string | null;
  archived_invoice_id: string | null;
  title: string | null;
  updated_at: Generated<Date>;
  updated_by_actor_type: Generated<string>;
  updated_by_actor_id: Generated<string>;
}

export interface RecordNoteTable {
  id: Generated<string>;
  organization_id: string;
  journal_entry_id: string | null;
  receipt_id: string | null;
  bank_transaction_id: string | null;
  document_id: string | null;
  archived_invoice_id: string | null;
  body: string | null;
  version: number;
  updated_at: Generated<Date>;
  updated_by_actor_type: Generated<string>;
  updated_by_actor_id: Generated<string>;
}

export interface FileAccessLogTable {
  id: Generated<string>;
  organization_id: string;
  occurred_at: Created;
  actor_type: 'user' | 'agent' | 'system';
  actor_id: string;
  on_behalf_of_user_id: string | null;
  grant_id: string | null;
  channel: 'ui' | 'api' | 'mcp' | 'mail' | 'job';
  file_id: string | null;
  receipt_id: string | null;
  document_id: string | null;
  kind: Generated<'view' | 'download' | 'agent' | 'export' | 'send' | 'import_context'>;
  bank_statement_id: string | null;
  receipt_series_id: string | null;
  archived_invoice_id: string | null;
}

/** Definer-only sign-in & OAuth tables (0009, 0010); `marie_app` accesses them through `SECURITY DEFINER` functions only. */
export interface UserCredentialTable {
  user_id: string;
  password_hash: string;
  password_changed_at: Created;
  totp_secret: Buffer | null;
  totp_pending_secret: Buffer | null;
  totp_confirmed_at: Date | null;
  totp_last_step: number | null;
  created_at: Created;
}

export interface RecoveryCodeTable {
  id: Generated<string>;
  user_id: string;
  code_hash: string;
  used_at: Date | null;
}

export interface UserSessionTable {
  id: Generated<string>;
  user_id: string;
  token_hash: Buffer;
  organization_id: string | null;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  ended_at: Date | null;
  client_address: string | null;
  user_agent: string | null;
  idle_seconds: number | null;
}

export interface PendingSignInTable {
  token_hash: Buffer;
  user_id: string;
  created_at: Date;
  expires_at: Date;
  attempts: Generated<number>;
}

export interface SignInThrottleTable {
  key: string;
  failures: number;
  last_failure_at: Date;
  blocked_until: Date | null;
}

export interface SetupTokenTable {
  singleton: Generated<boolean>;
  token_hash: Buffer;
  created_at: Date;
}

export interface InstallationTable {
  singleton: Generated<boolean>;
  owner_user_id: string;
  set_at: Generated<Date>;
}

export interface BackupKeyTable {
  seq: Generated<number>;
  id: string;
  key_sealed: Buffer;
  fingerprint: string;
  created_at: Generated<Date>;
  created_by_user: string;
}

export interface BackupRunTable {
  seq: Generated<number>;
  finished_at: Generated<Date>;
  encrypted: boolean;
  key_fingerprint: string | null;
  archive_name: string;
}

export interface UpdateSettingTable {
  singleton: Generated<boolean>;
  check_enabled: Generated<boolean>;
  updated_at: Generated<Date>;
  updated_by_user: string | null;
}

export interface BackupSettingTable {
  singleton: Generated<boolean>;
  nightly_include_import: Generated<boolean>;
  keep_days: number | null;
  updated_at: Generated<Date>;
  updated_by_user: string | null;
}

export interface RestoreRunTable {
  seq: Generated<number>;
  finished_at: Generated<Date>;
  archive_name: string;
  requested_by: string | null;
  secret_key_changed: Generated<boolean>;
}

export interface OAuthRecordTable {
  model: string;
  id_hash: string;
  payload: ColumnType<unknown, string, string>;
  grant_id: string | null;
  uid_hash: string | null;
  user_code_hash: string | null;
  expires_at: Date | null;
  consumed_at: Date | null;
  created_at: Created;
}

export interface OAuthSigningKeyTable {
  kid: string;
  private_jwk_sealed: Buffer;
  public_jwk: ColumnType<unknown, string, string>;
  created_at: Created;
  retired_at: Date | null;
}

export interface SchemaMigrationTable {
  name: string;
  checksum: string;
  applied_at: Created;
}

export interface Database {
  archived_invoice: ArchivedInvoiceTable;
  document_title: DocumentTitleTable;
  record_note: RecordNoteTable;
  archived_invoice_entry: ArchivedInvoiceEntryTable;
  organization: OrganizationTable;
  organization_profile: OrganizationProfileTable;
  app_user: AppUserTable;
  membership: MembershipTable;
  invitation: InvitationTable;
  member_activity_seen: MemberActivitySeenTable;
  inquiry: InquiryTable;
  inquiry_post: InquiryPostTable;
  inquiry_read_mark: InquiryReadMarkTable;
  inquiry_mail_mark: InquiryMailMarkTable;
  inquiry_notify: InquiryNotifyTable;
  invitation_enrolment: InvitationEnrolmentTable;
  tax_profile_period: TaxProfilePeriodTable;
  agent_grant: AgentGrantTable;
  agent_upload: AgentUploadTable;
  agent_upload_file: AgentUploadFileTable;
  agent_download: AgentDownloadTable;
  agent_download_file: AgentDownloadFileTable;
  audit_head: AuditHeadTable;
  audit_event: AuditEventTable;
  account: AccountTable;
  document_layout: DocumentLayoutTable;
  document_layout_version: DocumentLayoutVersionTable;
  layout_font: LayoutFontTable;
  organization_logo_file: OrganizationLogoFileTable;
  contact: ContactTable;
  contact_person: ContactPersonTable;
  item: ItemTable;
  number_sequence: NumberSequenceTable;
  document: DocumentTable;
  document_line: DocumentLineTable;
  document_link: DocumentLinkTable;
  document_payment: DocumentPaymentTable;
  document_deduction: DocumentDeductionTable;
  document_revision: DocumentRevisionTable;
  document_reopen: DocumentReopenTable;
  document_delivery: DocumentDeliveryTable;
  invoice_policy_change: InvoicePolicyChangeTable;
  mail_settings: MailSettingsTable;
  bank_account: BankAccountTable;
  bank_connection: BankConnectionTable;
  bank_fetch_key: BankFetchKeyTable;
  bank_erste_connect: BankErsteConnectTable;
  organization_setup: OrganizationSetupTable;
  calculation_setting: CalculationSettingTable;
  calculation: CalculationTable;
  calculation_run: CalculationRunTable;
  extraction_setting: ExtractionSettingTable;
  extraction_token: ExtractionTokenTable;
  bank_statement: BankStatementTable;
  bank_transaction: BankTransactionTable;
  bank_match: BankMatchTable;
  bank_setting: BankSettingTable;
  fx_rate: FxRateTable;
  vat_carry_over: VatCarryOverTable;
  vehicle: VehicleTable;
  advisor_chart: AdvisorChartTable;
  advisor_chart_account: AdvisorChartAccountTable;
  advisor_account_assignment: AdvisorAccountAssignmentTable;
  booking_file_run: BookingFileRunTable;
  fiscal_period: FiscalPeriodTable;
  journal_head: JournalHeadTable;
  journal_entry: JournalEntryTable;
  journal_line: JournalLineTable;
  pending_action: PendingActionTable;
  filing: FilingTable;
  filing_line: FilingLineTable;
  filing_line_source: FilingLineSourceTable;
  file: FileTable;
  file_access_log: FileAccessLogTable;
  receipt: ReceiptTable;
  receipt_series: ReceiptSeriesTable;
  receipt_series_version: ReceiptSeriesVersionTable;
  receipt_series_version_line: ReceiptSeriesVersionLineTable;
  receipt_file: ReceiptFileTable;
  receipt_line: ReceiptLineTable;
  extraction_run: ExtractionRunTable;
  extraction_field: ExtractionFieldTable;
  fixed_asset: FixedAssetTable;
  asset_candidate_dismissal: AssetCandidateDismissalTable;
  asset_candidate_detail: AssetCandidateDetailTable;
  import_run: ImportRunTable;
  import_draft: ImportDraftTable;
  import_decision: ImportDecisionTable;
  external_reference: ExternalReferenceTable;
  user_credential: UserCredentialTable;
  recovery_code: RecoveryCodeTable;
  user_session: UserSessionTable;
  user_theme: UserThemeTable;
  pending_sign_in: PendingSignInTable;
  sign_in_throttle: SignInThrottleTable;
  setup_token: SetupTokenTable;
  installation: InstallationTable;
  backup_key: BackupKeyTable;
  backup_run: BackupRunTable;
  restore_run: RestoreRunTable;
  backup_setting: BackupSettingTable;
  update_setting: UpdateSettingTable;
  oauth_record: OAuthRecordTable;
  oauth_signing_key: OAuthSigningKeyTable;
  schema_migration: SchemaMigrationTable;
}

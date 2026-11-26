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
}

export interface FiscalPeriodTable {
  id: Generated<string>;
  organization_id: string;
  year: number;
  status: Generated<'open' | 'closed'>;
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

export interface Database {
  organization: OrganizationTable;
  app_user: AppUserTable;
  membership: MembershipTable;
  tax_profile_period: TaxProfilePeriodTable;
  agent_grant: AgentGrantTable;
  audit_head: AuditHeadTable;
  audit_event: AuditEventTable;
  account: AccountTable;
  fiscal_period: FiscalPeriodTable;
  journal_head: JournalHeadTable;
  journal_entry: JournalEntryTable;
  journal_line: JournalLineTable;
  pending_action: PendingActionTable;
}

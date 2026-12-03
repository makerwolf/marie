import type { FileLocator, LocatedFile } from '@marie/files';
import {
  InvoicingError,
  formatNumber,
  yearOf,
  type AllocatedNumber,
  type ContactFields,
  type ContactFilter,
  type ContactRecord,
  type ActorRef,
  type ContactRepository,
  type DocumentDeduction,
  type DocumentDetail,
  type DocumentFilter,
  type DocumentLineRecord,
  type DocumentLink,
  type DocumentPayment,
  type DocumentRecord,
  type DocumentRepository,
  type DocumentSummary,
  type DocumentTotals,
  type DraftPatch,
  type FreezeInput,
  type ImportedInvoiceInput,
  type InvoiceNumberHit,
  type InvoicePolicy,
  type IssuableType,
  type LeftMarie,
  type PolicyChange,
  type DocumentEvent,
  type ReopenEpisode,
  type RevisionRecord,
  type NewDocumentLine,
  type NewDraft,
  type NewPayment,
  type NumberSequence,
  type DocumentDeliveryRecord,
  type LogoFile,
  type MailSecurity,
  type MailSettingsFields,
  type MailSettingsRecord,
  type MailSettingsRepository,
  type NewDocumentDelivery,
  type NewLogoFile,
  type OrganizationProfile,
  type OrganizationProfileFields,
  type OrganizationProfileRepository,
  type OpenInvoiceTotals,
} from '@marie/invoicing';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

type Db = Kysely<Database> | Transaction<Database>;

interface PgError extends Error {
  code?: string;
  constraint?: string;
}

/** Translates a rule the invoicing triggers refused into an `InvoicingError`; anything else is returned unchanged. */
export function translateInvoicingDbError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const pg = error as PgError;
  if (pg.code === '23505' && (pg.constraint === 'document_number_unique' || pg.constraint === 'document_invoice_number_unique' || pg.constraint === 'document_cancellation_number_unique')) {
    return new InvoicingError('number_conflict', 'A document with this number exists already in this series. Set the next value of the sequence above it (number_sequence.set).');
  }
  if (pg.code === '23503') {
    if (pg.constraint === 'document_organization_id_contact_id_fkey') return new InvoicingError('contact_not_found', 'The contact does not exist.');
    if (pg.constraint === 'document_line_organization_id_account_id_fkey') return new InvoicingError('account_not_found', 'A line refers to an account that does not exist.');
    if (pg.constraint === 'organization_profile_organization_id_default_income_account_id_fkey') return new InvoicingError('account_not_found', 'The default income account does not exist.');
  }
  const match = /^marie:([a-z_]+)/.exec(error.message);
  if (match?.[1] === undefined) return error;
  const message = error.message.replace(/^marie:[a-z_]+:\s*/, '');
  switch (match[1]) {
    case 'document_frozen':
      return new InvoicingError('frozen', message);
    case 'document_transition':
      return new InvoicingError('wrong_status', message);
    case 'number_conflict':
      return new InvoicingError('number_conflict', message);
    case 'number_sequence_invalid':
      return new InvoicingError('number_sequence_invalid', message);
    case 'overpayment':
      return new InvoicingError('overpayment', message);
    case 'overrefund':
      return new InvoicingError('overrefund', message);
    case 'has_payments':
      return new InvoicingError('has_payments', message);
    case 'document_totals':
      return new InvoicingError('validation_failed', message);
    case 'policy_strict':
      return new InvoicingError('policy_strict', message);
    case 'left_marie':
      return new InvoicingError('left_marie', message);
    case 'reason_required':
      return new InvoicingError('reason_required', message);
    case 'imported_document':
      return new InvoicingError('imported_document', message);
    case 'not_imported':
      return new InvoicingError('not_imported', message);
    case 'settled_by_final_invoice':
      return new InvoicingError('settled_by_final_invoice', message);
    case 'advance_taken':
      return new InvoicingError('advance_taken', message);
    case 'advance_invalid':
      return new InvoicingError('advance_invoice_invalid', message);
    case 'advance_draft_payment':
      return new InvoicingError('advance_has_draft_payment', message);
    case 'deduction_rate':
      return new InvoicingError('deduction_rate_not_in_lines', message);
    case 'deduction_exceeds':
      return new InvoicingError('deduction_exceeds_lines', message);
    case 'deduction_amount':
    case 'advance_links':
      return new InvoicingError('validation_failed', message);
    case 'final_needs_advance':
      return new InvoicingError('final_needs_advance_invoice', message);
    default:
      return error;
  }
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw translateInvoicingDbError(error);
  }
}

/** A list of ids as a uuid[] parameter. */
const uuidArray = (ids: readonly string[]) => sql`${sql.val([...ids])}::uuid[]`;

const iso = (value: Date | string | null): string | null => (value === null ? null : value instanceof Date ? value.toISOString() : value);
const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

// --- organization profile ----------------------------------------------------------------------------------------

interface ProfileRow {
  id: string;
  valid_from: Date;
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
  logo_file_id: string | null;
  created_by_actor_type: string;
  created_by_actor_id: string;
}

const toProfile = (row: ProfileRow): OrganizationProfile => ({
  id: row.id,
  validFrom: row.valid_from.toISOString(),
  legalName: row.legal_name,
  addressLine1: row.address_line1,
  addressLine2: row.address_line2,
  postalCode: row.postal_code,
  city: row.city,
  country: row.country.trim(),
  vatId: row.vat_id,
  taxNumber: row.tax_number,
  email: row.email,
  phone: row.phone,
  web: row.web,
  bankAccountHolder: row.bank_account_holder,
  iban: row.iban,
  bic: row.bic,
  companyRegisterNumber: row.company_register_number,
  invoiceFooterText: row.invoice_footer_text,
  defaultPaymentDays: row.default_payment_days,
  defaultIncomeAccountId: row.default_income_account_id,
  logoFileId: row.logo_file_id,
  createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
});

export class PgOrganizationProfileRepository implements OrganizationProfileRepository {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async current(): Promise<OrganizationProfile | undefined> {
    const row = (await sql<ProfileRow>`SELECT * FROM organization_profile WHERE organization_id = ${this.#organizationId} AND superseded_at IS NULL`.execute(this.#db)).rows[0];
    return row === undefined ? undefined : toProfile(row);
  }

  async history(): Promise<readonly OrganizationProfile[]> {
    const rows = (await sql<ProfileRow>`SELECT * FROM organization_profile WHERE organization_id = ${this.#organizationId} ORDER BY id DESC`.execute(this.#db)).rows;
    return rows.map(toProfile);
  }

  replace(f: OrganizationProfileFields): Promise<OrganizationProfile> {
    return guarded(async () => {
      await sql`UPDATE organization_profile SET superseded_at = now() WHERE organization_id = ${this.#organizationId} AND superseded_at IS NULL`.execute(this.#db);
      const row = (
        await sql<ProfileRow>`
          INSERT INTO organization_profile (organization_id, legal_name, address_line1, address_line2, postal_code, city, country, vat_id, tax_number, email, phone, web,
            bank_account_holder, iban, bic, company_register_number, invoice_footer_text, default_payment_days, default_income_account_id, logo_file_id)
          VALUES (${this.#organizationId}, ${f.legalName}, ${f.addressLine1}, ${f.addressLine2}, ${f.postalCode}, ${f.city}, ${f.country}, ${f.vatId}, ${f.taxNumber}, ${f.email}, ${f.phone}, ${f.web},
            ${f.bankAccountHolder}, ${f.iban}, ${f.bic}, ${f.companyRegisterNumber}, ${f.invoiceFooterText}, ${f.defaultPaymentDays}, ${f.defaultIncomeAccountId}, ${f.logoFileId})
          RETURNING *`.execute(this.#db)
      ).rows[0] as ProfileRow;
      return toProfile(row);
    });
  }

  registerLogoFile(file: NewLogoFile): Promise<string> {
    return guarded(async () => {
      // The hash is the duplicate key of files: the same bytes are the same file.
      await sql`
        INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
        VALUES (${this.#organizationId}, ${file.sha256}, ${file.size}, ${file.mimeType}, ${file.originalName}, ${file.storageKey}, 'upload', ${file.retainUntil}::date)
        ON CONFLICT (organization_id, sha256) DO NOTHING`.execute(this.#db);
      const row = (await sql<{ id: string }>`SELECT id FROM file WHERE organization_id = ${this.#organizationId} AND sha256 = ${file.sha256}`.execute(this.#db)).rows[0] as { id: string };
      return row.id;
    });
  }

  async logoFile(fileId: string): Promise<LogoFile | undefined> {
    const row = (
      await sql<{ id: string; sha256: string; size_bytes: string; mime_type: string; storage_key: string }>`
        SELECT id, sha256, size_bytes, mime_type, storage_key FROM file WHERE organization_id = ${this.#organizationId} AND id = ${fileId}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? undefined : { id: row.id, sha256: row.sha256.trim(), size: Number(row.size_bytes), mimeType: row.mime_type, storageKey: row.storage_key };
  }

  async isLogo(fileId: string): Promise<boolean> {
    const row = (await sql`SELECT 1 FROM organization_profile WHERE organization_id = ${this.#organizationId} AND logo_file_id = ${fileId} LIMIT 1`.execute(this.#db)).rows[0];
    return row !== undefined;
  }
}

// --- contacts ----------------------------------------------------------------------------------------------------

interface ContactRow {
  id: string;
  kind: 'company' | 'person';
  is_business: boolean;
  name: string;
  address_line1: string | null;
  address_line2: string | null;
  postal_code: string | null;
  city: string | null;
  country: string | null;
  email: string | null;
  phone: string | null;
  vat_id: string | null;
  is_customer: boolean;
  is_supplier: boolean;
  default_payment_days: number | null;
  default_language: 'de-AT' | 'en' | null;
  e_invoice_consent: boolean;
  e_invoice_consent_date: string | null;
  notes: string | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const toContact = (row: ContactRow): ContactRecord => ({
  id: row.id,
  kind: row.kind,
  isBusiness: row.is_business,
  name: row.name,
  addressLine1: row.address_line1,
  addressLine2: row.address_line2,
  postalCode: row.postal_code,
  city: row.city,
  country: row.country === null ? null : row.country.trim(),
  email: row.email,
  phone: row.phone,
  vatId: row.vat_id,
  isCustomer: row.is_customer,
  isSupplier: row.is_supplier,
  defaultPaymentDays: row.default_payment_days,
  defaultLanguage: row.default_language,
  eInvoiceConsent: row.e_invoice_consent,
  eInvoiceConsentDate: row.e_invoice_consent_date,
  notes: row.notes,
  archivedAt: iso(row.archived_at),
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export class PgContactRepository implements ContactRepository {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  create(f: ContactFields): Promise<ContactRecord> {
    return guarded(async () => {
      const row = (
        await sql<ContactRow>`
          INSERT INTO contact (organization_id, kind, is_business, name, address_line1, address_line2, postal_code, city, country, email, phone, vat_id, is_customer, is_supplier,
            default_payment_days, default_language, e_invoice_consent, e_invoice_consent_date, notes)
          VALUES (${this.#organizationId}, ${f.kind}, ${f.isBusiness}, ${f.name}, ${f.addressLine1}, ${f.addressLine2}, ${f.postalCode}, ${f.city}, ${f.country}, ${f.email}, ${f.phone}, ${f.vatId},
            ${f.isCustomer}, ${f.isSupplier}, ${f.defaultPaymentDays}, ${f.defaultLanguage}, ${f.eInvoiceConsent}, ${f.eInvoiceConsentDate}, ${f.notes})
          RETURNING *`.execute(this.#db)
      ).rows[0] as ContactRow;
      return toContact(row);
    });
  }

  update(id: string, f: ContactFields): Promise<ContactRecord> {
    return guarded(async () => {
      const row = (
        await sql<ContactRow>`
          UPDATE contact SET kind = ${f.kind}, is_business = ${f.isBusiness}, name = ${f.name}, address_line1 = ${f.addressLine1}, address_line2 = ${f.addressLine2}, postal_code = ${f.postalCode},
            city = ${f.city}, country = ${f.country}, email = ${f.email}, phone = ${f.phone}, vat_id = ${f.vatId}, is_customer = ${f.isCustomer}, is_supplier = ${f.isSupplier},
            default_payment_days = ${f.defaultPaymentDays}, default_language = ${f.defaultLanguage}, e_invoice_consent = ${f.eInvoiceConsent},
            e_invoice_consent_date = ${f.eInvoiceConsentDate}, notes = ${f.notes}, updated_at = now()
          WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING *`.execute(this.#db)
      ).rows[0];
      if (row === undefined) throw new InvoicingError('contact_not_found', `No contact ${id}.`);
      return toContact(row);
    });
  }

  async get(id: string): Promise<ContactRecord | undefined> {
    const row = (await sql<ContactRow>`SELECT * FROM contact WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db)).rows[0];
    return row === undefined ? undefined : toContact(row);
  }

  setArchived(id: string, archived: boolean): Promise<ContactRecord> {
    return guarded(async () => {
      const row = (
        await sql<ContactRow>`
          UPDATE contact SET archived_at = ${archived ? sql`coalesce(archived_at, now())` : sql`NULL`}, updated_at = now()
          WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING *`.execute(this.#db)
      ).rows[0];
      if (row === undefined) throw new InvoicingError('contact_not_found', `No contact ${id}.`);
      return toContact(row);
    });
  }

  async list(filter: ContactFilter): Promise<readonly ContactRecord[]> {
    const search = filter.search === undefined ? sql`` : sql`AND (unaccent(name) ILIKE unaccent(${`%${filter.search.replace(/[\\%_]/g, '\\$&')}%`}) OR unaccent(vat_id) ILIKE unaccent(${`%${filter.search.replace(/[\\%_]/g, '\\$&')}%`}))`;
    const archived = filter.includeArchived ? sql`` : sql`AND archived_at IS NULL`;
    const customer = filter.isCustomer === undefined ? sql`` : sql`AND is_customer = ${filter.isCustomer}`;
    const supplier = filter.isSupplier === undefined ? sql`` : sql`AND is_supplier = ${filter.isSupplier}`;
    const after = filter.after === undefined ? sql`` : sql`AND (lower(name), id) > (lower(${filter.after.name}), ${filter.after.id}::uuid)`;
    const rows = (
      await sql<ContactRow>`
        SELECT * FROM contact WHERE organization_id = ${this.#organizationId} ${archived} ${customer} ${supplier} ${search} ${after}
        ORDER BY lower(name), id LIMIT ${filter.limit}`.execute(this.#db)
    ).rows;
    return rows.map(toContact);
  }
}

// --- documents ---------------------------------------------------------------------------------------------------

interface DocumentRow {
  id: string;
  type: DocumentRecord['type'];
  status: DocumentRecord['status'];
  number: string | null;
  origin: DocumentRecord['origin'];
  kind: DocumentRecord['kind'];
  expected_supply: DocumentRecord['expectedSupply'];
  advance_invoice_ids: string[];
  buyer_address: string | null;
  contact_id: string | null;
  issue_date: string;
  service_date_from: string;
  service_date_to: string;
  due_date: string | null;
  valid_until: string | null;
  currency: string;
  language: 'de-AT' | 'en';
  price_mode: 'net' | 'gross';
  header_text: string | null;
  footer_text: string | null;
  payment_terms: string | null;
  net_total: number;
  tax_total: number;
  gross_total: number;
  totals: DocumentTotals;
  organization_snapshot: DocumentRecord['organizationSnapshot'];
  contact_snapshot: DocumentRecord['contactSnapshot'];
  tax_profile_snapshot: DocumentRecord['taxProfileSnapshot'];
  legal_notes: DocumentRecord['legalNotes'];
  rendering: DocumentRecord['rendering'];
  acknowledged_warnings: DocumentRecord['acknowledgedWarnings'];
  rendered_pdf_file_id: string | null;
  content_hash: string | null;
  issued_at: Date | null;
  issued_by_actor_type: string | null;
  issued_by_actor_id: string | null;
  created_at: Date;
  created_by_actor_type: string;
  created_by_actor_id: string;
  paid_amount?: number;
  revision?: number | null;
}

interface LineRow {
  position: number;
  description: string;
  quantity_milli: number;
  unit: DocumentLineRecord['unit'];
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
}

interface PaymentRow {
  id: string;
  document_id: string;
  journal_entry_id: string;
  payment_date: string;
  amount: number;
  role: 'bank' | 'cash';
  bank_account_id: string | null;
  state: DocumentPayment['state'];
  allocation: DocumentPayment['allocation'];
  created_at: Date;
}

interface SequenceRow {
  id: string;
  scope: IssuableType;
  pattern: string;
  next_value: number;
  reset: 'never' | 'yearly';
  last_year: number | null;
}

const toSequence = (row: SequenceRow): NumberSequence => ({ id: row.id, scope: row.scope, pattern: row.pattern, nextValue: row.next_value, reset: row.reset, lastYear: row.last_year });

function toRecord(row: DocumentRow): DocumentRecord {
  return {
    revision: row.revision ?? 0,
    id: row.id,
    type: row.type,
    status: row.status,
    number: row.number,
    origin: row.origin,
    kind: row.kind,
    expectedSupply: row.expected_supply,
    advanceInvoiceIds: row.advance_invoice_ids,
    settledBy: null,
    deductions: [],
    buyerAddress: row.buyer_address,
    contactId: row.contact_id,
    issueDate: row.issue_date,
    serviceFrom: row.service_date_from,
    serviceTo: row.service_date_to,
    dueDate: row.due_date,
    validUntil: row.valid_until,
    currency: row.currency.trim(),
    language: row.language,
    priceMode: row.price_mode,
    headerText: row.header_text,
    footerText: row.footer_text,
    paymentTerms: row.payment_terms,
    netTotal: row.net_total,
    taxTotal: row.tax_total,
    grossTotal: row.gross_total,
    totals: row.totals,
    organizationSnapshot: row.organization_snapshot,
    contactSnapshot: row.contact_snapshot,
    taxProfileSnapshot: row.tax_profile_snapshot,
    legalNotes: row.legal_notes,
    rendering: row.rendering,
    acknowledgedWarnings: row.acknowledged_warnings,
    renderedPdfFileId: row.rendered_pdf_file_id,
    contentHash: row.content_hash === null ? null : row.content_hash.trim(),
    issuedAt: iso(row.issued_at),
    issuedBy: row.issued_by_actor_type === null || row.issued_by_actor_id === null ? null : { type: row.issued_by_actor_type, id: row.issued_by_actor_id },
    createdAt: row.created_at.toISOString(),
    createdBy: { type: row.created_by_actor_type, id: row.created_by_actor_id },
  };
}

const toLine = (row: LineRow): DocumentLineRecord => ({
  position: row.position,
  description: row.description,
  quantityMilli: row.quantity_milli,
  unit: row.unit,
  unitPrice: row.unit_price,
  discountBp: row.discount_bp,
  discountAmount: row.discount_amount,
  accountId: row.account_id,
  taxCodeKey: row.tax_code,
  rateBp: row.tax_rate_bp,
  unitPriceNet: row.unit_price_net,
  discountNet: row.discount_net,
  net: row.net,
  tax: row.tax,
  gross: row.gross,
});

const toPayment = (row: PaymentRow): DocumentPayment => ({
  id: row.id,
  documentId: row.document_id,
  journalEntryId: row.journal_entry_id,
  paymentDate: row.payment_date,
  amount: row.amount,
  role: row.role,
  bankAccountId: row.bank_account_id,
  state: row.state,
  allocation: row.allocation,
  createdAt: row.created_at.toISOString(),
});

interface PolicyRow {
  policy: InvoicePolicy;
  previous_policy: InvoicePolicy;
  changed_at: Date;
  changed_by_actor_type: string;
  changed_by_actor_id: string;
}

const toPolicyChange = (row: PolicyRow): PolicyChange => ({
  policy: row.policy,
  previousPolicy: row.previous_policy,
  changedAt: row.changed_at.toISOString(),
  changedBy: { type: row.changed_by_actor_type, id: row.changed_by_actor_id },
});

interface RevisionRow {
  revision: number;
  number: string;
  issue_date: string;
  gross_total: number;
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
  supersede_policy: InvoicePolicy | null;
  left_marie: boolean | null;
  left_marie_at: Date | null;
  left_marie_kind: string | null;
}

interface EpisodeRow {
  id: string;
  document_id: string;
  revision: number;
  reopened_at: Date;
  reopened_by_actor_type: string;
  reopened_by_actor_id: string;
  reason: string | null;
  policy: InvoicePolicy;
  left_marie: boolean;
  left_marie_at: Date | null;
  left_marie_kind: string | null;
  state: 'open' | 'cancelled' | 'reissued';
  closed_at: Date | null;
  closed_by_actor_type: string | null;
  closed_by_actor_id: string | null;
}

const toEpisode = (row: EpisodeRow): ReopenEpisode => ({
  id: row.id,
  documentId: row.document_id,
  revision: row.revision,
  reopenedAt: row.reopened_at.toISOString(),
  reopenedBy: { type: row.reopened_by_actor_type, id: row.reopened_by_actor_id },
  reason: row.reason,
  policy: row.policy,
  leftMarie: row.left_marie && row.left_marie_at !== null ? ({ at: row.left_marie_at.toISOString(), kind: row.left_marie_kind as string } satisfies LeftMarie) : null,
  state: row.state,
  closedAt: iso(row.closed_at),
  closedBy: row.closed_by_actor_type === null || row.closed_by_actor_id === null ? null : { type: row.closed_by_actor_type, id: row.closed_by_actor_id },
});

/** The actor with the person's name, when it is known. */
const named = (actor: ActorRef, names: ReadonlyMap<string, string>): ActorRef => {
  const name = names.get(`${actor.type}:${actor.id}`);
  return name === undefined ? actor : { ...actor, name };
};

export class PgDocumentRepository implements DocumentRepository {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async #insertLines(documentId: string, lines: readonly NewDocumentLine[]): Promise<void> {
    for (const line of lines) {
      await sql`
        INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, discount_bp, discount_amount, account_id, tax_code,
          tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
        VALUES (${this.#organizationId}, ${documentId}, ${line.position}, ${line.description}, ${line.quantityMilli}, ${line.unit}, ${line.unitPrice}, ${line.discountBp}, ${line.discountAmount},
          ${line.accountId}, ${line.taxCodeKey}, ${line.rateBp}, ${line.unitPriceNet}, ${line.discountNet}, ${line.net}, ${line.tax}, ${line.gross})`.execute(this.#db);
    }
  }

  /** The deductions of final invoices and the final invoice that settled each advance invoice, for a set of documents (ADR-0023). */
  async #withKindData(records: readonly DocumentRecord[]): Promise<DocumentRecord[]> {
    const finals = records.filter((record) => record.kind === 'final').map((record) => record.id);
    const advances = records.filter((record) => record.kind === 'advance').map((record) => record.id);
    const deductions = new Map<string, DocumentDeduction[]>();
    if (finals.length > 0) {
      const rows = (
        await sql<{ final_document_id: string; advance_document_id: string; number: string | null; issue_date: string; tax_code: string; rate_bp: number; net: number; tax: number; allocation: DocumentDeduction['allocation'] }>`
          SELECT d.final_document_id, d.advance_document_id, a.number, a.issue_date, d.tax_code, d.rate_bp, d.net, d.tax, d.allocation
          FROM document_deduction d JOIN document a ON a.organization_id = d.organization_id AND a.id = d.advance_document_id
          WHERE d.organization_id = ${this.#organizationId} AND d.final_document_id = ANY(${sql.val(finals)}::uuid[]) ORDER BY d.id`.execute(this.#db)
      ).rows;
      for (const row of rows) {
        const list = deductions.get(row.final_document_id) ?? [];
        list.push({ advanceDocumentId: row.advance_document_id, advanceNumber: row.number, advanceIssueDate: row.issue_date, taxCodeKey: row.tax_code, rateBp: row.rate_bp, net: row.net, tax: row.tax, allocation: row.allocation });
        deductions.set(row.final_document_id, list);
      }
    }
    const settledBy = new Map<string, { documentId: string; number: string | null }>();
    if (advances.length > 0) {
      const rows = (
        await sql<{ advance_id: string; final_id: string; number: string | null }>`
          SELECT l.to_document_id AS advance_id, f.id AS final_id, f.number
          FROM document_link l JOIN document f ON f.organization_id = l.organization_id AND f.id = l.from_document_id
          WHERE l.organization_id = ${this.#organizationId} AND l.relation = 'final_for' AND f.status <> 'cancelled' AND l.to_document_id = ANY(${sql.val(advances)}::uuid[])`.execute(this.#db)
      ).rows;
      for (const row of rows) settledBy.set(row.advance_id, { documentId: row.final_id, number: row.number });
    }
    return records.map((record) => ({ ...record, deductions: deductions.get(record.id) ?? [], settledBy: settledBy.get(record.id) ?? null }));
  }

  createDraft(input: NewDraft): Promise<DocumentDetail> {
    return guarded(async () => {
      const row = (
        await sql<{ id: string }>`
          INSERT INTO document (organization_id, type, kind, expected_supply, advance_invoice_ids, contact_id, issue_date, service_date_from, service_date_to, due_date, valid_until, currency, language, price_mode, header_text, footer_text,
            payment_terms, net_total, tax_total, gross_total, totals)
          VALUES (${this.#organizationId}, ${input.type}, ${input.kind}, ${input.expectedSupply}, ${uuidArray(input.advanceInvoiceIds)}, ${input.contactId}, ${input.issueDate}, ${input.serviceFrom}, ${input.serviceTo}, ${input.dueDate}, ${input.validUntil}, ${input.currency}, ${input.language},
            ${input.priceMode}, ${input.headerText}, ${input.footerText}, ${input.paymentTerms}, ${input.totals.net}, ${input.totals.tax}, ${input.totals.gross}, ${json(input.totals)})
          RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      await this.#insertLines(row.id, input.lines);
      return (await this.get(row.id)) as DocumentDetail;
    });
  }

  updateDraft(id: string, patch: DraftPatch): Promise<DocumentDetail> {
    return guarded(async () => {
      const updated = await sql`
        UPDATE document SET kind = ${patch.kind}, expected_supply = ${patch.expectedSupply}, advance_invoice_ids = ${uuidArray(patch.advanceInvoiceIds)}, contact_id = ${patch.contactId}, issue_date = ${patch.issueDate}, service_date_from = ${patch.serviceFrom}, service_date_to = ${patch.serviceTo},
          due_date = ${patch.dueDate}, valid_until = ${patch.validUntil}, currency = ${patch.currency}, language = ${patch.language}, price_mode = ${patch.priceMode}, header_text = ${patch.headerText},
          footer_text = ${patch.footerText}, payment_terms = ${patch.paymentTerms}, net_total = ${patch.totals.net}, tax_total = ${patch.totals.tax},
          gross_total = ${patch.totals.gross}, totals = ${json(patch.totals)}
        WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING id`.execute(this.#db);
      if (updated.rows.length === 0) throw new InvoicingError('not_found', `No document ${id}.`);
      if (patch.lines !== undefined) {
        await sql`DELETE FROM document_line WHERE organization_id = ${this.#organizationId} AND document_id = ${id}`.execute(this.#db);
        await this.#insertLines(id, patch.lines);
      }
      return (await this.get(id)) as DocumentDetail;
    });
  }

  discardDraft(id: string): Promise<void> {
    return guarded(async () => {
      // The conversion link of an estimate goes with the invoice draft made from it (the only link the database lets go).
      await sql`DELETE FROM document_link WHERE organization_id = ${this.#organizationId} AND to_document_id = ${id} AND relation = 'converted_to'`.execute(this.#db);
      await sql`DELETE FROM document_line WHERE organization_id = ${this.#organizationId} AND document_id = ${id}`.execute(this.#db);
      const result = await sql`DELETE FROM document WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db);
      if (result.numAffectedRows === 0n) throw new InvoicingError('not_found', `No document ${id}.`);
    });
  }

  async get(id: string, options: { readonly forUpdate?: boolean } = {}): Promise<DocumentDetail | undefined> {
    const lock = options.forUpdate === true ? sql`FOR UPDATE` : sql``;
    const row = (
      await sql<DocumentRow>`SELECT d.*, (SELECT max(r.revision) FROM document_revision r WHERE r.organization_id = d.organization_id AND r.document_id = d.id)::int AS revision
        FROM document d WHERE d.organization_id = ${this.#organizationId} AND d.id = ${id} ${lock}`.execute(this.#db)
    ).rows[0];
    if (row === undefined) return undefined;
    const lines = (await sql<LineRow>`SELECT * FROM document_line WHERE organization_id = ${this.#organizationId} AND document_id = ${id} ORDER BY position`.execute(this.#db)).rows;
    const payments = (await sql<PaymentRow>`SELECT * FROM document_payment WHERE organization_id = ${this.#organizationId} AND document_id = ${id} ORDER BY id`.execute(this.#db)).rows;
    const links = (
      await sql<{ from_document_id: string; to_document_id: string; relation: DocumentLink['relation']; from_number: string | null; to_number: string | null }>`
        SELECT l.from_document_id, l.to_document_id, l.relation, f.number AS from_number, t.number AS to_number
        FROM document_link l
        JOIN document f ON f.organization_id = l.organization_id AND f.id = l.from_document_id
        JOIN document t ON t.organization_id = l.organization_id AND t.id = l.to_document_id
        WHERE l.organization_id = ${this.#organizationId} AND (l.from_document_id = ${id} OR l.to_document_id = ${id}) ORDER BY l.id`.execute(this.#db)
    ).rows;
    const [record] = await this.#withKindData([toRecord(row)]);
    return {
      ...(record as DocumentRecord),
      lines: lines.map(toLine),
      payments: payments.map(toPayment),
      links: links.map((link) => ({ fromDocumentId: link.from_document_id, toDocumentId: link.to_document_id, relation: link.relation, fromNumber: link.from_number, toNumber: link.to_number })),
    };
  }

  async openTotals(on: string): Promise<readonly OpenInvoiceTotals[]> {
    const rows = (
      await sql<{ currency: string; open_count: string; open_amount: string; overdue_count: string; overdue_amount: string }>`
        SELECT s.currency,
          count(*) AS open_count,
          coalesce(sum(s.open), 0) AS open_amount,
          count(*) FILTER (WHERE s.due_date < ${on}) AS overdue_count,
          coalesce(sum(s.open) FILTER (WHERE s.due_date < ${on}), 0) AS overdue_amount
        FROM (
          SELECT d.currency, d.due_date,
            d.gross_total - document_deducted(d.organization_id, d.id)
              - coalesce((SELECT sum(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted'), 0) AS open
          FROM document d
          WHERE d.organization_id = ${this.#organizationId} AND d.type = 'invoice' AND d.status IN ('issued', 'partly_paid')
        ) s
        GROUP BY s.currency ORDER BY s.currency`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ currency: row.currency.trim(), openCount: Number(row.open_count), openAmount: Number(row.open_amount), overdueCount: Number(row.overdue_count), overdueAmount: Number(row.overdue_amount) }));
  }

  async list(filter: DocumentFilter): Promise<readonly DocumentSummary[]> {
    // A reopened invoice is still the issued invoice for clients (see `documentStatus`).
    const status = filter.status === undefined ? sql`` : filter.status === 'issued' ? sql`AND d.status IN ('issued', 'reopened')` : sql`AND d.status = ${filter.status}`;
    const overdue = filter.overdueOn === undefined ? sql`` : sql`AND d.status IN ('issued', 'partly_paid') AND d.due_date < ${filter.overdueOn}`;
    const type = filter.type === undefined ? sql`` : sql`AND d.type = ${filter.type}`;
    const kind = filter.kind === undefined ? sql`` : sql`AND d.kind = ${filter.kind}`;
    const statuses = filter.statuses === undefined ? sql`` : sql`AND d.status = ANY(${sql.val([...filter.statuses])}::text[])`;
    const types = filter.types === undefined ? sql`` : sql`AND d.type = ANY(${sql.val([...filter.types])}::text[])`;
    const expired = filter.expiredOn === undefined ? sql`` : sql`AND d.type = 'estimate' AND d.status = 'issued' AND d.valid_until < ${filter.expiredOn}`;
    const contact = filter.contactId === undefined ? sql`` : sql`AND d.contact_id = ${filter.contactId}`;
    const from = filter.from === undefined ? sql`` : sql`AND d.issue_date >= ${filter.from}`;
    const to = filter.to === undefined ? sql`` : sql`AND d.issue_date <= ${filter.to}`;
    const after = filter.afterId === undefined ? sql`` : sql`AND d.id < ${filter.afterId}::uuid`;
    // One condition per word: found in the number, the name of the contact or the description of any line (one query, no extra index).
    const search = (filter.search ?? '')
      .split(/\s+/u)
      .filter((word) => word !== '')
      .map((word) => {
        const pattern = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
        return sql`AND (unaccent(d.number) ILIKE unaccent(${pattern})
          OR unaccent(coalesce(d.contact_snapshot->>'name', (SELECT c.name FROM contact c WHERE c.organization_id = d.organization_id AND c.id = d.contact_id))) ILIKE unaccent(${pattern})
          OR unaccent(d.buyer_address) ILIKE unaccent(${pattern})
          OR EXISTS (SELECT 1 FROM document_line l WHERE l.organization_id = d.organization_id AND l.document_id = d.id AND unaccent(l.description) ILIKE unaccent(${pattern})))`;
      });
    const rows = (
      await sql<DocumentRow>`
        SELECT d.*, (SELECT max(r.revision) FROM document_revision r WHERE r.organization_id = d.organization_id AND r.document_id = d.id)::int AS revision,
          coalesce((SELECT sum(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted'), 0)::bigint AS paid_amount
        FROM document d WHERE d.organization_id = ${this.#organizationId} ${status} ${statuses} ${overdue} ${type} ${kind} ${types} ${expired} ${contact} ${from} ${to} ${after} ${sql.join(search, sql` `)}
        ORDER BY d.id DESC LIMIT ${filter.limit}`.execute(this.#db)
    ).rows;
    const records = await this.#withKindData(rows.map(toRecord));
    return records.map((record, index) => ({ ...record, paidAmount: (rows[index] as DocumentRow).paid_amount ?? 0 }));
  }

  // --- numbering -------------------------------------------------------------------------------------------------

  ensureSequence(scope: IssuableType, defaults: { pattern: string; reset: 'never' | 'yearly' }): Promise<NumberSequence> {
    return guarded(async () => {
      await sql`SELECT number_sequence_ensure(${scope}, ${defaults.pattern}, ${defaults.reset})`.execute(this.#db);
      const row = (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} AND scope = ${scope}`.execute(this.#db)).rows[0] as SequenceRow;
      return toSequence(row);
    });
  }

  async sequences(): Promise<readonly NumberSequence[]> {
    return (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} ORDER BY scope`.execute(this.#db)).rows.map(toSequence);
  }

  setSequence(scope: IssuableType, change: { pattern: string; reset: 'never' | 'yearly'; nextValue: number }): Promise<NumberSequence> {
    return guarded(async () => {
      await sql`SELECT number_sequence_set(${scope}, ${change.pattern}, ${change.reset}, ${change.nextValue})`.execute(this.#db);
      const row = (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} AND scope = ${scope}`.execute(this.#db)).rows[0] as SequenceRow;
      return toSequence(row);
    });
  }

  async peekNumber(scope: IssuableType, issueDate: string): Promise<AllocatedNumber | undefined> {
    const row = (await sql<SequenceRow>`SELECT * FROM number_sequence WHERE organization_id = ${this.#organizationId} AND scope = ${scope}`.execute(this.#db)).rows[0];
    if (row === undefined) return undefined;
    const year = yearOf(issueDate);
    let value = row.next_value;
    if (row.reset === 'yearly' && row.last_year !== null) {
      if (year < row.last_year) throw new InvoicingError('number_sequence_invalid', `The issue date is in ${year}, but numbers of ${row.last_year} were given out already in this series.`);
      if (year > row.last_year) value = 1;
    }
    return { sequenceId: row.id, number: formatNumber(row.pattern, value, year), value, year };
  }

  allocateNumber(scope: IssuableType, issueDate: string): Promise<AllocatedNumber> {
    return guarded(async () => {
      const row = (
        await sql<{ sequence_id: string; seq_value: number; seq_year: number; formatted: string }>`SELECT * FROM document_allocate_number(${scope}, ${issueDate}::date)`.execute(this.#db)
      ).rows[0] as { sequence_id: string; seq_value: number; seq_year: number; formatted: string };
      return { sequenceId: row.sequence_id, number: row.formatted, value: row.seq_value, year: row.seq_year };
    });
  }

  freeze(id: string, input: FreezeInput): Promise<DocumentDetail> {
    return guarded(async () => {
      const file = (
        await sql<{ id: string }>`
          INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
          VALUES (${this.#organizationId}, ${input.pdf.sha256}, ${input.pdf.size}, ${input.pdf.mimeType}, ${input.pdf.originalName}, ${input.pdf.storageKey}, 'generated', ${input.pdf.retainUntil}::date)
          RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      // A reopened final invoice is issued again with a list that may have changed: the links and the deductions of the earlier issue go first, while it is
      // still reopened (the database allows it only then), which releases the advance invoices it named.
      if (input.final !== undefined) {
        await sql`DELETE FROM document_deduction WHERE organization_id = ${this.#organizationId} AND final_document_id = ${id}`.execute(this.#db);
        await sql`DELETE FROM document_link WHERE organization_id = ${this.#organizationId} AND from_document_id = ${id} AND relation = 'final_for'`.execute(this.#db);
      }
      // A reopened invoice keeps its number: the number columns are not written again.
      const numbering =
        input.allocation === null
          ? sql``
          : sql`number = ${input.allocation.number}, number_sequence_id = ${input.allocation.sequenceId}, sequence_value = ${input.allocation.value}, sequence_year = ${input.allocation.year},`;
      const updated = await sql`
        UPDATE document SET status = 'issued', ${numbering}
          organization_snapshot = ${json(input.organization)}, contact_snapshot = ${json(input.contact)}, tax_profile_snapshot = ${json(input.taxProfile)},
          legal_notes = ${json(input.legalNotes)}, rendering = ${json(input.rendering)}, acknowledged_warnings = ${json(input.acknowledgedWarnings)},
          rendered_pdf_file_id = ${file.id}, content_hash = ${input.pdf.sha256}
        WHERE organization_id = ${this.#organizationId} AND id = ${id} AND status IN ('draft', 'reopened') RETURNING id`.execute(this.#db);
      if (updated.rows.length === 0) throw new InvoicingError('wrong_status', 'Only a draft or a reopened invoice can be issued.');
      if (input.final !== undefined) {
        // the link settles each advance invoice (a trigger); the deductions follow, and a final invoice they pay in full becomes paid
        for (const advanceId of input.final.advanceIds) {
          await sql`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES (${this.#organizationId}, ${id}, ${advanceId}, 'final_for')`.execute(this.#db);
        }
        for (const row of input.final.deductions) {
          await sql`
            INSERT INTO document_deduction (organization_id, final_document_id, advance_document_id, tax_code, rate_bp, net, tax, allocation)
            VALUES (${this.#organizationId}, ${id}, ${row.advanceDocumentId}, ${row.taxCodeKey}, ${row.rateBp}, ${row.net}, ${row.tax}, ${json(row.allocation)})`.execute(this.#db);
        }
      }
      return (await this.get(id)) as DocumentDetail;
    });
  }

  importIssued(input: ImportedInvoiceInput): Promise<DocumentDetail> {
    return guarded(async () => {
      const org = this.#organizationId;
      const row = (
        await sql<{ id: string }>`
          INSERT INTO document (organization_id, type, origin, kind, buyer_address, contact_id, issue_date, service_date_from, service_date_to, due_date, currency, language, price_mode, header_text, footer_text,
            payment_terms, net_total, tax_total, gross_total, totals)
          VALUES (${org}, ${input.type}, 'import', ${input.kind}, ${input.buyerAddress}, ${input.contactId}, ${input.issueDate}, ${input.serviceFrom}, ${input.serviceTo}, ${input.dueDate}, ${input.currency}, ${input.language},
            'net', ${input.headerText}, ${input.footerText}, NULL, ${input.totals.net}, ${input.totals.tax}, ${input.totals.gross}, ${json(input.totals)})
          RETURNING id`.execute(this.#db)
      ).rows[0] as { id: string };
      await this.#insertLines(row.id, input.lines);
      // The original file, write-once. Bytes that another record holds already (the hash is unique) are not stored again: the invoice then has no file.
      let fileId: string | null = null;
      if (input.pdf !== null) {
        const file = (
          await sql<{ id: string }>`
            INSERT INTO file (organization_id, sha256, size_bytes, mime_type, original_name, storage_key, source, retain_until)
            VALUES (${org}, ${input.pdf.sha256}, ${input.pdf.size}, ${input.pdf.mimeType}, ${input.pdf.originalName}, ${input.pdf.storageKey}, 'import', ${input.pdf.retainUntil}::date)
            ON CONFLICT (organization_id, sha256) DO NOTHING RETURNING id`.execute(this.#db)
        ).rows[0];
        fileId = file?.id ?? null;
      }
      await sql`
        UPDATE document SET status = 'issued', number = ${input.number}, rendered_pdf_file_id = ${fileId}, content_hash = ${fileId === null ? null : (input.pdf as { sha256: string }).sha256}
        WHERE organization_id = ${org} AND id = ${row.id} AND status = 'draft'`.execute(this.#db);
      return (await this.get(row.id)) as DocumentDetail;
    });
  }

  invoicesByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]> {
    return this.#byNumber('invoice', numbers);
  }

  cancellationsByNumber(numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]> {
    return this.#byNumber('cancellation', numbers);
  }

  async #byNumber(type: 'invoice' | 'cancellation', numbers: readonly string[]): Promise<readonly InvoiceNumberHit[]> {
    if (numbers.length === 0) return [];
    const rows = (
      await sql<{ id: string; number: string; origin: InvoiceNumberHit['origin'] }>`
        SELECT id, number, origin FROM document
        WHERE organization_id = ${this.#organizationId} AND type = ${type} AND number = ANY(${sql.val([...numbers])}::text[]) ORDER BY number`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ id: row.id, number: row.number, origin: row.origin }));
  }

  // --- policy, revisions, reopening --------------------------------------------------------------------------------

  async currentPolicy(): Promise<InvoicePolicy> {
    return (await sql<{ policy: InvoicePolicy }>`SELECT invoice_policy_current() AS policy`.execute(this.#db)).rows[0]?.policy ?? 'until_released';
  }

  setPolicy(policy: InvoicePolicy): Promise<PolicyChange> {
    return guarded(async () => {
      const previous = await this.currentPolicy();
      if (previous === policy) throw new InvoicingError('policy_unchanged', `The policy is ${policy} already.`);
      const row = (
        await sql<PolicyRow>`INSERT INTO invoice_policy_change (organization_id, policy, previous_policy) VALUES (${this.#organizationId}, ${policy}, ${previous}) RETURNING *`.execute(this.#db)
      ).rows[0] as PolicyRow;
      return toPolicyChange(row);
    });
  }

  /**
   * The names for showing who did something, keyed `type:id`: a person's display name, and for an agent (whose actor id is the
   * OAuth client id) the client name of its grant in this organization (the newest grant, if the client has several).
   */
  async #userNames(actors: readonly (ActorRef | null)[]): Promise<ReadonlyMap<string, string>> {
    const present = actors.filter((actor): actor is ActorRef => actor !== null);
    const names = new Map<string, string>();
    const userIds = [...new Set(present.filter((actor) => actor.type === 'user').map((actor) => actor.id))];
    if (userIds.length > 0) {
      const rows = (await sql<{ id: string; display_name: string }>`SELECT id::text AS id, display_name FROM app_user WHERE id::text = ANY(${sql.val(userIds)}::text[])`.execute(this.#db)).rows;
      for (const row of rows) names.set(`user:${row.id}`, row.display_name);
    }
    const clientIds = [...new Set(present.filter((actor) => actor.type === 'agent').map((actor) => actor.id))];
    if (clientIds.length > 0) {
      const rows = (
        await sql<{ client_id: string; client_name: string }>`
          SELECT DISTINCT ON (client_id) client_id, client_name FROM agent_grant
          WHERE organization_id = ${this.#organizationId} AND client_id = ANY(${sql.val(clientIds)}::text[])
          ORDER BY client_id, created_at DESC`.execute(this.#db)
      ).rows;
      for (const row of rows) names.set(`agent:${row.client_id}`, row.client_name);
    }
    return names;
  }

  async policyHistory(limit: number): Promise<readonly PolicyChange[]> {
    const rows = (await sql<PolicyRow>`SELECT * FROM invoice_policy_change WHERE organization_id = ${this.#organizationId} ORDER BY id DESC LIMIT ${limit}`.execute(this.#db)).rows;
    const changes = rows.map(toPolicyChange);
    const names = await this.#userNames(changes.map((change) => change.changedBy));
    return changes.map((change) => ({ ...change, changedBy: named(change.changedBy, names) }));
  }

  async history(documentId: string, options: { readonly limit: number; readonly beforeSeq?: number | undefined }): Promise<readonly DocumentEvent[]> {
    const before = options.beforeSeq === undefined ? sql`` : sql`AND e.seq < ${options.beforeSeq}`;
    // The document an event concerns is read from its recorded input and output (the shapes of the commands' schemas). Edits of a
    // draft are left out (they are noise); edits made while the invoice is reopened count.
    const rows = (
      await sql<{ seq: number; entry: Record<string, unknown>; actor_name: string | null }>`
        SELECT e.seq, e.entry, COALESCE(u.display_name, g.client_name) AS actor_name
        FROM audit_event e
          LEFT JOIN app_user u ON e.actor_type = 'user' AND u.id::text = e.actor_id
          LEFT JOIN agent_grant g ON g.id::text = e.entry ->> 'grantId'
        WHERE e.organization_id = ${this.#organizationId}
          AND e.command LIKE 'invoice.%'
          AND e.command NOT IN ('invoice.preview', 'invoice.validate', 'invoice.get', 'invoice.list', 'invoice.get_file', 'invoice.tax_suggestion', 'invoice.history', 'invoice.find_by_number', 'invoice.find_cancellation_by_number')
          AND (e.command <> 'invoice.draft.update' OR e.entry -> 'output' ->> 'reopened' = 'true')
          AND COALESCE(e.entry -> 'output' -> 'document' ->> 'id', e.entry -> 'output' -> 'original' ->> 'id', e.entry -> 'output' ->> 'id', e.entry -> 'input' ->> 'id', e.entry -> 'input' ->> 'invoiceId') = ${documentId}
          ${before}
        ORDER BY e.seq DESC LIMIT ${options.limit}`.execute(this.#db)
    ).rows;
    const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
    return rows.map((row) => {
      const entry = row.entry;
      const output = (entry['output'] ?? {}) as Record<string, unknown>;
      const input = (entry['input'] ?? {}) as Record<string, unknown>;
      const document = (output['document'] ?? output) as Record<string, unknown>;
      const episode = (output['episode'] ?? {}) as Record<string, unknown>;
      return {
        seq: Number(row.seq),
        occurredAt: String(entry['occurredAt']),
        command: String(entry['command']),
        channel: String(entry['channel']),
        actor: { type: String(entry['actorType']), id: String(entry['actorId']), name: row.actor_name },
        confirmedByUserId: text(entry['confirmedByUserId']),
        revision: typeof document['revision'] === 'number' ? document['revision'] : typeof episode['revision'] === 'number' ? episode['revision'] : null,
        reason: text(episode['reason']) ?? text(input['reason']),
        policy: text(episode['policy']),
      };
    });
  }

  async revisions(documentId: string): Promise<readonly RevisionRecord[]> {
    const rows = (
      await sql<RevisionRow & { live_left_at: Date | null; live_left_kind: string | null }>`
        SELECT r.*, l.left_at AS live_left_at, l.left_kind AS live_left_kind
        FROM document_revision r
        LEFT JOIN LATERAL document_file_left(r.organization_id, r.rendered_pdf_file_id) l ON r.superseded_at IS NULL
        WHERE r.organization_id = ${this.#organizationId} AND r.document_id = ${documentId} ORDER BY r.revision`.execute(this.#db)
    ).rows;
    const revisionRows = rows;
    const names = await this.#userNames(revisionRows.flatMap((row) => [{ type: row.issued_by_actor_type, id: row.issued_by_actor_id }, row.superseded_by_actor_type === null || row.superseded_by_actor_id === null ? null : { type: row.superseded_by_actor_type, id: row.superseded_by_actor_id }]));
    return rows.map((row) => ({
      revision: row.revision,
      number: row.number,
      issueDate: row.issue_date,
      grossTotal: row.gross_total,
      pdfFileId: row.rendered_pdf_file_id,
      structuredFileId: row.structured_file_id,
      contentHash: row.content_hash.trim(),
      issuedAt: row.issued_at.toISOString(),
      issuedBy: named({ type: row.issued_by_actor_type, id: row.issued_by_actor_id }, names),
      isCurrent: row.superseded_at === null,
      supersededAt: iso(row.superseded_at),
      supersededBy: row.superseded_by_actor_type === null || row.superseded_by_actor_id === null ? null : named({ type: row.superseded_by_actor_type, id: row.superseded_by_actor_id }, names),
      supersededByRevision: row.superseded_by_revision,
      supersedeReason: row.supersede_reason,
      supersedePolicy: row.supersede_policy,
      leftMarie:
        row.superseded_at === null
          ? row.live_left_at === null ? null : { at: row.live_left_at.toISOString(), kind: row.live_left_kind as string }
          : row.left_marie === true && row.left_marie_at !== null ? { at: row.left_marie_at.toISOString(), kind: row.left_marie_kind as string } : null,
    }));
  }

  async episodes(documentId: string): Promise<readonly ReopenEpisode[]> {
    const rows = (await sql<EpisodeRow>`SELECT * FROM document_reopen WHERE organization_id = ${this.#organizationId} AND document_id = ${documentId} ORDER BY id`.execute(this.#db)).rows;
    const episodes = rows.map(toEpisode);
    const names = await this.#userNames(episodes.flatMap((episode) => [episode.reopenedBy, episode.closedBy]));
    return episodes.map((episode) => ({ ...episode, reopenedBy: named(episode.reopenedBy, names), closedBy: episode.closedBy === null ? null : named(episode.closedBy, names) }));
  }

  reopen(documentId: string, input: { readonly reason: string | null }): Promise<ReopenEpisode> {
    return guarded(async () => {
      // The trigger locks the document, looks at the policy, the payments and the access log, and fills in what it found.
      const row = (
        await sql<EpisodeRow>`
          INSERT INTO document_reopen (organization_id, document_id, revision, reason, policy, left_marie)
          VALUES (${this.#organizationId}, ${documentId}, (SELECT max(revision) FROM document_revision WHERE organization_id = ${this.#organizationId} AND document_id = ${documentId}),
                  ${input.reason}, 'until_released', false)
          RETURNING *`.execute(this.#db)
      ).rows[0] as EpisodeRow;
      await sql`
        UPDATE document SET status = 'reopened'
        WHERE organization_id = ${this.#organizationId} AND id = ${documentId} AND (status = 'issued' OR (status = 'paid' AND kind = 'final'))`.execute(this.#db);
      return toEpisode(row);
    });
  }

  cancelReopen(documentId: string): Promise<DocumentDetail> {
    return guarded(async () => {
      const org = this.#organizationId;
      const episode = (await sql<EpisodeRow>`SELECT * FROM document_reopen WHERE organization_id = ${org} AND document_id = ${documentId} AND state = 'open'`.execute(this.#db)).rows[0];
      if (episode === undefined) throw new InvoicingError('not_reopened', 'The invoice is not reopened.');
      await sql`
        UPDATE document d SET contact_id = r.contact_id, issue_date = r.issue_date, service_date_from = r.service_date_from, service_date_to = r.service_date_to, due_date = r.due_date,
          currency = r.currency, language = r.language, price_mode = r.price_mode, header_text = r.header_text, footer_text = r.footer_text, payment_terms = r.payment_terms,
          net_total = r.net_total, tax_total = r.tax_total, gross_total = r.gross_total, totals = r.totals,
          advance_invoice_ids = coalesce((SELECT array_agg(l.to_document_id ORDER BY l.to_document_id) FROM document_link l WHERE l.organization_id = d.organization_id AND l.from_document_id = d.id AND l.relation = 'final_for'), '{}')
        FROM document_revision r
        WHERE d.organization_id = ${org} AND d.id = ${documentId} AND r.organization_id = d.organization_id AND r.document_id = d.id AND r.revision = ${episode.revision}`.execute(this.#db);
      await sql`DELETE FROM document_line WHERE organization_id = ${org} AND document_id = ${documentId}`.execute(this.#db);
      await sql`
        INSERT INTO document_line (organization_id, document_id, position, description, quantity_milli, unit, unit_price, discount_bp, discount_amount, account_id, tax_code,
          tax_rate_bp, unit_price_net, discount_net, net, tax, gross)
        SELECT ${org}, ${documentId}, l.position, l.description, l.quantity_milli, l.unit, l.unit_price, l.discount_bp, l.discount_amount, l.account_id, l.tax_code,
          l.tax_rate_bp, l.unit_price_net, l.discount_net, l.net, l.tax, l.gross
        FROM document_revision r, jsonb_populate_recordset(NULL::document_line, r.lines) l
        WHERE r.organization_id = ${org} AND r.document_id = ${documentId} AND r.revision = ${episode.revision}`.execute(this.#db);
      await sql`UPDATE document SET status = 'issued' WHERE organization_id = ${org} AND id = ${documentId} AND status = 'reopened'`.execute(this.#db);
      await sql`
        UPDATE document SET status = document_expected_status(organization_id, id)
        WHERE organization_id = ${org} AND id = ${documentId} AND status <> document_expected_status(organization_id, id)`.execute(this.#db);
      return (await this.get(documentId)) as DocumentDetail;
    });
  }

  linkCancellation(cancellationId: string, invoiceId: string): Promise<void> {
    return guarded(async () => {
      await sql`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES (${this.#organizationId}, ${cancellationId}, ${invoiceId}, 'cancels')`.execute(this.#db);
    });
  }

  setEstimateStatus(estimateId: string, status: 'issued' | 'accepted' | 'declined'): Promise<DocumentDetail> {
    return guarded(async () => {
      const updated = await sql`
        UPDATE document SET status = ${status}
        WHERE organization_id = ${this.#organizationId} AND id = ${estimateId} AND type = 'estimate' AND status <> 'draft' RETURNING id`.execute(this.#db);
      if (updated.rows.length === 0) throw new InvoicingError('wrong_status', 'Only an issued estimate can be accepted or declined.');
      return (await this.get(estimateId)) as DocumentDetail;
    });
  }

  linkConversion(estimateId: string, invoiceDraftId: string): Promise<void> {
    return guarded(async () => {
      await sql`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES (${this.#organizationId}, ${estimateId}, ${invoiceDraftId}, 'converted_to')`.execute(this.#db);
    });
  }

  addPayment(input: NewPayment): Promise<DocumentPayment> {
    return guarded(async () => {
      const row = (
        await sql<PaymentRow>`
          INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, bank_account_id, allocation)
          VALUES (${this.#organizationId}, ${input.documentId}, ${input.journalEntryId}, ${input.paymentDate}::date, ${input.amount}, ${input.role}, ${input.bankAccountId}, ${json(input.allocation)})
          RETURNING *`.execute(this.#db)
      ).rows[0] as PaymentRow;
      return toPayment(row);
    });
  }

  async sameAsCurrentRevision(documentId: string): Promise<boolean> {
    const row = (
      await sql<{ same: boolean }>`
        SELECT (d.contact_id, d.issue_date, d.service_date_from, d.service_date_to, d.due_date, d.currency::text, d.language, d.price_mode, d.header_text, d.footer_text, d.payment_terms, d.totals, document_lines_json(d.organization_id, d.id))
               IS NOT DISTINCT FROM
               (r.contact_id, r.issue_date, r.service_date_from, r.service_date_to, r.due_date, r.currency::text, r.language, r.price_mode, r.header_text, r.footer_text, r.payment_terms, r.totals, r.lines)
               -- a final invoice whose list of advance invoices changed is not the revision it was reopened from
               AND (SELECT coalesce(array_agg(x ORDER BY x), '{}') FROM unnest(d.advance_invoice_ids) x)
                 IS NOT DISTINCT FROM (SELECT coalesce(array_agg(l.to_document_id ORDER BY l.to_document_id), '{}') FROM document_link l
                                       WHERE l.organization_id = d.organization_id AND l.from_document_id = d.id AND l.relation = 'final_for') AS same
        FROM document d
        JOIN document_reopen e ON e.organization_id = d.organization_id AND e.document_id = d.id AND e.state = 'open'
        JOIN document_revision r ON r.organization_id = d.organization_id AND r.document_id = d.id AND r.revision = e.revision
        WHERE d.organization_id = ${this.#organizationId} AND d.id = ${documentId}`.execute(this.#db)
    ).rows[0];
    return row?.same ?? false;
  }

  async getFile(documentId: string, revision?: number) {
    const row = (
      revision === undefined
        ? await sql<{ id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string }>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key
        FROM document d JOIN file f ON f.organization_id = d.organization_id AND f.id = d.rendered_pdf_file_id
        WHERE d.organization_id = ${this.#organizationId} AND d.id = ${documentId}`.execute(this.#db)
        : await sql<{ id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string }>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key
        FROM document_revision r JOIN file f ON f.organization_id = r.organization_id AND f.id = r.rendered_pdf_file_id
        WHERE r.organization_id = ${this.#organizationId} AND r.document_id = ${documentId} AND r.revision = ${revision}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? undefined : { id: row.id, sha256: row.sha256.trim(), size: row.size_bytes, mimeType: row.mime_type, originalName: row.original_name, storageKey: row.storage_key };
  }

  async contactInUse(contactId: string): Promise<boolean> {
    const row = (await sql<{ used: boolean }>`SELECT EXISTS (SELECT FROM document WHERE organization_id = ${this.#organizationId} AND contact_id = ${contactId}) AS used`.execute(this.#db)).rows[0];
    return row?.used ?? false;
  }

  async addDelivery(input: NewDocumentDelivery): Promise<DocumentDeliveryRecord> {
    const row = (
      await sql<DeliveryRow>`
        INSERT INTO document_delivery (organization_id, document_id, revision, to_addresses, cc_addresses, subject, body, attachment_file_id, message_id)
        VALUES (${this.#organizationId}, ${input.documentId}, ${input.revision}, ${JSON.stringify(input.to)}::jsonb, ${JSON.stringify(input.cc)}::jsonb,
                ${input.subject}, ${input.body}, ${input.attachmentFileId}, ${input.messageId})
        RETURNING *`.execute(this.#db)
    ).rows[0] as DeliveryRow;
    return toDelivery(row);
  }

  async deliveries(documentId: string): Promise<readonly DocumentDeliveryRecord[]> {
    const rows = (await sql<DeliveryRow>`SELECT * FROM document_delivery WHERE organization_id = ${this.#organizationId} AND document_id = ${documentId} ORDER BY id DESC`.execute(this.#db)).rows;
    return rows.map(toDelivery);
  }
}

interface DeliveryRow {
  id: string;
  document_id: string;
  revision: number;
  to_addresses: string[];
  cc_addresses: string[];
  subject: string;
  body: string;
  attachment_file_id: string;
  message_id: string;
  sent_at: Date;
  sent_by_actor_type: string;
  sent_by_actor_id: string;
}

const toDelivery = (row: DeliveryRow): DocumentDeliveryRecord => ({
  id: row.id,
  documentId: row.document_id,
  revision: row.revision,
  to: row.to_addresses,
  cc: row.cc_addresses,
  subject: row.subject,
  body: row.body,
  attachmentFileId: row.attachment_file_id,
  messageId: row.message_id,
  sentAt: row.sent_at.toISOString(),
  sentBy: { type: row.sent_by_actor_type, id: row.sent_by_actor_id },
});

// --- mail settings ------------------------------------------------------------------------------------------------

interface MailSettingsRow {
  host: string;
  port: number;
  security: MailSecurity;
  username: string | null;
  password_sealed: Buffer | null;
  from_name: string;
  from_address: string;
  reply_to: string | null;
  bcc_self: boolean;
  updated_at: Date;
}

const toMailSettings = (row: MailSettingsRow): MailSettingsRecord => ({
  host: row.host,
  port: row.port,
  security: row.security,
  username: row.username,
  passwordSealed: row.password_sealed === null ? null : new Uint8Array(row.password_sealed),
  fromName: row.from_name,
  fromAddress: row.from_address,
  replyTo: row.reply_to,
  bccSelf: row.bcc_self,
  updatedAt: row.updated_at.toISOString(),
});

/** The one current row of mail server settings of the organization (migration 0016). The password arrives and leaves sealed. */
export class PgMailSettingsRepository implements MailSettingsRepository {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async current(): Promise<MailSettingsRecord | undefined> {
    const row = (await sql<MailSettingsRow>`SELECT * FROM mail_settings WHERE organization_id = ${this.#organizationId}`.execute(this.#db)).rows[0];
    return row === undefined ? undefined : toMailSettings(row);
  }

  async save(fields: MailSettingsFields, passwordSealed: Uint8Array | null): Promise<MailSettingsRecord> {
    const sealed = passwordSealed === null ? null : Buffer.from(passwordSealed);
    const row = (
      await sql<MailSettingsRow>`
        INSERT INTO mail_settings (organization_id, host, port, security, username, password_sealed, from_name, from_address, reply_to, bcc_self)
        VALUES (${this.#organizationId}, ${fields.host}, ${fields.port}, ${fields.security}, ${fields.username}, ${sealed}, ${fields.fromName}, ${fields.fromAddress}, ${fields.replyTo}, ${fields.bccSelf})
        ON CONFLICT (organization_id) DO UPDATE SET host = EXCLUDED.host, port = EXCLUDED.port, security = EXCLUDED.security, username = EXCLUDED.username,
          password_sealed = EXCLUDED.password_sealed, from_name = EXCLUDED.from_name, from_address = EXCLUDED.from_address, reply_to = EXCLUDED.reply_to, bcc_self = EXCLUDED.bcc_self
        RETURNING *`.execute(this.#db)
    ).rows[0] as MailSettingsRow;
    return toMailSettings(row);
  }
}

/** All sealed mail passwords across organizations, for start-up key verification and rotation (`mail_settings_secrets`). */
export async function listMailSettingsSecrets(db: Db): Promise<Array<{ readonly organizationId: string; readonly passwordSealed: Buffer }>> {
  const rows = (await sql<{ organization_id: string; password_sealed: Buffer }>`SELECT * FROM mail_settings_secrets()`.execute(db)).rows;
  return rows.map((row) => ({ organizationId: row.organization_id, passwordSealed: row.password_sealed }));
}

/** Replaces a sealed mail password in place only while it still equals `oldSealed` (`mail_settings_reseal`). */
export async function resealMailSettingsPassword(db: Db, organizationId: string, oldSealed: Buffer, newSealed: Buffer): Promise<void> {
  await sql`SELECT mail_settings_reseal(${organizationId}, ${oldSealed}, ${newSealed})`.execute(db);
}

// --- which record owns a file ------------------------------------------------------------------------------------

export class PgFileLocator implements FileLocator {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async locate(fileId: string): Promise<LocatedFile | undefined> {
    type Row = { id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string; kind: 'receipt' | 'document' | 'bank_statement'; owner_id: string; status: string | null };
    const rows = (
      await sql<Row>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'receipt' AS kind, rf.receipt_id AS owner_id, NULL::text AS status
        FROM file f JOIN receipt_file rf ON rf.organization_id = f.organization_id AND rf.file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}
        UNION ALL
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'document' AS kind, d.id AS owner_id, NULL::text AS status
        FROM file f JOIN document d ON d.organization_id = f.organization_id AND d.rendered_pdf_file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}
        UNION
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'document' AS kind, r.document_id AS owner_id, NULL::text AS status
        FROM file f JOIN document_revision r ON r.organization_id = f.organization_id AND r.rendered_pdf_file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}
        UNION ALL
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'bank_statement' AS kind, bs.id AS owner_id, bs.status
        FROM file f JOIN bank_statement bs ON bs.organization_id = f.organization_id AND bs.file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}
        ORDER BY owner_id DESC`.execute(this.#db)
    ).rows as Row[];
    // The same bytes can be held by several records; a receipt or document wins, then a statement that is not discarded, the newest first.
    const row = rows.find((candidate) => candidate.kind !== 'bank_statement') ?? rows.find((candidate) => candidate.status !== 'discarded') ?? rows[0];
    if (row === undefined) return undefined;
    return { id: row.id, sha256: row.sha256.trim(), size: row.size_bytes, mimeType: row.mime_type, originalName: row.original_name, storageKey: row.storage_key, owner: { kind: row.kind, id: row.owner_id } };
  }
}

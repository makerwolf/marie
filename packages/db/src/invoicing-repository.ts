import type { FileLocator, LocatedFile } from '@marie/files';
import {
  InvoicingError,
  formatNumber,
  yearOf,
  type AllocatedNumber,
  type ContactFields,
  type ContactFilter,
  type ContactRecord,
  type ContactRepository,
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
  type IssuableType,
  type NewDocumentLine,
  type NewDraft,
  type NewPayment,
  type NumberSequence,
  type OrganizationProfile,
  type OrganizationProfileFields,
  type OrganizationProfileRepository,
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
  if (pg.code === '23505' && pg.constraint === 'document_number_unique') {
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
    case 'has_payments':
      return new InvoicingError('has_payments', message);
    case 'document_totals':
      return new InvoicingError('validation_failed', message);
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
            bank_account_holder, iban, bic, company_register_number, invoice_footer_text, default_payment_days, default_income_account_id)
          VALUES (${this.#organizationId}, ${f.legalName}, ${f.addressLine1}, ${f.addressLine2}, ${f.postalCode}, ${f.city}, ${f.country}, ${f.vatId}, ${f.taxNumber}, ${f.email}, ${f.phone}, ${f.web},
            ${f.bankAccountHolder}, ${f.iban}, ${f.bic}, ${f.companyRegisterNumber}, ${f.invoiceFooterText}, ${f.defaultPaymentDays}, ${f.defaultIncomeAccountId})
          RETURNING *`.execute(this.#db)
      ).rows[0] as ProfileRow;
      return toProfile(row);
    });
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
    const search = filter.search === undefined ? sql`` : sql`AND (name ILIKE ${`%${filter.search.replace(/[\\%_]/g, '\\$&')}%`} OR vat_id ILIKE ${`%${filter.search.replace(/[\\%_]/g, '\\$&')}%`})`;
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
  contact_id: string;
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
    id: row.id,
    type: row.type,
    status: row.status,
    number: row.number,
    contactId: row.contact_id,
    issueDate: row.issue_date,
    serviceFrom: row.service_date_from,
    serviceTo: row.service_date_to,
    dueDate: row.due_date,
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
  state: row.state,
  allocation: row.allocation,
  createdAt: row.created_at.toISOString(),
});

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

  createDraft(input: NewDraft): Promise<DocumentDetail> {
    return guarded(async () => {
      const row = (
        await sql<{ id: string }>`
          INSERT INTO document (organization_id, type, contact_id, issue_date, service_date_from, service_date_to, due_date, currency, language, price_mode, header_text, footer_text,
            payment_terms, net_total, tax_total, gross_total, totals)
          VALUES (${this.#organizationId}, ${input.type}, ${input.contactId}, ${input.issueDate}, ${input.serviceFrom}, ${input.serviceTo}, ${input.dueDate}, ${input.currency}, ${input.language},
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
        UPDATE document SET contact_id = ${patch.contactId}, issue_date = ${patch.issueDate}, service_date_from = ${patch.serviceFrom}, service_date_to = ${patch.serviceTo},
          due_date = ${patch.dueDate}, currency = ${patch.currency}, language = ${patch.language}, price_mode = ${patch.priceMode}, header_text = ${patch.headerText},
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
      await sql`DELETE FROM document_line WHERE organization_id = ${this.#organizationId} AND document_id = ${id}`.execute(this.#db);
      const result = await sql`DELETE FROM document WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db);
      if (result.numAffectedRows === 0n) throw new InvoicingError('not_found', `No document ${id}.`);
    });
  }

  async get(id: string, options: { readonly forUpdate?: boolean } = {}): Promise<DocumentDetail | undefined> {
    const lock = options.forUpdate === true ? sql`FOR UPDATE` : sql``;
    const row = (await sql<DocumentRow>`SELECT * FROM document WHERE organization_id = ${this.#organizationId} AND id = ${id} ${lock}`.execute(this.#db)).rows[0];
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
    return {
      ...toRecord(row),
      lines: lines.map(toLine),
      payments: payments.map(toPayment),
      links: links.map((link) => ({ fromDocumentId: link.from_document_id, toDocumentId: link.to_document_id, relation: link.relation, fromNumber: link.from_number, toNumber: link.to_number })),
    };
  }

  async list(filter: DocumentFilter): Promise<readonly DocumentSummary[]> {
    const status = filter.status === undefined ? sql`` : sql`AND d.status = ${filter.status}`;
    const overdue = filter.overdueOn === undefined ? sql`` : sql`AND d.status IN ('issued', 'partly_paid') AND d.due_date < ${filter.overdueOn}`;
    const type = filter.type === undefined ? sql`` : sql`AND d.type = ${filter.type}`;
    const contact = filter.contactId === undefined ? sql`` : sql`AND d.contact_id = ${filter.contactId}`;
    const from = filter.from === undefined ? sql`` : sql`AND d.issue_date >= ${filter.from}`;
    const to = filter.to === undefined ? sql`` : sql`AND d.issue_date <= ${filter.to}`;
    const after = filter.afterId === undefined ? sql`` : sql`AND d.id < ${filter.afterId}::uuid`;
    const rows = (
      await sql<DocumentRow>`
        SELECT d.*, coalesce((SELECT sum(p.amount) FROM document_payment p WHERE p.organization_id = d.organization_id AND p.document_id = d.id AND p.state = 'posted'), 0)::bigint AS paid_amount
        FROM document d WHERE d.organization_id = ${this.#organizationId} ${status} ${overdue} ${type} ${contact} ${from} ${to} ${after}
        ORDER BY d.id DESC LIMIT ${filter.limit}`.execute(this.#db)
    ).rows;
    return rows.map((row) => ({ ...toRecord(row), paidAmount: row.paid_amount ?? 0 }));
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
      const updated = await sql`
        UPDATE document SET status = 'issued', number = ${input.allocation.number}, number_sequence_id = ${input.allocation.sequenceId},
          sequence_value = ${input.allocation.value}, sequence_year = ${input.allocation.year},
          organization_snapshot = ${json(input.organization)}, contact_snapshot = ${json(input.contact)}, tax_profile_snapshot = ${json(input.taxProfile)},
          legal_notes = ${json(input.legalNotes)}, rendering = ${json(input.rendering)}, acknowledged_warnings = ${json(input.acknowledgedWarnings)},
          rendered_pdf_file_id = ${file.id}, content_hash = ${input.pdf.sha256}
        WHERE organization_id = ${this.#organizationId} AND id = ${id} AND status = 'draft' RETURNING id`.execute(this.#db);
      if (updated.rows.length === 0) throw new InvoicingError('wrong_status', 'Only a draft can be issued.');
      return (await this.get(id)) as DocumentDetail;
    });
  }

  linkCancellation(cancellationId: string, invoiceId: string): Promise<void> {
    return guarded(async () => {
      await sql`INSERT INTO document_link (organization_id, from_document_id, to_document_id, relation) VALUES (${this.#organizationId}, ${cancellationId}, ${invoiceId}, 'cancels')`.execute(this.#db);
    });
  }

  addPayment(input: NewPayment): Promise<DocumentPayment> {
    return guarded(async () => {
      const row = (
        await sql<PaymentRow>`
          INSERT INTO document_payment (organization_id, document_id, journal_entry_id, payment_date, amount, role, allocation)
          VALUES (${this.#organizationId}, ${input.documentId}, ${input.journalEntryId}, ${input.paymentDate}::date, ${input.amount}, ${input.role}, ${json(input.allocation)})
          RETURNING *`.execute(this.#db)
      ).rows[0] as PaymentRow;
      return toPayment(row);
    });
  }

  async getFile(documentId: string) {
    const row = (
      await sql<{ id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string }>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key
        FROM document d JOIN file f ON f.organization_id = d.organization_id AND f.id = d.rendered_pdf_file_id
        WHERE d.organization_id = ${this.#organizationId} AND d.id = ${documentId}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? undefined : { id: row.id, sha256: row.sha256.trim(), size: row.size_bytes, mimeType: row.mime_type, originalName: row.original_name, storageKey: row.storage_key };
  }

  async contactInUse(contactId: string): Promise<boolean> {
    const row = (await sql<{ used: boolean }>`SELECT EXISTS (SELECT FROM document WHERE organization_id = ${this.#organizationId} AND contact_id = ${contactId}) AS used`.execute(this.#db)).rows[0];
    return row?.used ?? false;
  }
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
    const row = (
      await sql<{ id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string; kind: 'receipt' | 'document'; owner_id: string }>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'receipt' AS kind, rf.receipt_id AS owner_id
        FROM file f JOIN receipt_file rf ON rf.organization_id = f.organization_id AND rf.file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}
        UNION ALL
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'document' AS kind, d.id AS owner_id
        FROM file f JOIN document d ON d.organization_id = f.organization_id AND d.rendered_pdf_file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}`.execute(this.#db)
    ).rows[0];
    if (row === undefined) return undefined;
    return { id: row.id, sha256: row.sha256.trim(), size: row.size_bytes, mimeType: row.mime_type, originalName: row.original_name, storageKey: row.storage_key, owner: { kind: row.kind, id: row.owner_id } };
  }
}

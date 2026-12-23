import type { FileLocator, LocatedFile } from '@marie/files';
import {
  InvoicingError,
  type ContactFields,
  type ContactFilter,
  type ContactPersonFields,
  type ContactPersonRecord,
  type ContactRecord,
  type ContactRepository,
  type ItemFields,
  type ItemFilter,
  type ItemRecord,
  type ItemRepository,
  type LogoFile,
  type MailSecurity,
  type MailSettingsFields,
  type MailSettingsRecord,
  type MailSettingsRepository,
  type NewLogoFile,
  type OrganizationProfile,
  type OrganizationProfileFields,
  type OrganizationProfileRepository,
} from '@marie/invoicing';
import type { RichText } from '@marie/richtext';
import { sql } from 'kysely';
import { type Db, guarded, iso, jsonOrNull } from './invoicing-document-mappers.js';
import { sortedAfter, sortedOrder, textSortSql } from './list-sort.js';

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
  scan_to_pay: boolean;
  invoice_contact_name: string | null;
  private_ibans: string[];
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
  invoiceContactName: row.invoice_contact_name,
  scanToPay: row.scan_to_pay,
  privateIbans: row.private_ibans,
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
            bank_account_holder, iban, bic, company_register_number, invoice_footer_text, default_payment_days, default_income_account_id, logo_file_id, scan_to_pay, private_ibans, invoice_contact_name)
          VALUES (${this.#organizationId}, ${f.legalName}, ${f.addressLine1}, ${f.addressLine2}, ${f.postalCode}, ${f.city}, ${f.country}, ${f.vatId}, ${f.taxNumber}, ${f.email}, ${f.phone}, ${f.web},
            ${f.bankAccountHolder}, ${f.iban}, ${f.bic}, ${f.companyRegisterNumber}, ${f.invoiceFooterText}, ${f.defaultPaymentDays}, ${f.defaultIncomeAccountId}, ${f.logoFileId}, ${f.scanToPay ?? false}, ${[...(f.privateIbans ?? [])]}::text[], ${f.invoiceContactName ?? null})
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
      // The mark says "this file was stored as a logo": the same bytes may also be a receipt, which is not one.
      await sql`INSERT INTO organization_logo_file (organization_id, file_id) VALUES (${this.#organizationId}, ${row.id}) ON CONFLICT DO NOTHING`.execute(this.#db);
      return row.id;
    });
  }

  async logoFile(fileId: string): Promise<LogoFile | undefined> {
    const row = (
      await sql<{ id: string; sha256: string; size_bytes: string; mime_type: string; storage_key: string }>`
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.storage_key FROM file f
        JOIN organization_logo_file l ON l.organization_id = f.organization_id AND l.file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}`.execute(this.#db)
    ).rows[0];
    return row === undefined ? undefined : { id: row.id, sha256: row.sha256.trim(), size: Number(row.size_bytes), mimeType: row.mime_type, storageKey: row.storage_key };
  }

  async isLogo(fileId: string): Promise<boolean> {
    // A logo is also one that a layout version names, as its logo or its letter paper (ADR-0050): the endpoint that shows logos serves both.
    const row = (
      await sql`
        SELECT 1 WHERE EXISTS (SELECT 1 FROM organization_logo_file WHERE organization_id = ${this.#organizationId} AND file_id = ${fileId})
          AND (EXISTS (SELECT 1 FROM organization_profile WHERE organization_id = ${this.#organizationId} AND logo_file_id = ${fileId})
            OR EXISTS (SELECT 1 FROM document_layout_version WHERE organization_id = ${this.#organizationId} AND (logo_file_id = ${fileId} OR letter_paper_file_id = ${fileId} OR letter_paper_following_file_id = ${fileId} OR EXISTS (SELECT 1 FROM jsonb_each_text(extra_image_file_ids) AS entry WHERE entry.value = ${fileId}::text))))`.execute(this.#db)
    ).rows[0];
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
  default_layout_ref: string | null;
  e_invoice_consent: boolean;
  e_invoice_consent_date: string | null;
  notes: string | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
  e_invoice_address: string | null;
  e_invoice_address_scheme: ContactRecord['eInvoiceAddressScheme'];
  buyer_reference: string | null;
}

interface ContactPersonRow {
  id: string;
  contact_id: string;
  name: string | null;
  department: string | null;
  function: string | null;
  email: string | null;
  phone: string | null;
  for_invoices: boolean;
  for_estimates: boolean;
  notes: string | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const toPerson = (row: ContactPersonRow): ContactPersonRecord => ({
  id: row.id,
  contactId: row.contact_id,
  name: row.name,
  department: row.department,
  function: row.function,
  email: row.email,
  phone: row.phone,
  forInvoices: row.for_invoices,
  forEstimates: row.for_estimates,
  notes: row.notes,
  archivedAt: iso(row.archived_at),
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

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
  defaultLayoutRef: row.default_layout_ref,
  eInvoiceConsent: row.e_invoice_consent,
  eInvoiceConsentDate: row.e_invoice_consent_date,
  eInvoiceAddress: row.e_invoice_address,
  eInvoiceAddressScheme: row.e_invoice_address_scheme,
  buyerReference: row.buyer_reference,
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
            default_payment_days, default_language, default_layout_ref, e_invoice_consent, e_invoice_consent_date, notes,
            e_invoice_address, e_invoice_address_scheme, buyer_reference)
          VALUES (${this.#organizationId}, ${f.kind}, ${f.isBusiness}, ${f.name}, ${f.addressLine1}, ${f.addressLine2}, ${f.postalCode}, ${f.city}, ${f.country}, ${f.email}, ${f.phone}, ${f.vatId},
            ${f.isCustomer}, ${f.isSupplier}, ${f.defaultPaymentDays}, ${f.defaultLanguage}, ${f.defaultLayoutRef}, ${f.eInvoiceConsent}, ${f.eInvoiceConsentDate}, ${f.notes},
            ${f.eInvoiceAddress}, ${f.eInvoiceAddressScheme}, ${f.buyerReference})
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
            default_payment_days = ${f.defaultPaymentDays}, default_language = ${f.defaultLanguage}, default_layout_ref = ${f.defaultLayoutRef}, e_invoice_consent = ${f.eInvoiceConsent},
            e_invoice_consent_date = ${f.eInvoiceConsentDate}, notes = ${f.notes},
            e_invoice_address = ${f.eInvoiceAddress}, e_invoice_address_scheme = ${f.eInvoiceAddressScheme}, buyer_reference = ${f.buyerReference}, updated_at = now()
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
    const pattern = filter.search === undefined ? undefined : `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
    const search =
      pattern === undefined
        ? sql``
        : sql`AND (unaccent(name) ILIKE unaccent(${pattern}) OR unaccent(vat_id) ILIKE unaccent(${pattern}) OR EXISTS (
            SELECT 1 FROM contact_person p WHERE p.organization_id = contact.organization_id AND p.contact_id = contact.id AND p.archived_at IS NULL
              AND (unaccent(p.name) ILIKE unaccent(${pattern}) OR unaccent(p.department) ILIKE unaccent(${pattern}) OR unaccent(p.email) ILIKE unaccent(${pattern}))))`;
    const archived = filter.includeArchived ? sql`` : sql`AND archived_at IS NULL`;
    const customer = filter.isCustomer === undefined ? sql`` : sql`AND is_customer = ${filter.isCustomer}`;
    const supplier = filter.isSupplier === undefined ? sql`` : sql`AND is_supplier = ${filter.isSupplier}`;
    const sortBy = filter.sort ?? 'name';
    const descending = filter.order === 'newest';
    let after = sql``;
    let order = sql`lower(name), id`;
    if (sortBy === 'name' && !descending) {
      if (filter.after !== undefined) after = sql`AND (lower(name), id) > (lower(${filter.after.name}), ${filter.after.id}::uuid)`;
    } else {
      const key = textSortSql(sortBy === 'vatId' ? sql`vat_id` : sortBy === 'place' ? sql`city` : sql`name`);
      order = sortedOrder(key, sql`id`, descending);
      if (filter.after !== undefined) {
        const found = (await sql<{ key: string | null }>`SELECT ${key}::text AS key FROM contact WHERE organization_id = ${this.#organizationId} AND id = ${filter.after.id}::uuid`.execute(this.#db)).rows[0];
        if (found === undefined) return [];
        after = sql`AND ${sortedAfter(key, 'text', sql`id`, { key: found.key, id: filter.after.id }, descending)}`;
      }
    }
    const rows = (
      await sql<ContactRow>`
        SELECT * FROM contact WHERE organization_id = ${this.#organizationId} ${archived} ${customer} ${supplier} ${search} ${after}
        ORDER BY ${order} LIMIT ${filter.limit}`.execute(this.#db)
    ).rows;
    return rows.map(toContact);
  }

  async persons(contactId: string, includeArchived: boolean): Promise<readonly ContactPersonRecord[]> {
    const archived = includeArchived ? sql`` : sql`AND archived_at IS NULL`;
    const rows = (
      await sql<ContactPersonRow>`
        SELECT * FROM contact_person WHERE organization_id = ${this.#organizationId} AND contact_id = ${contactId} ${archived}
        ORDER BY lower(coalesce(name, department)), id`.execute(this.#db)
    ).rows;
    return rows.map(toPerson);
  }

  async getPerson(id: string): Promise<ContactPersonRecord | undefined> {
    const row = (await sql<ContactPersonRow>`SELECT * FROM contact_person WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db)).rows[0];
    return row === undefined ? undefined : toPerson(row);
  }

  createPerson(contactId: string, f: ContactPersonFields): Promise<ContactPersonRecord> {
    return guarded(async () => {
      const row = (
        await sql<ContactPersonRow>`
          INSERT INTO contact_person (organization_id, contact_id, name, department, function, email, phone, for_invoices, for_estimates, notes)
          VALUES (${this.#organizationId}, ${contactId}, ${f.name}, ${f.department}, ${f.function}, ${f.email}, ${f.phone}, ${f.forInvoices}, ${f.forEstimates}, ${f.notes})
          RETURNING *`.execute(this.#db)
      ).rows[0] as ContactPersonRow;
      return toPerson(row);
    });
  }

  updatePerson(id: string, f: ContactPersonFields): Promise<ContactPersonRecord> {
    return guarded(async () => {
      const row = (
        await sql<ContactPersonRow>`
          UPDATE contact_person SET name = ${f.name}, department = ${f.department}, function = ${f.function}, email = ${f.email}, phone = ${f.phone},
            for_invoices = ${f.forInvoices}, for_estimates = ${f.forEstimates}, notes = ${f.notes}, updated_at = now()
          WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING *`.execute(this.#db)
      ).rows[0];
      if (row === undefined) throw new InvoicingError('contact_person_not_found', `No contact person ${id}.`);
      return toPerson(row);
    });
  }

  setPersonArchived(id: string, archived: boolean): Promise<ContactPersonRecord> {
    return guarded(async () => {
      const row = (
        await sql<ContactPersonRow>`
          UPDATE contact_person SET archived_at = ${archived ? sql`coalesce(archived_at, now())` : sql`NULL`}, updated_at = now()
          WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING *`.execute(this.#db)
      ).rows[0];
      if (row === undefined) throw new InvoicingError('contact_person_not_found', `No contact person ${id}.`);
      return toPerson(row);
    });
  }

  deletePerson(id: string): Promise<void> {
    return guarded(async () => {
      const result = await sql`DELETE FROM contact_person WHERE organization_id = ${this.#organizationId} AND id = ${id} RETURNING id`.execute(this.#db);
      if (result.rows.length === 0) throw new InvoicingError('contact_person_not_found', `No contact person ${id}.`);
    });
  }
}

// --- items --------------------------------------------------------------------------------------------------------

interface ItemRow {
  id: string;
  number: string | null;
  name: string;
  description: RichText | null;
  unit: ItemRecord['unit'];
  unit_price_net: number | string;
  account_id: string | null;
  tax_code_key: string | null;
  archived_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const toItem = (row: ItemRow): ItemRecord => ({
  id: row.id,
  number: row.number,
  name: row.name,
  description: row.description,
  unit: row.unit,
  unitPriceNet: Number(row.unit_price_net),
  accountId: row.account_id,
  taxCodeKey: row.tax_code_key,
  archivedAt: iso(row.archived_at),
  version: row.version,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export class PgItemRepository implements ItemRepository {
  readonly #db: Db;
  readonly #organizationId: string;

  constructor(db: Db, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  create(f: ItemFields): Promise<ItemRecord> {
    return guarded(async () => {
      const row = (
        await sql<ItemRow>`
          INSERT INTO item (organization_id, number, name, description, unit, unit_price_net, account_id, tax_code_key)
          VALUES (${this.#organizationId}, ${f.number}, ${f.name}, ${jsonOrNull(f.description)}::jsonb, ${f.unit}, ${f.unitPriceNet}, ${f.accountId}, ${f.taxCodeKey})
          RETURNING *`.execute(this.#db)
      ).rows[0] as ItemRow;
      return toItem(row);
    });
  }

  update(id: string, f: ItemFields, expectedVersion: number): Promise<ItemRecord> {
    return guarded(async () => {
      const row = (
        await sql<ItemRow>`
          UPDATE item SET number = ${f.number}, name = ${f.name}, description = ${jsonOrNull(f.description)}::jsonb, unit = ${f.unit}, unit_price_net = ${f.unitPriceNet},
            account_id = ${f.accountId}, tax_code_key = ${f.taxCodeKey}, version = version + 1, updated_at = now()
          WHERE organization_id = ${this.#organizationId} AND id = ${id} AND version = ${expectedVersion} RETURNING *`.execute(this.#db)
      ).rows[0];
      if (row !== undefined) return toItem(row);
      const current = await this.get(id);
      if (current === undefined) throw new InvoicingError('item_not_found', `No item ${id}.`);
      throw new InvoicingError('item_version_conflict', `The item is at version ${current.version}, not ${expectedVersion}. Read it again (item.get) and repeat the change.`);
    });
  }

  async get(id: string): Promise<ItemRecord | undefined> {
    const row = (await sql<ItemRow>`SELECT * FROM item WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db)).rows[0];
    return row === undefined ? undefined : toItem(row);
  }

  setArchived(id: string, archived: boolean): Promise<ItemRecord> {
    return guarded(async () => {
      const row = (
        await sql<ItemRow>`
          UPDATE item SET archived_at = ${archived ? sql`now()` : sql`NULL`}, version = version + 1, updated_at = now()
          WHERE organization_id = ${this.#organizationId} AND id = ${id} AND (archived_at IS NULL) = ${archived} RETURNING *`.execute(this.#db)
      ).rows[0];
      if (row !== undefined) return toItem(row);
      // Nothing changed: either there is no such item, or it is in the state asked for already.
      const current = await this.get(id);
      if (current === undefined) throw new InvoicingError('item_not_found', `No item ${id}.`);
      return current;
    });
  }

  async inUse(id: string): Promise<boolean> {
    const row = (
      await sql<{ used: boolean }>`SELECT EXISTS (SELECT FROM document_line WHERE organization_id = ${this.#organizationId} AND item_id = ${id}) AS used`.execute(this.#db)
    ).rows[0];
    return row?.used ?? false;
  }

  delete(id: string): Promise<void> {
    return guarded(async () => {
      if ((await this.get(id)) === undefined) throw new InvoicingError('item_not_found', `No item ${id}.`);
      if (await this.inUse(id)) throw new InvoicingError('item_in_use', 'A document line uses this item. Archive it instead (item.archive).');
      await sql`DELETE FROM item WHERE organization_id = ${this.#organizationId} AND id = ${id}`.execute(this.#db);
    });
  }

  async list(filter: ItemFilter): Promise<readonly ItemRecord[]> {
    const pattern = filter.search === undefined ? undefined : `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
    const search =
      pattern === undefined ? sql`` : sql`AND (unaccent(coalesce(number, '')) ILIKE unaccent(${pattern}) OR unaccent(name) ILIKE unaccent(${pattern}) OR unaccent(coalesce(rich_text_search_text(description), '')) ILIKE unaccent(${pattern}))`;
    const archived = filter.includeArchived ? sql`` : sql`AND archived_at IS NULL`;
    const after = filter.after === undefined ? sql`` : sql`AND (lower(name), id) > (lower(${filter.after.name}), ${filter.after.id}::uuid)`;
    const rows = (
      await sql<ItemRow>`
        SELECT * FROM item WHERE organization_id = ${this.#organizationId} ${archived} ${search} ${after}
        ORDER BY lower(name), id LIMIT ${filter.limit}`.execute(this.#db)
    ).rows;
    return rows.map(toItem);
  }
}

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
    type Row = { id: string; sha256: string; size_bytes: number; mime_type: string; original_name: string; storage_key: string; kind: 'receipt' | 'document' | 'bank_statement' | 'archived_invoice'; owner_id: string; status: string | null };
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
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'archived_invoice' AS kind, a.id AS owner_id, NULL::text AS status
        FROM file f JOIN archived_invoice a ON a.organization_id = f.organization_id AND a.file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}
        UNION ALL
        SELECT f.id, f.sha256, f.size_bytes, f.mime_type, f.original_name, f.storage_key, 'bank_statement' AS kind, bs.id AS owner_id, bs.status
        FROM file f JOIN bank_statement bs ON bs.organization_id = f.organization_id AND bs.file_id = f.id
        WHERE f.organization_id = ${this.#organizationId} AND f.id = ${fileId}
        ORDER BY owner_id DESC`.execute(this.#db)
    ).rows as Row[];
    // The same bytes can be held by several records; a receipt or document wins, then a statement that is not discarded, the newest first.
    const row = rows.find((candidate) => candidate.kind !== 'bank_statement' && candidate.kind !== 'archived_invoice') ?? rows.find((candidate) => candidate.kind === 'archived_invoice') ?? rows.find((candidate) => candidate.status !== 'discarded') ?? rows[0];
    if (row === undefined) return undefined;
    return { id: row.id, sha256: row.sha256.trim(), size: row.size_bytes, mimeType: row.mime_type, originalName: row.original_name, storageKey: row.storage_key, owner: { kind: row.kind, id: row.owner_id } };
  }
}

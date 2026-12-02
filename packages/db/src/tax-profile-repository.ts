import {
  LedgerError,
  type NewTaxProfilePeriod,
  type OrganizationInfo,
  type OrganizationRepository,
  type TaxProfilePeriod,
  type TaxProfileRepository,
} from '@marie/ledger';
import { type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, TaxProfilePeriodTable } from './schema.js';

function toPeriod(row: Selectable<TaxProfilePeriodTable>): TaxProfilePeriod {
  return {
    id: row.id,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    vatScheme: row.vat_scheme,
    vatBasis: row.vat_basis,
    vatFilingFrequency: row.vat_filing_frequency,
    profitMethod: row.profit_method,
    profitVatTreatment: row.profit_vat_treatment,
    flatRateScheme: row.flat_rate_scheme,
  };
}

/**
 * Tax profile periods inside one transaction. Row-level security scopes every
 * query to the tenant; the exclusion constraint of the table is the backstop
 * for overlaps (two concurrent commands cannot both win).
 */
export class PgTaxProfileRepository implements TaxProfileRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async list(): Promise<readonly TaxProfilePeriod[]> {
    return (await this.#db.selectFrom('tax_profile_period').selectAll().orderBy('valid_from').execute()).map(toPeriod);
  }

  async at(date: string): Promise<TaxProfilePeriod | undefined> {
    const row = await this.#db
      .selectFrom('tax_profile_period')
      .selectAll()
      .where('valid_from', '<=', date)
      .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>', date)]))
      .executeTakeFirst();
    return row === undefined ? undefined : toPeriod(row);
  }

  async insert(period: NewTaxProfilePeriod): Promise<TaxProfilePeriod> {
    try {
      const row = await this.#db
        .insertInto('tax_profile_period')
        .values({
          organization_id: this.#organizationId,
          valid_from: period.validFrom,
          vat_scheme: period.vatScheme,
          vat_basis: period.vatBasis,
          vat_filing_frequency: period.vatFilingFrequency,
          profit_method: period.profitMethod,
          profit_vat_treatment: period.profitVatTreatment,
          flat_rate_scheme: period.flatRateScheme,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toPeriod(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async close(id: string, validTo: string): Promise<TaxProfilePeriod> {
    try {
      const row = await this.#db.updateTable('tax_profile_period').set({ valid_to: validTo }).where('id', '=', id).returningAll().executeTakeFirst();
      if (row === undefined) throw new LedgerError('not_found', `No tax profile period ${id}.`);
      return toPeriod(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }
}

export class PgOrganizationRepository implements OrganizationRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async get(): Promise<OrganizationInfo | undefined> {
    const row = await this.#db
      .selectFrom('organization')
      .select(['id', 'name', 'country', 'base_currency'])
      .where('id', '=', this.#organizationId)
      .executeTakeFirst();
    return row === undefined ? undefined : { id: row.id, name: row.name, country: row.country.trim(), baseCurrency: row.base_currency.trim() };
  }
}

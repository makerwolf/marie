import type { AssetFilter, AssetRepository, FixedAsset, NewFixedAsset } from '@marie/ledger';
import { sql, type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, FixedAssetTable } from './schema.js';

function toAsset(row: Selectable<FixedAssetTable>): FixedAsset {
  return {
    id: row.id,
    designation: row.designation,
    assetClass: row.asset_class,
    supplierName: row.supplier_name,
    supplierAddress: row.supplier_address,
    acquisitionDate: row.acquisition_date,
    inServiceDate: row.in_service_date,
    // bigint comes back as a number here, as everywhere else (the amounts stay far below 2^53)
    cost: Number(row.cost),
    usefulLifeYears: row.useful_life_years,
    method: row.method,
    receiptId: row.receipt_id,
    receiptLine: row.receipt_line_position,
    journalEntryId: row.journal_entry_id,
    state: row.state,
    disposal:
      row.disposal_date === null || row.disposal_kind === null || row.disposal_proceeds === null
        ? null
        : { date: row.disposal_date, kind: row.disposal_kind, proceeds: Number(row.disposal_proceeds) },
    carriedOver: row.carried_over_on === null || row.carried_over_value === null ? null : { on: row.carried_over_on, value: Number(row.carried_over_value) },
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * The asset register inside one transaction (ADR-0028). The tenant comes from the transaction's `app.organization_id`;
 * `organizationId` is only what the rows are stamped with. The state of an asset follows its entry by triggers (0035), not by this class.
 */
export class PgAssetRepository implements AssetRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async create(input: NewFixedAsset): Promise<FixedAsset> {
    try {
      const row = await this.#db
        .insertInto('fixed_asset')
        .values({
          organization_id: this.#organizationId,
          designation: input.designation,
          asset_class: input.assetClass,
          supplier_name: input.supplierName,
          supplier_address: input.supplierAddress,
          acquisition_date: input.acquisitionDate,
          in_service_date: input.inServiceDate,
          cost: input.cost,
          useful_life_years: input.usefulLifeYears,
          receipt_id: input.receiptId,
          receipt_line_position: input.receiptLine,
          journal_entry_id: input.journalEntryId,
          // the state follows the entry: a booking that posts at once makes an active asset
          state: sql<'draft' | 'active'>`(SELECT CASE WHEN e.status = 'posted' THEN 'active' ELSE 'draft' END FROM journal_entry e WHERE e.id = ${input.journalEntryId})`,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toAsset(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async get(id: string): Promise<FixedAsset | undefined> {
    const row = await this.#db.selectFrom('fixed_asset').selectAll().where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : toAsset(row);
  }

  async list(filter: AssetFilter): Promise<readonly FixedAsset[]> {
    let query = this.#db.selectFrom('fixed_asset').selectAll().orderBy('in_service_date').orderBy('id');
    if (filter.states !== undefined) query = query.where('state', 'in', [...filter.states]);
    return (await query.execute()).map(toAsset);
  }
}

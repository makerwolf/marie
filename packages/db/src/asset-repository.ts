import type { AssetDisposal, AssetFilter, AssetRepository, DepreciationInForce, FixedAsset, NewFixedAsset } from '@marie/ledger';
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
      row.disposal_date === null || row.disposal_kind === null || row.disposal_proceeds === null || row.disposal_book_value === null
        ? null
        : {
            date: row.disposal_date,
            kind: row.disposal_kind,
            proceeds: Number(row.disposal_proceeds),
            bookValue: Number(row.disposal_book_value),
            depreciationEntryId: row.disposal_depreciation_entry_id,
            bookValueEntryId: row.disposal_book_value_entry_id,
          },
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

  async depreciationInForce(): Promise<readonly DepreciationInForce[]> {
    const result = await sql<{ asset_id: string; entry_id: string; entry_date: string; sequence_no: string | number; amount: string | number }>`
      SELECT e.source_id AS asset_id, e.id AS entry_id, e.entry_date::text AS entry_date, e.sequence_no,
             COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0), 0) AS amount
        FROM journal_entry e
        JOIN journal_line l ON l.entry_id = e.id
       WHERE e.source_type = 'fixed_asset' AND e.status = 'posted' AND e.reverses_entry_id IS NULL AND e.source_id IS NOT NULL
         -- the entry on the book value of a disposed asset (E 1a line 9210) is no depreciation
         AND NOT EXISTS (SELECT 1 FROM fixed_asset a WHERE a.organization_id = e.organization_id AND a.disposal_book_value_entry_id = e.id)
         AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.organization_id = e.organization_id AND r.reverses_entry_id = e.id AND r.status = 'posted')
       GROUP BY e.id
       ORDER BY e.entry_date, e.sequence_no`.execute(this.#db);
    return result.rows.map((row) => ({ assetId: row.asset_id, entryId: row.entry_id, entryDate: row.entry_date, sequenceNo: Number(row.sequence_no), amount: Number(row.amount) }));
  }

  async setDisposal(id: string, disposal: AssetDisposal): Promise<FixedAsset> {
    try {
      const row = await this.#db
        .updateTable('fixed_asset')
        .set({
          disposal_date: disposal.date,
          disposal_kind: disposal.kind,
          disposal_proceeds: disposal.proceeds,
          disposal_book_value: disposal.bookValue,
          disposal_depreciation_entry_id: disposal.depreciationEntryId,
          disposal_book_value_entry_id: disposal.bookValueEntryId,
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toAsset(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async clearDisposal(id: string): Promise<FixedAsset> {
    try {
      const row = await this.#db
        .updateTable('fixed_asset')
        .set({ disposal_date: null, disposal_kind: null, disposal_proceeds: null, disposal_book_value: null, disposal_depreciation_entry_id: null, disposal_book_value_entry_id: null })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toAsset(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async list(filter: AssetFilter): Promise<readonly FixedAsset[]> {
    let query = this.#db.selectFrom('fixed_asset').selectAll().orderBy('in_service_date').orderBy('id');
    if (filter.states !== undefined) query = query.where('state', 'in', [...filter.states]);
    return (await query.execute()).map(toAsset);
  }
}

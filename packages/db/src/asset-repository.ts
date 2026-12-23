import type { AssetCandidateRow, AssetOldSystemDetails, AssetDisposal, AssetFilter, AssetRepository, AssetSupplier, DepreciationInForce, FixedAsset, NewFixedAsset, NewTakenOverAsset } from '@marie/ledger';
import { sql, type Kysely, type Selectable } from 'kysely';
import { parseSafeInteger } from './connection.js';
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
    cost: parseSafeInteger(row.cost),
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
            proceeds: parseSafeInteger(row.disposal_proceeds),
            bookValue: parseSafeInteger(row.disposal_book_value),
            depreciationEntryId: row.disposal_depreciation_entry_id,
            bookValueEntryId: row.disposal_book_value_entry_id,
          },
    carriedOver:
      row.carried_over_on === null || row.carried_over_value === null
        ? null
        : { on: row.carried_over_on, value: parseSafeInteger(row.carried_over_value), remainingLifeHalfYears: row.remaining_life_half_years },
    importCandidateKey: row.import_candidate_key,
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

  async createTakenOver(input: NewTakenOverAsset): Promise<FixedAsset> {
    try {
      const row = await this.#db
        .insertInto('fixed_asset')
        .values({
          id: input.id,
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
          journal_entry_id: input.journalEntryId,
          carried_over_on: input.carriedOverOn,
          carried_over_value: input.carriedOverValue,
          remaining_life_half_years: input.remainingLifeHalfYears,
          import_candidate_key: input.importCandidateKey,
          // the state follows the entry; a remaining value of 0 has none and is active (fully depreciated, still used)
          state:
            input.journalEntryId === null
              ? 'active'
              : sql<'draft' | 'active'>`(SELECT CASE WHEN e.status = 'posted' THEN 'active' ELSE 'draft' END FROM journal_entry e WHERE e.id = ${input.journalEntryId})`,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toAsset(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async voidWithoutEntry(id: string): Promise<FixedAsset> {
    try {
      const row = await this.#db.updateTable('fixed_asset').set({ state: 'void' }).where('id', '=', id).where('journal_entry_id', 'is', null).returningAll().executeTakeFirstOrThrow();
      return toAsset(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async supplierOfContact(contactId: string): Promise<AssetSupplier | undefined> {
    const result = await sql<{ name: string; address: string | null }>`
      SELECT name,
             NULLIF(left(concat_ws(', ', address_line1, address_line2, NULLIF(concat_ws(' ', postal_code, city), ''), country), 300), '') AS address
        FROM contact WHERE id = ${contactId}`.execute(this.#db);
    const row = result.rows[0];
    return row === undefined ? undefined : { name: row.name, address: row.address };
  }

  async candidates(): Promise<readonly AssetCandidateRow[]> {
    // The receipts the import brought in as booked (status imported: a closed year) with a position the old system marked as an asset.
    const result = await sql<{ source_system: string; source_id: string; receipt_id: string; position: number; description: string; net: string | number; currency: string | null; issue_date: string | null; supplier_name: string | null; document_number: string | null }>`
      SELECT x.source_system, x.source_id, l.receipt_id, l.position, l.description, l.net, r.currency, r.issue_date::text AS issue_date, r.supplier_name, r.document_number
        FROM receipt_line l
        JOIN receipt r ON r.organization_id = l.organization_id AND r.id = l.receipt_id
        JOIN external_reference x ON x.organization_id = r.organization_id AND x.target_type = 'receipt' AND x.target_id = r.id AND x.source_kind = 'voucher'
       WHERE l.imported_asset AND r.status = 'imported'
       ORDER BY r.issue_date, x.source_id, l.position`.execute(this.#db);
    const details = await this.candidateDetails(result.rows.map((row) => `${row.source_system}:${row.source_id}:${row.position}`));
    return result.rows.map((row) => ({
      oldSystem: details.get(`${row.source_system}:${row.source_id}:${row.position}`) ?? null,
      key: `${row.source_system}:${row.source_id}:${row.position}`,
      receiptId: row.receipt_id,
      position: row.position,
      description: row.description,
      net: parseSafeInteger(row.net),
      currency: row.currency,
      date: row.issue_date,
      supplierName: row.supplier_name,
      documentNumber: row.document_number,
    }));
  }

  async candidateDetails(keys: readonly string[]): Promise<ReadonlyMap<string, AssetOldSystemDetails>> {
    if (keys.length === 0) return new Map();
    const result = await sql<{ candidate_key: string; designation: string | null; asset_number: string | null; acquisition_date: string | null; cost: string | number | null; useful_life_years: number | null; sale_date: string | null; remaining_value: string | number | null }>`
      SELECT candidate_key, designation, asset_number, acquisition_date::text AS acquisition_date, cost, useful_life_years, sale_date::text AS sale_date, remaining_value
        FROM asset_candidate_detail WHERE candidate_key = ANY(${[...keys]}::text[])`.execute(this.#db);
    return new Map(
      result.rows.map((row) => [
        row.candidate_key,
        {
          designation: row.designation,
          assetNumber: row.asset_number,
          acquisitionDate: row.acquisition_date,
          cost: row.cost === null ? null : parseSafeInteger(row.cost),
          usefulLifeYears: row.useful_life_years,
          saleDate: row.sale_date,
          remainingValue: row.remaining_value === null ? null : parseSafeInteger(row.remaining_value),
        },
      ]),
    );
  }

  async saveCandidateDetails(key: string, details: AssetOldSystemDetails): Promise<void> {
    const values = {
      designation: details.designation,
      asset_number: details.assetNumber,
      acquisition_date: details.acquisitionDate,
      cost: details.cost,
      useful_life_years: details.usefulLifeYears,
      sale_date: details.saleDate,
      remaining_value: details.remainingValue,
    };
    await this.#db
      .insertInto('asset_candidate_detail')
      .values({ organization_id: this.#organizationId, candidate_key: key, ...values })
      .onConflict((conflict) => conflict.columns(['organization_id', 'candidate_key']).doUpdateSet({ ...values, updated_at: sql<Date>`now()`, updated_by_actor_type: sql<string>`app_actor_type()`, updated_by_actor_id: sql<string>`app_actor_id()` }))
      .execute();
  }

  async dismissedCandidates(): Promise<ReadonlySet<string>> {
    const rows = await this.#db.selectFrom('asset_candidate_dismissal').select('candidate_key').execute();
    return new Set(rows.map((row) => row.candidate_key));
  }

  async dismissCandidate(key: string): Promise<void> {
    await this.#db.insertInto('asset_candidate_dismissal').values({ organization_id: this.#organizationId, candidate_key: key }).onConflict((conflict) => conflict.doNothing()).execute();
  }

  async undismissCandidate(key: string): Promise<void> {
    await this.#db.deleteFrom('asset_candidate_dismissal').where('candidate_key', '=', key).execute();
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
    return result.rows.map((row) => ({ assetId: row.asset_id, entryId: row.entry_id, entryDate: row.entry_date, sequenceNo: parseSafeInteger(row.sequence_no), amount: parseSafeInteger(row.amount) }));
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

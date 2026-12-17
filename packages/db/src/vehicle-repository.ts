import { LedgerError, type NewVehicle, type Vehicle, type VehicleRepository } from '@marie/ledger';
import { type Kysely, type Selectable } from 'kysely';
import { translateDbError } from './errors.js';
import type { Database, VehicleTable } from './schema.js';

function toVehicle(row: Selectable<VehicleTable>): Vehicle {
  return { id: row.id, name: row.name, kind: row.kind, acquisitionCostGross: row.acquisition_cost_gross, from: row.used_from, until: row.used_until, createdAt: row.created_at.toISOString() };
}

/** The vehicles of the organization (ADR-0038, section 8) inside one transaction. Row-level security scopes every query to the tenant. */
export class PgVehicleRepository implements VehicleRepository {
  readonly #db: Kysely<Database>;
  readonly #organizationId: string;

  constructor(db: Kysely<Database>, organizationId: string) {
    this.#db = db;
    this.#organizationId = organizationId;
  }

  async list(): Promise<readonly Vehicle[]> {
    return (await this.#db.selectFrom('vehicle').selectAll().orderBy('used_from').orderBy('name').orderBy('id').execute()).map(toVehicle);
  }

  async get(id: string): Promise<Vehicle | undefined> {
    const row = await this.#db.selectFrom('vehicle').selectAll().where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : toVehicle(row);
  }

  async insert(input: NewVehicle): Promise<Vehicle> {
    try {
      const row = await this.#db
        .insertInto('vehicle')
        .values({ organization_id: this.#organizationId, name: input.name, kind: input.kind, acquisition_cost_gross: input.acquisitionCostGross, used_from: input.from, used_until: input.until })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toVehicle(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async update(id: string, changes: NewVehicle): Promise<Vehicle> {
    try {
      const row = await this.#db
        .updateTable('vehicle')
        .set({ name: changes.name, kind: changes.kind, acquisition_cost_gross: changes.acquisitionCostGross, used_from: changes.from, used_until: changes.until })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) throw new LedgerError('vehicle_not_found', `There is no vehicle ${id}.`);
      return toVehicle(row);
    } catch (error) {
      throw translateDbError(error);
    }
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.#db.deleteFrom('vehicle').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}

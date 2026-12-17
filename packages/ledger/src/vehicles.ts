/**
 * Vehicles of the organization (ADR-0038, section 8; term Vehicle in CONTEXT.md). A vehicle is a fact: a name, a kind (passenger car, zero-emission, light
 * truck, motorcycle) and the period it was used (`from`, `until`, both inclusive; `until` null: still in use). The kind decides whether input tax on the
 * costs of the vehicle may be deducted; the country module knows how. Today only the import reads the list, to propose a tax code for the combinations of
 * its account mapping. There is no link to the asset register.
 *
 * Scopes: `ledger:read` (the import reads them), `ledger:write`.
 */
import { defineCommand, storeKey, type CommandRegistry, type HandlerContext } from '@marie/core';
import { z } from 'zod';
import { LedgerError } from './repository.js';

export const VEHICLE_KIND_VALUES = ['passenger_car', 'zero_emission', 'light_truck', 'motorcycle'] as const;
export type VehicleKindName = (typeof VEHICLE_KIND_VALUES)[number];

/**
 * Where the stated acquisition cost of a vehicle lies against the limits of its country (the country module decides; the codes are generic):
 * `not_stated` (no cost, the limits could not be checked), `full` (full deduction), `self_supply` (deductible, but self-supply tax is due on the part above
 * a first limit, which MARIE does not book), `none` (no input tax deduction).
 */
export const VEHICLE_COST_BANDS = ['not_stated', 'full', 'self_supply', 'none'] as const;
export type VehicleCostBand = (typeof VEHICLE_COST_BANDS)[number];

/** What the country says about the cost of a vehicle of a kind: its band, or null when the cost does not matter for that kind. */
export type VehicleCostBandOf = (kind: VehicleKindName, acquisitionCostGross: number | null) => VehicleCostBand | null;

export interface Vehicle {
  readonly id: string;
  readonly name: string;
  readonly kind: VehicleKindName;
  /** Acquisition cost, gross (including VAT), in cents of the base currency; null: not stated. */
  readonly acquisitionCostGross: number | null;
  /** Inclusive. */
  readonly from: string;
  /** Inclusive; null: still in use. */
  readonly until: string | null;
  readonly createdAt: string;
}

export interface NewVehicle {
  readonly name: string;
  readonly kind: VehicleKindName;
  readonly acquisitionCostGross: number | null;
  readonly from: string;
  readonly until: string | null;
}

/** Transaction-scoped repository of the vehicles of the organization of the unit of work. */
export interface VehicleRepository {
  /** Oldest `from` first, then by name. */
  list(): Promise<readonly Vehicle[]>;
  get(id: string): Promise<Vehicle | undefined>;
  insert(input: NewVehicle): Promise<Vehicle>;
  update(id: string, changes: NewVehicle): Promise<Vehicle>;
  /** `false`: there was no such vehicle. */
  delete(id: string): Promise<boolean>;
}

export const VEHICLE_STORE = storeKey<VehicleRepository>('vehicle');

const byPeriod = (a: Vehicle, b: Vehicle): number => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1);

/** Repository over an array, for fast tests. */
export class InMemoryVehicleRepository implements VehicleRepository {
  readonly #vehicles = new Map<string, Vehicle>();

  async list(): Promise<readonly Vehicle[]> {
    return [...this.#vehicles.values()].sort(byPeriod);
  }

  async get(id: string): Promise<Vehicle | undefined> {
    return this.#vehicles.get(id);
  }

  async insert(input: NewVehicle): Promise<Vehicle> {
    const created: Vehicle = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    this.#vehicles.set(created.id, created);
    return created;
  }

  async update(id: string, changes: NewVehicle): Promise<Vehicle> {
    const found = this.#vehicles.get(id);
    if (found === undefined) throw new LedgerError('vehicle_not_found', `There is no vehicle ${id}.`);
    const updated: Vehicle = { ...found, ...changes };
    this.#vehicles.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    return this.#vehicles.delete(id);
  }
}

const id = z.uuid();
const isoDate = z.iso.date();
const kind = z.enum(VEHICLE_KIND_VALUES);

const cost = z.number().int().positive();

export const vehicleOutput = z.object({ id, name: z.string(), kind, acquisitionCostGross: cost.nullable(), from: isoDate, until: isoDate.nullable(), createdAt: z.string() });
const listedVehicle = vehicleOutput.extend({ costBand: z.enum(VEHICLE_COST_BANDS).nullable() });

/** The checks of a vehicle: a name, and an end that is not before the start. */
export function checkedVehicle(input: NewVehicle): NewVehicle {
  const name = input.name.trim();
  if (name === '') throw new LedgerError('vehicle_name_empty', 'A vehicle needs a name, for example the make and model or the number plate.');
  if (input.acquisitionCostGross !== null && !(Number.isInteger(input.acquisitionCostGross) && input.acquisitionCostGross > 0)) {
    throw new LedgerError('vehicle_cost_invalid', 'The acquisition cost must be a positive whole number of cents (gross, including VAT). Leave it empty when it is not known.');
  }
  if (input.until !== null && input.until < input.from) {
    throw new LedgerError('vehicle_period_invalid', `The vehicle is used until ${input.until}, which is before it starts (${input.from}). Leave "until" empty for a vehicle still in use.`);
  }
  return { ...input, name };
}

function repository(context: HandlerContext): VehicleRepository {
  return context.tx.get(VEHICLE_STORE);
}

export function registerVehicleCommands(registry: CommandRegistry, costBandOf: VehicleCostBandOf = () => null): void {
  registry.register(
    defineCommand({
      name: 'vehicle.list',
      description:
        'The vehicles of the organization: name, kind (passenger_car, zero_emission, light_truck, motorcycle) and the period of use (from, until; until null: still in use). ' +
        'acquisitionCostGross is the acquisition cost including VAT in cents (null: not stated); costBand says where it lies against the limits of the country for a zero-emission vehicle (not_stated, full, self_supply, none; null for other kinds). ' +
        'The kind decides whether input tax on the costs of the vehicle may be deducted. Today the import uses them to propose the tax code of vehicle accounts. Read-only.',
      input: z.object({}),
      output: z.object({ vehicles: z.array(listedVehicle) }),
      scope: 'ledger:read',
      risk: 'read',
      handler: async (_input, context) => ({
        vehicles: (await repository(context).list()).map((vehicle) => listedVehicle.parse({ ...vehicle, costBand: costBandOf(vehicle.kind, vehicle.acquisitionCostGross) })),
      }),
    }),
  );

  registry.register(
    defineCommand({
      name: 'vehicle.create',
      description:
        'Add a vehicle of the organization: a name, its kind (passenger_car: Personenkraftwagen or Kombinationskraftwagen with CO2 emissions; zero_emission: 0 g CO2/km; light_truck: Kleinlastkraftwagen or Kleinbus; motorcycle) ' +
        'and the first day of use (from); until is the last day (empty: still in use). acquisitionCostGross (optional, cents, positive) is the acquisition cost including VAT: for a zero-emission vehicle the country has limits by it. The kind decides whether input tax on the costs of the vehicle may be deducted; nothing is booked.',
      input: z.object({ name: z.string().max(200), kind, from: isoDate, until: isoDate.nullable().optional(), acquisitionCostGross: cost.nullable().optional() }),
      output: z.object({ vehicle: vehicleOutput }),
      scope: 'ledger:write',
      // Changes no booking; delete it again.
      risk: 'draft',
      inverse: 'vehicle.delete',
      handler: async (input, context) => {
        const checked = checkedVehicle({ name: input.name, kind: input.kind, acquisitionCostGross: input.acquisitionCostGross ?? null, from: input.from, until: input.until ?? null });
        return { vehicle: vehicleOutput.parse(await repository(context).insert(checked)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vehicle.update',
      description: 'Change a vehicle: name, kind, acquisitionCostGross (cents including VAT; null clears it), from, until (null: still in use). What is left out stays.',
      input: z.object({ id, name: z.string().max(200).optional(), kind: kind.optional(), acquisitionCostGross: cost.nullable().optional(), from: isoDate.optional(), until: isoDate.nullable().optional() }),
      output: z.object({ vehicle: vehicleOutput }),
      scope: 'ledger:write',
      risk: 'draft',
      inverse: 'vehicle.update',
      handler: async (input, context) => {
        const repo = repository(context);
        const current = await repo.get(input.id);
        if (current === undefined) throw new LedgerError('vehicle_not_found', `There is no vehicle ${input.id}. List the vehicles with vehicle.list.`);
        const checked = checkedVehicle({
          name: input.name ?? current.name,
          kind: input.kind ?? current.kind,
          acquisitionCostGross: input.acquisitionCostGross === undefined ? current.acquisitionCostGross : input.acquisitionCostGross,
          from: input.from ?? current.from,
          until: input.until === undefined ? current.until : input.until,
        });
        return { vehicle: vehicleOutput.parse(await repo.update(input.id, checked)) };
      },
    }),
  );

  registry.register(
    defineCommand({
      name: 'vehicle.delete',
      description: 'Delete a vehicle. Nothing is booked from it; the proposals of the import that used it are computed again.',
      input: z.object({ id }),
      output: z.object({ deleted: z.literal(true) }),
      scope: 'ledger:write',
      // Add it again with vehicle.create.
      risk: 'draft',
      inverse: 'vehicle.create',
      handler: async (input, context) => {
        if (!(await repository(context).delete(input.id))) throw new LedgerError('vehicle_not_found', `There is no vehicle ${input.id}. List the vehicles with vehicle.list.`);
        return { deleted: true as const };
      },
    }),
  );
}

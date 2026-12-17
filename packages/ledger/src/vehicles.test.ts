import { CommandExecutor, CommandRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type UnitOfWork } from '@marie/core';
import { describe, expect, it } from 'vitest';
import { InMemoryVehicleRepository, registerVehicleCommands, VEHICLE_STORE, type VehicleCostBandOf } from './vehicles.js';

const ORG = '0198f0a0-0000-7000-8000-0000000000aa';
const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['ledger:read', 'ledger:write']) };

function setup(costBandOf?: VehicleCostBandOf) {
  const vehicles = new InMemoryVehicleRepository();
  const unitOfWork: UnitOfWork = {
    run: (_context, work) => work({ audit: new InMemoryAuditLog(), pending: new InMemoryPendingActionStore(), tx: new StoreRegistryHandle([[VEHICLE_STORE, vehicles]]), newId: () => crypto.randomUUID(), actAs: () => undefined }),
  };
  const registry = new CommandRegistry();
  registerVehicleCommands(registry, costBandOf);
  const executor = new CommandExecutor({ registry, unitOfWork });
  const run = async (name: string, input: unknown) => executor.execute(name, input, { actor: user, channel: 'api', organizationId: ORG, now: new Date('2026-12-18T10:00:00Z') });
  const ok = async (name: string, input: unknown): Promise<Record<string, any>> => {
    const result = await run(name, input);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  return { run, ok };
}

describe('the acquisition cost of a vehicle', () => {
  it('is stored on create, changed and cleared by update, and left alone when left out', async () => {
    const { ok } = setup();
    const created = (await ok('vehicle.create', { name: 'Tesla', kind: 'zero_emission', from: '2025-01-01', acquisitionCostGross: 4_500_000 }))['vehicle'];
    expect(created.acquisitionCostGross).toBe(4_500_000);
    expect((await ok('vehicle.update', { id: created.id, name: 'Tesla 3' }))['vehicle'].acquisitionCostGross).toBe(4_500_000);
    expect((await ok('vehicle.update', { id: created.id, acquisitionCostGross: 3_900_000 }))['vehicle'].acquisitionCostGross).toBe(3_900_000);
    expect((await ok('vehicle.update', { id: created.id, acquisitionCostGross: null }))['vehicle'].acquisitionCostGross).toBeNull();
    const plain = (await ok('vehicle.create', { name: 'Kombi', kind: 'passenger_car', from: '2025-01-01' }))['vehicle'];
    expect(plain.acquisitionCostGross).toBeNull();
  });

  it('refuses zero, a negative amount and a fraction', async () => {
    const { run, ok } = setup();
    for (const bad of [0, -100, 10.5]) {
      expect((await run('vehicle.create', { name: 'X', kind: 'zero_emission', from: '2025-01-01', acquisitionCostGross: bad })).status).toBe('rejected');
    }
    const made = (await ok('vehicle.create', { name: 'X', kind: 'zero_emission', from: '2025-01-01' }))['vehicle'];
    expect((await run('vehicle.update', { id: made.id, acquisitionCostGross: 0 })).status).toBe('rejected');
  });

  it('lists the band the country gives (null without a country)', async () => {
    const without = setup();
    await without.ok('vehicle.create', { name: 'A', kind: 'zero_emission', from: '2025-01-01', acquisitionCostGross: 1000 });
    expect((await without.ok('vehicle.list', {}))['vehicles'][0].costBand).toBeNull();
    const withBands = setup((kind, cost) => (kind === 'zero_emission' ? (cost === null ? 'not_stated' : cost > 100 ? 'none' : 'full') : null));
    await withBands.ok('vehicle.create', { name: 'A', kind: 'zero_emission', from: '2025-01-01', acquisitionCostGross: 1000 });
    await withBands.ok('vehicle.create', { name: 'B', kind: 'passenger_car', from: '2025-02-01' });
    expect((await withBands.ok('vehicle.list', {}))['vehicles'].map((vehicle: any) => vehicle.costBand)).toEqual(['none', null]);
  });
});

/** The vehicles of an organization on PostgreSQL (ADR-0038, section 8): the commands, the checks and the tenant boundary. */
import { CommandExecutor, CommandRegistry, type Actor, type CommandContext } from '@marie/core';
import { registerVehicleCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

type Org = { id: string; user: string };

describe.skipIf(!databaseTestsEnabled)('vehicles on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;

  const scopes = new Set(['ledger:read', 'ledger:write']);
  const ctx = (org: Org): CommandContext => ({ actor: { type: 'user', id: org.user, scopes } satisfies Actor, channel: 'api', organizationId: org.id, now: new Date('2026-12-07T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result as Record<string, any>;
  };
  const newOrg = async (name: string): Promise<Org> => {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
    return { id: created.organizationId, user: created.ownerUserId };
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const registry = new CommandRegistry();
    registerVehicleCommands(registry);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, []) });
  });
  afterAll(async () => {
    await t.drop();
  });

  it('creates, lists in order of use, changes and deletes a vehicle', async () => {
    const org = await newOrg('vehicles-a');
    const late = (await run(org, 'vehicle.create', { name: '  Transporter ', kind: 'light_truck', from: '2026-03-01' }))['vehicle'];
    const early = (await run(org, 'vehicle.create', { name: 'Kombi', kind: 'passenger_car', from: '2024-01-01', until: '2025-12-31' }))['vehicle'];
    expect(late).toMatchObject({ name: 'Transporter', kind: 'light_truck', from: '2026-03-01', until: null });
    expect((await run(org, 'vehicle.list', {}))['vehicles'].map((vehicle: any) => vehicle.name)).toEqual(['Kombi', 'Transporter']);
    const changed = (await run(org, 'vehicle.update', { id: early.id, kind: 'zero_emission', until: null }))['vehicle'];
    expect(changed).toMatchObject({ name: 'Kombi', kind: 'zero_emission', from: '2024-01-01', until: null });
    await run(org, 'vehicle.delete', { id: late.id });
    expect((await run(org, 'vehicle.list', {}))['vehicles']).toHaveLength(1);
  });

  it('stores, changes and clears the acquisition cost, and refuses zero', async () => {
    const org = await newOrg('vehicles-e');
    const car = (await run(org, 'vehicle.create', { name: 'Tesla', kind: 'zero_emission', from: '2025-01-01', acquisitionCostGross: 4_500_000 }))['vehicle'];
    expect(car.acquisitionCostGross).toBe(4_500_000);
    expect((await run(org, 'vehicle.list', {}))['vehicles'][0]).toMatchObject({ acquisitionCostGross: 4_500_000, costBand: null });
    expect((await run(org, 'vehicle.update', { id: car.id, name: 'Tesla 3' }))['vehicle'].acquisitionCostGross).toBe(4_500_000);
    expect((await run(org, 'vehicle.update', { id: car.id, acquisitionCostGross: null }))['vehicle'].acquisitionCostGross).toBeNull();
    expect((await refused(org, 'vehicle.create', { name: 'Zero', kind: 'zero_emission', from: '2025-01-01', acquisitionCostGross: 0 })).status).toBe('rejected');
    expect((await refused(org, 'vehicle.update', { id: car.id, acquisitionCostGross: -5 })).status).toBe('rejected');
  });

  it('refuses an empty name, an end before the start and an unknown vehicle', async () => {
    const org = await newOrg('vehicles-b');
    expect(JSON.stringify(await refused(org, 'vehicle.create', { name: '   ', kind: 'motorcycle', from: '2026-01-01' }))).toContain('vehicle_name_empty');
    expect(JSON.stringify(await refused(org, 'vehicle.create', { name: 'Bike', kind: 'motorcycle', from: '2026-02-01', until: '2026-01-31' }))).toContain('vehicle_period_invalid');
    const bike = (await run(org, 'vehicle.create', { name: 'Bike', kind: 'motorcycle', from: '2026-02-01' }))['vehicle'];
    expect(JSON.stringify(await refused(org, 'vehicle.update', { id: bike.id, until: '2026-01-01' }))).toContain('vehicle_period_invalid');
    expect(JSON.stringify(await refused(org, 'vehicle.delete', { id: '0198f0a0-0000-7000-8000-000000000000' }))).toContain('vehicle_not_found');
  });

  it('keeps the vehicles of one organization from another', async () => {
    const one = await newOrg('vehicles-c');
    const two = await newOrg('vehicles-d');
    const mine = (await run(one, 'vehicle.create', { name: 'Mine', kind: 'passenger_car', from: '2026-01-01' }))['vehicle'];
    expect((await run(two, 'vehicle.list', {}))['vehicles']).toEqual([]);
    expect(JSON.stringify(await refused(two, 'vehicle.update', { id: mine.id, name: 'Taken' }))).toContain('vehicle_not_found');
    expect(JSON.stringify(await refused(two, 'vehicle.delete', { id: mine.id }))).toContain('vehicle_not_found');
    expect((await run(one, 'vehicle.list', {}))['vehicles']).toHaveLength(1);
  });
});

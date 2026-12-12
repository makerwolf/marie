import { CommandRegistry, DomainError, type CountryRegistry, type HandlerContext } from '@marie/core';
import { describe, expect, it } from 'vitest';
import { registerHandoverCommands } from './commands.js';
import { HandoverSlots } from './limit.js';

describe('the places for handover plans', () => {
  it('refuses a call when all places are taken and frees a place once, however often it is released', () => {
    const slots = new HandoverSlots(2);
    const first = slots.tryAcquire();
    const second = slots.tryAcquire();
    expect(slots.tryAcquire()).toBeUndefined();
    first?.();
    first?.();
    expect(slots.active).toBe(1);
    expect(slots.tryAcquire()).toBeDefined();
    second?.();
  });

  it('makes handover.preview refuse with handover_busy before it reads anything', async () => {
    const slots = new HandoverSlots(1);
    slots.tryAcquire();
    const registry = new CommandRegistry();
    registerHandoverCommands(registry, {} as CountryRegistry, { slots });
    const command = registry.get('handover.preview');
    await expect(command?.handler({ from: '2026-01-01', to: '2026-12-31' }, {} as HandlerContext)).rejects.toMatchObject({ code: 'handover_busy' });
    await expect(command?.handler({ from: '2026-01-01', to: '2026-12-31' }, {} as HandlerContext)).rejects.toBeInstanceOf(DomainError);
  });
});

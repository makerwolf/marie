import { describe, expect, it } from 'vitest';
import { gatedProviderCalls, startBankFetch, yaxiConnectionFactory } from './bank-connection.js';
import { ExternalCallGate } from './external-calls.js';

describe('the bank fetch of the installation (ADR-0032)', () => {
  it('names the environment and says the key is per organization', () => {
    expect(startBankFetch({ state: 'ready', environment: 'production', ignoredVariables: [] })).toMatchObject({
      setup: { environment: 'production' },
      warning: false,
      line: 'Bank fetch: YAXI key per organization (settings); environment production',
    });
    expect(startBankFetch({ state: 'ready', environment: 'integration', ignoredVariables: [] }).line).toBe('Bank fetch: YAXI key per organization (settings); environment integration');
  });

  it('warns for a setting that cannot be used, with its reason, and leaves the fetch off', () => {
    const start = startBankFetch({ state: 'invalid', reason: 'MARIE_YAXI_ENVIRONMENT is not known.', ignoredVariables: [] });
    expect(start).toMatchObject({ setup: undefined, warning: true });
    expect(start.line).toContain('MARIE_YAXI_ENVIRONMENT');
  });

  it('hands the names of the ignored variables on, never a value', () => {
    const start = startBankFetch({ state: 'ready', environment: 'production', ignoredVariables: ['MARIE_YAXI_SECRET'] });
    expect(start.ignoredVariables).toEqual(['MARIE_YAXI_SECRET']);
  });

  it('builds the adapter for a key once, by key id and secret, and builds another one for another secret', () => {
    const secret = Buffer.from('a-secret-that-must-not-be-printed').toString('base64');
    const created: Array<{ keyId: string; environment: string }> = [];
    const factory = yaxiConnectionFactory('integration', ((input: { keyId: string; environment: string }) => {
      created.push({ keyId: input.keyId, environment: input.environment });
      return { id: created.length } as never;
    }) as never);
    const first = factory({ keyId: 'key-1', secret });
    expect(factory({ keyId: 'key-1', secret })).toBe(first);
    expect(factory({ keyId: 'key-1', secret: Buffer.from('another').toString('base64') })).not.toBe(first);
    expect(factory({ keyId: 'key-2', secret })).not.toBe(first);
    expect(created).toEqual([
      { keyId: 'key-1', environment: 'integration' },
      { keyId: 'key-1', environment: 'integration' },
      { keyId: 'key-2', environment: 'integration' },
    ]);
  });

  it('shares the slots of the gate: a call gets busy when they are taken', async () => {
    const gate = new ExternalCallGate(1);
    const runner = gatedProviderCalls(gate);
    let release: () => void = () => undefined;
    const first = runner.run(() => new Promise<void>((resolve) => (release = resolve)));
    await expect(runner.run(async () => 'second')).rejects.toMatchObject({ code: 'busy' });
    release();
    await first;
    await expect(runner.run(async () => 'now free')).resolves.toBe('now free');
  });
});

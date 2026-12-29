import { describe, expect, it } from 'vitest';
import { ersteConnectionFactory, gatedProviderCalls, startBankFetch, yaxiCheckFactory, yaxiConnectionFactory, yaxiFailureLine } from './bank-connection.js';
import { ExternalCallGate } from './external-calls.js';

describe('the bank fetch of the installation (ADR-0032)', () => {
  it('names the environment and says the key is per organization', () => {
    expect(startBankFetch({ state: 'ready', environment: 'production', ignoredVariables: [] })).toMatchObject({
      setup: { environment: 'production' },
      warning: false,
      line: 'Bank fetch: YAXI key or Erste Connect credentials per organization (settings); YAXI environment production',
    });
    expect(startBankFetch({ state: 'ready', environment: 'integration', ignoredVariables: [] }).line).toBe('Bank fetch: YAXI key or Erste Connect credentials per organization (settings); YAXI environment integration');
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

  it('keeps one adapter per organization: a new key takes the slot, and a key that is only checked is never kept', () => {
    const secret = Buffer.from('a-secret').toString('base64');
    let made = 0;
    const create = ((): never => ({ id: ++made }) as never) as never;
    const factory = yaxiConnectionFactory('integration', create);
    const first = factory({ keyId: 'key-1', secret, organizationId: 'org-1' });
    expect(factory({ keyId: 'key-1', secret, organizationId: 'org-1' })).toBe(first);
    // many checks of wrong keys build adapters that nothing keeps
    const check = yaxiCheckFactory('integration', create);
    for (let index = 0; index < 100; index += 1) check({ keyId: `bad-${index}`, secret, organizationId: 'org-2' });
    expect(factory({ keyId: 'key-1', secret, organizationId: 'org-1' })).toBe(first);
    // a replaced key of the same organization takes over its slot (one slot, not two)
    const second = factory({ keyId: 'key-2', secret, organizationId: 'org-1' });
    expect(second).not.toBe(first);
    expect(factory({ keyId: 'key-2', secret, organizationId: 'org-1' })).toBe(second);
  });

  it('writes a failed call to YAXI as one line of fixed words and ids', () => {
    const failure = { step: 'confirm', reason: 'provider_error', error: 'ProviderErrorException', code: 'MAINTENANCE', ticketId: 't-1', traceId: 'ab01' } as const;
    expect(yaxiFailureLine(failure, 'org-1')).toBe('[bank-yaxi] organization org-1, confirm: ProviderErrorException MAINTENANCE (provider_error), ticket t-1, trace ab01');
    expect(yaxiFailureLine({ ...failure, code: null, traceId: null }, undefined)).toBe('[bank-yaxi] confirm: ProviderErrorException (provider_error), ticket t-1');
    // the factories hand the log to the adapter
    const lines: string[] = [];
    const create = ((input: { onFailure?: (told: typeof failure) => void }) => (input.onFailure?.(failure), {} as never)) as never;
    yaxiConnectionFactory('integration', create, (line) => void lines.push(line))({ keyId: 'k', secret: 'cw==', organizationId: 'org-1' });
    yaxiCheckFactory('integration', create, (line) => void lines.push(line))({ keyId: 'k', secret: 'cw==', organizationId: 'org-1' });
    expect(lines).toHaveLength(2);
  });

  it('has the diagnostic archive of a failed call kept, where the call has one and the server has a folder', () => {
    const failure = { step: 'confirm', reason: 'provider_error', error: 'ProviderErrorException', code: null, ticketId: 't-1', traceId: 'ab01' } as const;
    const archive = async (): Promise<string> => 'sealed';
    const create = ((input: { onFailure?: (told: typeof failure, archive: unknown) => void }) => (input.onFailure?.(failure, archive), input.onFailure?.(failure, null), {} as never)) as never;
    const kept: unknown[][] = [];
    const lines: string[] = [];
    const archives = { keep: async (...told: unknown[]) => void kept.push(told) } as never;
    yaxiConnectionFactory('integration', create, (line) => void lines.push(line), archives)({ keyId: 'k', secret: 'cw==', organizationId: 'org-1' });
    expect(kept).toEqual([['t-1', 'org-1', archive]]);
    expect(lines).toHaveLength(2);
    yaxiConnectionFactory('integration', create, (line) => void lines.push(line))({ keyId: 'k', secret: 'cw==', organizationId: 'org-1' });
    expect(lines).toHaveLength(4);
  });

  it('offers Erste Connect and keeps one adapter per organization while its credentials stay the same (ADR-0077)', () => {
    expect(startBankFetch({ state: 'ready', environment: 'production', ignoredVariables: [] }).setup?.ersteConnect).toBeDefined();
    let made = 0;
    const factory = ersteConnectionFactory((() => ({ id: ++made })) as never);
    const credentials = { environment: 'sandbox', clientId: 'c', clientSecret: 's', apiKey: 'k', certificate: 'one', privateKey: 'p', walletId: 'w', walletSecret: 'ws' } as const;
    const first = factory(credentials, 'org-1');
    expect(factory({ ...credentials }, 'org-1')).toBe(first);
    expect(factory(credentials, 'org-2')).not.toBe(first);
    expect(factory({ ...credentials, certificate: 'two' }, 'org-1')).not.toBe(first);
    expect(made).toBe(3);
  });

  it('passes the deadline signal of the gate to the call', async () => {
    const runner = gatedProviderCalls(new ExternalCallGate(1));
    await expect(runner.run(async (signal) => signal?.aborted)).resolves.toBe(false);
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

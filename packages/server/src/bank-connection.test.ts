import { describe, expect, it } from 'vitest';
import { gatedProviderCalls, startBankFetch } from './bank-connection.js';
import { ExternalCallGate } from './external-calls.js';

describe('the bank fetch of the installation (ADR-0032)', () => {
  it('stays off without the setting, and says so', () => {
    expect(startBankFetch({ state: 'off' })).toMatchObject({ connection: undefined, warning: false, line: expect.stringContaining('off') });
  });

  it('warns for a setting that cannot be used, with its reason', () => {
    const start = startBankFetch({ state: 'invalid', reason: 'MARIE_BANK_FETCH=yaxi needs MARIE_YAXI_KEY_ID.' });
    expect(start).toMatchObject({ connection: undefined, warning: true });
    expect(start.line).toContain('MARIE_YAXI_KEY_ID');
  });

  it('creates the provider from a key and names the state only, never the key id or the secret', () => {
    const secret = Buffer.from('a-secret-that-must-not-be-printed').toString('base64');
    for (const environment of ['production', 'integration'] as const) {
      const start = startBankFetch({ state: 'yaxi', keyId: 'key-id-that-must-not-be-printed', secret, environment });
      expect(start.connection).toBeDefined();
      expect(start.warning).toBe(false);
      expect(start.line).toContain('YAXI');
      expect(start.line).not.toContain('key-id-that-must-not-be-printed');
      expect(start.line).not.toContain(secret);
    }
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

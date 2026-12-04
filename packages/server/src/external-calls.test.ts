/** The gate for network calls inside a command's transaction: the cap, the immediate refusal, the freed slot, the deadline that aborts. */
import { describe, expect, it } from 'vitest';
import { ExternalCallError, ExternalCallGate, MAX_EXTERNAL_CALLS } from './external-calls.js';

const never = (): Promise<never> => new Promise<never>(() => undefined);
const codeOf = async (promise: Promise<unknown>): Promise<string | undefined> => promise.then(() => undefined, (error: unknown) => (error instanceof ExternalCallError ? error.code : `other: ${String(error)}`));

describe('the external call gate', () => {
  it('allows three calls at once for the process', () => {
    expect(MAX_EXTERNAL_CALLS).toBe(3);
  });

  it('refuses a call at once when every slot is taken, without waiting', async () => {
    const gate = new ExternalCallGate(2);
    const releases: (() => void)[] = [];
    const hold = () => gate.run(10_000, () => new Promise<void>((resolve) => releases.push(resolve)));
    const first = hold();
    const second = hold();
    expect(gate.active).toBe(2);
    const started = Date.now();
    expect(await codeOf(gate.run(10_000, async () => 'x'))).toBe('busy');
    expect(Date.now() - started).toBeLessThan(100);
    expect(gate.active).toBe(2);
    releases.forEach((release) => release());
    await Promise.all([first, second]);
    expect(gate.active).toBe(0);
  });

  it('frees the slot after a success, after a failure and after the deadline', async () => {
    const gate = new ExternalCallGate(1);
    expect(await gate.run(1000, async () => 'ok')).toBe('ok');
    expect(gate.active).toBe(0);
    await expect(gate.run(1000, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(gate.active).toBe(0);
    await expect(
      gate.run(1000, () => {
        throw new Error('sync boom');
      }),
    ).rejects.toThrow('sync boom');
    expect(gate.active).toBe(0);
    expect(await codeOf(gate.run(20, never))).toBe('deadline');
    expect(gate.active).toBe(0);
    expect(await gate.run(1000, async () => 'again')).toBe('again');
  });

  it('ends a call at the deadline and aborts its signal, even if the call never returns', async () => {
    const gate = new ExternalCallGate(1);
    let signal: AbortSignal | undefined;
    const started = Date.now();
    const code = await codeOf(
      gate.run(40, (s) => {
        signal = s;
        return never();
      }),
    );
    expect(code).toBe('deadline');
    expect(Date.now() - started).toBeLessThan(500);
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).toBeInstanceOf(ExternalCallError);
  });

  it('does not abort a call that finished in time, and ignores what a late call does', async () => {
    const gate = new ExternalCallGate(1);
    let signal: AbortSignal | undefined;
    await gate.run(1000, async (s) => {
      signal = s;
    });
    expect(signal?.aborted).toBe(false);
    await codeOf(gate.run(10, () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('late')), 40))));
    await new Promise((resolve) => setTimeout(resolve, 80)); // no unhandled rejection
    expect(gate.active).toBe(0);
  });
});

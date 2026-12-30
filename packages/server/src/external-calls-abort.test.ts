/** The calls to other servers that go through the gate close what they opened when the gate gives them up (the probe, the check of a provider, the model list of the calculator). */
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { CalculatorJob } from './calculator/job.js';
import type { ExternalCallGate } from './external-calls.js';
import { ExtractionJob } from './extraction-job.js';

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((done) => (server === undefined ? done() : server.close(() => done())));
  server = undefined;
});

/** A server that takes requests and never answers; counts those that the client closed. */
async function silent(): Promise<{ url: string; open: () => number; taken: () => number }> {
  let taken = 0;
  let closed = 0;
  server = createServer((_req, res) => {
    taken += 1;
    res.on('close', () => (closed += 1));
  });
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, open: () => taken - closed, taken: () => taken };
}

/** Gives every call up after a moment, long before the call's own timeout. */
const impatient = {
  run: async <T>(_deadlineMs: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 100);
    try {
      return await call(controller.signal);
    } finally {
      clearTimeout(timer);
    }
  },
} as ExternalCallGate;

describe('a call the gate gives up', () => {
  const closed = async (to: { open: () => number; taken: () => number }): Promise<void> => {
    expect(to.taken()).toBeGreaterThan(0);
    await expect.poll(to.open).toBe(0);
  };

  it('closes the probe of an Ollama', async () => {
    const to = await silent();
    expect(await new ExtractionJob({ gate: impatient, probeTimeoutMs: 60_000 }).probe(to.url)).toMatchObject({ status: 'failed', reason: 'timeout' });
    await closed(to);
  });

  it('closes the check of a provider', async () => {
    const to = await silent();
    const result = await new ExtractionJob({ gate: impatient }).checkProvider({ organizationId: 'org', url: `${to.url}/v1`, trustedNetwork: false, token: 't', model: 'm', reasoningEffort: null, preferredIds: [] });
    expect(result).toMatchObject({ status: 'failed', reason: 'timeout' });
    await closed(to);
  });

  it.each(['openai_compatible', 'ollama'] as const)('closes the model list of the calculator (%s)', async (provider) => {
    const to = await silent();
    const job = new CalculatorJob({ lane: { runFirst: () => undefined, stopped: false }, gate: impatient });
    const list = await job.models({ provider, url: provider === 'ollama' ? to.url : `${to.url}/v1`, network: 'loopback' } as never, undefined);
    expect(list).toMatchObject({ status: 'failed', reason: 'timeout' });
    await closed(to);
  });
});

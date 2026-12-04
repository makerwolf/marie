import { describe, expect, it, vi } from 'vitest';
import { BankFetchSchedule, isDue, SCHEDULE_ACTOR_ID, type ScheduledConnection } from './bank-fetch-schedule.js';

const at = (iso: string): Date => new Date(iso);
const entry = (over: Partial<ScheduledConnection> = {}): ScheduledConnection => ({
  organizationId: 'org-1',
  bankAccountId: 'acc-1',
  fetchedFrom: '2026-11-01',
  lastFetchAt: null,
  lastFetchResult: null,
  ...over,
});

describe('isDue', () => {
  const now = at('2026-12-05T12:00:00Z');

  it('is due when nothing was fetched yet, and right after a renewal', () => {
    expect(isDue(entry(), now)).toBe(true);
    expect(isDue(entry({ lastFetchAt: '2026-12-05T11:59:00Z', lastFetchResult: 'renewed' }), now)).toBe(true);
  });

  it('waits 12 hours after a fetch, whether it brought something or not', () => {
    for (const result of ['fetched', 'nothing_new']) {
      expect(isDue(entry({ lastFetchAt: '2026-12-05T00:00:01Z', lastFetchResult: result }), now), result).toBe(false);
      expect(isDue(entry({ lastFetchAt: '2026-12-05T00:00:00Z', lastFetchResult: result }), now), result).toBe(true);
    }
  });

  it('does not ask again before the next UTC day after limit_reached', () => {
    expect(isDue(entry({ lastFetchAt: '2026-12-05T01:00:00Z', lastFetchResult: 'limit_reached' }), at('2026-12-05T23:59:59Z'))).toBe(false);
    expect(isDue(entry({ lastFetchAt: '2026-12-05T23:50:00Z', lastFetchResult: 'limit_reached' }), at('2026-12-06T00:00:00Z'))).toBe(true);
  });

  it('retries after one hour after busy, deadline, provider_error and store_failed', () => {
    for (const result of ['busy', 'deadline', 'provider_error', 'store_failed']) {
      expect(isDue(entry({ lastFetchAt: '2026-12-05T11:00:01Z', lastFetchResult: result }), now), result).toBe(false);
      expect(isDue(entry({ lastFetchAt: '2026-12-05T11:00:00Z', lastFetchResult: result }), now), result).toBe(true);
    }
  });

  it('is not due while the first day of the fetch lies in the future', () => {
    expect(isDue(entry({ fetchedFrom: '2026-12-06' }), now)).toBe(false);
    expect(isDue(entry({ fetchedFrom: '2026-12-05' }), now)).toBe(true);
  });
});

function setup(entries: ScheduledConnection[]) {
  const calls: Array<{ name: string; input: unknown; actor: { type: string; id: string }; channel: string; organizationId: string }> = [];
  const lines: string[] = [];
  const answers = new Map<string, unknown>();
  const executor = {
    execute: vi.fn(async (name: string, input: unknown, context: { actor: { type: string; id: string }; channel: string; organizationId: string }) => {
      calls.push({ name, input, actor: { type: context.actor.type, id: context.actor.id }, channel: context.channel, organizationId: context.organizationId });
      const answer = answers.get((input as { bankAccountId: string }).bankAccountId);
      if (answer instanceof Error) throw answer;
      return answer ?? { status: 'executed', output: { status: 'nothing_new', failure: null }, auditSeq: 1 };
    }),
  };
  const clock = { now: at('2026-12-05T12:00:00Z') };
  const schedule = new BankFetchSchedule({ executor: executor as never, list: async () => entries, log: (line) => lines.push(line), clock: () => clock.now });
  return { schedule, calls, lines, answers, clock, executor };
}

describe('the scheduled fetch', () => {
  it('fetches the due connections one after the other as the system actor on the job channel', async () => {
    const env = setup([
      entry({ organizationId: 'org-1', bankAccountId: 'a' }),
      entry({ organizationId: 'org-2', bankAccountId: 'b', lastFetchAt: '2026-12-05T11:30:00Z', lastFetchResult: 'fetched' }),
      entry({ organizationId: 'org-3', bankAccountId: 'c', fetchedFrom: '2027-01-01' }),
      entry({ organizationId: 'org-4', bankAccountId: 'd', lastFetchAt: '2026-12-04T10:00:00Z', lastFetchResult: 'fetched' }),
    ]);
    await env.schedule.tick();
    expect(env.calls).toEqual([
      { name: 'bank_connection.fetch', input: { bankAccountId: 'a' }, actor: { type: 'system', id: SCHEDULE_ACTOR_ID }, channel: 'job', organizationId: 'org-1' },
      { name: 'bank_connection.fetch', input: { bankAccountId: 'd' }, actor: { type: 'system', id: SCHEDULE_ACTOR_ID }, channel: 'job', organizationId: 'org-4' },
    ]);
  });

  it('survives a fetch that throws and a refusal, goes on with the next and logs ids and codes only', async () => {
    const env = setup([entry({ bankAccountId: 'a' }), entry({ bankAccountId: 'b' }), entry({ bankAccountId: 'c' })]);
    env.answers.set('a', new Error('boom with AT611904300234573201 and a bank text'));
    env.answers.set('b', { status: 'rejected', reason: 'domain_error', code: 'bank_fetch_running' });
    env.answers.set('c', { status: 'executed', output: { status: 'failed', failure: { reason: 'limit_reached', message: 'text of the bank' } }, auditSeq: 2 });
    await env.schedule.tick();
    expect(env.calls.map((call) => call.input)).toEqual([{ bankAccountId: 'a' }, { bankAccountId: 'b' }, { bankAccountId: 'c' }]);
    expect(env.lines).toEqual([
      expect.stringContaining('bank account a: failed (unexpected error)'),
      expect.stringContaining('bank account b: refused (bank_fetch_running)'),
      expect.stringContaining('bank account c: failed (limit_reached)'),
    ]);
    const logged = env.lines.join('\n');
    expect(logged).not.toContain('AT61');
    expect(logged).not.toContain('text of the bank');
  });

  it('survives a list that cannot be read', async () => {
    const lines: string[] = [];
    const schedule = new BankFetchSchedule({ executor: { execute: vi.fn() } as never, list: async () => Promise.reject(new Error('database down')), log: (line) => lines.push(line) });
    await expect(schedule.tick()).resolves.toBeUndefined();
    expect(lines).toEqual(['[bank-fetch] the list of connections could not be read']);
  });

  it('does not run two looks at once', async () => {
    const env = setup([entry({ bankAccountId: 'a' })]);
    const first = env.schedule.tick();
    const second = env.schedule.tick();
    expect(second).toBe(first);
    await first;
    expect(env.calls).toHaveLength(1);
  });

  it('runs on its timer, then at the interval, and stops cleanly', async () => {
    vi.useFakeTimers();
    try {
      const entries = [entry({ bankAccountId: 'a' })];
      const calls: string[] = [];
      const executor = { execute: vi.fn(async (_name: string, input: unknown) => (calls.push((input as { bankAccountId: string }).bankAccountId), { status: 'executed', output: { status: 'fetched', failure: null }, auditSeq: 1 })) };
      let now = at('2026-12-05T12:00:00Z');
      const schedule = new BankFetchSchedule({ executor: executor as never, list: async () => entries, intervalMs: 1000, initialDelayMs: 500, clock: () => now });
      schedule.start();
      schedule.start();
      await vi.advanceTimersByTimeAsync(499);
      expect(calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toEqual(['a']);
      // the list as the database has it after that fetch: not due again within 12 hours, so the interval looks and fetches nothing
      entries[0] = entry({ bankAccountId: 'a', lastFetchAt: '2026-12-05T12:00:00Z', lastFetchResult: 'fetched' });
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toEqual(['a']);
      now = at('2026-12-06T00:00:00Z');
      await vi.advanceTimersByTimeAsync(1000);
      expect(calls).toEqual(['a', 'a']);
      await schedule.stop();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toEqual(['a', 'a']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops after the fetch that is running and starts no further one', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const calls: string[] = [];
    const executor = {
      execute: vi.fn(async (_name: string, input: unknown) => {
        calls.push((input as { bankAccountId: string }).bankAccountId);
        await gate;
        return { status: 'executed', output: { status: 'nothing_new', failure: null }, auditSeq: 1 };
      }),
    };
    const schedule = new BankFetchSchedule({ executor: executor as never, list: async () => [entry({ bankAccountId: 'a' }), entry({ bankAccountId: 'b' })] });
    const look = schedule.tick();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const stopped = schedule.stop();
    let done = false;
    void stopped.then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(done).toBe(false);
    release();
    await stopped;
    await look;
    expect(calls).toEqual(['a']);
  });
});

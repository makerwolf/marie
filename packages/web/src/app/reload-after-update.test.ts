import { describe, expect, it, vi } from 'vitest';
import { reloadOnceAfterUpdate } from './reload-after-update';

function environment(start: number) {
  const values = new Map<string, string>();
  let now = start;
  const env = {
    storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) },
    reload: vi.fn(),
    now: () => now,
  };
  return { env, advance: (ms: number) => (now += ms) };
}

describe('reloadOnceAfterUpdate', () => {
  it('reloads at the first failed load', () => {
    const { env } = environment(1_000_000);
    expect(reloadOnceAfterUpdate(env)).toBe(true);
    expect(env.reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload again within a minute', () => {
    const { env, advance } = environment(1_000_000);
    reloadOnceAfterUpdate(env);
    advance(30_000);
    expect(reloadOnceAfterUpdate(env)).toBe(false);
    expect(env.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads again after a later update', () => {
    const { env, advance } = environment(1_000_000);
    reloadOnceAfterUpdate(env);
    advance(61_000);
    expect(reloadOnceAfterUpdate(env)).toBe(true);
    expect(env.reload).toHaveBeenCalledTimes(2);
  });
});

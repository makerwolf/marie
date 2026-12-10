/** What a person sees before releasing an agent's `organization_profile.set`: the changed fields, old and new, and private IBANs only as a count. */
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, agent, context, run, setup, type Env } from './invoicing-setup.js';

const PRIVATE = 'AT611904300234573201';

describe('the preview of organization_profile.set', () => {
  let env: Env;
  beforeEach(async () => {
    env = setup();
    await run(env, 'organization_profile.set', PROFILE);
  });

  const held = async (change: Record<string, unknown>) => {
    const result = await env.executor.execute('organization_profile.set', { ...PROFILE, ...change }, context(agent, 'mcp'));
    expect(result).toMatchObject({ status: 'confirmation_required' });
    return (result as unknown as { preview: { wouldChange: { first: boolean; changes: { field: string; from: unknown; to: unknown }[]; privateIbans: { added: number; removed: number } } } }).preview.wouldChange;
  };

  it('names only the fields that change, with old and new value', async () => {
    const would = await held({ city: 'Graz', iban: 'AT483200000012345864', email: null });
    expect(would.first).toBe(false);
    expect(would.changes.map((change) => change.field).sort()).toEqual(['city', 'email', 'iban'].sort());
    expect(would.changes.find((change) => change.field === 'city')).toEqual({ field: 'city', from: PROFILE.city, to: 'Graz' });
    expect(would.privateIbans).toEqual({ added: 0, removed: 0 });
  });

  it('shows no change for the same profile', async () => {
    expect((await held({})).changes).toEqual([]);
  });

  it('counts private IBANs and never carries their text', async () => {
    const result = await env.executor.execute('organization_profile.set', { ...PROFILE, privateIbans: [PRIVATE] }, context(agent, 'mcp'));
    expect(JSON.stringify(result)).not.toContain(PRIVATE);
    expect((result as unknown as { preview: { wouldChange: { privateIbans: unknown } } }).preview.wouldChange.privateIbans).toEqual({ added: 1, removed: 0 });
  });

  it('is refused like the command when a private IBAN is invalid', async () => {
    const result = await env.executor.execute('organization_profile.set', { ...PROFILE, privateIbans: ['AT00 0000 0000 0000 0000'] }, context(agent, 'mcp'));
    expect(result).toMatchObject({ status: 'rejected', reason: 'preview_failed' });
  });
});

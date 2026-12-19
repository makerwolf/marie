/**
 * The second provider of the Belegerkennung, data model and commands (ADR-0063 section 5): the setting `openai_compatible`, the consent to one public host,
 * the sealed token, and what an agent cannot do. Over in-memory stores; no network, no provider.
 */
import type { Actor } from '@marie/core';
import { EXTRACTION_DESTINATIONS } from '@marie/receipts';
import { describe, expect, it } from 'vitest';
import { ORG, context, refused, run, setup, user, type Env } from './invoicing-setup.js';
import { HUMAN_ONLY_SCOPES } from '@marie/core';
import { OWNER_ONLY_SCOPES } from './web/catalog.js';

const TOKEN = 'hz-secret-token-0123456789';
const HETZNER = 'https://inference.hetzner.com/v1';
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['receipts:read', 'extraction_settings:write', 'extraction_provider:write']) };

const giveHetzner = (env: Env) => run(env, 'extraction_consent.give', { host: 'inference.hetzner.com', agreementConcluded: true });
const setHetzner = (env: Env, extra: Record<string, unknown> = {}) => run(env, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'zai-org/GLM-5.3-Flash', ...extra });

describe('a public OpenAI-compatible provider', () => {
  it('is refused without a consent, for a person and for an agent, and accepted with it', async () => {
    const env = setup();
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'zai-org/GLM-5.3-Flash' })).toMatchObject({ code: 'extraction_consent_needed' });
    // an agent is refused at once, before anything waits for a person
    const asAgent = await env.executor.execute('extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'm' }, context(agent));
    expect(asAgent).toMatchObject({ status: 'rejected', reason: 'preview_failed', code: 'extraction_consent_needed' });

    await giveHetzner(env);
    const set = await setHetzner(env, { reasoningEffort: 'low' });
    expect(set['current']).toEqual({ state: 'openai_compatible', url: HETZNER, model: 'zai-org/GLM-5.3-Flash', trustedNetwork: false, reasoningEffort: 'low' });
    // with a consent the agent's request waits for approval, as before
    expect(await env.executor.execute('extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'Qwen/Qwen4-35B-A3B', reasoningEffort: 'none' }, context(agent))).toMatchObject({ status: 'confirmation_required' });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'openai_compatible', url: HETZNER, reasoningEffort: 'low', onThisMachine: false });
  });

  it('needs https and a consent for exactly the host of the address', async () => {
    const env = setup();
    await giveHetzner(env);
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://inference.hetzner.com/v1', model: 'm' })).toMatchObject({ code: 'extraction_address_not_allowed' });
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'https://llm.example.com/v1', model: 'm' })).toMatchObject({ code: 'extraction_consent_needed' });
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'https://user:pw@inference.hetzner.com/v1', model: 'm' })).toMatchObject({ code: 'extraction_address_not_allowed' });
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: `${HETZNER}?x=1`, model: 'm' })).toMatchObject({ code: 'extraction_address_not_allowed' });
    // "my own network" does not turn a public provider into one
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'm', trustedNetwork: true })).toMatchObject({ code: 'extraction_address_not_allowed' });
    // the host is compared without case, port and path
    expect((await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'https://INFERENCE.hetzner.com:443/v1/', model: 'm' }))['current']).toMatchObject({ url: HETZNER });
    // a consent for another host replaces the first: the setting for the first host is refused again
    await run(env, 'extraction_consent.give', { host: 'llm.example.com', providerName: 'Example AG', country: 'CH', storageStatement: 'Nothing is stored.', agreementConcluded: true });
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'm' })).toMatchObject({ code: 'extraction_consent_needed' });
    expect((await run(env, 'extraction_settings.get', {}))['externalConsent']).toMatchObject({ host: 'llm.example.com', providerName: 'Example AG', country: 'CH' });
    expect(await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'https://llm.example.com/v1', model: 'm' })).toMatchObject({ current: { state: 'openai_compatible' } });
  });

  it('follows the rule of Ollama for loopback and private addresses: no consent, plain http, a statement for the network', async () => {
    const env = setup();
    const loopback = await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://127.0.0.1:8000/v1', model: 'local' });
    expect(loopback['current']).toEqual({ state: 'openai_compatible', url: 'http://127.0.0.1:8000/v1', model: 'local', trustedNetwork: false, reasoningEffort: null });
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://192.168.1.20:8000/v1', model: 'local' })).toMatchObject({ code: 'extraction_trust_needed' });
    const lan = await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://192.168.1.20:8000/v1', model: 'local', trustedNetwork: true });
    expect(lan['current']).toMatchObject({ trustedNetwork: true });
    // a name in the own network, by the person's statement
    expect((await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://gpu.lan:8000/v1', model: 'local', trustedNetwork: true }))['current']).toMatchObject({ trustedNetwork: true });
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://gpu.lan:8000/v1', model: 'local' })).toMatchObject({ code: 'extraction_address_not_allowed' });
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://127.0.0.1:8000/v1' })).toMatchObject({ code: 'invalid_input' });
    // the rules of ollama and off do not change
    expect(await refused(env, 'extraction_settings.set', { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'm', reasoningEffort: 'low' })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'extraction_settings.set', { state: 'off', reasoningEffort: 'low' })).toMatchObject({ code: 'invalid_input' });
  });

  it('stores the facts of a known host from MARIE\'s table, whatever the input says, and the facts of an unknown host from the input', async () => {
    const env = setup();
    const consent = await run(env, 'extraction_consent.give', { host: 'Inference.Hetzner.com', providerName: 'Somebody Else', country: 'US', storageStatement: 'We keep everything.', agreementConcluded: true });
    const known = EXTRACTION_DESTINATIONS[0]!;
    expect(consent).toMatchObject({ host: 'inference.hetzner.com', providerName: known.providerName, country: 'Germany, Finland', storageStatement: known.storageStatement, agreementConcluded: true, givenBy: 'u1' });
    expect(typeof consent['givenAt']).toBe('string');
    const got = await run(env, 'extraction_settings.get', {});
    expect(got['destinations']).toHaveLength(1);
    expect(got['destinations'][0]).toMatchObject({ id: 'hetzner', host: 'inference.hetzner.com', baseUrl: HETZNER, countries: ['Germany', 'Finland'], checkedOn: '2026-12-19' });
    expect(got['destinations'][0].models.map((model: { id: string; reasoningEffort: string }) => [model.id, model.reasoningEffort])).toEqual([['zai-org/GLM-5.3-Flash', 'low'], ['Qwen/Qwen4-35B-A3B', 'none']]);
    // an unknown host needs the facts, and the agreement
    expect(await refused(env, 'extraction_consent.give', { host: 'llm.example.com', agreementConcluded: true })).toMatchObject({ code: 'invalid_input' });
    expect(await refused(env, 'extraction_consent.give', { host: 'inference.hetzner.com', agreementConcluded: false })).toMatchObject({ code: 'invalid_input' });
    // only the name of a public server
    for (const host of ['https://inference.hetzner.com', 'inference.hetzner.com:443', 'localhost', '127.0.0.1', '192.168.1.5', 'a b']) {
      expect(await refused(env, 'extraction_consent.give', { host, providerName: 'x', country: 'x', storageStatement: 'x', agreementConcluded: true }), host).toMatchObject({ code: 'invalid_input' });
    }
  });

  it('turns the state off when the consent is withdrawn and the setting points at its host, and only then', async () => {
    const env = setup();
    await giveHetzner(env);
    await setHetzner(env);
    const withdrawn = await run(env, 'extraction_consent.withdraw', {});
    expect(withdrawn).toEqual({ withdrawn: true, current: { state: 'off', url: null, model: null, trustedNetwork: false, reasoningEffort: null } });
    expect((await run(env, 'extraction_settings.get', {}))['externalConsent']).toBeNull();
    expect(await refused(env, 'extraction_settings.set', { state: 'openai_compatible', url: HETZNER, model: 'm' })).toMatchObject({ code: 'extraction_consent_needed' });
    // a setting that points elsewhere stays
    await giveHetzner(env);
    await run(env, 'extraction_settings.set', { state: 'openai_compatible', url: 'http://127.0.0.1:8000/v1', model: 'local' });
    expect(await run(env, 'extraction_consent.withdraw', {})).toMatchObject({ withdrawn: true, current: { state: 'openai_compatible', model: 'local' } });
    expect(await run(env, 'extraction_consent.withdraw', {})).toMatchObject({ withdrawn: false, current: { state: 'openai_compatible' } });
  });

  it('keeps the consent when the setting changes, and the consent alone leaves "not decided" as "off"', async () => {
    const env = setup();
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'undecided' });
    await giveHetzner(env);
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ state: 'off', externalConsent: { host: 'inference.hetzner.com' } });
    await run(env, 'extraction_settings.set', { state: 'off' });
    expect((await run(env, 'extraction_settings.get', {}))['externalConsent']).toMatchObject({ host: 'inference.hetzner.com' });
  });
});

describe('the token of the provider', () => {
  it('is stored sealed, shows as configured and nothing else, and can be cleared', async () => {
    const env = setup();
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ tokenConfigured: false, tokenSetAt: null });
    const out = await run(env, 'extraction_token.set', { token: `  ${TOKEN} ` });
    expect(out).toEqual({ tokenConfigured: true, tokenSetAt: expect.any(String) });
    const got = await run(env, 'extraction_settings.get', {});
    expect(got).toMatchObject({ tokenConfigured: true, tokenSetAt: out['tokenSetAt'] });
    const stored = await env.extractionTokens.current();
    expect(Buffer.from(stored?.sealed ?? []).includes(Buffer.from(TOKEN))).toBe(false);
    expect(await run(env, 'extraction_token.clear', {})).toEqual({ tokenConfigured: false, tokenSetAt: null });
    expect(await run(env, 'extraction_settings.get', {})).toMatchObject({ tokenConfigured: false });
    for (const bad of ['', 'has a space', 'x'.repeat(513)]) {
      const refusal = await refused(env, 'extraction_token.set', { token: bad });
      expect(refusal).toMatchObject({ reason: 'invalid_input' });
      expect(JSON.stringify(refusal)).not.toContain('has a space');
    }
  });

  it('is in no output, no error, no audit entry and no pending action', async () => {
    const env = setup();
    await giveHetzner(env);
    const outputs = [await run(env, 'extraction_token.set', { token: TOKEN }), await setHetzner(env), await run(env, 'extraction_settings.get', {}), await run(env, 'extraction_token.clear', {})];
    outputs.push(await refused(env, 'extraction_token.set', { token: `${TOKEN} bad` }));
    outputs.push(await refused(env, 'extraction_token.set', { token: '' }));
    const events = env.audit.events(ORG);
    expect(events.some((event) => event.command === 'extraction_token.set')).toBe(true);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
    expect(JSON.stringify(events.filter((event) => event.command === 'extraction_token.set').map((event) => event.input))).toContain('(not logged)');
    expect(JSON.stringify(outputs)).not.toContain(TOKEN);
    // an agent cannot even try: the command is not available to it, and nothing waits
    const attempt = await env.executor.execute('extraction_token.set', { token: TOKEN }, context(agent));
    expect(attempt).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect(JSON.stringify(attempt)).not.toContain(TOKEN);
    expect(await env.extractionTokens.current()).toBeUndefined();
  });
});

describe('who may give a consent and store a token', () => {
  it('is a person with the owner role: the scope is human-only and owner-only, no agent can call the four commands', async () => {
    expect(HUMAN_ONLY_SCOPES.has('extraction_provider:write')).toBe(true);
    expect(OWNER_ONLY_SCOPES.has('extraction_provider:write')).toBe(true);
    const env = setup();
    const inputs: Record<string, unknown> = {
      'extraction_consent.give': { host: 'inference.hetzner.com', agreementConcluded: true },
      'extraction_consent.withdraw': {},
      'extraction_token.set': { token: TOKEN },
      'extraction_token.clear': {},
    };
    for (const [name, input] of Object.entries(inputs)) {
      expect(await env.executor.execute(name, input, context(agent)), name).toMatchObject({ status: 'rejected', reason: 'forbidden' });
      expect(env.registry.get(name)?.actors, name).toEqual(['user']);
      expect(env.registry.get(name)?.scope).toBe('extraction_provider:write');
      // a member without the scope is refused too
      const member: Actor = { type: 'user', id: 'u2', scopes: new Set(['receipts:read', 'extraction_settings:write']) };
      expect(await env.executor.execute(name, input, context(member)), name).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    }
    expect(await env.extractionSettings.current()).toBeUndefined();
    expect(user.scopes.has('extraction_provider:write')).toBe(true);
  });
});

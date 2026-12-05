/**
 * The commands of the guided start (ADR-0033) over in-memory stores: the answer to the first question, the dismissed list, and the items read from
 * what exists, with the sections a caller without the scope does not get. The store on PostgreSQL is tested in packages/db (organization-setup.db.test.ts).
 */
import type { Actor } from '@marie/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const ledgerOnly: Actor = { type: 'user', id: 'u5', scopes: new Set(['ledger:read']) };
const readOnlyAgent: Actor = { type: 'agent', id: 'a2', onBehalfOfUserId: 'u1', grantId: 'g2', scopes: new Set(['ledger:read', 'bank:read', 'invoices:read']) };

describe('the guided start commands (in memory)', () => {
  let env: Env;
  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
  });

  it('registers consistently: a read, and two writes that undo themselves', () => {
    expect(env.registry.problems()).toEqual([]);
    expect(env.registry.get('setup.get')).toMatchObject({ scope: 'ledger:read', risk: 'read' });
    expect(env.registry.get('setup.set_origin')).toMatchObject({ scope: 'ledger:write', risk: 'draft', inverse: 'setup.set_origin' });
    expect(env.registry.get('setup.set_list_dismissed')).toMatchObject({ scope: 'ledger:write', risk: 'draft', inverse: 'setup.set_list_dismissed' });
  });

  it('starts empty: no answer, list shown, nothing exists', async () => {
    expect(await run(env, 'setup.get', {})).toEqual({
      origin: null,
      listDismissed: false,
      taxProfile: false,
      items: { company: false, importCompleted: false, bankAccounts: 0, bankFetchKey: false, bankConnections: 0, mail: false },
    });
  });

  it('keeps the answer and the dismissal, and lets both change again', async () => {
    expect(await run(env, 'setup.set_origin', { origin: 'sevdesk' })).toEqual({ origin: 'sevdesk', listDismissed: false });
    expect(await run(env, 'setup.set_list_dismissed', { dismissed: true })).toEqual({ origin: 'sevdesk', listDismissed: true });
    expect(await run(env, 'setup.get', {})).toMatchObject({ origin: 'sevdesk', listDismissed: true });
    expect(await run(env, 'setup.set_origin', { origin: 'new' })).toEqual({ origin: 'new', listDismissed: true });
    expect(await run(env, 'setup.set_list_dismissed', { dismissed: false })).toEqual({ origin: 'new', listDismissed: false });
    expect(await refused(env, 'setup.set_origin', { origin: 'other' })).toMatchObject({ reason: 'invalid_input' });
  });

  it('reads the items from what exists', async () => {
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    await run(env, 'mail_settings.set', { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'office@muster.example', password: 'geheim-passwort', fromName: 'Muster Fotografie', fromAddress: 'office@muster.example', bccSelf: false });
    await env.fetchKeys.save('key-1', new Uint8Array(40));
    const bankAccountId = (await env.banks.list())[0]?.id as string;
    await env.connections.insert({ bankAccountId, provider: 'yaxi', providerBankId: 'b1', bankName: 'Bank', iban: 'AT611904300234573201', currency: 'EUR', connectionSealed: new Uint8Array(40), fetchedFrom: '2026-01-01', consentUntil: '2026-06-30' });
    const running = await env.imports.startRun({ sourceSystem: 'sevdesk', cutoverDate: '2026-01-01' });

    // a run that has not completed does not count
    expect(await run(env, 'setup.get', {})).toMatchObject({ taxProfile: true, items: { company: true, importCompleted: false, bankAccounts: 1, bankFetchKey: true, bankConnections: 1, mail: true } });
    await env.imports.finishRun(running.id, { status: 'completed', counts: {} });
    expect((await run(env, 'setup.get', {}))['items']).toMatchObject({ importCompleted: true });

    // an ended connection does not count, and removing the key shows
    const [connection] = await env.connections.list();
    await env.connections.end((connection as { id: string }).id, '2026-03-01');
    await env.fetchKeys.remove();
    expect((await run(env, 'setup.get', {}))['items']).toMatchObject({ bankConnections: 0, bankFetchKey: false });
  });

  it('says null for an item the caller may not see', async () => {
    await run(env, 'organization_profile.set', PROFILE);
    await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' });
    expect(await run(env, 'setup.get', {}, ledgerOnly)).toEqual({
      origin: null,
      listDismissed: false,
      taxProfile: false,
      items: { company: null, importCompleted: false, bankAccounts: null, bankFetchKey: null, bankConnections: null, mail: null },
    });
    // an agent without the scopes of the key and the mail settings (people only) gets null there
    expect((await run(env, 'setup.get', {}, readOnlyAgent))['items']).toMatchObject({ company: true, bankAccounts: 1, bankConnections: 0, bankFetchKey: null, mail: null });
  });

  it('does not let a caller without ledger:write change anything', async () => {
    expect(await env.executor.execute('setup.set_origin', { origin: 'new' }, { actor: ledgerOnly, channel: 'api', organizationId: '00000000-0000-7000-8000-000000000001', now: new Date() })).toMatchObject({ status: 'rejected', reason: 'forbidden' });
  });
});

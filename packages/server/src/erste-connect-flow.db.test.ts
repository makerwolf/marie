/**
 * Erste Connect from the credentials to the stored movements (ADR-0077) on PostgreSQL: the commands, the composition of the server and the real
 * adapter, against a pretend bank that answers as the documentation says (docs/spikes/0047). All data is invented. Needs MARIE_TEST_DATABASE_URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createErsteConnection, type Transport } from '@marie/bank-erste';
import type { BankConnection } from '@marie/bank';
import { CommandExecutor } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { FILE_STORE, InMemoryFileStore } from '@marie/files';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bankConnectionOptions, ersteConnectionFactory } from './bank-connection.js';
import { createCommandRegistry } from './commands.js';
import { SecretBox } from './web/secret-box.js';

const GIRO = 'AT611904300234573201';
const SAVINGS = 'AT022050302101023600';
const PERSON = '192.0.2.7';
const CREDENTIALS = {
  environment: 'production',
  clientId: 'client-1',
  clientSecret: 'client-secret',
  apiKey: 'api-key',
  certificate: '-----BEGIN CERTIFICATE-----\nbody\n-----END CERTIFICATE-----',
  privateKey: '-----BEGIN PRIVATE KEY-----\nbody\n-----END PRIVATE KEY-----',
};
const SCOPES = new Set(['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'bank_connections:write', 'bank_fetch_key:read', 'bank_fetch_key:write']);

/** The wallet and the account information of the bank; the person signs in by `signIn()`. */
function pretendBank() {
  const accounts = [
    { resourceId: 'res-giro', iban: GIRO, currency: 'EUR', name: 'Geschäftskonto', _ext: { identityProviderCode: 'EBOE' } },
    { resourceId: 'res-savings', iban: SAVINGS, currency: 'EUR', name: 'Sparkonto', _ext: { identityProviderCode: 'EBOE' } },
  ];
  const booking = (reference: string, date: string, amount: string, side: Record<string, unknown>) => ({ entryReference: reference, transactionId: randomUUID(), bookingDate: date, valueDate: date, transactionAmount: { currency: 'EUR', amount }, remittanceInformationUnstructured: `Text ${reference}`, ...side });
  const pages = [
    [booking('ref-1', '2026-11-20', '120.00', { debtorName: 'Kundin Muster', debtorAccount: { iban: 'DE89370400440532013000' } })],
    [booking('ref-2', '2026-11-21', '-45.5', { creditorName: 'Lieferant Muster' })],
  ];
  const state = { authorized: undefined as string | undefined, valid: false, addresses: [] as Array<{ path: string; address: string | undefined }>, booked: '1074.50' };
  const transport: Transport = async ({ url, method, headers }) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace('/api/egb/production/v1', '');
    const json = (body: unknown, status = 200) => ({ status, text: JSON.stringify(body) });
    if (path.endsWith('/tokens')) return json({ accessToken: 'token-1', tokenType: 'bearer', expiresIn: 3600 });
    state.addresses.push({ path, address: headers['psu-ip-address'] });
    if (method === 'POST') return json({ loginUrl: 'https://login.bank.example/session' });
    const identities = state.authorized === undefined ? [] : [{ userIdentity: { identityProviderCode: 'EBOE', userIdentification: 'user-1' }, accounts: accounts.map(({ resourceId }) => ({ resourceId })), tokenValid: state.valid, consent: { authorized: state.authorized, estimatedExpiration: '2027-05-20T10:00:00Z' } }];
    if (path === '/aisp/v1/identities') return json({ identities });
    if (path === '/aisp/v1/accounts' || (path === '/aisp/v1/account-details' && (state.valid || identities.length === 0))) return json({ accounts: identities.length === 0 ? [] : accounts });
    if (!state.valid) return json({ tppMessages: [{ category: 'ERROR', code: 'CONSENT_EXPIRED', text: 'The consent has ended.' }] }, 401);
    if (path === '/aisp/v1/accounts/res-giro/transactions') {
      const page = Number(searchParams.get('page') ?? '0');
      return json({ transactions: { booked: pages[page], pending: page === 0 ? [{}] : [], _links: page === 0 ? { next: { href: '/v1/accounts/res-giro/transactions?page=1' } } : {} } });
    }
    if (path === '/aisp/v1/accounts/res-giro/balances') return json({ balances: [{ balanceType: 'closingBooked', balanceAmount: { currency: 'EUR', amount: state.booked }, referenceDate: '2026-11-21' }] });
    return json({}, 404);
  };
  return { state, transport, signIn: (at: string) => Object.assign(state, { authorized: at, valid: true }) };
}

describe.skipIf(!databaseTestsEnabled)('Erste Connect from the credentials to the movements', () => {
  let t: TestDatabase;
  let org: { id: string; user: string };
  let executor: CommandExecutor;
  let giro: string;
  let savings: string;
  const bank = pretendBank();
  let now = new Date('2026-11-21T09:00:00Z');
  let wallets = 0;

  const execute = (name: string, input: unknown, actor: 'user' | 'system' = 'user') =>
    executor.execute(name, input, { actor: { type: actor, id: actor === 'user' ? org.user : 'bank-fetch-schedule', scopes: SCOPES }, channel: 'api', organizationId: org.id, now, ...(actor === 'user' && { personAddress: PERSON }) });
  const run = async (name: string, input: unknown, actor?: 'user' | 'system'): Promise<Record<string, any>> => {
    const result = await execute(name, input, actor);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };

  beforeAll(async () => {
    t = await createTestDatabase();
    const connectionFor = ersteConnectionFactory(({ credentials }) => createErsteConnection({ credentials, transport: bank.transport, now: () => now.getTime() }));
    const bankConnection = bankConnectionOptions(
      { connectionFor: () => ({}) as BankConnection, environment: 'production', ersteConnect: { check: async (_credentials, wallet) => ({ kind: 'ok', wallet: wallet ?? { walletId: `wallet-${++wallets}`, walletSecret: 'wallet-secret' }, certificateUntil: '2027-11-01' }), connectionFor } },
      new SecretBox(randomBytes(32)),
      () => 'https://marie.example',
    );
    const { registry } = createCommandRegistry({ bankConnection });
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'erste', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'erste@example.test', ownerName: 'erste' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await t.admin.query(`INSERT INTO account (organization_id, key, name, kind, system_role) VALUES ($1, 'bank', 'Bank', 'asset', 'bank')`, [org.id]);
    giro = (await run('bank_account.create', { name: 'Geschäftskonto', iban: GIRO, startDate: '2026-01-01' }))['bankAccount'].id;
    savings = (await run('bank_account.create', { name: 'Sparkonto', iban: SAVINGS, startDate: '2026-01-01' }))['bankAccount'].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('connects after the person signed in at the bank, without a way back', async () => {
    expect(await run('bank_erste_connect.set', CREDENTIALS)).toMatchObject({ configured: true, environment: 'production' });
    const { banks, failure } = await run('bank_connection.search_banks', { term: 'Sparkasse' });
    expect(failure).toBeNull();
    expect(banks).toEqual([{ provider: 'erste_connect', id: 'EBOE', name: 'Erste Bank und Sparkassen', country: 'AT', redirect: true, beta: false }]);
    expect(await run('bank_connection.start', { bankAccountId: giro, provider: 'erste_connect', bankId: 'EBOE', fetchedFrom: '2026-11-15' })).toMatchObject({ status: 'redirect', personReturns: false, redirectUrl: 'https://login.bank.example/session' });
    expect(await run('bank_connection.continue', { bankAccountId: giro })).toMatchObject({ status: 'waiting', retryAfterSeconds: 10 });
    bank.signIn('2026-11-21T09:01:00Z');
    expect(await run('bank_connection.continue', { bankAccountId: giro })).toMatchObject({ status: 'connected', connection: { provider: 'erste_connect', bankName: 'Erste Bank und Sparkassen', consentUntil: '2027-05-20' } });
  });

  it('connects a second account of the same sign-in at once, a savings account like any other', async () => {
    expect(await run('bank_connection.start', { bankAccountId: savings, provider: 'erste_connect', bankId: 'EBOE', fetchedFrom: '2026-11-21' })).toMatchObject({ status: 'connected' });
  });

  it('stores the movements of all pages once, with sign and other side', async () => {
    expect(await run('bank_connection.fetch', { bankAccountId: giro })).toMatchObject({ status: 'fetched', counts: { new: 2, pending: 1 }, failure: null });
    const { transactions } = await run('bank_transaction.list', { bankAccountId: giro, order: 'oldest' });
    expect(transactions).toMatchObject([
      { amount: 12000, bookingDate: '2026-11-20', counterpartyName: 'Kundin Muster', counterpartyIban: 'DE89370400440532013000', remittance: 'Text ref-1' },
      { amount: -4550, bookingDate: '2026-11-21', counterpartyName: 'Lieferant Muster', remittance: 'Text ref-2' },
    ]);
    expect(await run('bank_connection.fetch', { bankAccountId: giro }, 'system')).toMatchObject({ status: 'nothing_new', counts: { new: 0, known: 2 } });
  });

  it('tells the bank the address only when a person fetches', async () => {
    bank.state.addresses.length = 0;
    await run('bank_connection.fetch', { bankAccountId: giro }, 'system');
    expect(new Set(bank.state.addresses.map(({ address }) => address))).toEqual(new Set([undefined]));
    bank.state.addresses.length = 0;
    await run('bank_connection.fetch', { bankAccountId: giro });
    expect(new Set(bank.state.addresses.map(({ address }) => address))).toEqual(new Set([PERSON]));
    const events = (await t.admin.query<{ entry: string }>(`SELECT entry::text AS entry FROM audit_event WHERE organization_id = $1`, [org.id])).rows.map((row) => row.entry).join('\n');
    for (const hidden of [PERSON, 'login.bank.example', 'client-secret', 'wallet-secret', 'user-1']) expect(events).not.toContain(hidden);
  });

  it('asks for the person when the consent ends, and renews it', async () => {
    now = new Date('2027-05-21T09:00:00Z');
    bank.state.valid = false;
    expect(await run('bank_connection.fetch', { bankAccountId: giro }, 'system')).toMatchObject({ status: 'failed', failure: { reason: 'needs_person', message: 'The consent has ended.' } });
    expect(await run('bank_connection.renew', { bankAccountId: giro })).toMatchObject({ status: 'redirect', personReturns: false });
    expect(bank.state.addresses.at(-1)?.path).toBe('/wallet/v1/reconnect');
    expect(await run('bank_connection.continue', { bankAccountId: giro })).toMatchObject({ status: 'waiting' });
    bank.signIn('2027-05-21T09:01:00Z');
    expect(await run('bank_connection.continue', { bankAccountId: giro })).toMatchObject({ status: 'connected', renewed: true, connection: { status: 'active' } });
    // The other account of the same person needs no second sign-in.
    expect(await run('bank_connection.renew', { bankAccountId: savings })).toMatchObject({ status: 'connected', renewed: true });
  });

  it('pauses without the credentials and leaves the schedule', async () => {
    const scheduled = async (): Promise<number> => (await t.admin.query(`SELECT * FROM bank_connection_schedule()`)).rows.length;
    expect(await scheduled()).toBe(2);
    await run('bank_erste_connect.remove', {});
    expect(await scheduled()).toBe(0);
    expect(await execute('bank_connection.fetch', { bankAccountId: giro })).toMatchObject({ status: 'rejected', code: 'bank_fetch_off' });
    expect(await run('bank_connection.list', {})).toMatchObject({ available: false, providers: [] });
  });
});

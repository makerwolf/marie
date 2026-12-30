import { describe, expect, it } from 'vitest';
import type { ConnectStep, StoredErsteConnect } from '@marie/bank';
import { createErsteConnection } from './connection.js';
import { parseMinorUnits } from './mapping.js';
import type { Transport, TransportRequest, TransportResponse } from './transport.js';

const credentials: StoredErsteConnect = {
  environment: 'sandbox',
  clientId: 'client-invented',
  clientSecret: 'secret-invented',
  apiKey: 'key-invented',
  certificate: 'CERT',
  privateKey: 'KEY',
  walletId: 'wallet-invented',
  walletSecret: 'wallet-secret-invented',
};

const IBAN = 'AT611904300234573201';
const OTHER_IBAN = 'AT022050302101023600';
const GATEWAY = 'https://webapi.developers.erstegroup.com/api/egb/sandbox/v1';
const AISP = `${GATEWAY}/aisp`;
const CONNECTION = JSON.stringify({ v: 1, idp: 'EBOE', user: 'user-one' });
const START = Date.parse('2026-03-10T10:00:00Z');

const json = (status: number, body: unknown): TransportResponse => ({ status, text: JSON.stringify(body) });
const tpp = (status: number, code: string, text = 'Invented text of the bank.') => json(status, { tppMessages: [{ category: 'ERROR', code, text }] });

const identity = (user: string, accounts: string[], consent: Record<string, unknown> = { authorized: '2026-01-02T08:00:00Z' }, tokenValid = true) => ({
  userIdentity: { identityProviderCode: 'EBOE', userIdentification: user },
  accounts: accounts.map((resourceId) => ({ resourceId })),
  tokenValid,
  consent,
});
const walletAccount = (resourceId: string, iban: string) => ({ resourceId, iban, currency: 'EUR', name: 'Invented account', ownerName: 'Invented Owner', _ext: { identityProviderCode: 'EBOE' } });

function setup(routes: (request: TransportRequest, path: string) => TransportResponse | undefined = () => undefined) {
  const state = { identities: [] as unknown[], accounts: [] as unknown[], tokens: 0, time: START };
  const calls: Array<TransportRequest & { path: string }> = [];
  const transport: Transport = async (request) => {
    const url = new URL(request.url);
    const path = url.pathname.replace('/api/egb/sandbox/v1/', '') + url.search;
    calls.push({ ...request, path });
    const own = routes(request, path);
    if (own !== undefined) return own;
    if (path.endsWith('/tokens')) return json(200, { accessToken: `token-${++state.tokens}`, tokenType: 'bearer', expiresIn: 3600 });
    if (path === 'aisp/v1/identities') return json(200, { identities: state.identities });
    if (path === 'aisp/v1/account-details' || path === 'aisp/v1/accounts') return json(200, { accounts: state.accounts });
    if (path === 'wallet/v1/banks' || path === 'wallet/v1/reconnect') return json(200, { loginUrl: 'https://login.example/invented' });
    return json(404, {});
  };
  let ids = 0;
  const connection = createErsteConnection({ credentials, transport, now: () => state.time, randomId: () => `id-${++ids}` });
  const paths = () => calls.map((call) => call.path);
  const fetchInput = { bankId: 'EBOE', connectionData: CONNECTION, account: { iban: IBAN, currency: 'EUR' }, from: '2026-01-01', userPresent: false };
  return { state, calls, paths, connection, fetchInput };
}

const start = (connection: ReturnType<typeof setup>['connection'], extra: { renew?: { connectionData: string }; personAddress?: string; noWanted?: boolean } = {}) =>
  connection.startConnection({
    bankId: 'EBOE',
    returnUrl: 'https://marie.example/return',
    ...(extra.noWanted !== true && { wanted: { iban: IBAN, currency: 'EUR' } }),
    ...(extra.renew !== undefined && { renew: extra.renew }),
    personAddress: extra.personAddress,
  });

const flowOf = (step: ConnectStep): string => (step.kind === 'redirect' ? step.flow : '');

describe('searchBanks', () => {
  it('finds the one bank by any word of two letters or more', async () => {
    const { connection, calls } = setup();
    for (const term of ['erste', 'GEORGE', 'meine Sparkasse', 's Bank', 'Erste Connect']) expect((await connection.searchBanks(term)).map((bank) => bank.id)).toEqual(['EBOE']);
    for (const term of ['s', 'raiffeisen', '']) expect(await connection.searchBanks(term)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('connecting', () => {
  it('answers connected at once for an account the wallet holds with a valid consent', async () => {
    const { state, connection, paths } = setup();
    state.identities = [identity('user-one', ['r1'], { authorized: '2026-01-02T08:00:00Z', estimatedExpiration: '2026-07-01T08:00:00Z' })];
    state.accounts = [walletAccount('r1', IBAN)];
    const step = await start(connection);
    expect(step).toEqual({
      kind: 'connected',
      accounts: [{ iban: IBAN, currency: 'EUR', name: 'Invented account', ownerName: 'Invented Owner', bic: null }],
      connectionData: CONNECTION,
      consentUntil: '2026-07-01',
    });
    expect(paths().some((path) => path.startsWith('wallet/'))).toBe(false);
  });

  it('sends the person to the bank and finishes when the account appears in a new identity', async () => {
    const { state, connection, calls } = setup();
    state.identities = [identity('user-one', ['r1'])];
    state.accounts = [walletAccount('r1', OTHER_IBAN)];
    const step = await start(connection, { personAddress: '::1' });
    expect(step).toMatchObject({ kind: 'redirect', url: 'https://login.example/invented', returns: false });
    const post = calls.find((call) => call.path === 'wallet/v1/banks');
    expect(post?.headers['psu-ip-address']).toBe('127.0.0.1');
    expect(post?.body).toBe('{"idpCode":"EBOE"}');
    expect(calls.find((call) => call.path === 'aisp/v1/identities')?.headers['psu-ip-address']).toBeUndefined();

    expect(await connection.continueConnection(flowOf(step))).toEqual({ kind: 'waiting', flow: flowOf(step), retryAfterSeconds: 10 });
    state.identities = [identity('user-one', ['r1']), identity('user-two', ['r2'])];
    state.accounts = [walletAccount('r1', OTHER_IBAN), walletAccount('r2', IBAN)];
    const done = await connection.continueConnection(flowOf(step));
    expect(done).toMatchObject({ kind: 'connected', connectionData: JSON.stringify({ v: 1, idp: 'EBOE', user: 'user-two' }) });
    expect(done.kind === 'connected' && done.accounts.map((account) => account.iban)).toEqual([IBAN]);
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'failed', reason: 'expired' });
  });

  it('passes the IPv4 address of the person on, and gives the accounts of an identity without the wanted one', async () => {
    const { state, connection, calls } = setup();
    const step = await start(connection, { personAddress: '192.0.2.7' });
    expect(calls.find((call) => call.path === 'wallet/v1/banks')?.headers['psu-ip-address']).toBe('192.0.2.7');
    state.identities = [identity('user-two', ['r2'])];
    state.accounts = [walletAccount('r2', OTHER_IBAN)];
    const done = await connection.continueConnection(flowOf(step));
    expect(done.kind === 'connected' && done.accounts.map((account) => account.iban)).toEqual([OTHER_IBAN]);
  });

  it('goes to the bank although the wallet cannot be read yet, and then takes only the wanted account', async () => {
    let empty = true;
    const { state, connection } = setup((_request, path) => (empty && path.startsWith('aisp/') ? tpp(403, 'CONSENT_UNKNOWN') : undefined));
    const step = await start(connection);
    expect(step).toMatchObject({ kind: 'redirect' });
    empty = false;
    state.identities = [identity('user-old', ['r1'])];
    state.accounts = [walletAccount('r1', OTHER_IBAN)];
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'waiting' });
    state.identities = [identity('user-old', ['r1']), identity('user-two', ['r2'])];
    state.accounts = [walletAccount('r1', OTHER_IBAN), walletAccount('r2', IBAN)];
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'connected' });
  });

  it('renews after the consent has ended, when the bank refuses the account details', async () => {
    const { state, connection, paths } = setup((_request, path) => (path === 'aisp/v1/account-details' ? tpp(401, 'CONSENT_EXPIRED') : undefined));
    state.identities = [identity('user-one', ['r1'], { authorized: '2026-01-02T08:00:00Z', expiredAt: '2026-03-01T08:00:00Z' }, false)];
    expect(await start(connection, { renew: { connectionData: CONNECTION } })).toMatchObject({ kind: 'redirect' });
    expect(paths()).toContain('wallet/v1/reconnect');
  });

  it('lets a flow expire after 15 minutes', async () => {
    const { state, connection } = setup();
    const step = await start(connection);
    state.time += 15 * 60_000 + 1;
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'failed', reason: 'expired' });
  });

  it('ends the flow when the API key is refused', async () => {
    let refused = false;
    const { connection } = setup((_request, path) => (refused && path === 'aisp/v1/identities' ? tpp(403, 'KEY_UNAUTHORIZED') : undefined));
    const step = await start(connection);
    refused = true;
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'failed', reason: 'credentials_refused' });
  });

  it('keeps waiting over an error, but not over the limit', async () => {
    let broken: TransportResponse | undefined;
    const { connection } = setup((_request, path) => (path === 'aisp/v1/identities' ? broken : undefined));
    const step = await start(connection);
    broken = json(500, {});
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'waiting' });
    broken = tpp(429, 'ACCESS_EXCEEDED');
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'failed', reason: 'limit_reached' });
  });

  it('refuses an unsafe login address, a 412 and an unknown bank', async () => {
    let answer = json(200, { loginUrl: 'javascript:alert(1)' });
    const { connection } = setup((_request, path) => (path === 'wallet/v1/banks' ? answer : undefined));
    expect(await start(connection)).toMatchObject({ kind: 'failed', reason: 'provider_error' });
    answer = tpp(412, 'ACCESS_EXCEEDED');
    expect(await start(connection)).toMatchObject({ kind: 'failed', reason: 'limit_reached' });
    expect(await connection.startConnection({ bankId: 'OTHER', returnUrl: 'x' })).toMatchObject({ reason: 'unsupported_bank' });
  });
});

describe('renewing', () => {
  const renew = { connectionData: CONNECTION };

  it('reconnects the identity and waits for a newer consent', async () => {
    const { state, connection, calls } = setup();
    state.identities = [identity('user-one', ['r1'])];
    state.accounts = [walletAccount('r1', IBAN)];
    const step = await start(connection, { renew });
    expect(step).toMatchObject({ kind: 'redirect', returns: false });
    expect(JSON.parse(calls.find((call) => call.path === 'wallet/v1/reconnect')?.body ?? '')).toEqual({ userIdentity: { identityProviderCode: 'EBOE', userIdentification: 'user-one' } });
    state.identities = [identity('user-one', ['r1']), identity('user-two', ['r2'])];
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'waiting' });
    state.identities = [identity('user-one', ['r1'], { authorized: '2026-03-10T10:01:00Z' })];
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'connected', connectionData: CONNECTION });
  });

  it('finishes when an invalid identity is valid again', async () => {
    const { state, connection } = setup();
    state.identities = [identity('user-one', ['r1'], { authorized: '2026-01-02T08:00:00Z', expiredAt: '2026-03-01T00:00:00Z' })];
    state.accounts = [walletAccount('r1', IBAN)];
    const step = await start(connection, { renew });
    expect(step.kind).toBe('redirect');
    state.identities = [identity('user-one', ['r1'])];
    expect(await connection.continueConnection(flowOf(step))).toMatchObject({ kind: 'connected' });
  });

  it('is done at once within 24 hours of a consent', async () => {
    const { state, connection, paths } = setup();
    state.identities = [identity('user-one', ['r1'], { authorized: '2026-03-10T09:00:00Z' })];
    state.accounts = [walletAccount('r1', IBAN)];
    expect((await start(connection, { renew })).kind).toBe('connected');
    expect(paths().some((path) => path.startsWith('wallet/'))).toBe(false);
    // not for an account that is not among those of the identity
    state.accounts = [walletAccount('r1', OTHER_IBAN)];
    expect((await start(connection, { renew })).kind).toBe('redirect');
    expect(paths()).toContain('wallet/v1/reconnect');
  });

  it('adds the bank again when the wallet does not know the identity, and needs the person for unreadable data', async () => {
    const { connection, paths } = setup();
    expect((await start(connection, { renew })).kind).toBe('redirect');
    expect(paths()).toContain('wallet/v1/banks');
    expect(await start(connection, { renew: { connectionData: '{"v":2}' } })).toMatchObject({ kind: 'failed', reason: 'needs_person' });
  });
});

const entry = (extra: Record<string, unknown> = {}) => ({
  bookingDate: '2026-03-02',
  valueDate: '2026-03-03',
  transactionAmount: { currency: 'EUR', amount: '-12.50' },
  creditorName: 'Invented Supplier',
  creditorAccount: { iban: 'AT02 2050 3021 0102 3600' },
  entryReference: 'ref-1',
  transactionId: 'tx-1',
  remittanceInformationUnstructured: 'Invoice  7',
  ...extra,
});
const page = (booked: unknown[], next?: string, pending: unknown[] = []) => json(200, { account: {}, transactions: { booked, pending, ...(next !== undefined && { _links: { next: { href: next } } }) } });

function ledger(pages: (path: string) => TransportResponse | undefined) {
  const made = setup((_request, path) => (path.includes('/transactions') || path.includes('/balances') ? pages(path) : undefined));
  made.state.accounts = [walletAccount('r1', IBAN)];
  return made;
}

describe('fetching', () => {
  it('maps the entries, follows the pages and reports the pending ones', async () => {
    const made = ledger((path) =>
      path.includes('page=2')
        ? page([entry({ entryReference: undefined, transactionAmount: { currency: 'EUR', amount: '100.000' }, creditorName: undefined, creditorAccount: undefined, debtorName: 'Invented Payer', remittanceInformationUnstructured: undefined, remittanceInformationUnstructuredArray: ['a', 'b'], endToEndId: 'NOTPROVIDED' })])
        : page([entry()], '/v1/accounts/r1/transactions?page=2', [entry(), entry()]),
    );
    const outcome = await made.connection.fetchTransactions({ ...made.fetchInput, personAddress: '192.0.2.7', userPresent: true });
    if (outcome.kind !== 'fetched') throw new Error(outcome.reason);
    expect(outcome.pending).toBe(2);
    expect(outcome.connectionData).toBe(CONNECTION);
    expect(outcome.entries[0]).toEqual({
      entryReference: 'ref-1',
      entry: { bookingDate: '2026-03-02', valueDate: '2026-03-03', amount: -1250, currency: 'EUR', counterpartyName: 'Invented Supplier', counterpartyIban: OTHER_IBAN, remittance: 'Invoice 7', endToEndId: null, bankReference: null, details: [] },
    });
    expect(outcome.entries[1]).toMatchObject({ entryReference: null, entry: { amount: 10000, counterpartyName: 'Invented Payer', remittance: 'a b', endToEndId: null } });
    const asked = made.calls.filter((call) => call.path.includes('/transactions'));
    expect(asked[0]?.url).toBe(`${AISP}/v1/accounts/r1/transactions?bookingStatus=both&dateFrom=2026-01-01&dateTo=2026-03-10`);
    expect(asked[1]?.url).toBe(`${AISP}/v1/accounts/r1/transactions?page=2`);
    expect(asked.every((call) => call.headers['psu-ip-address'] === '192.0.2.7' && call.headers['web-api-key'] === 'key-invented' && call.headers['x-request-id'] !== undefined)).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(outcome.raw))).toHaveLength(2);
  });

  it('sends no address without the person', async () => {
    const made = ledger(() => page([]));
    await made.connection.fetchTransactions({ ...made.fetchInput, personAddress: '192.0.2.7' });
    expect(made.calls.every((call) => call.headers['psu-ip-address'] === undefined)).toBe(true);
  });

  it('takes the other side where the side of the sign says nothing or names the own account', async () => {
    const made = ledger(() =>
      page([
        entry({ transactionAmount: { currency: 'EUR', amount: '5' } }),
        entry({ creditorAccount: { iban: IBAN }, debtorName: 'Invented Other' }),
        entry({ creditorAccount: { iban: IBAN }, debtorAccount: { iban: IBAN } }),
      ]),
    );
    const outcome = await made.connection.fetchTransactions(made.fetchInput);
    expect(outcome.kind === 'fetched' && outcome.entries.map((item) => item.entry.counterpartyName)).toEqual(['Invented Supplier', 'Invented Other', 'Invented Supplier']);
  });

  it.each([
    ['another host', 'https://evil.example/api/egb/sandbox/v1/aisp/v1/accounts/r1/transactions?page=2'],
    ['another account', `${AISP}/v1/accounts/r2/transactions?page=2`],
    ['a way out of the account', `${AISP}/v1/accounts/r1/%2e%2e/r2/transactions`],
    ['the same page again', `${AISP}/v1/accounts/r1/transactions?bookingStatus=both&dateFrom=2026-01-01&dateTo=2026-03-10`],
  ])('fails on a next link to %s', async (_name, next) => {
    const made = ledger(() => page([], next));
    expect(await made.connection.fetchTransactions(made.fetchInput)).toMatchObject({ kind: 'failed', reason: 'provider_error' });
    expect(made.calls.filter((call) => call.path.includes('/transactions'))).toHaveLength(1);
  });

  it('stops after 200 pages', async () => {
    let count = 0;
    const made = ledger(() => page([], `?page=${(count += 1)}`));
    expect(await made.connection.fetchTransactions(made.fetchInput)).toMatchObject({ kind: 'failed' });
    expect(count).toBe(200);
  });

  it('fails as a whole on an entry that cannot be read', async () => {
    for (const bad of [entry({ bookingDate: undefined }), entry({ transactionAmount: { currency: 'EUR', amount: '1.005' } }), entry({ transactionAmount: { currency: 'EUR', amount: 5 } })]) {
      const made = ledger(() => page([entry(), bad]));
      expect(await made.connection.fetchTransactions(made.fetchInput)).toEqual({ kind: 'failed', reason: 'provider_error', message: null, connectionData: CONNECTION });
    }
  });

  it('needs the person for an account that is not in the wallet or data that cannot be read', async () => {
    const made = ledger(() => page([]));
    expect(await made.connection.fetchTransactions({ ...made.fetchInput, account: { iban: OTHER_IBAN, currency: 'EUR' } })).toMatchObject({ reason: 'needs_person' });
    expect(await made.connection.fetchTransactions({ ...made.fetchInput, account: { iban: IBAN, currency: 'USD' } })).toMatchObject({ reason: 'needs_person' });
    expect(await made.connection.fetchTransactions({ ...made.fetchInput, connectionData: 'nonsense' })).toMatchObject({ reason: 'needs_person' });
  });

  it('parses amounts without floating point', () => {
    expect(['0.1', '-19.99', '1234567.800', '-0.00'].map(parseMinorUnits)).toEqual([10, -1999, 123456780, 0]);
  });
});

describe('balance', () => {
  const balance = (balanceType: string, amount: string) => ({ balanceType, balanceAmount: { currency: 'EUR', amount } });

  it.each([
    [[balance('expected', '1'), balance('interimBooked', '2.00'), balance('closingBooked', '-3.40')], -340],
    [[balance('interimAvailable', '1'), balance('interimBooked', '2.00')], 200],
    [[balance('expected', '1')], null],
  ])('takes closingBooked, else interimBooked', async (balances, booked) => {
    const made = ledger(() => json(200, { balances }));
    expect(await made.connection.fetchBalance(made.fetchInput)).toEqual({ kind: 'balance', booked, currency: 'EUR', connectionData: CONNECTION });
  });
});

describe('errors and tokens', () => {
  it.each([
    [401, 'CONSENT_EXPIRED', 'needs_person'],
    [400, 'CONSENT_UNKNOWN', 'needs_person'],
    [401, 'PSU_CREDENTIALS_INVALID', 'needs_person'],
    [403, 'SERVICE_BLOCKED', 'needs_person'],
    [403, 'RESOURCE_EXPIRED', 'needs_person'],
    [429, 'ACCESS_EXCEEDED', 'limit_reached'],
    [400, 'PERIOD_INVALID', 'period_out_of_bounds'],
    [401, 'CERTIFICATE_INVALID', 'credentials_refused'],
    [401, 'TOKEN_INVALID', 'credentials_refused'],
    [403, 'KEY_UNAUTHORIZED', 'credentials_refused'],
    [400, 'FORMAT_ERROR', 'provider_error'],
  ])('%i %s is %s', async (status, code, reason) => {
    const made = ledger(() => tpp(status, code));
    expect(await made.connection.fetchTransactions(made.fetchInput)).toMatchObject({ kind: 'failed', reason, message: 'Invented text of the bank.' });
  });

  it('takes a 401 or 403 without a code as refused credentials', async () => {
    for (const status of [401, 403]) {
      const made = ledger(() => json(status, {}));
      expect(await made.connection.fetchTransactions(made.fetchInput)).toMatchObject({ kind: 'failed', reason: 'credentials_refused' });
    }
  });

  it('never leaves the account or the wallet by an id of dots', async () => {
    for (const id of ['.', '..']) {
      const made = ledger(() => page([]));
      made.state.accounts = [walletAccount(id, IBAN)];
      expect(await made.connection.fetchTransactions(made.fetchInput)).toMatchObject({ kind: 'failed', reason: 'provider_error' });
      expect(await made.connection.fetchBalance(made.fetchInput)).toMatchObject({ kind: 'failed', reason: 'provider_error' });
      expect(made.calls.every((call) => !call.path.includes('/transactions') && !call.path.includes('/balances'))).toBe(true);
      const calls: string[] = [];
      const wallet = createErsteConnection({ credentials: { ...credentials, walletId: id }, transport: async (request) => (calls.push(request.url), json(200, {})) });
      expect(await wallet.fetchTransactions(made.fetchInput)).toMatchObject({ kind: 'failed', reason: 'provider_error' });
      expect(calls).toEqual([]);
    }
  });

  it('reads RFC 7807 and drops a text that quotes a secret, an IBAN or an address', async () => {
    let detail = 'Too  long ago.';
    const made = ledger(() => json(400, { type: 't', title: 'x', detail, code: 'PERIOD_INVALID' }));
    expect(await made.connection.fetchTransactions(made.fetchInput)).toMatchObject({ message: 'Too long ago.' });
    for (detail of [`Wrong ${IBAN}`, 'Token token-1 is bad', 'See https://bank.example/x', 'key-invented']) {
      expect(await made.connection.fetchTransactions(made.fetchInput)).toMatchObject({ reason: 'period_out_of_bounds', message: null });
    }
  });

  it('asks for one token for calls side by side and renews it a minute before its end', async () => {
    const made = ledger(() => page([]));
    await Promise.all([made.connection.fetchTransactions(made.fetchInput), made.connection.fetchTransactions(made.fetchInput)]);
    expect(made.state.tokens).toBe(1);
    made.state.time += 3_539_000;
    await made.connection.fetchTransactions(made.fetchInput);
    expect(made.state.tokens).toBe(1);
    made.state.time += 1_000;
    await made.connection.fetchTransactions(made.fetchInput);
    expect(made.state.tokens).toBe(2);
  });

  it('tries once more with a fresh token after a 401 TOKEN_', async () => {
    const made = ledger(() => undefined);
    const again = setup((request, path) => (path.includes('/transactions') ? (request.headers['authorization'] === 'Bearer token-1' ? tpp(401, 'TOKEN_EXPIRED') : page([])) : undefined));
    again.state.accounts = made.state.accounts;
    expect(await again.connection.fetchTransactions(again.fetchInput)).toMatchObject({ kind: 'fetched' });
    expect(again.state.tokens).toBe(2);
  });

  it('takes a refusal of the token endpoint as refused credentials and hides its text', async () => {
    const made = setup((_request, path) => (path.endsWith('/tokens') ? tpp(401, 'CERTIFICATE_INVALID', 'secret-invented') : undefined));
    expect(await made.connection.fetchTransactions(made.fetchInput)).toEqual({ kind: 'failed', reason: 'credentials_refused', message: null, connectionData: CONNECTION });
  });
});

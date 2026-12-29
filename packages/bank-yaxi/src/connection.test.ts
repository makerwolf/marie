import { createHmac } from 'node:crypto';
import {
  AccessExceededException,
  CanceledException,
  InterruptErrorException,
  PeriodOutOfBoundsException,
  ProviderErrorException,
  ServiceBlockedException,
  UnauthorizedException,
} from 'routex-client';
import { describe, expect, it, vi } from 'vitest';
import type { YaxiApi, YaxiBankInfo, YaxiRefresh, YaxiStep } from './api.js';
import { createYaxiConnection, type FetchYaxiArchive, type YaxiFailure } from './connection.js';

const SECRET_B64 = Buffer.from('a-test-secret-of-some-length').toString('base64');
const secret = new Uint8Array(Buffer.from(SECRET_B64, 'base64'));
const b64u = (value: string): string => Buffer.from(value).toString('base64url');
const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text));
const b64 = (text: string): string => Buffer.from(text).toString('base64');

/** What YAXI would return: a JWT signed with the secret that carries the ticket id of the ticket it was called with. */
function resultFor(ticketJwt: string, data: unknown, options: { key?: Uint8Array; ticketId?: string; exp?: number } = {}): string {
  const ticketId = options.ticketId ?? (JSON.parse(Buffer.from(ticketJwt.split('.')[1] as string, 'base64url').toString()).data.id as string);
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'HS256' }));
  const body = b64u(JSON.stringify({ exp: options.exp ?? 4_000_000_000, data: { ticketId, data } }));
  return `${head}.${body}.${createHmac('sha256', options.key ?? secret).update(`${head}.${body}`).digest('base64url')}`;
}

const ticketPayload = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1] as string, 'base64url').toString()) as { data: { service: string; id: string; data: unknown }; exp: number };

const redirectBank: YaxiBankInfo = { id: 'bank-1', displayName: 'Demo Bank', countries: ['XX', 'YY'], redirectOnly: true, labels: ['Beta'] };
const credentialBank: YaxiBankInfo = { id: 'bank-2', displayName: 'Credential Bank', countries: [], redirectOnly: false, labels: [] };

interface Fake extends YaxiApi {
  calls: string[];
  tickets: string[];
  queue: Array<YaxiStep | Error>;
  /** Answers of the refresh client (transactions and balances). */
  refreshQueue: Array<YaxiRefresh | Error>;
  /** What the refresh calls were asked, without the ticket. */
  refreshCalls: Array<{ service: string; userPresent: boolean; connectionData: string }>;
}

function fakeApi(queue: Array<YaxiStep | Error> = [], banks: YaxiBankInfo[] = [redirectBank, credentialBank]): Fake {
  const next = async (name: string, ticket: string): Promise<YaxiStep> => {
    fake.calls.push(name);
    fake.tickets.push(ticket);
    const item = fake.queue.shift();
    if (item === undefined) throw new Error('no answer queued');
    if (item instanceof Error) throw item;
    return item;
  };
  const fake: Fake = {
    calls: [],
    tickets: [],
    queue,
    refreshQueue: [],
    refreshCalls: [],
    async search(ticket, term) {
      fake.calls.push(`search:${term}`);
      fake.tickets.push(ticket);
      return banks;
    },
    async info(ticket, bankId) {
      fake.calls.push('info');
      fake.tickets.push(ticket);
      const bank = banks.find((candidate) => candidate.id === bankId);
      if (bank === undefined) throw new Error('unknown');
      return bank;
    },
    setRedirectUri: (uri) => void fake.calls.push(`redirect-uri:${uri}`),
    async registerRedirect({ ticket, handle, redirectUri }) {
      fake.calls.push(`register:${handle}:${redirectUri}`);
      fake.tickets.push(ticket);
      return `https://bank.example/auth/${handle}`;
    },
    accounts: ({ ticket }) => next('accounts', ticket),
    confirmAccounts: ({ ticket }) => next('confirmAccounts', ticket),
    async transactions({ ticket, connectionData, userPresent }) {
      return refresh('transactions', ticket, connectionData, userPresent);
    },
    async balances({ ticket, connectionData, userPresent }) {
      return refresh('balances', ticket, connectionData, userPresent);
    },
  };
  async function refresh(name: string, ticket: string, connectionData: Uint8Array, userPresent: boolean): Promise<YaxiRefresh> {
    fake.calls.push(name);
    fake.tickets.push(ticket);
    fake.refreshCalls.push({ service: name, userPresent, connectionData: Buffer.from(connectionData).toString() });
    const item = fake.refreshQueue.shift();
    if (item === undefined) throw new Error('no answer queued');
    if (item instanceof Error) throw item;
    return item;
  }
  return fake;
}

function setup(api: Fake, clock: { ms: number } = { ms: 1_800_000_000_000 }) {
  let counter = 0;
  const failures: YaxiFailure[] = [];
  const archives: Array<FetchYaxiArchive | null> = [];
  const connection = createYaxiConnection({
    onFailure: (failure, archive) => {
      failures.push(failure);
      archives.push(archive);
    },
    keyId: 'key-1',
    secret: SECRET_B64,
    environment: 'integration',
    clientFactory: () => api,
    now: () => clock.ms,
    randomId: () => `id-${++counter}`,
  });
  return { connection, clock, failures, archives };
}

const accountsResult = (api: Fake, data: unknown, connectionData?: string): YaxiStep => {
  // the ticket of the flow is the last one the fake saw
  const ticket = api.tickets.at(-1) as string;
  return { kind: 'result', jwt: resultFor(ticket, data), connectionData: connectionData === undefined ? undefined : bytes(connectionData) };
};

describe('searchBanks', () => {
  it('maps the listing; redirect only for banks without credentials', async () => {
    const api = fakeApi();
    const { connection } = setup(api);
    expect(await connection.searchBanks('demo')).toEqual([
      { id: 'bank-1', name: 'Demo Bank', country: 'XX', redirect: true, beta: true },
      { id: 'bank-2', name: 'Credential Bank', country: null, redirect: false, beta: false },
    ]);
    const ticket = ticketPayload(api.tickets[0] as string);
    expect(ticket.data.service).toBe('Accounts');
  });
});

describe('tickets', () => {
  it('are signed, short-lived, fresh per ticket and only for the three services', async () => {
    const api = fakeApi();
    const { connection } = setup(api);
    await connection.searchBanks('a');
    await connection.searchBanks('b');
    const [first, second] = api.tickets.map(ticketPayload);
    expect(first?.data.id).not.toBe(second?.data.id);
    expect(first?.exp).toBe(1_800_000_000 + 300);
    const [head, body, sig] = (api.tickets[0] as string).split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'HS256', kid: 'key-1' });
    expect(sig).toBe(createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url'));
  });

  it('carry the account and the range of a transactions fetch', async () => {
    const api = fakeApi();
    const { connection } = setup(api);
    api.refreshQueue.push({ result: [], connectionData: undefined });
    await connection.fetchTransactions({ bankId: 'bank-1', connectionData: b64('cd'), account: { iban: 'AT00', currency: 'EUR' }, from: '2026-10-01', to: '2026-10-31', userPresent: false });
    const ticket = ticketPayload(api.tickets[0] as string);
    expect(ticket.data.service).toBe('Transactions');
    expect(ticket.data.data).toEqual({ account: { iban: 'AT00', currency: 'EUR' }, range: { from: '2026-10-01', to: '2026-10-31' } });
  });
});

describe('the connect flow', () => {
  it('goes redirect, waiting, connected, with accounts and the connection data', async () => {
    const api = fakeApi([{ kind: 'redirect', url: 'https://bank.example/login', context: bytes('c1') }]);
    const { connection } = setup(api);

    const started = await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/return' });
    expect(started).toMatchObject({ kind: 'redirect', url: 'https://bank.example/login' });
    expect(api.calls).toEqual(['info', 'redirect-uri:http://127.0.0.1:1/return', 'accounts']);
    const flow = (started as { flow: string }).flow;
    // the flow handle is not the ticket (neither its token nor its id)
    const flowTicket = api.tickets.at(-1) as string;
    expect(flow).not.toBe(flowTicket);
    expect(flow).not.toBe(ticketPayload(flowTicket).data.id);
    expect(ticketPayload(flowTicket).exp).toBe(1_800_000_000 + 14 * 60);

    api.queue.push({ kind: 'confirmation', context: bytes('c2'), pollingDelaySeconds: 3 });
    expect(await connection.continueConnection(flow)).toEqual({ kind: 'waiting', flow, retryAfterSeconds: 3 });

    api.queue.push({ kind: 'confirmation', context: bytes('c3'), pollingDelaySeconds: undefined });
    expect(await connection.continueConnection(flow)).toEqual({ kind: 'waiting', flow, retryAfterSeconds: 2 });

    api.queue.push(
      accountsResult(api, [{ iban: 'AT611904300234573201', currency: 'EUR', ownerName: 'Max', bic: 'BKAUATWW', name: 'Konto' }], 'consent-1'),
    );
    expect(await connection.continueConnection(flow)).toEqual({
      kind: 'connected',
      accounts: [{ iban: 'AT611904300234573201', currency: 'EUR', name: 'Konto', ownerName: 'Max', bic: 'BKAUATWW' }],
      connectionData: b64('consent-1'),
    });
    // the same ticket ran through the whole flow
    expect(new Set(api.tickets.slice(-4)).size).toBe(1);
    // the flow is over
    expect(await connection.continueConnection(flow)).toMatchObject({ kind: 'failed', reason: 'expired' });
  });

  it('registers the redirect address when YAXI answers with a handle', async () => {
    const api = fakeApi([{ kind: 'redirect_handle', handle: 'h1', context: bytes('c1') }]);
    const { connection } = setup(api);
    const started = await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/return' });
    expect(started).toMatchObject({ kind: 'redirect', url: 'https://bank.example/auth/h1' });
    expect(api.calls).toContain('register:h1:http://127.0.0.1:1/return');
  });

  it('refuses a redirect address that is not https (or http to this machine) and ends the flow', async () => {
    for (const url of ['javascript:alert(1)', 'http://bank.example/login', 'file:///etc/passwd']) {
      const api = fakeApi([{ kind: 'redirect', url, context: bytes('c1') }]);
      const { connection } = setup(api);
      expect(await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/return' })).toMatchObject({ kind: 'failed', reason: 'provider_error' });
    }
    // the address registered for a handle is checked too
    const api = fakeApi([{ kind: 'redirect_handle', handle: 'h1', context: bytes('c1') }]);
    api.registerRedirect = async () => 'javascript:alert(1)';
    const { connection } = setup(api);
    expect(await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/return' })).toMatchObject({ kind: 'failed', reason: 'provider_error' });
  });

  it('holds at most 100 flows, drops the oldest first, and forgets a flow that is dropped', async () => {
    const api = fakeApi();
    const { connection } = setup(api);
    const handles: string[] = [];
    for (let index = 0; index < 101; index += 1) {
      api.queue.push({ kind: 'redirect', url: 'https://bank.example/x', context: bytes('c') });
      handles.push(((await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/return' })) as { flow: string }).flow);
    }
    expect(await connection.continueConnection(handles[0] as string)).toMatchObject({ kind: 'failed', reason: 'expired' });
    api.queue.push({ kind: 'confirmation', context: bytes('c2'), pollingDelaySeconds: 1 });
    expect(await connection.continueConnection(handles[100] as string)).toMatchObject({ kind: 'waiting' });
    connection.dropFlow?.(handles[100] as string);
    expect(await connection.continueConnection(handles[100] as string)).toMatchObject({ kind: 'failed', reason: 'expired' });
  });

  it('starts no call of the refresh client after the deadline signal', async () => {
    const api = fakeApi();
    const { connection } = setup(api);
    const outcome = await connection.fetchTransactions({ bankId: 'bank-1', connectionData: b64('d'), account: { iban: 'AT00', currency: 'EUR' }, from: '2026-10-01', userPresent: false, signal: AbortSignal.abort() });
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'provider_error' });
    expect(api.refreshCalls).toHaveLength(0);
  });

  it('refuses a bank that is not a redirect bank, before any consent is asked', async () => {
    const api = fakeApi();
    const { connection } = setup(api);
    expect(await connection.startConnection({ bankId: 'bank-2', returnUrl: 'http://127.0.0.1:1/r' })).toEqual({ kind: 'failed', reason: 'unsupported_bank', message: null });
    expect(api.calls).toEqual(['info']);
  });

  it('fails with unsupported_bank on a selection or input dialog and drops the flow', async () => {
    const api = fakeApi([{ kind: 'input' }]);
    const { connection } = setup(api);
    expect(await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' })).toMatchObject({ kind: 'failed', reason: 'unsupported_bank' });

    const second = fakeApi([{ kind: 'redirect', url: 'https://b/x', context: bytes('c') }, { kind: 'input' }]);
    const { connection: other } = setup(second);
    const started = (await other.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' })) as { flow: string };
    expect(await other.continueConnection(started.flow)).toMatchObject({ kind: 'failed', reason: 'unsupported_bank' });
    expect(await other.continueConnection(started.flow)).toMatchObject({ kind: 'failed', reason: 'expired' });
  });

  it('expires a flow after 15 minutes', async () => {
    const api = fakeApi([{ kind: 'redirect', url: 'https://b/x', context: bytes('c') }]);
    const { connection, clock } = setup(api);
    const started = (await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' })) as { flow: string };
    clock.ms += 15 * 60 * 1000 + 1;
    expect(await connection.continueConnection(started.flow)).toEqual({ kind: 'failed', reason: 'expired', message: null });
    expect(api.calls).not.toContain('confirmAccounts');
  });

  it('answers an unknown flow with expired', async () => {
    const { connection } = setup(fakeApi());
    expect(await connection.continueConnection('nope')).toEqual({ kind: 'failed', reason: 'expired', message: null });
  });

  it('passes a cancel and the bank\'s message through and drops the flow', async () => {
    const api = fakeApi([{ kind: 'redirect', url: 'https://b/x', context: bytes('c') }]);
    const { connection } = setup(api);
    const started = (await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' })) as { flow: string };
    api.queue.push(new CanceledException());
    expect(await connection.continueConnection(started.flow)).toEqual({ kind: 'failed', reason: 'canceled', message: null });
    api.queue.push(Object.assign(new UnauthorizedException('Please log in again.'), {}));
    const second = (await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' })) as { kind: string; reason?: string; message?: string };
    expect(second).toMatchObject({ kind: 'failed', reason: 'needs_person', message: 'Please log in again.' });
  });

  it('refuses a result with a wrong signature or ticket id', async () => {
    const api = fakeApi([]);
    const { connection } = setup(api);
    for (const make of [
      (ticket: string) => resultFor(ticket, [], { key: new Uint8Array(Buffer.from('other-secret')) }),
      (ticket: string) => resultFor(ticket, [], { ticketId: 'someone-elses' }),
      (ticket: string) => resultFor(ticket, [], { exp: 1 }),
    ]) {
      api.queue.push({ kind: 'redirect', url: 'https://b/x', context: bytes('c') });
      const started = (await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' })) as { flow: string };
      api.queue.push({ kind: 'result', jwt: make(api.tickets.at(-1) as string), connectionData: bytes('cd') });
      expect(await connection.continueConnection(started.flow)).toEqual({ kind: 'failed', reason: 'provider_error', message: null });
    }
  });

  it('is of no use without connection data', async () => {
    const api = fakeApi([]);
    const { connection } = setup(api);
    api.queue.push({ kind: 'redirect', url: 'https://b/x', context: bytes('c') });
    const started = (await connection.startConnection({ bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' })) as { flow: string };
    api.queue.push(accountsResult(api, [{ iban: 'AT00', currency: 'EUR' }]));
    expect(await connection.continueConnection(started.flow)).toMatchObject({ kind: 'failed', reason: 'provider_error' });
  });
});

describe('fetchTransactions (refresh client)', () => {
  const input = { bankId: 'bank-1', connectionData: b64('old'), account: { iban: 'AT611904300234573201', currency: 'EUR' }, from: '2026-10-01', userPresent: false };
  const payload = [
    { status: 'BOOKED', bookingDate: '2026-10-05', amount: { amount: '-5.00', currency: 'EUR' }, creditor: { name: 'X' }, entryReference: 'r1' },
    { status: 'PENDING', amount: { amount: '-1.00', currency: 'EUR' } },
  ];

  it('returns booked entries, the pending count, the raw result and the rotated connection data', async () => {
    const api = fakeApi();
    api.refreshQueue.push({ result: payload, connectionData: bytes('new') });
    const { connection } = setup(api);
    const outcome = await connection.fetchTransactions(input);
    expect(outcome.kind).toBe('fetched');
    if (outcome.kind !== 'fetched') return;
    expect(outcome.entries).toHaveLength(1);
    expect(outcome.entries[0]).toMatchObject({ entryReference: 'r1', entry: { amount: -500, bookingDate: '2026-10-05' } });
    expect(outcome.pending).toBe(1);
    expect(JSON.parse(new TextDecoder().decode(outcome.raw))).toEqual(payload);
    expect(outcome.connectionData).toBe(b64('new'));
  });

  it('passes whether the person is present, and the connection data as bytes', async () => {
    const api = fakeApi();
    api.refreshQueue.push({ result: [], connectionData: undefined }, { result: [], connectionData: undefined });
    const { connection } = setup(api);
    await connection.fetchTransactions({ ...input, userPresent: true });
    await connection.fetchTransactions({ ...input, userPresent: false });
    expect(api.refreshCalls).toEqual([
      { service: 'transactions', userPresent: true, connectionData: 'old' },
      { service: 'transactions', userPresent: false, connectionData: 'old' },
    ]);
  });

  it('keeps the connection data passed in when none rotated, and reads null as no entries', async () => {
    const api = fakeApi();
    api.refreshQueue.push({ result: null, connectionData: undefined });
    const { connection } = setup(api);
    const outcome = await connection.fetchTransactions(input);
    expect(outcome).toMatchObject({ kind: 'fetched', entries: [], pending: 0, connectionData: b64('old') });
    if (outcome.kind === 'fetched') expect(new TextDecoder().decode(outcome.raw)).toBe('[]');
  });

  it('reads the forms the library may hand out: decoded status, Date objects', async () => {
    const api = fakeApi();
    api.refreshQueue.push({
      result: [{ status: 'BOOKED', bookingDate: new Date('2026-10-05T00:00:00Z'), valueDate: '2026-10-06', amount: { amount: '2.50', currency: 'EUR' } }],
      connectionData: undefined,
    });
    const { connection } = setup(api);
    const outcome = await connection.fetchTransactions(input);
    expect(outcome).toMatchObject({ kind: 'fetched', entries: [{ entry: { bookingDate: '2026-10-05', valueDate: '2026-10-06', amount: 250 } }] });
  });

  it('is a provider error with the newest connection data when an entry cannot be read', async () => {
    const api = fakeApi();
    api.refreshQueue.push({ result: [{ status: 'BOOKED', bookingDate: '2026-10-05', amount: { amount: '1.001', currency: 'EUR' } }], connectionData: bytes('new') });
    const { connection } = setup(api);
    expect(await connection.fetchTransactions(input)).toEqual({ kind: 'failed', reason: 'provider_error', message: null, connectionData: b64('new') });
  });

  it.each([
    [new CanceledException(), 'canceled'],
    [new UnauthorizedException(), 'needs_person'],
    [new InterruptErrorException(), 'needs_person'],
    [new ServiceBlockedException('ACTION_REQUIRED', 'Log in to your online banking.'), 'needs_person'],
    [new AccessExceededException('Too many calls today.'), 'limit_reached'],
    [new PeriodOutOfBoundsException(), 'period_out_of_bounds'],
    [new ProviderErrorException('MAINTENANCE', 'The bank is down.'), 'provider_error'],
    [new Error('boom with AT611904300234573201'), 'provider_error'],
  ] as const)('maps %s to %s', async (error, reason) => {
    const api = fakeApi();
    api.refreshQueue.push(error);
    const { connection } = setup(api);
    const outcome = await connection.fetchTransactions(input);
    expect(outcome).toMatchObject({ kind: 'failed', reason, connectionData: b64('old') });
    // a text of the bank is passed on; the message of an unknown error (which could carry values) is not
    const message = (outcome as { message: string | null }).message;
    if (error instanceof Error && error.constructor === Error) expect(message).toBeNull();
    else expect(message).toBe((error as { userMessage?: string }).userMessage ?? null);
  });
});

describe('fetchBalance (refresh client)', () => {
  const input = { bankId: 'bank-1', connectionData: b64('old'), account: { iban: 'AT611904300234573201', currency: 'EUR' }, userPresent: true };

  it('returns the booked balance in minor units and the newest connection data', async () => {
    const api = fakeApi();
    api.refreshQueue.push({
      result: { balances: [{ account: { iban: 'AT611904300234573201' }, balances: [{ amount: '2500.10', currency: 'EUR', balanceType: 'BOOKED' }] }] },
      connectionData: bytes('new'),
    });
    const { connection } = setup(api);
    expect(await connection.fetchBalance(input)).toEqual({ kind: 'balance', booked: 250010, currency: 'EUR', connectionData: b64('new') });
    expect(api.refreshCalls).toEqual([{ service: 'balances', userPresent: true, connectionData: 'old' }]);
  });

  it('maps failures like a transactions fetch', async () => {
    const api = fakeApi();
    api.refreshQueue.push(new AccessExceededException());
    const { connection } = setup(api);
    expect(await connection.fetchBalance({ ...input, userPresent: false })).toEqual({ kind: 'failed', reason: 'limit_reached', message: null, connectionData: b64('old') });
  });
});

describe('the options', () => {
  it('refuse an empty key id or secret without echoing the secret', () => {
    expect(() => createYaxiConnection({ keyId: ' ', secret: SECRET_B64, environment: 'production' })).toThrow();
    expect(() => createYaxiConnection({ keyId: 'k', secret: '', environment: 'production' })).toThrow(/secret/);
  });

  it('never logs', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    const api = fakeApi([new Error('x')]);
    const { connection } = setup(api);
    await connection.searchBanks('x');
    api.refreshQueue.push(new Error('y'));
    await connection.fetchBalance({ bankId: 'bank-1', connectionData: b64('old'), account: { iban: 'AT00', currency: 'EUR' }, userPresent: false });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('what the log is told about a failure', () => {
  const start = { bankId: 'bank-1', returnUrl: 'http://127.0.0.1:1/r' };
  const redirect: YaxiStep = { kind: 'redirect', url: 'https://b/x', context: bytes('c') };
  const confirmWith = async (make: (api: Fake) => YaxiStep | Error) => {
    const api = fakeApi([redirect]);
    api.traceId = () => new Uint8Array([0xab, 0x01]);
    const { connection, failures } = setup(api);
    const { flow } = (await connection.startConnection(start)) as { flow: string };
    api.queue.push(make(api));
    const outcome = await connection.continueConnection(flow);
    return { outcome, failures, ticketId: ticketPayload(api.tickets.at(-1) as string).data.id };
  };

  it('names the exception, its code, the step, the ticket id and the trace, never the text of the bank', async () => {
    const { outcome, failures, ticketId } = await confirmWith(() => new ProviderErrorException('Maintenance', 'Konto AT611904300234573201 gesperrt'));
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'provider_error' });
    expect(failures).toEqual([{ step: 'confirm', reason: 'provider_error', error: 'ProviderErrorException', code: 'MAINTENANCE', ticketId, traceId: 'ab01' }]);
    expect(JSON.stringify(failures)).not.toContain('AT61');
  });

  it('hands over the diagnostic archive of the call with its own ticket, except when the person canceled', async () => {
    const run = async (error: Error, withTrace = true) => {
      const api = fakeApi([redirect, error]);
      const asked: Array<[string, Uint8Array]> = [];
      api.traceId = () => (withTrace ? new Uint8Array([0xab, asked.length]) : undefined);
      api.trace = async (ticket, traceId) => (asked.push([ticket, traceId]), 'sealed');
      const { connection, archives } = setup(api);
      const { flow } = (await connection.startConnection(start)) as { flow: string };
      await connection.continueConnection(flow);
      expect(asked).toEqual([]);
      return { api, asked, archives };
    };
    const { api, asked, archives } = await run(new ProviderErrorException());
    expect(archives).toHaveLength(1);
    // twice: a second try asks for the same trace, although the client meanwhile holds the id of the first try
    expect([await archives[0]?.(), await archives[0]?.()]).toEqual(['sealed', 'sealed']);
    expect(asked).toEqual([0, 1].map(() => [api.tickets.at(-1), new Uint8Array([0xab, 0])]));
    expect((await run(new CanceledException())).archives).toEqual([null]);
    expect((await run(new ProviderErrorException(), false)).archives).toEqual([null]);
  });

  it('tells apart the answers MARIE itself refuses', async () => {
    const kinds: Array<[(api: Fake) => YaxiStep | Error, string, string | null]> = [
      [(api) => accountsResult(api, [{ iban: 'AT00', currency: 'EUR' }]), 'NoConnectionData', null],
      [(api) => ({ kind: 'result', jwt: resultFor(api.tickets.at(-1) as string, [], { ticketId: 'other' }), connectionData: bytes('cd') }), 'ResultVerificationError', 'ticket_id'],
      [(api) => ({ kind: 'result', jwt: resultFor(api.tickets.at(-1) as string, [], { exp: 1 }), connectionData: bytes('cd') }), 'ResultVerificationError', 'expired'],
      [(api) => accountsResult(api, 'no list', 'cd'), 'MappingError', 'bad_shape'],
      [() => ({ kind: 'input' }), 'InputRequired', null],
      [() => ({ kind: 'redirect', url: 'http://bank.example/x', context: bytes('c') }), 'UnsafeRedirect', null],
    ];
    for (const [make, error, code] of kinds) expect((await confirmWith(make)).failures).toMatchObject([{ step: 'confirm', error, code }]);
  });

  it('covers the search, the start and the fetches, and says nothing when a call works', async () => {
    const api = fakeApi([new CanceledException()]);
    const { connection, failures } = setup(api);
    await connection.searchBanks('demo');
    expect(failures).toEqual([]);
    await connection.startConnection(start);
    await connection.startConnection({ ...start, bankId: 'nope' });
    api.refreshQueue.push(new UnauthorizedException(), new InterruptErrorException());
    const account = { iban: 'AT00', currency: 'EUR' };
    await connection.fetchTransactions({ bankId: 'bank-1', connectionData: b64('d'), account, from: '2026-10-01', userPresent: false });
    await connection.fetchBalance({ bankId: 'bank-1', connectionData: b64('d'), account, userPresent: false });
    api.search = async () => Promise.reject(new Error('down'));
    await expect(connection.searchBanks('demo')).rejects.toThrow();
    expect(failures.map(({ step, reason, error, traceId }) => [step, reason, error, traceId])).toEqual([
      ['accounts', 'canceled', 'CanceledException', null],
      ['info', 'provider_error', 'Error', null],
      ['transactions', 'needs_person', 'UnauthorizedException', null],
      ['balances', 'needs_person', 'InterruptErrorException', null],
      ['search', 'provider_error', 'Error', null],
    ]);
  });
});

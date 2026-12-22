import { vi } from 'vitest';

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: any;
  readonly headers: Headers;
}

export type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | undefined;
export type Handler = (call: Call) => Reply | Promise<Reply>;

/**
 * Replaces `fetch` with a table of handlers keyed by `"METHOD /path"`. A request without a handler fails the test:
 * nothing in the app may talk to a server the test did not describe.
 */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const table = new Map(Object.entries(routes));
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    const key = `${method} ${url.pathname}`;
    const call: Call = {
      method,
      path: url.pathname,
      query: url.searchParams,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    const handler = table.get(key);
    if (handler === undefined) throw new Error(`Unexpected request: ${key}`);
    const reply = await handler(call);
    const status = reply?.status ?? 200;
    const headers = { 'Content-Type': 'application/json', ...reply?.headers };
    if (status === 204) return new Response(null, { status, headers });
    return new Response(JSON.stringify(reply?.body ?? {}), { status, headers });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    /** Replace or add a handler during a test. */
    on: (key: string, handler: Handler) => table.set(key, handler),
    callsTo: (key: string) => calls.filter((call) => `${call.method} ${call.path}` === key),
  };
}

export const ok = (body: unknown): Reply => ({ body });
export const fail = (status: number, reason: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Reply => ({
  status,
  body: { error: { reason, message, ...extra } },
  headers,
});

export interface Org {
  id: string;
  name: string;
  country: string;
  baseCurrency: string;
  role: 'owner' | 'member' | 'advisor_reads' | 'advisor_books';
  agentsAllowed: boolean;
}
export const OWNER: Org = { id: 'org-1', name: 'Muster Beratung', country: 'AT', baseCurrency: 'EUR', role: 'owner', agentsAllowed: true };

export function sessionView(overrides: Partial<{ role: 'owner' | 'member' | 'advisor_reads' | 'advisor_books'; scopes: string[]; organizations: Org[] }> = {}) {
  const role = overrides.role ?? 'owner';
  const organization = { ...OWNER, role, agentsAllowed: role !== 'advisor_reads' };
  return {
    user: { id: 'u-1', email: 'maria@example.test', displayName: 'Maria Muster' },
    organization,
    organizations: overrides.organizations ?? [organization],
    scopes: overrides.scopes ?? (role === 'advisor_reads' ? ['ledger:read', 'receipts:read'] : ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'contacts:read', 'contacts:write', 'agents:read', 'agents:write', 'bank_connections:write', 'setup:write']),
    session: { id: 's-1', expiresAt: '2026-12-03T10:00:00.000Z', idleTimeoutSeconds: 14_400, remembered: false },
    commandsVersion: 'abc',
    rememberDays: 30,
    rememberMaxDays: 90,
  };
}

export const ACCOUNTS = [
  { id: 'a-exp', key: 'at:ea.advertising', name: 'Werbung und Marketing', kind: 'expense', active: true, templateKey: null, systemRole: null, defaultTaxCode: null, deductibleBp: 10000, visibleInSimpleMode: true, parentId: null, imported: false },
  { id: 'a-bank', key: 'at:sys.bank', name: 'Bank', kind: 'asset', active: true, templateKey: null, systemRole: 'bank', defaultTaxCode: null, deductibleBp: 10000, visibleInSimpleMode: true, parentId: null, imported: false },
];

export const ENTRY = {
  id: 'e-1',
  entryDate: '2026-03-15',
  description: 'Büromaterial März',
  sourceType: 'receipt',
  status: 'posted',
  sequenceNo: 1,
  postedAt: '2026-03-16T08:00:00.000Z',
  reversesEntryId: null,
  reversedByEntryId: null,
  lines: [
    { accountId: 'a-exp', amount: 12_000, currency: 'EUR', tax: { code: 'AT:vat.standard', rateBp: 2000, baseAmount: 10_000, amount: 2000 }, receiptId: 'r-1' },
    { accountId: 'a-bank', amount: -12_000, currency: 'EUR' },
  ],
};

/** An entry as `journal.list` returns it: no lines, but what it is worth and where it came from. */
export function listItem(overrides: Record<string, unknown> = {}) {
  const { lines: _lines, ...summary } = ENTRY;
  return { ...summary, sourceId: null, debitTotals: [{ currency: 'EUR', amount: 12_000 }], ...overrides };
}

export const PERIOD = { id: 'p-1', validFrom: '2026-01-01', validTo: null, vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net', flatRateScheme: null };

/** `setup.get` of an organization that has finished its set-up list (dismissed): the list stays out of the way of the other screens. */
export const SETUP_DISMISSED = { origin: 'new', listDismissed: true, taxProfile: true, items: { company: true, importCompleted: false, bankAccounts: 1, bankFetchKey: false, bankConnections: 0, mail: true } };

/** The routes of a signed-in owner with a set-up organization and one posted entry. */
export function signedInRoutes(overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'GET /api/auth/session': () => ok(sessionView()),
    'POST /api/commands/archived_invoice.list': () => ok({ invoices: [], total: 0, nextAfterId: null }),
    'POST /api/commands/tax_profile.list': () => ok({ periods: [PERIOD] }),
    'POST /api/commands/setup.get': () => ok(SETUP_DISMISSED),
    'POST /api/commands/overview.money_flow': () => ok({ currency: 'EUR', from: '2026-01-01', to: '2026-12-31', interval: 'month', buckets: [], moneyIn: 0, moneyOut: 0, previous: null, receipts: null, accounts: [] }),
    'POST /api/commands/journal.list': () => ok({ entries: [listItem()], nextAfterId: null }),
    'POST /api/commands/journal.get': () => ok(ENTRY),
    'POST /api/commands/account.list': () => ok({ accounts: ACCOUNTS }),
    'GET /api/auth/sessions': () => ok({ sessions: [] }),
    'GET /api/me/themes': () => ok({ themes: [], choice: null }),
    'POST /api/commands/vat_return.list': () => ok({ filings: [], nextAfterId: null }),
    'GET /api/pending-actions': () => ok({ pendingActions: [], nextBefore: null }),
    'POST /api/commands/receipt.line_proposals': () => ok({ source: null, supplierReceipts: 0, mixed: false, lines: [] }),
    'POST /api/commands/tax_code.list': () =>
      ok({ codes: [{ key: 'AT:vat.standard', direction: 'both', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }] }),
    ...overrides,
  };
}

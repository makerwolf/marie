/**
 * The booking file for the tax advisor's program end to end (ADR-0080): an advisor who only reads uploads the chart of the office, assigns accounts and downloads the
 * entries through a real server. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from '../commands.js';
import { hashPassword } from '../web/password.js';
import { SecretBox } from '../web/secret-box.js';
import { startWebServer, type WebServer } from '../web/server.js';
import { generateTotpSecret, timeStep, totp } from '../web/totp.js';
import { hashRecoveryCode, newRecoveryCode } from '../web/tokens.js';

const FAST = { memory: 256, passes: 1, parallelism: 1 };
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };
type Out = Record<string, any>;

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
  json(): any;
}

class Client {
  cookie: string | undefined;
  readonly address = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
  constructor(readonly origin: string) {}

  async send(method: string, path: string, body?: unknown): Promise<Reply> {
    const url = new URL(this.origin);
    const headers: Record<string, string> = { 'x-forwarded-for': this.address, origin: this.origin, 'sec-fetch-site': 'same-origin', 'x-marie-request': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) };
    if (this.cookie !== undefined) headers['cookie'] = this.cookie;
    return new Promise((resolve, reject) => {
      const req = request({ host: url.hostname, port: url.port, method, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const set = (res.headers['set-cookie'] ?? []).find((value) => /^(__Host-)?marie_session=/u.test(value));
          if (set !== undefined) this.cookie = set.split(';')[0];
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: buffer, json: () => JSON.parse(buffer.toString('utf8')) });
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  get = (path: string) => this.send('GET', path);
  post = (path: string, body: unknown = {}) => this.send('POST', path, body);
}

describe.skipIf(!databaseTestsEnabled)('the booking file through HTTP', () => {
  let t: TestDatabase;
  let app: WebServer;
  let files: InMemoryFileStore;
  let executor: CommandExecutor;
  let a: { id: string; user: string };
  let b: { id: string; user: string };
  const accountsA: Record<string, string> = {};
  let now = new Date('2026-12-05T10:00:00Z');
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const ctx = (org: { id: string; user: string }, actor?: Actor): CommandContext => ({ actor: actor ?? ({ type: 'user', id: org.user, scopes } as Actor), channel: 'api', organizationId: org.id, now });
  const run = async (org: { id: string; user: string }, name: string, input: unknown): Promise<Out> => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Out;
  };
  const post = async (org: { id: string; user: string }, entryId: string) => run(org, 'journal.post', { id: entryId });

  // The password and the second factor of an account, set the way the API test does it.
  async function accountFor(org: { id: string; user: string }, role: 'member' | 'advisor_reads' | 'advisor_books', email: string) {
    const userId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ($1, $2) RETURNING id`, [email, `Person ${email}`])).rows[0]?.id as string;
    await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, agents_allowed) VALUES ($1, $2, $3, false)`, [org.id, userId, role]);
    const secret = generateTotpSecret();
    const password = `pw-${randomBytes(9).toString('hex')}`;
    await app.auth.store.replaceCredential(userId, await hashPassword(password, FAST), app.auth.sealTotpSecret(userId, secret), now);
    await app.auth.store.confirmPendingTotp(userId, timeStep(now) - 1000, now);
    await app.auth.store.replaceRecoveryCodes(userId, Array.from({ length: 10 }, newRecoveryCode).map(hashRecoveryCode));
    const client = new Client(app.origin);
    const first = await client.post('/api/auth/sign-in', { email, password });
    expect(first.status).toBe(200);
    now = new Date(now.getTime() + 30_000);
    const second = await client.post('/api/auth/second-factor', { pendingToken: first.json().pendingToken, code: totp(secret, now) });
    expect(second.status).toBe(200);
    return { client, userId };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    files = new InMemoryFileStore();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, files]]) });
    const createdA = await createOrganization(t.db, { name: 'Muster Fotografie', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'owner-a@example.test', ownerName: 'Olga Owner' });
    const createdB = await createOrganization(t.db, { name: 'Beta KG', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'owner-b@example.test', ownerName: 'Bernd Beta' });
    a = { id: createdA.organizationId, user: createdA.ownerUserId };
    b = { id: createdB.organizationId, user: createdB.ownerUserId };
    for (const org of [a, b]) {
      await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(org, 'tax_profile.set', { validFrom: '2025-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      await run(org, 'organization_profile.set', PROFILE);
    }
    for (const account of (await run(a, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>) if (account.templateKey !== null) accountsA[account.templateKey] = account.id;

    // An expense with input tax and a scan (entry 1), an invoice paid in part (entry 2), a reversal of the expense's fee twin (entries 3 and 4), the tax office (entry 5).
    const receipt = (await run(a, 'receipt.capture', { fileName: 'Scän 1.pdf', contentBase64: encodeBase64(samplePdf('R-1')) }))['receipt'].id as string;
    await run(a, 'receipt.update', { id: receipt, supplierName: 'Foto Handel GmbH', documentNumber: 'R-2026-1', issueDate: '2026-03-01', currency: 'EUR', netTotal: 50_00, taxTotal: 10_00, grossTotal: 60_00, lines: [{ description: 'Papier', accountId: accountsA['AT:ea.office_supplies'], taxCodeKey: 'AT:vat.standard', net: 50_00, tax: 10_00 }] });
    await run(a, 'receipt.mark_ready', { id: receipt });
    await post(a, (await run(a, 'receipt.book', { id: receipt, paymentDate: '2026-03-02', paymentAccount: 'bank' }))['entry'].id);
    const contact = (await run(a, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
    const invoice = (await run(a, 'invoice.issue', { id: (await run(a, 'invoice.draft.create', { contactId: contact, issueDate: '2026-03-10', serviceFrom: '2026-03-10', serviceTo: '2026-03-10', lines: [{ name: 'Fotoshooting', unitPrice: 1000_00 }] }))['id'] }))['id'] as string;
    await post(a, (await run(a, 'invoice.record_payment', { id: invoice, paymentDate: '2026-03-20', amount: 600_00, account: 'bank' }))['entry'].id);
    const fee = await run(a, 'booking.record_expense', { paymentDate: '2026-03-21', paymentAccount: 'bank', description: 'Kabel', lines: [{ accountId: accountsA['AT:ea.bank_fees'], taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }] });
    const feeId = (fee['entry']?.id ?? fee['id']) as string;
    await post(a, feeId);
    await run(a, 'journal.reverse', { id: feeId });
    const vat = await run(a, 'journal.draft.create', { entryDate: '2026-03-25', description: 'Finanzamt', lines: [{ accountId: accountsA['AT:sys.vat_payable'], amount: 90_00, currency: 'EUR' }, { accountId: accountsA['AT:sys.bank'], amount: -90_00, currency: 'EUR' }] });
    await post(a, vat['id']);

    app = await startWebServer({ secrets: new SecretBox(randomBytes(32)), db: t.db, fileStore: files, port: 0, trustedProxies: 1, clock: () => now, auth: { passwordParameters: FAST, idleSeconds: 3600, absoluteSeconds: 7200 }, log: () => undefined });
  });
  afterAll(async () => {
    await app?.stop();
    await t?.drop();
  });

  const CHART = 'Konto;Bezeichnung\r\n2800;Bank\r\n3520;USt-Zahllast\r\n4000;Erlöse 20 %\r\n4010;Erlöse 10 %\r\n7600;Büromaterial\r\n7790;Spesen des Geldverkehrs\r\n';
  const upload = (text: string) => ({ program: 'rzl', fileName: 'Kontenplan.csv', contentBase64: encodeBase64(new TextEncoder().encode(text)) });
  const query = (onlyNew: boolean, from = '2026-03-01', to = '2026-03-31') => `/api/booking-file?from=${from}&to=${to}&onlyNew=${onlyNew}&withAssets=true`;
  const rowsOf = (body: Buffer): string[][] => new TextDecoder('windows-1252').decode(unzipSync(new Uint8Array(body))['buchungen.csv']).split('\r\n').slice(0, -1).map((row) => row.split(';'));

  it('lets an advisor who only reads upload the chart, assign the accounts and download the file', async () => {
    const { client } = await accountFor(a, 'advisor_reads', 'advisor@example.test');
    const call = async (name: string, input: unknown) => {
      const reply = await client.post(`/api/commands/${name}`, input);
      return { status: reply.status, body: reply.json() };
    };
    const empty = (await call('booking_file.get', {})).body;
    expect(empty).toMatchObject({ programs: [{ key: 'rzl', name: 'RZL' }], chart: null, chartAccounts: [], runs: [] });
    expect((await client.get(query(true))).json().error.reason).toBe('advisor_chart_missing');

    expect((await call('booking_file.read_chart', { fileName: 'Kontenplan.csv', contentBase64: upload(CHART).contentBase64 })).body).toMatchObject({ columns: { number: 0, name: 1 }, accountCount: 6, duplicates: 0 });
    expect((await call('booking_file.set_chart', upload(CHART))).body).toEqual({ accountCount: 6, lostAssignments: 0 });
    const state = (await call('booking_file.get', {})).body;
    expect(state.chart).toMatchObject({ program: 'rzl', fileName: 'Kontenplan.csv', uploadedBy: 'Person advisor@example.test', accountCount: 6 });

    // nothing is assigned: the preview names every account, the download is refused
    const range = { from: '2026-03-01', to: '2026-03-31', onlyNew: true, withAssets: true };
    const before = (await call('booking_file.preview', range)).body;
    expect(before.written).toBe(0);
    expect(before.openAssignments.length).toBeGreaterThanOrEqual(4);
    expect((await client.get(query(true))).json().error.reason).toBe('booking_file_accounts_open');

    const byId = new Map((state.accounts as Array<{ accountId: string; kind: string; vat: boolean; taxCodes: Array<{ taxCode: string }> }>).map((account) => [account.accountId, account]));
    const revenue = [...byId.values()].find((account) => account.kind === 'income') as { accountId: string };
    const assignments = [...byId.values()].map(({ accountId, kind, vat }) => ({ accountId, taxCode: null, number: vat ? 3520 : kind === 'income' ? 4010 : kind === 'expense' ? 7600 : 2800 }));
    expect((await call('booking_file.assign', { assignments: [{ accountId: revenue.accountId, taxCode: null, number: 9999 }] })).body.error.code).toBe('advisor_account_unknown');
    // the number for one tax code goes before the one of the account
    expect((await call('booking_file.assign', { assignments: [...assignments, { accountId: revenue.accountId, taxCode: 'AT:vat.standard', number: 4000 }] })).status).toBe(200);

    const preview = (await call('booking_file.preview', range)).body;
    expect(preview).toMatchObject({ written: 5, before: 0, skippedCount: 0, openAssignments: [], documents: { count: 2 } });

    const reply = await client.get(query(true));
    expect(reply.status, reply.body.toString('utf8').slice(0, 300)).toBe(200);
    expect(String(reply.headers['content-disposition'])).toContain('rzl_2026-03-01_2026-03-31.zip');
    const zip = unzipSync(new Uint8Array(reply.body));
    const names = Object.keys(zip);
    expect(names.slice(0, 3)).toEqual(['LIESMICH.txt', 'buchungen.csv', 'pruefen.csv']);
    const rows = rowsOf(reply.body);
    const short = rows.map((row) => [row[0], row[1], row[3], row[6], row[7], row[8], row[16], row[17], row[19]].join(' '));
    expect(short).toEqual([
      '7600 2800 02032026 50,00 0,00 10,00 20 1 1',
      '2800 7600 02032026 0,00 60,00 0,00 20 1 1',
      '4000 2800 20032026 0,00 500,00 100,00 20 2 1',
      '2800 4000 20032026 600,00 0,00 0,00 20 2 1',
      '7600 2800 21032026 10,00 0,00 2,00 20 1 1',
      '2800 7600 21032026 0,00 12,00 0,00 20 1 1',
      '7600 2800 21032026 0,00 10,00 -2,00 20 1 1',
      '2800 7600 21032026 12,00 0,00 0,00 20 1 1',
      '3520 2800 25032026 90,00 0,00 0,00   1',
      '2800 3520 25032026 0,00 90,00 0,00   1',
    ]);
    // every document the file names is in the archive under that name
    const paths = [...new Set(rows.map((row) => row[36]).filter((path) => path !== ''))] as string[];
    expect(paths).toHaveLength(2);
    for (const path of paths) expect(names).toContain(path.replace('\\', '/'));
    expect(rows[0]?.[31]).toBe('R-2026-1');

    // the same entries are not handed over twice, unless the person wants it; an entry booked later into the period is found
    // (the server remembers a run after the last byte went out, so the answer can be here first)
    const remembered = (runs: number) => expect.poll(async () => (await call('booking_file.get', {})).body.runs.length, { timeout: 10_000 }).toBe(runs);
    await remembered(1);
    expect((await client.get(query(true))).json().error.reason).toBe('booking_file_empty');
    expect(rowsOf((await client.get(query(false))).body)).toHaveLength(10);
    await remembered(2);
    const late = await run(a, 'journal.draft.create', { entryDate: '2026-03-05', description: '=Nachtrag; spät', lines: [{ accountId: accountsA['AT:ea.bank_fees'], amount: 5_00, currency: 'EUR' }, { accountId: accountsA['AT:sys.bank'], amount: -5_00, currency: 'EUR' }] });
    await post(a, late['id']);
    expect((await call('booking_file.preview', range)).body).toMatchObject({ written: 1, before: 5 });
    const later = rowsOf((await client.get(query(true))).body);
    expect(later.map((row) => row[23])).toEqual(['Nachtrag, spät', 'Nachtrag, spät']);
    await remembered(3);

    // the downloads and the changes stand in the audit log, without the content of the chart
    const audit = (await t.admin.query<{ command: string; entry: unknown }>(`SELECT command, entry FROM audit_event WHERE organization_id = $1 AND command LIKE 'booking_file.%' ORDER BY command`, [a.id])).rows;
    expect(audit.map((row) => row.command)).toEqual(['booking_file.assign', 'booking_file.record_export', 'booking_file.record_export', 'booking_file.record_export', 'booking_file.set_chart']);
    expect(JSON.stringify(audit)).not.toContain(upload(CHART).contentBase64.slice(0, 40));
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM file_access_log WHERE organization_id = $1 AND kind = 'export'`, [a.id])).rows[0]?.n).toBe(4);
  });

  it('keeps the assignments when the chart is replaced, and shows a number that is gone', async () => {
    const { client } = await accountFor(a, 'member', 'member@example.test');
    const changed = await client.post('/api/commands/booking_file.set_chart', upload(CHART.replace('7600;', '7610;')));
    expect(changed.json()).toMatchObject({ accountCount: 6, lostAssignments: expect.any(Number) });
    expect(changed.json().lostAssignments).toBeGreaterThan(0);
    const accounts = (await client.post('/api/commands/booking_file.get', {})).json().accounts as Array<{ number: number | null; lostNumber: number | null }>;
    expect(accounts.some((account) => account.lostNumber === 7600 && account.number === null)).toBe(true);
    expect(accounts.some((account) => account.number === 2800)).toBe(true);
    expect((await client.get(query(false))).json().error.reason).toBe('booking_file_accounts_open');
  });

  it('keeps organizations apart and agents out', async () => {
    const { client } = await accountFor(b, 'advisor_books', 'books-b@example.test');
    expect((await client.post('/api/commands/booking_file.get', {})).json()).toMatchObject({ chart: null, chartAccounts: [], accounts: [], runs: [] });
    const foreign = await client.post('/api/commands/booking_file.set_chart', upload(CHART));
    expect(foreign.status).toBe(200);
    expect((await client.post('/api/commands/booking_file.assign', { assignments: [{ accountId: accountsA['AT:sys.bank'], taxCode: null, number: 2800 }] })).json().error.code).toBe('unknown_account');
    const agent = await executor.execute('booking_file.set_chart', upload(CHART), ctx(a, { type: 'agent', id: 'agent-1', onBehalfOfUserId: a.user, grantId: 'grant-1', scopes: new Set(['booking_file:write']) } as Actor));
    expect(agent).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    expect((await new Client(app.origin).get(query(true))).status).toBe(401);
    expect((await client.get('/api/booking-file?from=2026-03-01&to=2026-03-31')).status).toBe(400);
  });
});

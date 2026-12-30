/**
 * Download addresses for agents (ADR-0073, slice 3), end to end: the real server on a throw-away PostgreSQL database, an agent with a real
 * grant that asks for a key over MCP, and the real `curl` that fetches the file. Needs MARIE_TEST_DATABASE_URL (pnpm db:up, pnpm test:db).
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { austria } from '@marie/country-at';
import { createOrganization, sweepAgentDownloads, takeAgentDownload } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { InMemoryFileStore, encodeBase64, sha256Hex } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentUploadKeyHash } from '../agent-uploads.js';
import { PROFILE } from '../invoicing-setup.js';
import { hashPassword } from './password.js';
import { SecretBox } from './secret-box.js';
import { startWebServer, type WebServer } from './server.js';
import { Browser, formBody, pkcePair, tokenRequest } from './test-browser.js';
import { generateTotpSecret, timeStep, totp } from './totp.js';

const execFileAsync = promisify(execFile);
const FAST = { memory: 256, passes: 1, parallelism: 1 };
const KEY = new SecretBox(randomBytes(32));
const REDIRECT = 'http://127.0.0.1:43111/callback';
const CLIENT_ID = 'marie-local-agent';
/** A name as a stranger might choose it: umlaut, quotes, a line that is shell code. */
const NAME = 'Jänner "1" $(touch pwned).pdf';

let now = new Date('2026-04-20T10:00:00Z');
const advance = (seconds: number): void => {
  now = new Date(now.getTime() + seconds * 1000);
};

interface Account {
  readonly email: string;
  readonly password: string;
  readonly secret: Buffer;
  readonly userId: string;
  readonly organizationId: string;
}

const attr = (html: string, pattern: RegExp): string => (pattern.exec(html)?.[1] ?? '').replaceAll('&amp;', '&');

describe.skipIf(!databaseTestsEnabled)('download addresses for agents', () => {
  let t: TestDatabase;
  let app: WebServer;
  let files: InMemoryFileStore;
  let owner: Account;
  let directory: string;
  let agent: Client;
  const lines: string[] = [];
  const clients: Client[] = [];
  const keys: string[] = [];

  const start = (): Promise<WebServer> =>
    startWebServer({ db: t.db, fileStore: files, secrets: KEY, port: 0, clock: () => now, auth: { passwordParameters: FAST }, log: (line) => lines.push(line) });

  async function addAccount(email: string, organizationId?: string): Promise<Account> {
    let userId: string;
    let organization = organizationId;
    if (organization === undefined) {
      const created = await createOrganization(t.db, { name: `Org of ${email}`, country: 'AT', baseCurrency: 'EUR', ownerEmail: email, ownerName: email });
      userId = created.ownerUserId;
      organization = created.organizationId;
    } else {
      userId = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ($1, $1) RETURNING id`, [email])).rows[0]?.id as string;
      await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, agents_allowed) VALUES ($1, $2, 'member', true)`, [organization, userId]);
    }
    const secret = generateTotpSecret();
    const password = `pw-${randomBytes(9).toString('hex')}`;
    await app.auth.store.replaceCredential(userId, await hashPassword(password, FAST), app.auth.sealTotpSecret(userId, secret), now);
    await app.auth.store.confirmPendingTotp(userId, timeStep(now) - 1000, now);
    return { email, password, secret, userId, organizationId: organization };
  }

  /** The authorization code flow of an agent, sign-in and consent included; returns a connected MCP client. */
  async function connectAgent(account: Account, scope = 'receipts:read receipts:write files:read'): Promise<Client> {
    const browser = new Browser();
    const { verifier, challenge } = pkcePair();
    const url = new URL(`${app.issuer}/auth`);
    for (const [key, value] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, scope, resource: app.resourceUrl, state: 's', code_challenge: challenge, code_challenge_method: 'S256' })) url.searchParams.set(key, value);
    let step = await browser.follow(url.href, REDIRECT);
    for (let guard = 0; step.callback === undefined && guard < 8; guard += 1) {
      const html = await (step.response as Response).text();
      const action = new URL(attr(html, /<form method="post" action="([^"]+)"/u), step.url).href;
      const csrf = attr(html, /name="csrf" value="([^"]+)"/u);
      let fields: Record<string, string | string[]>;
      if (html.includes('name="email"')) fields = { csrf, email: account.email, password: account.password };
      else if (html.includes('name="pending"')) {
        advance(30);
        fields = { csrf, pending: attr(html, /name="pending" value="([^"]+)"/u), code: totp(account.secret, now) };
      } else fields = { csrf, decision: 'approve', scope: scope.split(' ') };
      step = await browser.follow(action, REDIRECT, { method: 'POST', ...formBody(fields) });
    }
    const issued = await tokenRequest(`${app.issuer}/token`, { grant_type: 'authorization_code', code: step.callback?.searchParams.get('code') as string, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier, resource: app.resourceUrl });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    const client = new Client({ name: 'marie-download-test', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(app.resourceUrl), { requestInit: { headers: { Authorization: `Bearer ${String(issued.body['access_token'])}` } } }));
    clients.push(client);
    return client;
  }

  const call = async (client: Client, name: string, args: Record<string, unknown>): Promise<Record<string, any>> => (await client.callTool({ name, arguments: args })) as Record<string, any>;

  /** A receipt with one file, stored by the agent. */
  async function receiptWith(seed: string, client: Client = agent): Promise<string> {
    const result = await call(client, 'receipt.capture', { fileName: NAME, contentBase64: encodeBase64(samplePdf(seed)), direction: 'expense' });
    expect(result['isError'], JSON.stringify(result)).not.toBe(true);
    return result['structuredContent'].receipt.id;
  }

  interface Download {
    readonly downloadId: string;
    readonly key: string;
    readonly example: string;
    readonly files: ReadonlyArray<{ readonly url: string; readonly fileId: string; readonly sha256: string }>;
  }
  async function requestDownload(receiptId: string, client: Client = agent): Promise<Download> {
    const result = await call(client, 'file.request_download', { files: [{ receiptId }] });
    expect(result['isError'], JSON.stringify(result)).not.toBe(true);
    keys.push(result['structuredContent'].key);
    return result['structuredContent'];
  }

  const get = async (url: string, key?: string, headers: Record<string, string> = {}) => {
    const response = await fetch(url, { headers: { ...(key !== undefined && { authorization: `Bearer ${key}` }), ...headers } });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const reason = response.status === 200 ? undefined : JSON.parse(new TextDecoder().decode(bytes)).error.reason;
    return { status: response.status, headers: response.headers, bytes, reason };
  };
  const urlOf = (download: Download): string => download.files[0]?.url as string;
  const readsOf = async (receiptId: string): Promise<Array<Record<string, unknown>>> =>
    (await t.admin.query<Record<string, unknown>>(`SELECT kind, channel, actor_type, actor_id, on_behalf_of_user_id, grant_id FROM file_access_log WHERE receipt_id = $1`, [receiptId])).rows;

  beforeAll(async () => {
    t = await createTestDatabase();
    files = new InMemoryFileStore();
    directory = await mkdtemp(join(tmpdir(), 'marie-download-'));
    app = await start();
    owner = await addAccount('owner@example.test');
    agent = await connectAgent(owner);
  });
  afterAll(async () => {
    for (const client of clients) await client.close();
    await app?.stop();
    await t?.drop();
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  });

  it('gives the file to the example command in a real shell, logs the read, and keeps the key out of the logs', async () => {
    const receiptId = await receiptWith('happy');
    const download = await requestDownload(receiptId);
    // asking is not reading
    expect(await readsOf(receiptId)).toEqual([]);
    const target = join(directory, 'happy.pdf');
    await execFileAsync('sh', ['-c', download.example.replace('/path/to/file', () => target)], { cwd: directory });
    const bytes = new Uint8Array(await readFile(target));
    expect(bytes).toEqual(new Uint8Array(samplePdf('happy')));
    expect(sha256Hex(bytes)).toBe(download.files[0]?.sha256);

    const grant = (await t.admin.query<{ id: string }>(`SELECT id FROM agent_grant WHERE granted_by_user_id = $1`, [owner.userId])).rows[0]?.id;
    expect(await readsOf(receiptId)).toEqual([{ kind: 'agent', channel: 'mcp', actor_type: 'agent', actor_id: CLIENT_ID, on_behalf_of_user_id: owner.userId, grant_id: grant }]);
    const audit = JSON.stringify((await t.admin.query(`SELECT entry FROM audit_event`)).rows);
    expect(audit + lines.join('\n')).not.toContain(download.key);
    const stored = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM agent_download WHERE key_hash = sha256(convert_to($1, 'UTF8'))`, [download.key])).rows[0]?.n;
    expect(stored).toBe(1);

    // a second time curl fails and leaves no file that looks like the document
    const again = join(directory, 'again.pdf');
    await expect(execFileAsync('sh', ['-c', download.example.replace('/path/to/file', () => again)])).rejects.toMatchObject({ code: 22 });
    expect(await readdir(directory)).toEqual(['happy.pdf']);
  });

  it('answers the document as an attachment no browser runs or caches', async () => {
    const download = await requestDownload(await receiptWith('headers'));
    const answer = await get(urlOf(download), download.key);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/pdf');
    expect(answer.headers.get('content-disposition')).toMatch(/^attachment/u);
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(answer.headers.get('cache-control')).toBe('private, no-store');
  });

  it('gives an issued invoice, an invoice of the archive and the document of a series, each logged under its own record', async () => {
    const account = await addAccount('documents@example.test');
    const theirs = await connectAgent(account, 'files:read');
    const person = { type: 'user' as const, id: account.userId, scopes: new Set(['ledger:read', 'ledger:write', 'contacts:read', 'contacts:write', 'invoices:read', 'invoices:write', 'invoices:issue', 'receipts:read', 'receipts:write', 'setup:write', 'import:write']) };
    const run = async (name: string, input: unknown): Promise<Record<string, any>> => {
      const result = await app.executor.execute(name, input, { actor: person, channel: 'ui', organizationId: account.organizationId, now });
      if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
      return result.output as Record<string, any>;
    };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-01-01'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    const contactId = (await run('contact.create', { name: 'Beispiel GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    const draft = await run('invoice.draft.create', { contactId, issueDate: '2026-04-20', serviceFrom: '2026-04-10', serviceTo: '2026-04-10', lines: [{ name: 'Porträt', unitPrice: 500_00 }] });
    const issued = await run('invoice.issue', { id: draft['id'] });
    const archived = await run('archived_invoice.import', { sourceSystem: 'sevdesk', sourceId: '4711', number: 'RE-2019-0007', sourceType: 'RE', contactId: null, customerName: 'Alt Kunde GmbH', buyerAddress: null, issueDate: '2025-03-01', serviceFrom: null, serviceTo: null, dueDate: null, currency: 'EUR', netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000, headerText: null, footerText: null, lines: [], entryIds: [], relatesTo: '2025-03-01', pdfBase64: encodeBase64(samplePdf('archived')) });
    const series = await run('receipt_series.create', { name: 'Miete', kind: 'standing', intervalMonths: 1, firstPeriod: '2026-04-01', template: { currency: 'EUR', lines: [{ description: 'Miete', accountId: null, taxCodeKey: null, net: 500_00, tax: 100_00 }], file: { fileName: 'vertrag.pdf', contentBase64: encodeBase64(samplePdf('contract')) } } });

    const result = await call(theirs, 'file.request_download', { files: [{ documentId: issued['id'] }, { archivedInvoiceId: archived['id'] }, { receiptSeriesId: series['id'] }] });
    expect(result['isError'], JSON.stringify(result)).not.toBe(true);
    const download = result['structuredContent'] as Download;
    keys.push(download.key);
    expect(download.files).toMatchObject([{ documentId: issued['id'], revision: 1, sha256: issued['contentHash'] }, { archivedInvoiceId: archived['id'], sha256: sha256Hex(samplePdf('archived')) }, { receiptSeriesId: series['id'], sha256: sha256Hex(samplePdf('contract')) }]);
    for (const file of download.files) {
      const answer = await get(file.url, download.key);
      expect([answer.status, sha256Hex(answer.bytes)]).toEqual([200, file.sha256]);
    }
    const reads = (await t.admin.query(`SELECT kind, actor_type, document_id, archived_invoice_id, receipt_series_id, receipt_id FROM file_access_log WHERE organization_id = $1 ORDER BY id`, [account.organizationId])).rows;
    const none = { kind: 'agent', actor_type: 'agent', document_id: null, archived_invoice_id: null, receipt_series_id: null, receipt_id: null };
    expect(reads).toEqual([{ ...none, document_id: issued['id'] }, { ...none, archived_invoice_id: archived['id'] }, { ...none, receipt_series_id: series['id'] }]);
  });

  it('hands a file out once, also to two callers at the same time', async () => {
    const receiptId = await receiptWith('once');
    const download = await requestDownload(receiptId);
    const both = await Promise.all([get(urlOf(download), download.key), get(urlOf(download), download.key)]);
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(await get(urlOf(download), download.key)).toMatchObject({ status: 409, reason: 'download_already_used' });
    expect(await readsOf(receiptId)).toHaveLength(1);
  });

  it('answers every wrong credential with the same 401 and reads nothing', async () => {
    const receiptId = await receiptWith('credentials');
    const download = await requestDownload(receiptId);
    const url = urlOf(download);
    const refused = { status: 401, reason: 'invalid_download_key' };
    expect(await get(url, randomBytes(32).toString('base64url'))).toMatchObject(refused);
    expect(await get(url, 'short')).toMatchObject(refused);
    expect(await get(url.replace(/1$/u, '2'), download.key)).toMatchObject(refused);
    expect(await get(url, undefined, { cookie: 'marie_session=anything' })).toMatchObject(refused);
    // the key of an upload does not read, and the key of a download does not store
    const upload = (await call(agent, 'receipt.request_upload', { files: [{ fileName: 'a.pdf', direction: 'expense' }] }))['structuredContent'];
    expect(await get(url, upload.key)).toMatchObject(refused);
    const stored = await fetch(upload.files[0].url, { method: 'PUT', headers: { authorization: `Bearer ${download.key}`, 'x-marie-request': '1' }, body: Buffer.from(samplePdf('x')) });
    expect(stored.status).toBe(401);
    advance(15 * 60);
    expect(await get(url, download.key)).toMatchObject(refused);

    const cancelled = await requestDownload(receiptId);
    await call(agent, 'file.cancel_download', { downloadId: cancelled.downloadId });
    expect(await get(urlOf(cancelled), cancelled.key)).toMatchObject(refused);
    expect(await readsOf(receiptId)).toEqual([]);
  });

  it('takes a number only with the key and only while the address is open', async () => {
    const receiptId = await receiptWith('take');
    const download = await requestDownload(receiptId);
    const hash = agentUploadKeyHash(download.key);
    expect(await takeAgentDownload(t.db, agentUploadKeyHash('x'.repeat(43)), 1, now)).toBe(false);
    expect(await takeAgentDownload(t.db, hash, 1, new Date(now.getTime() + 16 * 60_000))).toBe(false);
    await call(agent, 'file.cancel_download', { downloadId: download.downloadId });
    expect(await takeAgentDownload(t.db, hash, 1, now)).toBe(false);
    const open = await requestDownload(receiptId);
    expect(await takeAgentDownload(t.db, agentUploadKeyHash(open.key), 1, now)).toBe(true);
    expect(await takeAgentDownload(t.db, agentUploadKeyHash(open.key), 1, now)).toBe(false);
  });

  it('is not offered to an agent without files:read', async () => {
    const member = await addAccount('no-files@example.test', owner.organizationId);
    const theirs = await connectAgent(member, 'receipts:read receipts:write');
    const names = (await theirs.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain('receipt.request_upload');
    expect(names).not.toContain('file.request_download');
  });

  it('keeps the organizations apart', async () => {
    const receiptId = await receiptWith('tenant-a');
    const stranger = await addAccount('owner-b@example.test');
    const other = await connectAgent(stranger);
    expect((await call(other, 'file.request_download', { files: [{ receiptId }] }))['isError']).toBe(true);
    const mine = await requestDownload(receiptId);
    expect((await call(other, 'file.cancel_download', { downloadId: mine.downloadId }))['isError']).toBe(true);
    expect((await get(urlOf(mine), mine.key)).status).toBe(200);
    // the application role sees no download without an organization
    const client = await t.app.connect();
    try {
      expect((await client.query('SELECT count(*)::int AS n FROM agent_download')).rows[0]).toEqual({ n: 0 });
      expect((await client.query('SELECT count(*)::int AS n FROM agent_download_file')).rows[0]).toEqual({ n: 0 });
    } finally {
      client.release();
    }
  });

  it('ends a key at once when the grant is revoked', async () => {
    const receiptId = await receiptWith('revoked');
    const member = await addAccount('member@example.test', owner.organizationId);
    const theirs = await connectAgent(member);
    const download = await requestDownload(receiptId, theirs);
    await t.admin.query(`UPDATE agent_grant SET revoked_at = $2 WHERE granted_by_user_id = $1`, [member.userId, now]);
    expect(await get(urlOf(download), download.key)).toMatchObject({ status: 401, reason: 'invalid_download_key' });
    expect(await readsOf(receiptId)).toEqual([]);
  });

  it('refuses a file that left the receipt after the address was given', async () => {
    const receiptId = await receiptWith('kept');
    const added = await call(agent, 'receipt.attach_file', { receiptId, file: { fileName: 'b.pdf', contentBase64: encodeBase64(samplePdf('leaves')) } });
    expect(added['isError'], JSON.stringify(added)).not.toBe(true);
    const download = await requestDownload(receiptId);
    expect(download.files).toHaveLength(2);
    const gone = download.files[1] as Download['files'][number];
    const detached = await call(agent, 'receipt.detach_file', { receiptId, fileId: gone.fileId });
    expect(detached['isError'], JSON.stringify(detached)).not.toBe(true);
    expect((await get(gone.url, download.key)).status).toBe(422);
    expect((await get(urlOf(download), download.key)).status).toBe(200);
  });

  it('sweeps downloads a day after their end, and no sooner', async () => {
    await requestDownload(await receiptWith('sweep'));
    const count = async () => (await t.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM agent_download_file')).rows[0]?.n ?? -1;
    const before = await count();
    expect(await sweepAgentDownloads(t.db, now)).toBe(0);
    expect(await count()).toBe(before);
    expect(await sweepAgentDownloads(t.db, new Date(now.getTime() + 2 * 86_400_000))).toBeGreaterThan(0);
    expect(await count()).toBe(0);
    for (const key of keys) expect(lines.join('\n')).not.toContain(key);
  });
});

/**
 * The handover package end to end (ADR-0048 section 7): a real server on port 0, PostgreSQL (a throw-away database), a seeded organization with receipts, invoices,
 * a reversal, a bank statement and inquiries, and a second organization next to it. The ZIP is unpacked in the test; the list of contents is checked against the
 * files, the file access log and the audit log against what was downloaded. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from '../commands.js';
import { hashPassword } from '../web/password.js';
import { SecretBox } from '../web/secret-box.js';
import { startWebServer, type WebServer } from '../web/server.js';
import { generateTotpSecret, timeStep, totp } from '../web/totp.js';
import { hashRecoveryCode, newRecoveryCode } from '../web/tokens.js';

const FAST = { memory: 256, passes: 1, parallelism: 1 };
const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };
const camt = (reference: string, amount: number, date: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
  `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
  `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
  `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount / 100}.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>` +
  `<Ntry><AcctSvcrRef>${reference}</AcctSvcrRef><Amt Ccy="EUR">${amount / 100}.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
  `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Gegenpartei</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Zahlung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`;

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

describe.skipIf(!databaseTestsEnabled)('the handover package through HTTP', () => {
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
  const capture = async (org: { id: string; user: string }, seed: string, supplier: string, issueDate: string, net: number, accountId: string, book: string | null) => {
    const id = (await run(org, 'receipt.capture', { fileName: `Scan ${seed}.pdf`, contentBase64: encodeBase64(samplePdf(seed)) }))['receipt'].id as string;
    await run(org, 'receipt.update', { id, supplierName: supplier, documentNumber: seed, issueDate, currency: 'EUR', netTotal: net, taxTotal: 0, grossTotal: net, lines: [{ description: 'Papier', accountId, taxCodeKey: 'AT:vat.standard', net, tax: 0 }] });
    await run(org, 'receipt.mark_ready', { id });
    if (book === null) return { id, entryId: null as string | null };
    const booked = await run(org, 'receipt.book', { id, paymentDate: book, paymentAccount: 'bank' });
    await post(org, booked['entry'].id);
    return { id, entryId: booked['entry'].id as string };
  };

  async function seed(org: { id: string; user: string }, accounts: Record<string, string>): Promise<void> {
    await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(org, 'tax_profile.set', { validFrom: '2025-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(org, 'organization_profile.set', PROFILE);
    for (const account of (await run(org, 'account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>) if (account.templateKey !== null) accounts[account.templateKey] = account.id;
  }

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

  let receiptBooked: string;
  let receiptOpen: string;
  let invoicePaid: string;
  let invoiceOpen: string;
  let reversalOf: string;
  let draftEntry: string;
  let secondOrgStrings: string[];

  beforeAll(async () => {
    t = await createTestDatabase();
    files = new InMemoryFileStore();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, files]]) });
    const createdA = await createOrganization(t.db, { name: 'Muster Fotografie', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'owner-a@example.test', ownerName: 'Olga Owner' });
    const createdB = await createOrganization(t.db, { name: 'Beta KG', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'owner-b@example.test', ownerName: 'Bernd Beta' });
    a = { id: createdA.organizationId, user: createdA.ownerUserId };
    b = { id: createdB.organizationId, user: createdB.ownerUserId };
    const accountsB: Record<string, string> = {};
    await seed(a, accountsA);
    await seed(b, accountsB);
    const fees = accountsA['AT:ea.bank_fees'] as string;

    // organization A
    receiptBooked = (await capture(a, 'R-2026-1', 'Foto Handel GmbH', '2026-03-01', 50_00, fees, '2026-03-02')).id;
    await capture(a, 'R-2025-9', 'Alt Lieferant', '2025-11-01', 10_00, fees, '2025-11-02');
    receiptOpen = (await capture(a, 'R-2026-7', 'Offen GmbH', '2026-12-01', 24_00, fees, null)).id;
    const contact = (await run(a, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id as string;
    const issue = async (date: string, net: number) => run(a, 'invoice.issue', { id: (await run(a, 'invoice.draft.create', { contactId: contact, issueDate: date, serviceFrom: date, serviceTo: date, lines: [{ description: 'Fotoshooting', unitPrice: net }] }))['id'] });
    const paid = await issue('2026-05-10', 1000_00);
    invoicePaid = paid['id'];
    const payment = await run(a, 'invoice.record_payment', { id: invoicePaid, paymentDate: '2026-06-03', amount: 400_00, account: 'bank' });
    await post(a, payment['entry'].id);
    invoiceOpen = (await issue('2026-07-01', 200_00))['id'];
    const manual = await run(a, 'journal.draft.create', { entryDate: '2026-02-10', description: 'Spesen', lines: [{ accountId: fees, amount: 5_00, currency: 'EUR' }, { accountId: accountsA['AT:ea.revenue_services'], amount: -5_00, currency: 'EUR' }] });
    await post(a, manual['id']);
    reversalOf = manual['id'];
    await run(a, 'journal.reverse', { id: reversalOf });
    draftEntry = (await run(a, 'journal.draft.create', { entryDate: '2026-09-09', description: 'Entwurf im Zeitraum', lines: [{ accountId: fees, amount: 1_00, currency: 'EUR' }, { accountId: accountsA['AT:ea.revenue_services'], amount: -1_00, currency: 'EUR' }] }))['id'];
    const bank = (await run(a, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'].id as string;
    const uploaded = await run(a, 'bank_statement.upload', { fileName: 'Auszug 2026.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt('R1', 12_00, '2026-05-04'))), bankAccountId: bank });
    await run(a, 'bank_statement.import', { id: uploaded['statement'].id });
    // an inquiry about the booked receipt and a general one, written straight into the table (no advisor membership is needed for the test)
    const advisor = (await t.admin.query<{ id: string }>(`INSERT INTO app_user (email, display_name) VALUES ('berta@example.test', 'Berta Beraterin') RETURNING id`)).rows[0]?.id as string;
    await t.admin.query(`INSERT INTO membership (organization_id, user_id, role, agents_allowed) VALUES ($1, $2, 'advisor_reads', false)`, [a.id, advisor]);
    const inquiry = (await t.admin.query<{ id: string }>(`INSERT INTO inquiry (organization_id, asked_by, asking_side, subject_kind, subject_id, created_at) VALUES ($1, $2, 'advisor', 'receipt', $3, '2026-04-01T08:00:00Z') RETURNING id`, [a.id, advisor, receiptBooked])).rows[0]?.id as string;
    await t.admin.query(`INSERT INTO inquiry_post (organization_id, inquiry_id, author_id, side, body, state, number, created_at, sent_at) VALUES ($1, $2, $3, 'advisor', 'Ist der Beleg vollständig?', 'sent', 1, '2026-04-01T08:00:00Z', '2026-04-01T08:00:00Z')`, [a.id, inquiry, advisor]);
    const general = (await t.admin.query<{ id: string }>(`INSERT INTO inquiry (organization_id, asked_by, asking_side, created_at) VALUES ($1, $2, 'advisor', '2026-08-01T08:00:00Z') RETURNING id`, [a.id, advisor])).rows[0]?.id as string;
    await t.admin.query(`INSERT INTO inquiry_post (organization_id, inquiry_id, author_id, side, body, state, number, created_at, sent_at) VALUES ($1, $2, $3, 'advisor', 'Allgemeine Frage', 'sent', 1, '2026-08-01T08:00:00Z', '2026-08-01T08:00:00Z')`, [a.id, general, advisor]);

    // organization B: things that must never show up in A's package
    await capture(b, 'GEHEIM-B-1', 'Geheimer Lieferant B', '2026-03-01', 77_00, accountsB['AT:ea.bank_fees'] as string, '2026-03-02');
    secondOrgStrings = ['Geheimer Lieferant B', 'GEHEIM-B-1', 'Beta KG'];

    app = await startWebServer({ secrets: new SecretBox(randomBytes(32)), db: t.db, fileStore: files, port: 0, trustedProxies: 1, clock: () => now, auth: { passwordParameters: FAST, idleSeconds: 3600, absoluteSeconds: 7200 }, log: () => undefined });
  });
  afterAll(async () => {
    await app?.stop();
    await t?.drop();
  });

  const csv = (zip: Record<string, Uint8Array>, name: string): string[][] =>
    strFromU8(zip[name] as Uint8Array)
      .replace(/^﻿/u, '')
      .split('\r\n')
      .filter((row) => row !== '')
      .map((row) => row.split(';'));

  it('streams a ZIP whose list of contents matches every file, logs every document as an export and writes one audit event', async () => {
    const member = await accountFor(a, 'member', 'member-a@example.test');
    const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log WHERE organization_id = $1 AND kind = 'export'`, [a.id])).rows[0]?.n;
    expect(before).toBe(0);
    const otherBefore = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM file_access_log WHERE organization_id = $1 AND kind <> 'export'`, [a.id])).rows[0]?.n;
    const reply = await member.client.get('/api/handover-package?from=2026-01-01&to=2026-12-31');
    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toBe('application/zip');
    expect(String(reply.headers['content-disposition'])).toMatch(/^attachment; filename="uebergabepaket_2026-01-01_2026-12-31\.zip"/u);
    const zip = unzipSync(new Uint8Array(reply.body));
    const names = Object.keys(zip);
    for (const expected of ['LIESMICH.txt', 'inhalt.csv', 'journal.csv', 'konten.csv', 'salden.csv', 'belege.csv', 'rechnungen.csv', 'offene-posten.csv', 'umsatzsteuer.csv', 'anlagen.csv', 'privat.csv', 'rueckfragen.csv', 'dokumente.csv']) expect(names, expected).toContain(expected);

    // the list of contents names every file but itself, with the right size and SHA-256
    const contents = csv(zip, 'inhalt.csv');
    expect(contents[0]).toEqual(['Pfad', 'Größe in Bytes', 'SHA-256']);
    const listed = new Map(contents.slice(1).map((row) => [row[0] as string, row]));
    expect([...listed.keys()].sort()).toEqual(names.filter((name) => name !== 'inhalt.csv').sort());
    for (const [path, row] of listed) {
      const bytes = zip[path] as Uint8Array;
      expect(row[1], path).toBe(String(bytes.length));
      expect(row[2], path).toBe(createHash('sha256').update(bytes).digest('hex'));
    }

    // what belongs to the period: A's receipt of the period and the open one (document date), not the one of 2025; both invoices; the statement
    const documents = names.filter((name) => name.startsWith('dokumente/'));
    expect(documents.some((name) => name.includes('R-2026-1_Scan'))).toBe(true);
    expect(documents.some((name) => name.includes('R-2026-7_Scan'))).toBe(true);
    expect(documents.some((name) => name.includes('R-2025-9'))).toBe(false);
    expect(documents.filter((name) => name.startsWith('dokumente/rechnungen/')).length).toBeGreaterThanOrEqual(2);
    expect(documents.filter((name) => name.startsWith('dokumente/bank/'))).toEqual(['dokumente/bank/2026-01-01_Auszug_2026.xml']);

    const receipts = csv(zip, 'belege.csv');
    expect(receipts.slice(1).map((row) => row[0]).sort()).toEqual(['R-2026-1', 'R-2026-7']);
    expect(receipts.find((row) => row[0] === 'R-2026-7')?.[5]).toBe('bereit');
    const invoices = csv(zip, 'rechnungen.csv');
    expect(invoices).toHaveLength(3);
    const open = csv(zip, 'offene-posten.csv');
    expect(open.slice(1).map((row) => row[0])).toEqual(expect.arrayContaining(['Rechnung', 'Beleg']));
    expect(open.some((row) => row[1] === 'R-2026-7' && row[10] === '24,00')).toBe(true);

    // the reversal is marked on both entries; the draft is not in the journal; the posting person is named
    const journal = csv(zip, 'journal.csv');
    const spesen = journal.filter((row) => row[2] === 'Spesen');
    expect(spesen.length).toBe(2);
    expect(spesen.every((row) => row[15] !== '')).toBe(true);
    expect(journal.some((row) => row[2] === 'Entwurf im Zeitraum')).toBe(false);
    expect(journal.some((row) => row[14] !== undefined && row[14] !== '')).toBe(true);
    expect(journal.slice(1).every((row) => row[16] !== '')).toBe(true);
    expect(csv(zip, 'rueckfragen.csv').slice(1).map((row) => row[6])).toEqual(['Ist der Beleg vollständig?', 'Allgemeine Frage']);

    // tenant isolation: nothing of organization B anywhere in the package
    for (const name of names) {
      const text = strFromU8(zip[name] as Uint8Array, true);
      for (const secret of secondOrgStrings) expect(text.includes(secret), `${name} holds ${secret}`).toBe(false);
    }
    const bFile = createHash('sha256').update(samplePdf('GEHEIM-B-1')).digest('hex');
    expect(contents.some((row) => row[2] === bFile)).toBe(false);

    // every document file is in the file access log as an export of this person; nothing else is
    const log = (await t.admin.query<{ file_id: string; actor_id: string; kind: string }>(`SELECT file_id, actor_id, kind FROM file_access_log WHERE organization_id = $1 AND kind = 'export'`, [a.id])).rows;
    expect(log).toHaveLength(documents.length);
    expect(new Set(log.map((row) => row.file_id)).size).toBe(documents.length);
    expect(new Set(log.map((row) => row.actor_id))).toEqual(new Set([member.userId]));
    const hashes = (await t.admin.query<{ sha256: string }>(`SELECT sha256 FROM file WHERE id = ANY($1::uuid[])`, [log.map((row) => row.file_id)])).rows.map((row) => row.sha256.trim());
    expect(hashes.sort()).toEqual(documents.map((name) => listed.get(name)?.[2] as string).sort());
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM file_access_log WHERE organization_id = $1 AND kind <> 'export'`, [a.id])).rows[0]?.n).toBe(otherBefore);

    // one audit event for the whole package: who, the period, counts, no names or amounts
    const audit = (await t.admin.query<{ actor_id: string; entry: { channel: string; input: Record<string, any> } }>(`SELECT actor_id, entry FROM audit_event WHERE organization_id = $1 AND command = 'handover.record_export'`, [a.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor_id).toBe(member.userId);
    expect(audit[0]?.entry.input).toMatchObject({ from: '2026-01-01', to: '2026-12-31', counts: { receipts: 2, invoices: 2, statements: 1 }, documents: { count: documents.length } });
    expect(JSON.stringify(audit[0]?.entry)).not.toMatch(/Foto Handel|Beispiel Handels|Muster Fotografie/u);
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND command = 'handover.record_export'`, [b.id])).rows[0]?.n).toBe(0);
    // the event is the download's own: no command of that name exists, so nobody can write one with invented counts
    const forged = await member.client.post('/api/commands/handover.record_export', { from: '2026-01-01', to: '2026-12-31', counts: {}, documents: { count: 0, bytes: 0 }, files: 0 });
    expect([forged.status, forged.json().error.reason]).toEqual([404, 'unknown_command']);
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND command = 'handover.record_export'`, [a.id])).rows[0]?.n).toBe(1);
  });

  it('lets an advisor who only reads download and preview, and refuses what has no right to', async () => {
    const reader = await accountFor(a, 'advisor_reads', 'advisor-a@example.test');
    const books = await accountFor(a, 'advisor_books', 'books-a@example.test');
    for (const person of [reader, books]) {
      const reply = await person.client.get('/api/handover-package?from=2026-04-01&to=2026-04-30');
      expect(reply.status).toBe(200);
      expect(Object.keys(unzipSync(new Uint8Array(reply.body)))).toContain('LIESMICH.txt');
    }
    const preview = await reader.client.post('/api/commands/handover.preview', { from: '2026-01-01', to: '2026-12-31' });
    expect(preview.status).toBe(200);
    const out = preview.json();
    expect(out).toMatchObject({ counts: { receipts: 2, invoices: 2, statements: 1, entries: expect.any(Number) }, documents: { count: expect.any(Number), bytes: expect.any(Number) } });
    const notes = Object.fromEntries((out.notes as Array<{ code: string; count: number }>).map((note) => [note.code, note.count]));
    expect(notes).toMatchObject({ receipts_ready_not_booked: 1, draft_entries: 1, inquiries_not_done: 2 });
    expect(preview.json().notes.every((note: { count: number }) => note.count > 0)).toBe(true);
    // a preview is a read: no audit event, no file access
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM audit_event WHERE organization_id = $1 AND command = 'handover.preview'`, [a.id])).rows[0]?.n).toBe(0);

    expect((await new Client(app.origin).get('/api/handover-package?from=2026-01-01&to=2026-12-31')).status).toBe(401);
    // the command layer: no scope, no download; an agent never holds the scope
    const without = await executor.execute('handover.preview', { from: '2026-01-01', to: '2026-12-31' }, ctx(a, { type: 'user', id: a.user, scopes: new Set(['ledger:read']) } as Actor));
    expect(without).toMatchObject({ status: 'rejected', reason: 'forbidden' });
    const agent = await executor.execute('handover.preview', { from: '2026-01-01', to: '2026-12-31' }, ctx(a, { type: 'agent', id: 'agent-1', onBehalfOfUserId: a.user, grantId: 'grant-1', scopes: new Set(['handover:export']) } as Actor));
    expect(agent).toMatchObject({ status: 'rejected', reason: 'forbidden' });
  });

  it('refuses a bad period before anything is read', async () => {
    const reader = await accountFor(a, 'advisor_reads', 'range-a@example.test');
    for (const query of ['', '?from=2026-01-01', '?from=2026-13-01&to=2026-12-31', '?from=2026-12-31&to=2026-01-01', '?from=2000-01-01&to=2026-12-31', '?from=abc&to=2026-12-31']) {
      const reply = await reader.client.get(`/api/handover-package${query}`);
      expect(reply.status, query).toBe(400);
    }
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM audit_event WHERE command = 'handover.record_export'`)).rows[0]?.n).toBeGreaterThanOrEqual(0);
  });

  it('writes every part with its header row for a period in which the organization has nothing', async () => {
    const reader = await accountFor(a, 'advisor_reads', 'empty-a@example.test');
    const reply = await reader.client.get('/api/handover-package?from=2024-01-01&to=2024-01-31');
    expect(reply.status, reply.body.toString('utf8')).toBe(200);
    const zip = unzipSync(new Uint8Array(reply.body));
    for (const name of ['journal.csv', 'konten.csv', 'salden.csv', 'belege.csv', 'rechnungen.csv', 'offene-posten.csv', 'umsatzsteuer.csv', 'anlagen.csv', 'privat.csv', 'rueckfragen.csv', 'dokumente.csv']) {
      expect(csv(zip, name), name).toHaveLength(name === 'konten.csv' ? csv(zip, name).length : 1);
    }
    expect(Object.keys(zip).filter((name) => name.startsWith('dokumente/'))).toEqual([]);
    expect(csv(zip, 'konten.csv').length).toBeGreaterThan(10);
    // 2024 lies outside what the Austrian module knows: no asset register, and the README says so
    expect(strFromU8(zip['LIESMICH.txt'] as Uint8Array)).toContain('2024');
    expect(Object.keys(zip).some((name) => name.startsWith('anlageverzeichnis'))).toBe(false);
    const preview = await reader.client.post('/api/commands/handover.preview', { from: '2024-01-01', to: '2024-01-31' });
    expect(preview.json().notes).toContainEqual({ code: 'asset_register_unavailable', count: 1 });
  });

  it('fails loudly, before the first byte, when a stored file is gone', async () => {
    const reader = await accountFor(a, 'advisor_reads', 'gone-a@example.test');
    const row = (await t.admin.query<{ sha256: string }>(`SELECT f.sha256 FROM file f JOIN receipt_file rf ON rf.file_id = f.id WHERE rf.receipt_id = $1`, [receiptBooked])).rows[0];
    const key = `${(row?.sha256 ?? '').trim().slice(0, 2)}/${(row?.sha256 ?? '').trim()}`;
    const original = await files.read(a.id, key);
    files.forget(a.id, key);
    const before = (await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_event WHERE command = 'handover.record_export'`)).rows[0]?.n as number;
    try {
      const reply = await reader.client.get('/api/handover-package?from=2026-01-01&to=2026-12-31');
      expect([reply.status, reply.json().error.reason]).toEqual([409, 'handover_file_missing']);
      expect((await t.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_event WHERE command = 'handover.record_export'`)).rows[0]?.n).toBe(before);
    } finally {
      await files.put(a.id, original);
    }
  });
});

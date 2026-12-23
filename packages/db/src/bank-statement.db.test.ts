/**
 * Bank statements and transactions on PostgreSQL (migration 0018): the guards and constraints of the two tables, tenant
 * isolation, and the repository through the commands (import, list, ignore, discard, the saved CSV mapping).
 */
import { registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { registerBankAccountCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'bank:read', 'bank:write', 'files:read', 'receipts:write', 'receipts:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

type Org = { id: string; user: string };
const IBAN = 'AT611904300234573201';

const ntry = (ref: string, date: string, amount: string, credit: boolean, name: string, text: string): string =>
  `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
  `<NtryDtls><TxDtls><RltdPties><${credit ? 'Dbtr' : 'Cdtr'}><Nm>${name}</Nm></${credit ? 'Dbtr' : 'Cdtr'}><${credit ? 'Dbtr' : 'Cdtr'}Acct><Id><IBAN>XX11FAKE11111111</IBAN></Id></${credit ? 'Dbtr' : 'Cdtr'}Acct></RltdPties><RmtInf><Ustrd>${text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
const camt = (opening: string, closing: string, entries: string[], from = '2026-01-01', to = '2026-01-31'): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-02-01T00:00:00</CreDtTm></GrpHdr>` +
  `<Stmt><Id>S1</Id><FrToDt><FrDtTm>${from}T00:00:00</FrDtTm><ToDtTm>${to}T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
  `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${opening}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${from}</Dt></Dt></Bal>` +
  `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${closing}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${to}</Dt></Dt></Bal>${entries.join('')}</Stmt></BkToCstmrStmt></Document>`;

describe.skipIf(!databaseTestsEnabled)('bank statements on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const orgs = {} as Record<'main' | 'other', Org>;
  const bankAccounts = {} as Record<'main' | 'other', string>;

  const ctx = (org: Org): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (org: Org, name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx(org));
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const asApp = <T>(org: Org, work: (client: import('pg').PoolClient) => Promise<T>) => inOrganization(t.app, org.id, work, { type: 'user', id: org.user });
  const accountOf = (org: Org) => bankAccounts[org === orgs.main ? 'main' : 'other'];
  /** Uploads like the web app does (bank_statement.upload) and returns the statement. */
  const upload = async (org: Org, text: string, name = 'statement.xml', bankAccountId = accountOf(org)) =>
    run(org, 'bank_statement.upload', { fileName: name, contentBase64: encodeBase64(enc(text)), bankAccountId });
  /** Upload and import; the result keeps the shape of one imported statement: { statements: [{ statement, counts }] }. */
  const importFile = async (org: Org, text: string, extra: Record<string, unknown> = {}) => {
    const uploaded = await upload(org, text);
    const out = await run(org, 'bank_statement.import', { id: uploaded['statement'].id, ...extra });
    return { csvMappingSaved: out['csvMappingSaved'], statements: [{ statement: out['statement'], counts: out['counts'] }] } as Record<string, any>;
  };

  const january = camt('1000.00', '1137.50', [
    ntry('P-1', '2026-01-10', '200.00', true, 'Kundin Eins', 'Rechnung 1'),
    ntry('P-2', '2026-01-20', '62.50', false, 'Lieferant Zwei', 'Papier'),
  ]);

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBankStatementCommands(registry, countries);
    // for file_access.list, which names the owner of a read
    registerReceiptCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    for (const key of ['main', 'other'] as const) {
      const created = await createOrganization(t.db, { name: key, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${key}@example.test`, ownerName: key });
      orgs[key] = { id: created.organizationId, user: created.ownerUserId };
      await run(orgs[key], 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      await run(orgs[key], 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      bankAccounts[key] = (await run(orgs[key], 'bank_account.create', { name: 'Girokonto', iban: key === 'main' ? IBAN : null, startDate: '2026-01-15' }))['bankAccount'].id;
    }
  });
  afterAll(async () => {
    await t.drop();
  });

  describe('the repository through the commands', () => {
    it('imports a camt file and lists the transactions with their state, the counts and the covered dates', async () => {
      const out = await importFile(orgs.main, january);
      expect(out['statements'][0]).toMatchObject({
        statement: { format: 'camt.053.001.02', periodFrom: '2026-01-01', periodTo: '2026-01-31', openingBalance: 100000, closingBalance: 113750, entryCount: 2, addedCount: 2, status: 'imported', warnings: [] },
        counts: { added: 2, duplicates: 0, skippedPending: 0, skippedZero: 0, beforeStartDate: 1 },
      });
      const listed = await run(orgs.main, 'bank_transaction.list', { order: 'oldest' });
      expect(listed['transactions'].map((x: Record<string, unknown>) => [x['bookingDate'], x['amount'], x['state'], x['counterpartyName'], x['bankReference']])).toEqual([
        ['2026-01-10', 20000, 'before_start', 'Kundin Eins', 'P-1'],
        ['2026-01-20', -6250, 'open', 'Lieferant Zwei', 'P-2'],
      ]);
      expect(listed['accounts']).toEqual([
        { bankAccountId: bankAccounts.main, openCredits: { count: 0, sum: 0 }, openDebits: { count: 1, sum: -6250 }, draftedCredits: { count: 0, sum: 0 }, draftedDebits: { count: 0, sum: 0 }, firstBookingDate: '2026-01-10', lastBookingDate: '2026-01-20' },
      ]);
      expect((await rows(`SELECT created_by_actor_type, created_by_actor_id FROM bank_statement WHERE organization_id = $1`, [orgs.main.id]))).toEqual([{ created_by_actor_type: 'user', created_by_actor_id: orgs.main.user }]);
    });

    it('filters by state, dates and text, and pages', async () => {
      const ids = async (input: Record<string, unknown>) => ((await run(orgs.main, 'bank_transaction.list', { order: 'oldest', ...input }))['transactions'] as Array<{ bankReference: string }>).map((x) => x.bankReference);
      expect(await ids({ state: 'open' })).toEqual(['P-2']);
      expect(await ids({ state: 'before_start' })).toEqual(['P-1']);
      expect(await ids({ from: '2026-01-15' })).toEqual(['P-2']);
      expect(await ids({ to: '2026-01-15' })).toEqual(['P-1']);
      expect(await ids({ text: 'lieferant' })).toEqual(['P-2']);
      expect(await ids({ text: 'LiéfeRänt' })).toEqual(['P-2']); // accents on either side are ignored (unaccent)
      expect(await ids({ text: 'rechnung 1' })).toEqual(['P-1']);
      expect(await ids({ text: 'xx11 fake' })).toEqual(['P-1', 'P-2']);
      expect(await ids({ text: '100%_' })).toEqual([]);
      expect(await ids({ direction: 'in' })).toEqual(['P-1']);
      expect(await ids({ direction: 'out' })).toEqual(['P-2']);
      expect(await ids({ amountFrom: 5000, amountTo: 7000 })).toEqual(['P-2']); // a debit of -62,50 shows without its sign
      expect(await ids({ amountFrom: 6250, amountTo: 6250 })).toEqual(['P-2']);
      expect(await ids({ amountFrom: 10000 })).toEqual(['P-1']);
      expect(await ids({ amountTo: 6249 })).toEqual([]);
      expect(await ids({ text: '62,50' })).toEqual(['P-2']);
      expect(await ids({ text: '200' })).toEqual(['P-1']);
      expect(await ids({ text: 'papier 62,50' })).toEqual(['P-2']);
      expect(await ids({ text: 'rechnung 62,50' })).toEqual([]);
      expect(await ids({ text: '62,50', state: 'open', from: '2026-01-15', direction: 'out' })).toEqual(['P-2']);
      expect(await ids({ text: '62,50', direction: 'in' })).toEqual([]);
      const page = await run(orgs.main, 'bank_transaction.list', { order: 'oldest', limit: 1 });
      expect(page['nextAfterId']).toBe(page['transactions'][0].id);
      expect(await ids({ limit: 1, afterId: page['nextAfterId'] })).toEqual(['P-2']);
      expect(await ids({ order: 'newest' })).toEqual(['P-2', 'P-1']);
    });

    it('adds only what is new from an overlapping statement, and warns about a gap after the last statement', async () => {
      const out = await importFile(
        orgs.main,
        camt('900.00', '800.00', [ntry('P-2', '2026-01-20', '62.50', false, 'Lieferant Zwei', 'Papier'), ntry('P-3', '2026-02-02', '37.50', false, 'Lieferant Drei', 'Porto')], '2026-01-20', '2026-02-10'),
      );
      expect(out['statements'][0].counts).toMatchObject({ added: 1, duplicates: 1 });
      // overlapping statements do not follow each other: no gap is claimed
      expect(out['statements'][0].statement.warnings).toEqual([]);
      expect(await rows(`SELECT count(*)::int AS n FROM bank_transaction WHERE organization_id = $1`, [orgs.main.id])).toEqual([{ n: 3 }]);
      const gap = await importFile(orgs.main, camt('500.00', '510.00', [ntry('P-4', '2026-02-12', '10.00', true, 'Kundin Vier', 'Rechnung 4')], '2026-02-11', '2026-02-20'));
      expect(gap['statements'][0].statement.warnings).toEqual([{ code: 'statement_gap', message: expect.stringContaining('800.00 EUR') }]);
      expect((await run(orgs.main, 'bank_statement.list', { bankAccountId: bankAccounts.main }))['statements']).toHaveLength(3);
    });

    it('keeps identical rows without a reference apart', async () => {
      const row = `<Ntry><Amt Ccy="EUR">4.90</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-03-04</Dt></BookgDt></Ntry>`;
      const file = camt('100.00', '90.20', [row, row], '2026-03-01', '2026-03-31');
      expect((await importFile(orgs.main, file))['statements'][0].counts).toMatchObject({ added: 2 });
      expect((await importFile(orgs.main, `${file}\n`))['statements'][0].counts).toMatchObject({ added: 0, duplicates: 2 });
    });

    it('refuses a statement that does not add up, and another IBAN, and stores nothing', async () => {
      const before = await rows(`SELECT count(*)::int AS n FROM bank_statement WHERE organization_id = $1`, [orgs.main.id]);
      const bad = camt('10.00', '99.00', [ntry('X-1', '2026-04-01', '5.00', true, 'Muster', 'x')], '2026-04-01', '2026-04-30');
      await expect(upload(orgs.main, bad)).rejects.toThrow(/balance_mismatch/);
      await expect(upload(orgs.main, january.replace(IBAN, 'AT483200000012345864'))).rejects.toThrow(/iban_mismatch/);
      expect(await rows(`SELECT count(*)::int AS n FROM bank_statement WHERE organization_id = $1`, [orgs.main.id])).toEqual(before);
    });

    it('saves a CSV mapping on the bank account and reads it back, with the key written as jsonb', async () => {
      const csv = 'Buchungsdatum;Betrag;Partner;Verwendungszweck\n05.02.2026;-12,30;Bäckerei Beispiel;Brot\n';
      const mapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, counterpartyName: 2, remittance: [3] } };
      const uploaded = (await upload(orgs.other, csv, 'x.csv'))['statement'].id as string;
      expect(await refused(orgs.other, 'bank_statement.import', { id: uploaded })).toMatchObject({ code: 'csv_mapping_needed' });
      const out = await run(orgs.other, 'bank_statement.import', { id: uploaded, csvMapping: mapping });
      expect(out['csvMappingSaved']).toBe(true);
      expect(await rows(`SELECT csv_mapping FROM bank_account WHERE id = $1`, [bankAccounts.other])).toEqual([{ csv_mapping: mapping }]);
      const second = (await upload(orgs.other, `${csv}06.02.2026;1,00;Y;Z\n`, 'y.csv'))['statement'].id as string;
      expect((await run(orgs.other, 'bank_statement.preview', { id: second }))['preview']['csv'].savedMapping).toEqual(mapping);
    });

    it('ignores and unignores through the repository and stamps who did it', async () => {
      const first = ((await run(orgs.main, 'bank_transaction.list', { order: 'oldest' }))['transactions'] as Array<{ id: string }>)[0] as { id: string };
      const ignored = await run(orgs.main, 'bank_transaction.ignore', { id: first.id, reason: 'booked elsewhere' });
      expect(ignored['transaction']).toMatchObject({ state: 'ignored', ignoredReason: 'booked elsewhere', ignoredBy: { type: 'user', id: orgs.main.user } });
      expect(await refused(orgs.main, 'bank_transaction.ignore', { id: first.id, reason: 'twice' })).toMatchObject({ code: 'already_ignored' });
      expect((await run(orgs.main, 'bank_transaction.unignore', { id: first.id }))['transaction']).toMatchObject({ state: 'before_start', ignoredAt: null });
    });

    it('discards a statement with its transactions, and refuses while one is ignored', async () => {
      const statements = (await run(orgs.main, 'bank_statement.list', {}))['statements'] as Array<{ id: string; status: string; addedCount: number }>;
      const newest = statements.find((s) => s.addedCount === 1 && s.status === 'imported') as { id: string };
      const tx = (await rows(`SELECT id FROM bank_transaction WHERE statement_id = $1`, [newest.id]))[0]?.id as string;
      await run(orgs.main, 'bank_transaction.ignore', { id: tx, reason: 'keep it' });
      expect(await refused(orgs.main, 'bank_statement.discard', { id: newest.id })).toMatchObject({ code: 'statement_in_use' });
      await run(orgs.main, 'bank_transaction.unignore', { id: tx });
      const out = await run(orgs.main, 'bank_statement.discard', { id: newest.id });
      expect(out).toMatchObject({ statement: { id: newest.id, status: 'discarded' }, deletedTransactions: 1 });
      expect(await rows(`SELECT discarded_by_actor_type, discarded_by_actor_id, discarded_at IS NOT NULL AS stamped FROM bank_statement WHERE id = $1`, [newest.id])).toEqual([
        { discarded_by_actor_type: 'user', discarded_by_actor_id: orgs.main.user, stamped: true },
      ]);
      expect(await rows(`SELECT count(*)::int AS n FROM bank_transaction WHERE statement_id = $1`, [newest.id])).toEqual([{ n: 0 }]);
      expect(await refused(orgs.main, 'bank_statement.discard', { id: newest.id })).toMatchObject({ code: 'statement_discarded' });
    });
  });

  describe('sorting by name and amount', () => {
    it('sorts in both orders, without name and IBAN last, pages without loss or repeat, also past a cursor that left the state', async () => {
      // Its own organization: the others of this file keep their three transactions.
      const created = await createOrganization(t.db, { name: 'sort', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'sort@example.test', ownerName: 'sort' });
      const org: Org = { id: created.organizationId, user: created.ownerUserId };
      await run(org, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      const bankAccountId = (await run(org, 'bank_account.create', { name: 'Girokonto', iban: null, startDate: '2026-01-01' }))['bankAccount'].id as string;
      const csv =
        'Buchungsdatum;Betrag;Partner;IBAN;Verwendungszweck\n' +
        '05.02.2026;500,00;Émile;;a\n' +
        '06.02.2026;300,00;emile;;b\n' +
        '07.02.2026;500,00;Zeta;;c\n' +
        '08.02.2026;-100,00;;AA99FAKE1;d\n' +
        '09.02.2026;-900,00;Straße;;e\n' +
        '10.02.2026;10,00;;;f\n' +
        '11.02.2026;10,00;;;g\n' +
        '12.02.2026;20,00;Strasser;;h\n';
      const uploaded = await upload(org, csv, 'sort.csv', bankAccountId);
      const csvMapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, counterpartyName: 2, counterpartyIban: 3, remittance: [4] } };
      await run(org, 'bank_statement.import', { id: uploaded['statement'].id, csvMapping });
      const list = async (input: Record<string, unknown>) => run(org, 'bank_transaction.list', input);
      const all = (await list({ order: 'oldest' }))['transactions'] as Array<{ id: string; remittance: string }>;
      const idOf = new Map(all.map((x) => [x.remittance, x.id]));
      // Ties go by id in the direction of the order.
      const tie = (order: 'oldest' | 'newest', ...group: string[]) => group.sort((a, b) => ((idOf.get(a) as string) < (idOf.get(b) as string) === (order === 'oldest') ? -1 : 1));
      const expected = (sort: 'name' | 'amount', order: 'oldest' | 'newest'): string[] => {
        const x = (...group: string[]) => tie(order, ...group);
        if (sort === 'name') return order === 'oldest' ? ['d', ...x('a', 'b'), 'e', 'h', 'c', ...x('f', 'g')] : ['c', 'h', 'e', ...x('a', 'b'), 'd', ...x('f', 'g')];
        return order === 'oldest' ? ['e', 'd', ...x('f', 'g'), 'h', 'b', ...x('a', 'c')] : [...x('a', 'c'), 'b', 'h', ...x('f', 'g'), 'd', 'e'];
      };
      for (const sort of ['name', 'amount'] as const) {
        for (const order of ['oldest', 'newest'] as const) {
          const whole = ((await list({ sort, order }))['transactions'] as Array<{ remittance: string }>).map((x) => x.remittance);
          expect(whole, `${sort} ${order}`).toEqual(expected(sort, order));
          for (const limit of [1, 2, 3]) {
            const paged: string[] = [];
            let afterId: string | null = null;
            for (let guard = 0; guard < 20; guard += 1) {
              const page: Record<string, any> = await list({ sort, order, limit, ...(afterId !== null && { afterId }) });
              paged.push(...page['transactions'].map((x: { remittance: string }) => x.remittance));
              afterId = page['nextAfterId'];
              if (afterId === null) break;
            }
            expect(paged, `${sort} ${order} by ${limit}`).toEqual(whole);
          }
        }
      }
      // The cursor leaves the state `open`: paging still goes on after it.
      for (const sort of ['name', 'amount'] as const) {
        const first = await list({ sort, order: 'oldest', state: 'open', limit: 2 });
        const cursor = first['nextAfterId'] as string;
        await run(org, 'bank_transaction.ignore', { id: cursor, reason: 'privat' });
        const rest = ((await list({ sort, order: 'oldest', state: 'open', afterId: cursor }))['transactions'] as Array<{ remittance: string }>).map((x) => x.remittance);
        expect(rest, sort).toEqual(expected(sort, 'oldest').slice(2));
        await run(org, 'bank_transaction.unignore', { id: cursor });
      }
    });
  });

  describe('guards and constraints', () => {
    const firstTransaction = async () => (await rows(`SELECT id, statement_id, bank_account_id FROM bank_transaction WHERE organization_id = $1 ORDER BY id LIMIT 1`, [orgs.main.id]))[0] as { id: string; statement_id: string; bank_account_id: string };

    it('lets only the ignored mark of a transaction change', async () => {
      const tx = await firstTransaction();
      for (const set of [`amount = amount + 1`, `remittance = 'changed'`, `counterparty_name = 'x'`, `booking_date = '2020-01-01'`, `dedupe_key = 'other'`, `details = '[{}]'`, `created_by_actor_id = 'someone'`]) {
        await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_transaction SET ${set} WHERE id = $1`, [tx.id])), set).rejects.toThrow(/cannot be changed/);
      }
      await asApp(orgs.main, (c) => c.query(`UPDATE bank_transaction SET ignored_reason = 'r', ignored_at = now(), ignored_by_actor_type = 'user', ignored_by_actor_id = 'u' WHERE id = $1`, [tx.id]));
      await asApp(orgs.main, (c) => c.query(`UPDATE bank_transaction SET ignored_reason = NULL, ignored_at = NULL, ignored_by_actor_type = NULL, ignored_by_actor_id = NULL WHERE id = $1`, [tx.id]));
      // all four ignored columns are set together or not at all
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_transaction SET ignored_reason = 'only the reason' WHERE id = $1`, [tx.id]))).rejects.toThrow(/bank_transaction_ignored_fields/);
    });

    it('deletes a transaction only while its statement is discarded, and never deletes or truncates a statement', async () => {
      const tx = await firstTransaction();
      await expect(asApp(orgs.main, (c) => c.query(`DELETE FROM bank_transaction WHERE id = $1`, [tx.id]))).rejects.toThrow(/only together with its discarded statement/);
      await expect(t.admin.query(`DELETE FROM bank_transaction WHERE id = $1`, [tx.id])).rejects.toThrow(/only together with its discarded statement/);
      await expect(asApp(orgs.main, (c) => c.query(`DELETE FROM bank_statement WHERE id = $1`, [tx.statement_id]))).rejects.toThrow(/permission denied/);
      await expect(t.admin.query(`DELETE FROM bank_statement WHERE id = $1`, [tx.statement_id])).rejects.toThrow(/never deleted/);
      await expect(t.admin.query(`TRUNCATE bank_statement CASCADE`)).rejects.toThrow(/cannot be truncated|truncate/i);
      await expect(t.admin.query(`TRUNCATE bank_transaction`)).rejects.toThrow(/cannot be truncated|truncate/i);
    });

    it('lets a statement change only by being discarded, once, and never again', async () => {
      const tx = await firstTransaction();
      for (const set of [`entry_count = 99`, `opening_balance = 1`, `warnings = '[]'::jsonb || '[1]'::jsonb`, `file_id = file_id, period_to = '2030-01-01'`]) {
        await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_statement SET ${set} WHERE id = $1`, [tx.statement_id])), set).rejects.toThrow(/can only move on|only the status/);
      }
      const discarded = (await rows(`SELECT id FROM bank_statement WHERE organization_id = $1 AND status = 'discarded' LIMIT 1`, [orgs.main.id]))[0]?.id as string;
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_statement SET status = 'imported' WHERE id = $1`, [discarded]))).rejects.toThrow(/discarded bank statement cannot change/);
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_statement SET status = 'uploaded' WHERE id = $1`, [tx.statement_id]))).rejects.toThrow(/can only move on/);
      // no transaction can be added by a discarded statement
      await expect(
        asApp(orgs.main, (c) =>
          c.query(`INSERT INTO bank_transaction (organization_id, bank_account_id, statement_id, dedupe_key, booking_date, amount, currency) VALUES ($1, $2, $3, 'late', '2026-01-02', 5, 'EUR')`, [orgs.main.id, tx.bank_account_id, discarded]),
        ),
      ).rejects.toThrow(/added by an imported statement/);
    });

    it('refuses an amount of 0, a duplicate dedupe key per bank account, and a statement of another bank account', async () => {
      const tx = await firstTransaction();
      const insert = (key: string, amount: number, statementId = tx.statement_id, bankAccountId = tx.bank_account_id) =>
        asApp(orgs.main, (c) =>
          c.query(`INSERT INTO bank_transaction (organization_id, bank_account_id, statement_id, dedupe_key, booking_date, amount, currency) VALUES ($1, $2, $3, $4, '2026-01-02', $5, 'EUR')`, [orgs.main.id, bankAccountId, statementId, key, amount]),
        );
      await expect(insert('zero', 0)).rejects.toThrow(/bank_transaction_amount_check/);
      const existing = (await rows(`SELECT dedupe_key FROM bank_transaction WHERE id = $1`, [tx.id]))[0]?.dedupe_key as string;
      await expect(insert(existing, 5)).rejects.toThrow(/duplicate key/);
      await insert('fresh-key', 5);
      // a second bank account of the organization: the statement belongs to the first
      const second = (await run(orgs.main, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'].id as string;
      await expect(insert('wrong-account', 5, tx.statement_id, second)).rejects.toThrow(/foreign key/);
      // the same key on another bank account is fine
      await expect(rows(`SELECT 1 FROM bank_transaction WHERE dedupe_key = 'fresh-key'`)).resolves.toHaveLength(1);
    });

    it('refuses a forged counter state: a transaction cannot start ignored, a statement not as discarded, a discarded one needs its stamp', async () => {
      const tx = await firstTransaction();
      await expect(
        asApp(orgs.main, (c) =>
          c.query(`INSERT INTO bank_transaction (organization_id, bank_account_id, statement_id, dedupe_key, booking_date, amount, currency, ignored_reason, ignored_at, ignored_by_actor_type, ignored_by_actor_id) VALUES ($1, $2, $3, 'k', '2026-01-02', 5, 'EUR', 'r', now(), 'user', 'u')`, [orgs.main.id, tx.bank_account_id, tx.statement_id]),
        ),
      ).rejects.toThrow(/starts open/);
      const file = (await rows(`SELECT file_id FROM bank_statement WHERE id = $1`, [tx.statement_id]))[0]?.file_id as string;
      await expect(
        asApp(orgs.main, (c) =>
          c.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format, entry_count, added_count, duplicate_count, skipped_pending, status) VALUES ($1, $2, $3, 'csv', NULL, NULL, NULL, NULL, 'discarded')`, [orgs.main.id, tx.bank_account_id, file]),
        ),
      ).rejects.toThrow(/starts as uploaded/);
      // a row that is only uploaded has no counts; an imported one has all of them; counts come all together or not at all
      await expect(
        asApp(orgs.main, (c) => c.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format, entry_count, added_count, duplicate_count, skipped_pending) VALUES ($1, $2, $3, 'csv', 0, 0, 0, 0)`, [orgs.main.id, tx.bank_account_id, file])),
      ).rejects.toThrow(/bank_statement_counts/);
      await expect(
        asApp(orgs.main, (c) => c.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format, entry_count, added_count, duplicate_count, skipped_pending) VALUES ($1, $2, $3, 'csv', 1, 1, 1, 0)`, [orgs.main.id, tx.bank_account_id, file])),
      ).rejects.toThrow(/bank_statement_counts|check constraint/);
    });

    it('moves a statement uploaded -> imported only with the counts, keeps what must stay, and has one non-discarded statement per file and bank account', async () => {
      const uploaded = (await upload(orgs.main, camt('0.00', '5.00', [ntry('G-1', '2026-05-02', '5.00', true, 'Muster', 'g')], '2026-05-01', '2026-05-31'), 'may.xml'))['statement'] as { id: string; fileId: string; bankAccountId: string };
      expect(await rows(`SELECT status, entry_count, added_count, discarded_at FROM bank_statement WHERE id = $1`, [uploaded.id])).toEqual([{ status: 'uploaded', entry_count: null, added_count: null, discarded_at: null }]);
      // imported without counts is refused, and so is changing what never changes
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_statement SET status = 'imported' WHERE id = $1`, [uploaded.id]))).rejects.toThrow(/bank_statement_counts/);
      await expect(asApp(orgs.main, (c) => c.query(`UPDATE bank_statement SET status = 'imported', entry_count = 1, added_count = 1, duplicate_count = 0, skipped_pending = 0, format = 'csv' WHERE id = $1`, [uploaded.id]))).rejects.toThrow(/only the status and what the import found/);
      // a transaction cannot be added by a statement that is only uploaded
      await expect(
        asApp(orgs.main, (c) =>
          c.query(`INSERT INTO bank_transaction (organization_id, bank_account_id, statement_id, dedupe_key, booking_date, amount, currency) VALUES ($1, $2, $3, 'early', '2026-05-02', 5, 'EUR')`, [orgs.main.id, uploaded.bankAccountId, uploaded.id]),
        ),
      ).rejects.toThrow(/added by an imported statement/);
      // the same file again for the same bank account: the command returns the statement, the index refuses a second row
      expect(await upload(orgs.main, camt('0.00', '5.00', [ntry('G-1', '2026-05-02', '5.00', true, 'Muster', 'g')], '2026-05-01', '2026-05-31'), 'again.xml')).toMatchObject({ created: false, statement: { id: uploaded.id } });
      await expect(
        asApp(orgs.main, (c) => c.query(`INSERT INTO bank_statement (organization_id, bank_account_id, file_id, format) VALUES ($1, $2, $3, 'csv')`, [orgs.main.id, uploaded.bankAccountId, uploaded.fileId])),
      ).rejects.toThrow(/bank_statement_one_per_file/);
      // an uploaded statement is discarded without counts, and its stamp is set
      await run(orgs.main, 'bank_statement.discard', { id: uploaded.id });
      expect(await rows(`SELECT status, entry_count, discarded_by_actor_id FROM bank_statement WHERE id = $1`, [uploaded.id])).toEqual([{ status: 'discarded', entry_count: null, discarded_by_actor_id: orgs.main.user }]);
      // then the file can be uploaded again as a new statement (the file record is shared)
      const next = await upload(orgs.main, camt('0.00', '5.00', [ntry('G-1', '2026-05-02', '5.00', true, 'Muster', 'g')], '2026-05-01', '2026-05-31'));
      expect(next).toMatchObject({ created: true, statement: { fileId: uploaded.fileId } });
      await run(orgs.main, 'bank_statement.discard', { id: next['statement'].id });
    });
  });

  describe('the statement owns its file', () => {
    it('stores the file as the statement’s, locates it, logs reads against the statement and keeps the one-owner rule', async () => {
      const uploaded = (await upload(orgs.main, camt('0.00', '7.00', [ntry('H-1', '2026-06-02', '7.00', true, 'Muster', 'h')], '2026-06-01', '2026-06-30'), 'june.xml'))['statement'] as { id: string; fileId: string };
      expect(await rows(`SELECT mime_type, original_name, source FROM file WHERE id = $1`, [uploaded.fileId])).toEqual([{ mime_type: 'application/xml', original_name: 'june.xml', source: 'upload' }]);
      expect(await rows(`SELECT count(*)::int AS n FROM receipt_file WHERE file_id = $1`, [uploaded.fileId])).toEqual([{ n: 0 }]);
      expect(await rows(`SELECT count(*)::int AS n FROM file_access_log WHERE file_id = $1`, [uploaded.fileId])).toEqual([{ n: 0 }]);
      await run(orgs.main, 'bank_statement.preview', { id: uploaded.id });
      await run(orgs.main, 'bank_statement.import', { id: uploaded.id });
      expect(await rows(`SELECT receipt_id, document_id, bank_statement_id, kind, actor_id FROM file_access_log WHERE file_id = $1 ORDER BY id`, [uploaded.fileId])).toEqual([
        { receipt_id: null, document_id: null, bank_statement_id: uploaded.id, kind: 'download', actor_id: orgs.main.user },
        { receipt_id: null, document_id: null, bank_statement_id: uploaded.id, kind: 'download', actor_id: orgs.main.user },
      ]);
      // the log output names the statement
      const log = await executor.execute('file_access.list', { subject: 'bank_statement', bankStatementId: uploaded.id }, { ...ctx(orgs.main), actor: { ...user(orgs.main.user), scopes: new Set(['file_access:read']) } });
      expect(log).toMatchObject({ status: 'executed' });
      expect((log as { output: { entries: unknown[] } }).output.entries[0]).toMatchObject({ bankStatementId: uploaded.id, bankStatementLabel: 'june.xml', receiptId: null, documentId: null, fileId: uploaded.fileId, actorName: expect.any(String) });
      // exactly one owner per log entry: none, or two, are refused
      const entry = (receipt: string | null, statement: string | null) =>
        asApp(orgs.main, (c) => c.query(`INSERT INTO file_access_log (organization_id, actor_type, actor_id, channel, file_id, receipt_id, bank_statement_id, kind) VALUES ($1, 'user', 'x', 'api', $2, $3, $4, 'view')`, [orgs.main.id, uploaded.fileId, receipt, statement]));
      await expect(entry(null, null)).rejects.toThrow(/file_access_log_one_owner/);
      await expect(entry(null, uploaded.id)).resolves.toBeDefined();
      // another organization cannot name this statement
      await expect(
        asApp(orgs.other, (c) => c.query(`INSERT INTO file_access_log (organization_id, actor_type, actor_id, channel, file_id, bank_statement_id, kind) VALUES ($1, 'user', 'x', 'api', $2, $3, 'view')`, [orgs.other.id, uploaded.fileId, uploaded.id])),
      ).rejects.toThrow(/violates foreign key|row-level security/);
      expect((await asApp(orgs.other, (c) => c.query(`SELECT count(*)::int AS n FROM file_access_log WHERE bank_statement_id = $1`, [uploaded.id]))).rows).toEqual([{ n: 0 }]);
    });

    it('refuses the same bytes as a receipt after a statement, and as a statement after a receipt, with file_kind_conflict', async () => {
      const capture = (name: string, text: string) => executor.execute('receipt.capture', { fileName: name, contentBase64: encodeBase64(enc(text)), kind: 'invoice' }, ctx(orgs.main));
      const uploadAs = (name: string, text: string) => executor.execute('bank_statement.upload', { fileName: name, contentBase64: encodeBase64(enc(text)), bankAccountId: accountOf(orgs.main) }, ctx(orgs.main));

      const first = camt('0.00', '3.00', [ntry('K-1', '2026-08-02', '3.00', true, 'Muster', 'kind one')], '2026-08-01', '2026-08-31');
      expect(await uploadAs('august.xml', first)).toMatchObject({ status: 'executed' });
      expect(await capture('august.xml', first)).toMatchObject({ status: 'rejected', code: 'file_kind_conflict' });

      const second = camt('0.00', '4.00', [ntry('K-2', '2026-09-02', '4.00', true, 'Muster', 'kind two')], '2026-09-01', '2026-09-30');
      expect(await capture('september.xml', second)).toMatchObject({ status: 'executed' });
      expect(await uploadAs('september.xml', second)).toMatchObject({ status: 'rejected', code: 'file_kind_conflict' });
      expect(await rows(`SELECT count(*)::int AS n FROM bank_statement s JOIN file f ON f.id = s.file_id WHERE f.original_name = 'september.xml'`)).toEqual([{ n: 0 }]);
    });
  });
 
  describe('tenant isolation', () => {
    it('shows an organization only its own statements and transactions and accepts no forged organization id', async () => {
      for (const table of ['bank_statement', 'bank_transaction']) {
        expect((await asApp(orgs.other, (c) => c.query(`SELECT DISTINCT organization_id FROM ${table}`))).rows).toEqual([{ organization_id: orgs.other.id }]);
        expect((await inOrganization(t.app, null, (c) => c.query(`SELECT count(*)::int AS n FROM ${table}`))).rows).toEqual([{ n: 0 }]);
      }
      const tx = (await rows(`SELECT bank_account_id, statement_id FROM bank_transaction WHERE organization_id = $1 LIMIT 1`, [orgs.main.id]))[0] as { bank_account_id: string; statement_id: string };
      await expect(
        asApp(orgs.other, (c) => c.query(`INSERT INTO bank_transaction (organization_id, bank_account_id, statement_id, dedupe_key, booking_date, amount, currency) VALUES ($1, $2, $3, 'forged', '2026-01-02', 5, 'EUR')`, [orgs.main.id, tx.bank_account_id, tx.statement_id])),
      ).rejects.toThrow(/row-level security|added by an imported statement/);
      expect((await asApp(orgs.other, (c) => c.query(`UPDATE bank_transaction SET ignored_reason = NULL WHERE organization_id = $1`, [orgs.main.id]))).rowCount).toBe(0);
      // the other organization sees nothing of the main one through the commands either
      const main = await run(orgs.main, 'bank_transaction.list', {});
      const other = await run(orgs.other, 'bank_transaction.list', {});
      expect(other['transactions'].every((x: { id: string }) => !main['transactions'].some((y: { id: string }) => y.id === x.id))).toBe(true);
      expect(await refused(orgs.other, 'bank_transaction.get', { id: main['transactions'][0].id })).toMatchObject({ code: 'unknown_transaction' });
    });

    it('has row-level security enabled and forced, with the policy tenant', async () => {
      expect(await rows(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('bank_statement', 'bank_transaction') ORDER BY relname`)).toEqual([
        { relname: 'bank_statement', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'bank_transaction', relrowsecurity: true, relforcerowsecurity: true },
      ]);
      expect(await rows(`SELECT tablename, policyname FROM pg_policies WHERE tablename IN ('bank_statement', 'bank_transaction') ORDER BY tablename`)).toEqual([
        { tablename: 'bank_statement', policyname: 'tenant' },
        { tablename: 'bank_transaction', policyname: 'tenant' },
      ]);
    });
  });
});

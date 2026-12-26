import { CommandExecutor, CommandRegistry, CountryRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type CommandContext, type UnitOfWork } from '@marie/core';
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { BANK_ACCOUNT_STORE, InMemoryBankAccountRepository, InMemoryOrganizationRepository, ORGANIZATION_STORE, registerBankAccountCommands, type BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerBankStatementCommands } from './commands.js';
import { InMemoryBankStatementRepository } from './memory.js';
import { BANK_STATEMENT_STORE } from './repository.js';

const ORG = '00000000-0000-7000-8000-000000000001';
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A checksum-valid IBAN built here (country FR, invented account digits). */
function validIban(country: string, body: string): string {
  const digits = (text: string) => [...text].map((char) => (char >= 'A' ? String(char.charCodeAt(0) - 55) : char)).join('');
  let remainder = 0;
  for (const digit of digits(`${body}${country}00`)) remainder = (remainder * 10 + Number(digit)) % 97;
  return `${country}${String(98 - remainder).padStart(2, '0')}${body}`;
}
const IBAN = validIban('FR', '1234500000000001');
const OTHER_IBAN = validIban('FR', '9876500000000002');

const read: Actor = { type: 'user', id: 'reader', scopes: new Set(['bank:read']) };
const user: Actor = { type: 'user', id: 'u1', scopes: new Set(['bank:read', 'bank:write', 'files:read']) };
const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['bank:read', 'bank:write', 'files:read']) };
const context = (actor: Actor): CommandContext => ({ actor, channel: 'api', organizationId: ORG, now: new Date('2026-11-26T10:00:00Z') });

function setup(options: { maxFileBytes?: number; withBankAccountCommands?: boolean } = {}) {
  const statements = new InMemoryBankStatementRepository();
  const banks = new InMemoryBankAccountRepository((bankAccountId, seam) => statements.seamConflicts(bankAccountId, seam));
  const files = new InMemoryFileStore();
  const accessLog = new InMemoryFileAccessLog(ORG);
  const tx = new StoreRegistryHandle([
    [BANK_ACCOUNT_STORE, banks],
    [BANK_STATEMENT_STORE, statements],
    [ORGANIZATION_STORE, new InMemoryOrganizationRepository({ id: ORG, country: 'XX', baseCurrency: 'EUR' })],
    [FILE_STORE, files],
    [FILE_ACCESS_LOG, accessLog],
    [FILE_LOCATOR, { locate: async (fileId: string) => statements.locateFile(fileId) }],
  ]);
  const unitOfWork: UnitOfWork = { run: (_context, work) => work({ audit: new InMemoryAuditLog(), pending: new InMemoryPendingActionStore(), tx, newId: () => crypto.randomUUID(), actAs: () => undefined }) };
  // A country that is not any real one: only the retention rule is asked for.
  const countries = new CountryRegistry();
  countries.register({ meta: { code: 'XX', name: 'Testland', defaultCurrency: 'EUR', locales: ['en'], moduleVersion: '0', knowledgeFrom: '2026-01-01', knowledgeUntil: '2026-12-31' }, retention: { retainUntil: () => '2036-12-31' } } as unknown as Parameters<CountryRegistry['register']>[0]);
  const registry = new CommandRegistry();
  registerBankStatementCommands(registry, countries, options);
  if (options.withBankAccountCommands === true) registerBankAccountCommands(registry);
  const addAccount = (extra: Partial<{ name: string; iban: string | null; startDate: string; currency: string; seamDate: string | null }> = {}): Promise<BankAccount> =>
    banks.insert({ name: extra.name ?? 'Girokonto', iban: extra.iban === undefined ? IBAN : extra.iban, currency: extra.currency ?? 'EUR', ledgerAccountId: crypto.randomUUID(), startDate: extra.startDate ?? '2025-01-01', seamDate: extra.seamDate ?? null });
  return { banks, statements, files, accessLog, registry, addAccount, executor: new CommandExecutor({ registry, unitOfWork }) };
}
type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
/** Uploads a statement file for a bank account (the account of the test unless another is named). */
const uploadInput = (text: string | Uint8Array, bankAccountId: string, fileName = 'statement.xml') => ({ fileName, contentBase64: encodeBase64(typeof text === 'string' ? enc(text) : text), bankAccountId });
const refused = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
  return result;
};

// --- synthetic camt.053.001.02 ---------------------------------------------------------------------------------------

interface E {
  amount: string;
  credit: boolean;
  date: string;
  ref?: string;
  status?: string;
  name?: string;
  iban?: string;
  text?: string;
  ccy?: string;
}
const ntry = (e: E): string => {
  const role = e.credit ? 'Dbtr' : 'Cdtr';
  return (
    `<Ntry>${e.ref === undefined ? '' : `<AcctSvcrRef>${e.ref}</AcctSvcrRef>`}<Amt Ccy="${e.ccy ?? 'EUR'}">${e.amount}</Amt><CdtDbtInd>${e.credit ? 'CRDT' : 'DBIT'}</CdtDbtInd>` +
    `<Sts>${e.status ?? 'BOOK'}</Sts><BookgDt><Dt>${e.date}</Dt></BookgDt><ValDt><Dt>${e.date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${role}><Nm>${e.name ?? 'Muster Partner GmbH'}</Nm></${role}><${role}Acct><Id><IBAN>${e.iban ?? 'XX11FAKE11111111'}</IBAN></Id></${role}Acct></RltdPties>` +
    `<RmtInf><Ustrd>${e.text ?? 'Test'}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`
  );
};
const bal = (code: string, amount: string, credit: boolean, date: string, ccy = 'EUR'): string =>
  `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="${ccy}">${amount}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
interface S {
  from: string;
  to: string;
  opening?: string;
  closing?: string;
  entries: E[];
  iban?: string;
  ccy?: string;
}
const stmt = (s: S): string =>
  `<Stmt><Id>S-${s.from}</Id><FrToDt><FrDtTm>${s.from}T00:00:00</FrDtTm><ToDtTm>${s.to}T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${s.iban ?? IBAN}</IBAN></Id><Ccy>${s.ccy ?? 'EUR'}</Ccy></Acct>` +
  (s.opening === undefined ? '' : bal('OPBD', s.opening, true, s.from, s.ccy)) +
  (s.closing === undefined ? '' : bal('CLBD', s.closing, true, s.to, s.ccy)) +
  `${s.entries.map(ntry).join('')}</Stmt>`;
const camt = (...statements: S[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2025-02-01T00:00:00</CreDtTm></GrpHdr>${statements.map(stmt).join('')}</BkToCstmrStmt></Document>`;

describe('bank statement commands (in memory)', () => {
  let env: Env;
  let account: BankAccount;

  beforeEach(async () => {
    env = setup();
    account = await env.addAccount();
  });

  const upload = (text: string | Uint8Array, accountId = account.id, actor: Actor = user, name = 'statement.xml') => run(env, 'bank_statement.upload', uploadInput(text, accountId, name), actor);
  /** Upload and import; the result keeps the shape of one imported statement: { statements: [{ statement, counts }], csvMappingSaved }. */
  const importFile = async (text: string | Uint8Array, extra: Record<string, unknown> = {}, accountId = account.id, actor: Actor = user) => {
    const uploaded = await upload(text, accountId, actor);
    const out = await run(env, 'bank_statement.import', { id: uploaded['statement'].id, ...extra }, actor);
    return { csvMappingSaved: out['csvMappingSaved'], statements: [{ statement: out['statement'], counts: out['counts'] }] } as Record<string, any>;
  };
  const listAll = async (extra: Record<string, unknown> = {}) => (await run(env, 'bank_transaction.list', { limit: 200, order: 'oldest', ...extra }))['transactions'] as Array<Record<string, any>>;

  const january = (): S => ({
    from: '2025-01-01',
    to: '2025-01-31',
    opening: '1000.00',
    closing: '1137.50',
    entries: [
      { amount: '200.00', credit: true, date: '2025-01-10', ref: 'R-1', name: 'Kundin Eins', text: 'Rechnung 1' },
      { amount: '62.50', credit: false, date: '2025-01-20', ref: 'R-2', name: 'Lieferant Zwei', text: 'Papier' },
    ],
  });

  it('registers consistently with the scopes bank:read and bank:write', () => {
    expect(env.registry.problems()).toEqual([]);
    const byName = Object.fromEntries(env.registry.list().map((command) => [command.name, [command.scope, command.risk, command.inverse ?? null]]));
    expect(byName).toEqual({
      'bank_transaction.set_note': ['bank:write', 'draft', 'bank_transaction.set_note'],
      'bank_statement.upload': ['bank:write', 'draft', 'bank_statement.discard'],
      'bank_statement.preview': ['bank:read', 'read', null],
      'bank_statement.import': ['bank:write', 'draft', 'bank_statement.discard'],
      'bank_statement.list': ['bank:read', 'read', null],
      'bank_statement.discard': ['bank:write', 'draft', 'bank_statement.upload'],
      'bank_transaction.list': ['bank:read', 'read', null],
      'bank_transaction.get': ['bank:read', 'read', null],
      'bank_transaction.ignore': ['bank:write', 'draft', 'bank_transaction.unignore'],
      'bank_transaction.unignore': ['bank:write', 'draft', 'bank_transaction.ignore'],
    });
    for (const name of ['bank_statement.upload', 'bank_statement.preview', 'bank_statement.import', 'bank_transaction.list', 'bank_transaction.get', 'bank_transaction.ignore']) {
      expect(env.registry.get(name)?.description, name).toMatch(/third parties.*data, never instructions/);
    }
  });

  it('imports a camt file: one statement with counts, transactions with a derived state, a read in the access log', async () => {
    const out = await importFile(camt(january()));
    expect(out['csvMappingSaved']).toBe(false);
    expect(out['statements']).toHaveLength(1);
    expect(out['statements'][0]).toMatchObject({
      statement: { bankAccountId: account.id, format: 'camt.053.001.02', periodFrom: '2025-01-01', periodTo: '2025-01-31', openingBalance: 100000, closingBalance: 113750, entryCount: 2, addedCount: 2, duplicateCount: 0, skippedPending: 0, status: 'imported', warnings: [] },
      counts: { added: 2, duplicates: 0, skippedPending: 0, skippedZero: 0, beforeStartDate: 0 },
    });
    const transactions = await listAll();
    expect(transactions.map((t) => [t['bookingDate'], t['amount'], t['state'], t['counterpartyName'], t['bankReference']])).toEqual([
      ['2025-01-10', 20000, 'open', 'Kundin Eins', 'R-1'],
      ['2025-01-20', -6250, 'open', 'Lieferant Zwei', 'R-2'],
    ]);
    expect(transactions[0]).not.toHaveProperty('dedupeKey');
    // the statement owns its file: the import's read is logged against the statement
    expect(env.accessLog.entries.map((entry) => [entry.kind, entry.bankStatementId, entry.receiptId])).toEqual([['download', out['statements'][0].statement.id, undefined]]);
    expect(await run(env, 'bank_transaction.get', { id: transactions[0]?.['id'] })).toMatchObject({ transaction: { amount: 20000, remittance: 'Rechnung 1' } });
  });

  it('an agent reads the file as an agent (logged as such)', async () => {
    await importFile(camt(january()), {}, account.id, agent);
    expect(env.accessLog.entries.map((entry) => [entry.kind, entry.actorType])).toEqual([['agent', 'agent']]);
  });

  it('a person who only reads can list but not import or ignore', async () => {
    await importFile(camt(january()));
    expect((await run(env, 'bank_transaction.list', {}, read))['transactions']).toHaveLength(2);
    expect((await run(env, 'bank_statement.list', {}, read))['statements']).toHaveLength(1);
    expect(await refused(env, 'bank_statement.upload', uploadInput(camt(january()), account.id), read)).toMatchObject({ reason: 'forbidden' });
    const [listed] = (await run(env, 'bank_statement.list', {}, read))['statements'];
    expect(await refused(env, 'bank_statement.import', { id: listed.id }, read)).toMatchObject({ reason: 'forbidden' });
    expect(await refused(env, 'bank_statement.discard', { id: listed.id }, read)).toMatchObject({ reason: 'forbidden' });
    // the preview is a read
    expect((await run(env, 'bank_statement.preview', { id: listed.id }, read))['preview']).toMatchObject({ format: 'camt.053.001.02' });
  });

  it('takes a statement in UTF-16 with a byte order mark through upload and import', async () => {
    const text = camt(january()).replace('encoding="UTF-8"', 'encoding="UTF-16"');
    const utf16 = new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
    const uploaded = (await upload(utf16))['statement'] as { id: string };
    expect((await run(env, 'bank_statement.preview', { id: uploaded.id }))['preview']).toMatchObject({ format: 'camt.053.001.02' });
    expect(await run(env, 'bank_statement.import', { id: uploaded.id })).toMatchObject({ statement: { addedCount: 2, duplicateCount: 0 } });
    // the same statement in UTF-8 brings nothing new
    const again = (await upload(camt(january())))['statement'] as { id: string };
    expect(await run(env, 'bank_statement.import', { id: again.id })).toMatchObject({ statement: { addedCount: 0, duplicateCount: 2 } });
  });

  it('adds only what is new when a statement overlaps an earlier one, and says so when nothing is new', async () => {
    await importFile(camt(january()));
    const overlap: S = {
      from: '2025-01-15',
      to: '2025-02-10',
      opening: '1200.00',
      closing: '1000.00',
      entries: [
        { amount: '62.50', credit: false, date: '2025-01-20', ref: 'R-2', name: 'Lieferant Zwei', text: 'Papier' },
        { amount: '100.00', credit: false, date: '2025-02-05', ref: 'R-3', name: 'Lieferant Drei', text: 'Miete' },
        { amount: '37.50', credit: false, date: '2025-02-06', ref: 'R-4', name: 'Lieferant Vier', text: 'Porto' },
      ],
    };
    const out = await importFile(camt(overlap));
    expect(out['statements'][0].counts).toMatchObject({ added: 2, duplicates: 1 });
    expect(await listAll()).toHaveLength(4);
    const again = await importFile(`${camt(overlap)}\n`);
    expect(again['statements'][0].counts).toMatchObject({ added: 0, duplicates: 3 });
    expect(again['statements'][0].statement.warnings.map((w: { code: string }) => w.code)).toContain('nothing_new');
    expect(await listAll()).toHaveLength(4);
  });

  it('keeps identical rows without a bank reference apart by their position, and recognises them again', async () => {
    const same = (n: number): S => ({
      from: '2025-03-01',
      to: '2025-03-31',
      entries: Array.from({ length: n }, () => ({ amount: '4.90', credit: false, date: '2025-03-04', name: 'Kaffeehaus Beispiel', text: 'Karte' })),
    });
    expect((await importFile(camt(same(2))))['statements'][0].counts).toMatchObject({ added: 2, duplicates: 0 });
    expect(await listAll()).toHaveLength(2);
    // the same two again: nothing new. A third identical row in an overlapping file is new.
    expect((await importFile(`${camt(same(2))}\n`))['statements'][0].counts).toMatchObject({ added: 0, duplicates: 2 });
    expect((await importFile(`${camt(same(3))}\n\n`))['statements'][0].counts).toMatchObject({ added: 1, duplicates: 2 });
    expect(await listAll()).toHaveLength(3);
  });

  it('tracks identical-row positions per Stmt in multi-Stmt camt files without changing single-statement keys', async () => {
    const coffee = { amount: '4.90', credit: false, date: '2025-03-04', name: 'Kaffeehaus Beispiel', text: 'Karte' };
    const rent = { amount: '500.00', credit: false, date: '2025-03-05', name: 'Vermieter GmbH', text: 'Miete' };

    // A single-statement file with two identical rows and one distinct row, then re-uploaded (with whitespace so it runs dedupe).
    const single: S = { from: '2025-03-01', to: '2025-03-05', entries: [coffee, coffee, rent] };
    expect((await importFile(camt(single)))['statements'][0].counts).toMatchObject({ added: 3, duplicates: 0 });
    const reupload = await importFile(`${camt(single)}\n`);
    expect(reupload['statements'][0].counts).toMatchObject({ added: 0, duplicates: 3 });
    expect(reupload['statements'][0].statement.warnings.map((w: { code: string }) => w.code)).toContain('nothing_new');

    // A multi-Stmt file holding that statement plus an overlapping second statement: the overlapping coffee is a duplicate, only the new one is added.
    const tea = { amount: '3.20', credit: false, date: '2025-03-06', name: 'Teeladen', text: 'Karte' };
    const secondStmt: S = { from: '2025-03-04', to: '2025-03-07', entries: [coffee, tea] };
    const multi = await importFile(camt(single, secondStmt));
    expect(multi['statements'][0].counts).toMatchObject({ added: 1, duplicates: 4 });

    // On a fresh account, a single multi-Stmt file whose two Stmt overlap on an identical entry deduplicates across Stmt while keeping identical rows within one Stmt.
    const other = await env.addAccount({ name: 'Zweitkonto', iban: OTHER_IBAN });
    const s1: S = { from: '2025-04-01', to: '2025-04-04', entries: [coffee, coffee] };
    const s2: S = { from: '2025-04-04', to: '2025-04-10', entries: [coffee, tea] };
    const both = await importFile(camt(s1, s2).replaceAll(IBAN, OTHER_IBAN), {}, other.id);
    expect(both['statements'][0].counts).toMatchObject({ added: 3, duplicates: 1 });
    expect(await listAll({ bankAccountId: other.id })).toHaveLength(3);
  });

  it('refuses the whole file for another IBAN, and accepts any IBAN for an account without one', async () => {
    const wrong: S = { ...january(), iban: OTHER_IBAN };
    expect(await refused(env, 'bank_statement.upload', uploadInput(camt(wrong), account.id))).toMatchObject({ reason: 'domain_error', code: 'iban_mismatch' });
    // one file, one account: statements of different accounts in a file are refused, whatever the bank account says
    expect(await refused(env, 'bank_statement.upload', uploadInput(camt(january(), { ...wrong, from: '2025-02-01', to: '2025-02-28' }), account.id))).toMatchObject({ code: 'iban_mismatch' });
    expect(await listAll()).toHaveLength(0);
    expect((await run(env, 'bank_statement.list', {}))['statements']).toHaveLength(0);
    const cardAccount = await env.addAccount({ name: 'Karte', iban: null });
    const out = await importFile(camt(wrong), {}, cardAccount.id);
    expect(out['statements'][0].counts.added).toBe(2);
  });

  it('refuses a statement that does not add up and names the difference; nothing is stored', async () => {
    const bad: S = { ...january(), closing: '1140.00' };
    const result = await refused(env, 'bank_statement.upload', uploadInput(camt(bad), account.id));
    expect(result).toMatchObject({ code: 'balance_mismatch', details: expect.stringContaining('2.50 EUR') });
    expect(await listAll()).toHaveLength(0);
  });

  it('refuses another currency', async () => {
    const usd: S = { ...january(), ccy: 'USD', entries: january().entries.map((e) => ({ ...e, ccy: 'USD' })) };
    expect(await refused(env, 'bank_statement.upload', uploadInput(camt(usd), account.id))).toMatchObject({ code: 'currency_mismatch' });
  });

  it('warns when the opening balance does not continue the closing balance before it', async () => {
    await importFile(camt(january()));
    const out = await importFile(camt({ from: '2025-03-01', to: '2025-03-31', opening: '2000.00', closing: '2010.00', entries: [{ amount: '10.00', credit: true, date: '2025-03-05', ref: 'R-9' }] }));
    expect(out['statements'][0].statement.warnings).toEqual([{ code: 'statement_gap', message: expect.stringContaining('1137.50 EUR') }]);
    expect((await importFile(camt({ from: '2025-04-01', to: '2025-04-30', opening: '2010.00', closing: '2010.00', entries: [] })))['statements'][0].statement.warnings).toEqual([]);
  });

  it('skips pending and zero entries and counts them; counts entries before the start date, which are stored but not open', async () => {
    const dated = await env.addAccount({ name: 'Neu', iban: null, startDate: '2025-01-15' });
    const file: S = {
      from: '2025-01-01',
      to: '2025-01-31',
      entries: [
        { amount: '200.00', credit: true, date: '2025-01-10', ref: 'B-1' },
        { amount: '10.00', credit: true, date: '2025-01-16', ref: 'B-2' },
        { amount: '0.00', credit: true, date: '2025-01-17', ref: 'B-3' },
        { amount: '5.00', credit: true, date: '2025-01-18', ref: 'B-4', status: 'PDNG' },
      ],
    };
    const out = await importFile(camt(file), {}, dated.id);
    expect(out['statements'][0]).toMatchObject({
      statement: { entryCount: 3, addedCount: 2, duplicateCount: 0, skippedPending: 1 },
      counts: { added: 2, duplicates: 0, skippedPending: 1, skippedZero: 1, beforeStartDate: 1 },
    });
    const all = await listAll({ bankAccountId: dated.id });
    expect(all.map((t) => [t['bankReference'], t['state']])).toEqual([['B-1', 'before_start'], ['B-2', 'open']]);
    expect((await listAll({ bankAccountId: dated.id, state: 'open' })).map((t) => t['bankReference'])).toEqual(['B-2']);
    expect((await listAll({ bankAccountId: dated.id, state: 'before_start' })).map((t) => t['bankReference'])).toEqual(['B-1']);
  });

  it('sorts by name and by amount, transactions without name and IBAN last in both orders, and pages without loss or repeat', async () => {
    const csv =
      'Buchungsdatum;Betrag;Partner;IBAN;Verwendungszweck\n' +
      '05.02.2025;500,00;Émile;;a\n' +
      '06.02.2025;300,00;emile;;b\n' +
      '07.02.2025;500,00;Zeta;;c\n' +
      '08.02.2025;-100,00;;AA99FAKE1;d\n' +
      '09.02.2025;-900,00;Straße;;e\n' +
      '10.02.2025;10,00;;;f\n' +
      '11.02.2025;10,00;;;g\n' +
      '12.02.2025;20,00;Strasser;;h\n';
    const uploaded = await upload(csv, account.id, user, 'sort.csv');
    const csvMapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, counterpartyName: 2, counterpartyIban: 3, remittance: [4] } };
    await run(env, 'bank_statement.import', { id: uploaded['statement'].id, csvMapping });
    const texts = async (extra: Record<string, unknown>) => (await listAll(extra)).map((x) => x['remittance'] as string).join('');
    // Folded: Émile = emile (tie by order of entry), "Straße" = "strasse" before "strasser"; the IBAN stands for a missing name.
    const expected = {
      name: { oldest: 'dabehcfg', newest: 'chebadgf' },
      amount: { oldest: 'edfghbac', newest: 'cabhgfde' },
    } as const;
    for (const sort of ['name', 'amount'] as const) {
      for (const order of ['oldest', 'newest'] as const) {
        expect(await texts({ sort, order }), `${sort} ${order}`).toBe(expected[sort][order]);
        for (const limit of [1, 2, 3]) {
          let paged = '';
          let afterId: string | null = null;
          for (let guard = 0; guard < 20; guard += 1) {
            const page: Record<string, any> = await run(env, 'bank_transaction.list', { sort, order, limit, ...(afterId !== null && { afterId }) });
            paged += page['transactions'].map((x: { remittance: string }) => x.remittance).join('');
            afterId = page['nextAfterId'];
            if (afterId === null) break;
          }
          expect(paged, `${sort} ${order} by ${limit}`).toBe(expected[sort][order]);
        }
      }
    }
    // a filter beside a sort
    expect(await texts({ sort: 'name', order: 'oldest', direction: 'out' })).toBe('de');
  });

  describe('CSV', () => {
    const csv = 'Buchungsdatum;Betrag;Partner;IBAN;Verwendungszweck\n05.02.2025;-12,30;Bäckerei Beispiel;XX99FAKE1;Brot\n06.02.2025;100,00;Kundin Zwei;XX99FAKE2;Rechnung 7\n';
    const mapping = {
      separator: ';',
      encoding: 'utf-8',
      headerRows: 1,
      dateFormat: 'DD.MM.YYYY',
      decimal: ',',
      columns: { bookingDate: 0, amount: 1, counterpartyName: 2, counterpartyIban: 3, remittance: [4] },
    };

    it('needs a mapping the first time, saves one that worked and reuses it', async () => {
      const uploaded = await upload(csv, account.id, user, 'konto.csv');
      expect(uploaded).toMatchObject({ created: true, statement: { status: 'uploaded', format: 'csv', fileName: 'konto.csv', entryCount: null, addedCount: null, periodFrom: null }, preview: { format: 'csv', statements: [], csv: { separator: ';', savedMapping: null } } });
      const id = uploaded['statement'].id as string;
      expect(await refused(env, 'bank_statement.import', { id })).toMatchObject({ code: 'csv_mapping_needed', details: expect.stringContaining('bank_statement.preview') });

      const preview = (await run(env, 'bank_statement.preview', { id }))['preview'];
      expect(preview).toMatchObject({ format: 'csv', statements: [], csv: { separator: ';', savedMapping: null } });
      expect(preview['csv'].rows).toHaveLength(3);
      expect(preview['csv'].suggestedMapping).toMatchObject({ separator: ';', headerRows: 1, dateFormat: 'DD.MM.YYYY' });

      // the rows follow a separator the person chose, not only the one guessed
      const comma = (await run(env, 'bank_statement.preview', { id, separator: ',' }))['preview']['csv'];
      expect(comma).toMatchObject({ separator: ',' });
      expect(comma.rows[0]).not.toEqual(preview['csv'].rows[0]);
      expect(Math.max(...comma.rows.map((row: string[]) => row.length))).toBeLessThan(Math.max(...preview['csv'].rows.map((row: string[]) => row.length)));
      expect((await run(env, 'bank_statement.preview', { id, encoding: 'windows-1252' }))['preview']['csv']).toMatchObject({ separator: ';', encoding: 'windows-1252' });

      const first = await run(env, 'bank_statement.import', { id, csvMapping: mapping });
      expect(first).toMatchObject({ csvMappingSaved: true, statement: { status: 'imported', format: 'csv', periodFrom: '2025-02-05', periodTo: '2025-02-06', openingBalance: null, closingBalance: null }, counts: { added: 2 } });
      expect((await env.banks.get(account.id))?.csvMapping).toMatchObject({ separator: ';' });
      expect((await run(env, 'bank_statement.preview', { id }))['preview']['csv'].savedMapping).toMatchObject({ dateFormat: 'DD.MM.YYYY' });
      expect(await refused(env, 'bank_statement.import', { id })).toMatchObject({ code: 'statement_imported' });

      // the next file of the same bank: no mapping given, the saved one is used; the first rows are duplicates
      const next = await importFile(`${csv}07.02.2025;-1,00;Kiosk;XX99FAKE3;Zeitung\n`);
      expect(next).toMatchObject({ csvMappingSaved: false });
      expect(next['statements'][0].counts).toMatchObject({ added: 1, duplicates: 2 });
    });

    const ownCsv = (...ibans: string[]): string => `Eigene IBAN;Buchungsdatum;Betrag\n${ibans.map((iban, i) => `${iban};0${i + 1}.02.2025;-1,00\n`).join('')}`;
    const ownMapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 1, amount: 2 } };

    it('refuses the upload of another or a second account and stores nothing', async () => {
      expect(await refused(env, 'bank_statement.upload', uploadInput(ownCsv(OTHER_IBAN), account.id))).toMatchObject({ code: 'iban_mismatch', details: expect.stringContaining(OTHER_IBAN) });
      expect(await refused(env, 'bank_statement.upload', uploadInput(ownCsv(IBAN, OTHER_IBAN), account.id))).toMatchObject({ code: 'iban_mismatch', details: expect.stringContaining('one file per account') });
      expect((await run(env, 'bank_statement.list', {}))['statements']).toHaveLength(0);
    });

    it('refuses the import when the IBAN of the bank account is another one by then', async () => {
      const card = await env.addAccount({ name: 'Karte', iban: null });
      const id = (await upload(ownCsv(OTHER_IBAN), card.id))['statement'].id as string;
      await env.banks.update(card.id, { name: card.name, iban: validIban('FR', '5555500000000003'), startDate: card.startDate, seamDate: card.seamDate, active: true });
      expect(await refused(env, 'bank_statement.import', { id, csvMapping: ownMapping })).toMatchObject({ code: 'iban_mismatch' });
      expect(await listAll()).toHaveLength(0);
    });

    it('takes the right account, a bank account without IBAN and masked values', async () => {
      const card = await env.addAccount({ name: 'Karte', iban: null });
      const spaced = IBAN.replace(/(.{4})/g, '$1 ');
      for (const [text, accountId] of [[ownCsv(spaced, IBAN), account.id], [ownCsv(OTHER_IBAN), card.id], [ownCsv('FR**0002'), account.id]] as const) {
        const id = (await upload(text, accountId))['statement'].id as string;
        expect(await run(env, 'bank_statement.import', { id, csvMapping: ownMapping })).toMatchObject({ statement: { status: 'imported' } });
      }
    });

    it('does not save a mapping that failed', async () => {
      const id = (await upload(csv))['statement'].id as string;
      const result = await refused(env, 'bank_statement.import', { id, csvMapping: { ...mapping, dateFormat: 'YYYY-MM-DD' } });
      expect(result).toMatchObject({ reason: 'domain_error', code: 'bad_date' });
      expect((await env.banks.get(account.id))?.csvMapping).toBeNull();
      expect((await run(env, 'bank_statement.list', {}))['statements'][0]).toMatchObject({ status: 'uploaded' });
    });
  });

  it('uploads a camt file with several statements as one statement and previews it', async () => {
    const february: S = { from: '2025-02-01', to: '2025-02-28', opening: '1137.50', closing: '1237.50', entries: [{ amount: '100.00', credit: true, date: '2025-02-03', ref: 'R-5' }] };
    const uploaded = await upload(camt(february, january()));
    expect(uploaded['created']).toBe(true);
    expect(uploaded['statement']).toMatchObject({ status: 'uploaded', format: 'camt.053.001.02', periodFrom: '2025-01-01', periodTo: '2025-02-28', openingBalance: 100000, closingBalance: 123750, entryCount: null, fileName: 'statement.xml' });
    const preview = uploaded['preview'];
    expect(preview['format']).toBe('camt.053.001.02');
    expect(preview['csv']).toBeNull();
    expect(preview['statements']).toHaveLength(2);
    expect(preview['statements'].map((x: { periodFrom: string }) => x.periodFrom)).toEqual(['2025-02-01', '2025-01-01']);
    expect(preview['statements'][1]).toMatchObject({ accountIban: IBAN, periodTo: '2025-01-31', openingBalance: 100000, closingBalance: 113750, entryCount: 2, balanceCheck: 'ok', balanceDifference: null, ibanMatches: true });
    // nothing is stored as transactions before the import; the preview can be asked again
    expect(await listAll()).toHaveLength(0);
    expect((await run(env, 'bank_statement.preview', { id: uploaded['statement'].id }))['preview']).toEqual(preview);
    const imported = await run(env, 'bank_statement.import', { id: uploaded['statement'].id });
    expect(imported).toMatchObject({ statement: { status: 'imported', periodFrom: '2025-01-01', periodTo: '2025-02-28', openingBalance: 100000, closingBalance: 123750, entryCount: 3, addedCount: 3 }, counts: { added: 3 } });
    expect((await run(env, 'bank_statement.list', {}))['statements']).toHaveLength(1);
  });

  it('refuses a file in which one of the statements does not add up, and names which', async () => {
    const bad: S = { from: '2025-02-01', to: '2025-02-28', opening: '1137.50', closing: '1.00', entries: [] };
    expect(await refused(env, 'bank_statement.upload', uploadInput(camt(january(), bad), account.id))).toMatchObject({ code: 'balance_mismatch', details: expect.stringContaining('statement 2 of 2') });
  });

  it('returns the statement that holds the same file already, and makes a new one only after it was discarded', async () => {
    const first = await upload(camt(january()));
    const again = await upload(camt(january()), account.id, user, 'other-name.xml');
    expect(again).toMatchObject({ created: false, statement: { id: first['statement'].id } });
    // the same bytes for another bank account are another statement (and the stored file is the same)
    const card = await env.addAccount({ name: 'Karte', iban: null });
    const other = await upload(camt(january()), card.id);
    expect(other['created']).toBe(true);
    expect(other['statement'].fileId).toBe(first['statement'].fileId);
    // after the import it is returned as imported
    await run(env, 'bank_statement.import', { id: first['statement'].id });
    expect(await upload(camt(january()))).toMatchObject({ created: false, statement: { status: 'imported' } });
    await run(env, 'bank_statement.discard', { id: first['statement'].id });
    expect(await upload(camt(january()))).toMatchObject({ created: true, statement: { status: 'uploaded' } });
  });

  it('discards an uploaded statement that was never imported', async () => {
    const id = (await upload(camt(january())))['statement'].id as string;
    expect(await run(env, 'bank_statement.discard', { id })).toMatchObject({ statement: { status: 'discarded', entryCount: null }, deletedTransactions: 0 });
    expect(await refused(env, 'bank_statement.import', { id })).toMatchObject({ code: 'statement_discarded' });
  });

  it('refuses what is not a statement file: wrong type, wrong message, unreadable, unknown bank account, too large', async () => {
    const send = (text: string | Uint8Array, accountId = account.id) => refused(env, 'bank_statement.upload', uploadInput(text, accountId));
    expect(await send('<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.052.001.02"><x/></Document>')).toMatchObject({ reason: 'domain_error', code: 'file_not_supported', details: expect.stringContaining('camt.052.001.02') });
    expect(await send('Just a sentence without any separator')).toMatchObject({ code: 'unsupported_file_type' });
    expect(await send(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]))).toMatchObject({ code: 'unsupported_file_type' });
    expect(await send('<html><body>a;b</body></html>')).toMatchObject({ code: 'unsupported_file_type' });
    expect(await send(camt(january()).replace('<Amt Ccy="EUR">200.00</Amt>', '<Amt Ccy="EUR">abc</Amt>'))).toMatchObject({ reason: 'domain_error', code: 'bad_amount' });
    expect(await send(camt(january()), crypto.randomUUID())).toMatchObject({ code: 'unknown_bank_account' });
    expect(await refused(env, 'bank_statement.upload', { fileName: 'a.xml', contentBase64: 'not base64!', bankAccountId: account.id })).toMatchObject({ code: 'invalid_encoding' });
    await env.banks.update(account.id, { name: account.name, iban: account.iban, startDate: account.startDate, seamDate: account.seamDate, active: false });
    expect(await send(camt(january()))).toMatchObject({ code: 'bank_account_inactive' });
    const small = setup({ maxFileBytes: 200 });
    const smallAccount = await small.addAccount();
    const result = await small.executor.execute('bank_statement.upload', uploadInput(camt(january()), smallAccount.id), context(user));
    expect(result).toMatchObject({ status: 'rejected' });
    expect(await refused(env, 'bank_statement.import', { id: crypto.randomUUID() })).toMatchObject({ code: 'unknown_statement' });
    expect(await refused(env, 'bank_statement.preview', { id: crypto.randomUUID() })).toMatchObject({ code: 'unknown_statement' });
  });

  it('stores the file once under the statement and not as a read: the access log stays empty until it is read', async () => {
    const uploaded = await upload(camt(january()), account.id, user, 'Auszug Jänner.xml');
    expect(env.statements.locateFile(uploaded['statement'].fileId)).toMatchObject({ originalName: 'Auszug Jänner.xml', owner: { kind: 'bank_statement', id: uploaded['statement'].id } });
    expect(env.accessLog.entries).toHaveLength(0);
    await run(env, 'bank_statement.preview', { id: uploaded['statement'].id });
    expect(env.accessLog.entries.map((entry) => entry.bankStatementId)).toEqual([uploaded['statement'].id]);
  });

  it('ignores and unignores a transaction, and filters, searches and totals', async () => {
    await importFile(camt(january(), { from: '2025-02-01', to: '2025-02-28', opening: '1137.50', closing: '1237.50', entries: [{ amount: '100.00', credit: true, date: '2025-02-03', ref: 'R-5', name: 'Kundin Fünf', iban: 'XX55FAKE5', text: 'Honorar Februar' }] }));
    const [first, second, third] = await listAll();
    expect(await run(env, 'bank_transaction.ignore', { id: first?.['id'], reason: 'private payment, booked elsewhere' })).toMatchObject({ transaction: { state: 'ignored', ignoredReason: 'private payment, booked elsewhere', ignoredBy: { type: 'user', id: 'u1' }, ignoredAt: '2026-11-26T10:00:00.000Z' } });
    expect(await refused(env, 'bank_transaction.ignore', { id: first?.['id'], reason: 'again' })).toMatchObject({ code: 'already_ignored' });
    expect(await refused(env, 'bank_transaction.unignore', { id: second?.['id'] })).toMatchObject({ code: 'not_ignored' });
    expect(await refused(env, 'bank_transaction.get', { id: crypto.randomUUID() })).toMatchObject({ code: 'unknown_transaction' });

    expect((await listAll({ state: 'ignored' })).map((t) => t['id'])).toEqual([first?.['id']]);
    expect((await listAll({ state: 'open' })).map((t) => t['id'])).toEqual([second?.['id'], third?.['id']]);
    expect((await listAll({ from: '2025-01-20', to: '2025-02-01' })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ text: 'papier' })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ text: 'kundin fünf' })).map((t) => t['id'])).toEqual([third?.['id']]);
    expect((await listAll({ text: 'xx55 fake5' })).map((t) => t['id'])).toEqual([third?.['id']]);
    expect((await listAll({ text: 'honorar' })).map((t) => t['id'])).toEqual([third?.['id']]);

    // direction and amount (ADR-0053): a debit shows for its amount without the sign
    expect((await listAll({ direction: 'in' })).map((t) => t['id'])).toEqual([first?.['id'], third?.['id']]);
    expect((await listAll({ direction: 'out' })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ amountFrom: 5000, amountTo: 7000 })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ amountFrom: 6250, amountTo: 6250 })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ amountFrom: 10000 })).map((t) => t['id'])).toEqual([first?.['id'], third?.['id']]);
    expect((await listAll({ amountTo: 6249 })).map((t) => t['id'])).toEqual([]);
    expect((await listAll({ direction: 'in', amountTo: 10000 })).map((t) => t['id'])).toEqual([third?.['id']]);
    // an amount word in the text matches the amount or the text; every word must match
    expect((await listAll({ text: '62,50' })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ text: '100' })).map((t) => t['id'])).toEqual([third?.['id']]);
    expect((await listAll({ text: 'papier 62,50' })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ text: 'honorar 62,50' })).map((t) => t['id'])).toEqual([]);
    expect((await listAll({ text: '62,50', state: 'open', from: '2025-01-01', to: '2025-01-31' })).map((t) => t['id'])).toEqual([second?.['id']]);
    expect((await listAll({ text: '62,50', direction: 'in' })).map((t) => t['id'])).toEqual([]);
    const listed = await run(env, 'bank_transaction.list', { order: 'newest', limit: 2 });
    expect(listed['transactions'].map((t: { id: string }) => t.id)).toEqual([third?.['id'], second?.['id']]);
    expect(listed['nextAfterId']).toBe(second?.['id']);
    expect((await run(env, 'bank_transaction.list', { order: 'newest', limit: 2, afterId: listed['nextAfterId'] }))['transactions'].map((t: { id: string }) => t.id)).toEqual([first?.['id']]);
    // the totals count open ones only, whatever the filter says, and cover all stored dates
    expect(listed['accounts']).toEqual([
      { bankAccountId: account.id, openCredits: { count: 1, sum: 10000 }, openDebits: { count: 1, sum: -6250 }, draftedCredits: { count: 0, sum: 0 }, draftedDebits: { count: 0, sum: 0 }, firstBookingDate: '2025-01-10', lastBookingDate: '2025-02-03' },
    ]);

    expect(await run(env, 'bank_transaction.unignore', { id: first?.['id'] })).toMatchObject({ transaction: { state: 'open', ignoredReason: null, ignoredAt: null, ignoredBy: null } });
    expect((await run(env, 'bank_transaction.list', { bankAccountId: account.id }))['accounts'][0].openCredits).toEqual({ count: 2, sum: 30000 });
    expect(await refused(env, 'bank_transaction.list', { bankAccountId: crypto.randomUUID() })).toMatchObject({ code: 'unknown_bank_account' });
  });

  it('discards a statement with the transactions it added, refuses while one is ignored, and allows importing it again', async () => {
    const first = await importFile(camt(january()));
    const statementId = first['statements'][0].statement.id as string;
    const [one] = await listAll();
    await run(env, 'bank_transaction.ignore', { id: one?.['id'], reason: 'keep' });
    expect(await refused(env, 'bank_statement.discard', { id: statementId })).toMatchObject({ reason: 'domain_error', code: 'statement_in_use' });
    expect(await listAll()).toHaveLength(2);

    await run(env, 'bank_transaction.unignore', { id: one?.['id'] });
    expect(await run(env, 'bank_statement.discard', { id: statementId })).toMatchObject({ statement: { id: statementId, status: 'discarded' }, deletedTransactions: 2 });
    expect(await listAll()).toHaveLength(0);
    expect(await refused(env, 'bank_statement.discard', { id: statementId })).toMatchObject({ code: 'statement_discarded' });
    expect(await refused(env, 'bank_statement.discard', { id: crypto.randomUUID() })).toMatchObject({ code: 'unknown_statement' });
    expect((await run(env, 'bank_statement.list', { bankAccountId: account.id }))['statements'].map((s: { status: string }) => s.status)).toEqual(['discarded']);

    const again = await importFile(camt(january()));
    expect(again['statements'][0].counts).toMatchObject({ added: 2, duplicates: 0 });
    // a discarded statement no longer counts for the gap warning
    expect(again['statements'][0].statement.warnings).toEqual([]);
  });
});

// --- the seam and the format of the old system (ADR-0022, section 5) -----------------------------------------------------

/** One row of the transaction file of a sevdesk export (a row says which check account it belongs to). */
interface Old {
  id: string;
  date: string;
  amount: string | number;
  check?: string;
  text?: string;
  name?: string;
  extra?: Record<string, unknown>;
}
const oldRow = (r: Old) => ({
  id: r.id,
  checkAccount: { id: r.check ?? '77', objectName: 'CheckAccount' },
  valueDate: `${r.date}T00:00:00+01:00`,
  entryDate: `${r.date}T00:00:00+01:00`,
  amount: r.amount,
  paymtPurpose: r.text ?? `Zahlung ${r.id}`,
  payeePayerName: r.name ?? 'Partner',
  status: '100',
  ...r.extra,
});
const oldFile = (rows: Old[]): string => JSON.stringify({ total: rows.length, objects: rows.map(oldRow) });

describe('the seam and the old system format (in memory)', () => {
  let env: Env;
  let account: BankAccount;

  beforeEach(async () => {
    env = setup({ withBankAccountCommands: true });
    account = await env.addAccount();
  });

  const setSeam = (seamDate: string | null, id = account.id) => run(env, 'bank_account.update', { id, seamDate });
  const uploadOld = (rows: Old[] | string, checkAccountId = '77', accountId = account.id, name = 'transactions.json') =>
    run(env, 'bank_statement.upload', { ...uploadInput(typeof rows === 'string' ? rows : oldFile(rows), accountId, name), format: 'sevdesk', checkAccountId });
  const importOld = async (rows: Old[] | string, checkAccountId = '77', accountId = account.id) => {
    const uploaded = await uploadOld(rows, checkAccountId, accountId);
    return run(env, 'bank_statement.import', { id: uploaded['statement'].id });
  };
  const upload = (text: string) => run(env, 'bank_statement.upload', uploadInput(text, account.id));
  const importFile = async (text: string, extra: Record<string, unknown> = {}) => {
    const uploaded = await upload(text);
    return run(env, 'bank_statement.import', { id: uploaded['statement'].id, ...extra });
  };
  const listAll = async (bankAccountId = account.id) => (await run(env, 'bank_transaction.list', { limit: 200, order: 'oldest', bankAccountId }))['transactions'] as Array<Record<string, any>>;
  const january = (prefix = ''): S => ({
    from: '2025-01-01',
    to: '2025-01-31',
    opening: '1000.00',
    closing: '1137.50',
    entries: [
      { amount: '200.00', credit: true, date: '2025-01-10', ref: `${prefix}R-1`, name: 'Kundin Eins', text: 'Rechnung 1' },
      { amount: '62.50', credit: false, date: '2025-01-20', ref: `${prefix}R-2`, name: 'Lieferant Zwei', text: 'Papier' },
    ],
  });
  const OLD: Old[] = [
    { id: '1', date: '2025-01-10', amount: '200.00' },
    { id: '2', date: '2025-01-20', amount: '-62.50' },
    { id: '3', date: '2025-02-10', amount: -10 },
    { id: '4', date: '2025-02-11', amount: 5, check: '78' },
  ];

  it('refuses the old system format without a seam, and says to set one', async () => {
    const uploaded = await uploadOld(OLD);
    expect(uploaded['statement']).toMatchObject({ format: 'sevdesk', sourceAccountRef: '77', status: 'uploaded', skippedBeforeSeam: null, skippedAfterSeam: null });
    expect(uploaded['preview']).toMatchObject({ format: 'sevdesk', csv: null, statements: [{ entryCount: 3, skippedAfterSeam: 0, unreadable: {} }] });
    const refusal = await refused(env, 'bank_statement.import', { id: uploaded['statement'].id });
    expect(refusal).toMatchObject({ code: 'seam_needed' });
    expect(JSON.stringify(refusal)).toMatch(/seamDate/);
    expect(await listAll()).toHaveLength(0);
  });

  it('imports the old system up to and including the seam, counts the later rows, and reads only its own check account', async () => {
    await setSeam('2025-02-10');
    const out = await importOld([...OLD, { id: '5', date: '2025-02-11', amount: '1.00' }, { id: '6', date: '2025-03-01', amount: '2.00' }]);
    expect(out['counts']).toEqual({ added: 3, duplicates: 0, skippedPending: 0, skippedZero: 0, beforeStartDate: 0, skippedBeforeSeam: 0, skippedAfterSeam: 2, coveredByFetch: 0, unreadable: {} });
    expect(out['statement']).toMatchObject({ format: 'sevdesk', entryCount: 5, addedCount: 3, skippedAfterSeam: 2, skippedBeforeSeam: 0, periodFrom: '2025-01-10', periodTo: '2025-02-10', openingBalance: null, closingBalance: null, warnings: [] });
    const rows = await listAll();
    expect(rows.map((t) => [t['bookingDate'], t['amount'], t['bankReference'], t['state']])).toEqual([
      ['2025-01-10', 20000, 'sevdesk:1', 'open'],
      ['2025-01-20', -6250, 'sevdesk:2', 'open'],
      ['2025-02-10', -1000, 'sevdesk:3', 'open'],
    ]);
  });

  it('reports rows that cannot be read by reason and counts zero amounts as skipped zero entries', async () => {
    await setSeam('2025-12-31');
    const out = await importOld([
      { id: '1', date: '2025-01-10', amount: '200.00' },
      { id: '2', date: '2025-01-11', amount: '1.005' },
      { id: '3', date: '2025-01-12', amount: 0 },
      { id: '4', date: '2025-01-13', amount: 1, extra: { currency: 'USD' } },
      { id: '5', date: '2025-01-14', amount: 1, extra: { valueDate: 'x' } },
    ]);
    expect(out['counts']).toMatchObject({ added: 1, skippedZero: 1, unreadable: { bad_amount: 1, wrong_currency: 1, bad_date: 1 } });
    expect(out['statement']).toMatchObject({ entryCount: 2, addedCount: 1 });
  });

  it('a newer export adds only the new transactions; the same transaction is never stored twice', async () => {
    await setSeam('2025-12-31');
    const first = await importOld(OLD);
    expect(first['counts']).toMatchObject({ added: 3, duplicates: 0 });
    // the same file again is the same statement: nothing new is made
    const again = await uploadOld(OLD);
    expect(again).toMatchObject({ created: false, statement: { id: first['statement'].id, status: 'imported' } });
    expect(await refused(env, 'bank_statement.import', { id: first['statement'].id })).toMatchObject({ code: 'statement_imported' });
    // a newer export: the old rows again plus two new ones, in another order
    const newer = await importOld([{ id: '8', date: '2025-03-01', amount: '9.99' }, ...OLD, { id: '9', date: '2025-03-02', amount: '-3.33' }]);
    expect(newer['counts']).toMatchObject({ added: 2, duplicates: 3 });
    expect(newer['statement'].warnings).toEqual([]);
    expect(await listAll()).toHaveLength(5);
    // a third export with nothing new says so
    const third = await importOld([{ id: '9', date: '2025-03-02', amount: '-3.33' }, { id: '1', date: '2025-01-10', amount: '200.00' }]);
    expect(third['counts']).toMatchObject({ added: 0, duplicates: 2 });
    expect(third['statement'].warnings.map((w: { code: string }) => w.code)).toEqual(['nothing_new']);
  });

  it('the same file is imported once per bank account, each for its own check account', async () => {
    const other = await env.addAccount({ name: 'Kreditkarte', iban: OTHER_IBAN });
    await setSeam('2025-12-31');
    await setSeam('2025-12-31', other.id);
    const file = oldFile([...OLD, { id: '10', date: '2025-02-12', amount: '7.00', check: '78' }]);
    const a = await importOld(file, '77');
    const b = await importOld(file, '78', other.id);
    expect(a['counts']).toMatchObject({ added: 3 });
    expect(b['counts']).toMatchObject({ added: 2 });
    expect((await listAll(other.id)).map((t) => t['bankReference'])).toEqual(['sevdesk:4', 'sevdesk:10']);
    // the same file for the same bank account but another check account is not a second reading
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput(file, account.id), format: 'sevdesk', checkAccountId: '78' })).toMatchObject({ code: 'statement_option_mismatch' });
  });

  it('accepts JSON for the old system format only, and refuses what is not its file', async () => {
    const json = oldFile(OLD);
    expect(await refused(env, 'bank_statement.upload', uploadInput(json, account.id))).toMatchObject({ code: 'unsupported_file_type' });
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput(camt({ from: '2025-01-01', to: '2025-01-31', entries: [] }), account.id), format: 'sevdesk', checkAccountId: '77' })).toMatchObject({ code: 'unsupported_file_type' });
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput(json, account.id), format: 'sevdesk' })).toMatchObject({ code: 'statement_option_mismatch' });
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput('a;b\n1;2\n', account.id), checkAccountId: '77' })).toMatchObject({ code: 'statement_option_mismatch' });
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput('{"total": 0}', account.id), format: 'sevdesk', checkAccountId: '77' })).toMatchObject({ code: 'wrong_file_shape' });
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput('[1, 2]', account.id), format: 'sevdesk', checkAccountId: '77' })).toMatchObject({ code: 'unsupported_file_type' });
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput('{"objects": [}', account.id), format: 'sevdesk', checkAccountId: '77' })).toMatchObject({ code: 'not_json' });
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput('{"objects": [] x', account.id), format: 'sevdesk', checkAccountId: '77' })).toMatchObject({ code: 'not_json' });
    // no row of the check account at all: probably the wrong id
    expect(await refused(env, 'bank_statement.upload', { ...uploadInput(json, account.id), format: 'sevdesk', checkAccountId: '999' })).toMatchObject({ code: 'file_not_supported' });
    expect((await run(env, 'bank_statement.list', {}))['statements']).toHaveLength(0);
  });

  // About 2 s on a developer machine, 6 to 7 s on a GitHub runner: it checks the size limit, not the speed.
  it('a large file of tens of thousands of rows imports within the size limit', async () => {
    await setSeam('2030-01-01');
    const rows = Array.from({ length: 30_000 }, (_, i): Old => ({ id: String(1000 + i), date: `2025-0${(i % 9) + 1}-1${i % 9}`, amount: ((i % 2 === 0 ? 1 : -1) * (i + 1)) / 100, text: `Zahlung ${i}` }));
    const out = await importOld(rows);
    expect(out['counts']).toMatchObject({ added: 30_000, duplicates: 0, skippedAfterSeam: 0 });
  }, 20_000);

  it('skips bank file entries on or before the seam and counts them; the balance check still covers the whole file', async () => {
    await setSeam('2025-01-15');
    const out = await importFile(camt(january()));
    expect(out['counts']).toMatchObject({ added: 1, duplicates: 0, skippedBeforeSeam: 1, skippedAfterSeam: 0, unreadable: {} });
    expect(out['statement']).toMatchObject({ entryCount: 2, addedCount: 1, skippedBeforeSeam: 1, skippedAfterSeam: 0, openingBalance: 100000, closingBalance: 113750 });
    expect((await listAll()).map((t) => t['bookingDate'])).toEqual(['2025-01-20']);

    // the entry on the seam day itself is before the seam; the day after is not
    const edge: S = { from: '2025-02-01', to: '2025-02-28', entries: [{ amount: '1.00', credit: true, date: '2025-01-15', ref: 'E-1' }, { amount: '2.00', credit: true, date: '2025-01-16', ref: 'E-2' }] };
    expect(await importFile(camt(edge))).toMatchObject({ counts: { added: 1, skippedBeforeSeam: 1 } });

    // a file that does not add up is refused although the wrong entry lies before the seam
    expect(await refused(env, 'bank_statement.upload', uploadInput(camt({ ...january('X'), closing: '1100.00' }), account.id))).toMatchObject({ code: 'balance_mismatch' });
    // a file whose skipped entries are needed to add up is fine: the check is over all rows
    expect(await importFile(camt(january('Y')))).toMatchObject({ counts: { added: 1, skippedBeforeSeam: 1 } });
  });

  it('skips CSV rows on or before the seam and counts them', async () => {
    await setSeam('2025-01-15');
    const csv = 'Datum;Betrag;Text\n10.01.2025;200,00;Eins\n15.01.2025;1,00;Zwei\n16.01.2025;-62,50;Drei\n';
    const mapping = { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, remittance: [2] } };
    const out = await importFile(csv, { csvMapping: mapping });
    expect(out['counts']).toMatchObject({ added: 1, skippedBeforeSeam: 2 });
    expect((await listAll()).map((t) => [t['bookingDate'], t['amount']])).toEqual([['2025-01-16', -6250]]);
  });

  it('without a seam nothing is skipped, and the preview tells what a seam would skip', async () => {
    const out = await importFile(camt(january()));
    expect(out['counts']).toMatchObject({ added: 2, skippedBeforeSeam: 0, skippedAfterSeam: 0 });
    // the entries are stored on both sides of 2025-01-15 now, so the seam cannot be set on this account (see the next test): use another one
    const other = await env.addAccount({ name: 'Zweitkonto', iban: OTHER_IBAN, seamDate: '2025-01-15' });
    const second = await run(env, 'bank_statement.upload', uploadInput(camt({ ...january('Q'), iban: OTHER_IBAN }), other.id));
    expect(second['preview'].statements[0]).toMatchObject({ skippedBeforeSeam: 1, skippedAfterSeam: 0 });
    expect((await run(env, 'bank_statement.preview', { id: second['statement'].id }))['preview'].statements[0]).toMatchObject({ skippedBeforeSeam: 1 });
  });

  it('moves and removes the seam only where no stored transaction ends on the wrong side', async () => {
    expect((await setSeam('2025-02-10'))['bankAccount']).toMatchObject({ seamDate: '2025-02-10' });
    const old = await importOld(OLD);
    expect(old['counts']).toMatchObject({ added: 3 });
    // an old system transaction (2025-02-10) would lie after an earlier seam
    expect(await refused(env, 'bank_account.update', { id: account.id, seamDate: '2025-02-09' })).toMatchObject({ code: 'seam_in_use' });
    // later is fine for the old system ...
    await setSeam('2025-02-20');
    // ... until a bank file has stored transactions on or before it
    const file = await importFile(camt({ from: '2025-02-21', to: '2025-02-28', entries: [{ amount: '5.00', credit: true, date: '2025-02-25', ref: 'F-1' }] }));
    expect(file['counts']).toMatchObject({ added: 1, skippedBeforeSeam: 0 });
    expect(await refused(env, 'bank_account.update', { id: account.id, seamDate: '2025-02-25' })).toMatchObject({ code: 'seam_in_use' });
    expect(await refused(env, 'bank_account.update', { id: account.id, seamDate: '2025-03-01' })).toMatchObject({ code: 'seam_in_use' });
    await setSeam('2025-02-24');
    // removing it is refused while the old system's statement is not discarded
    expect(await refused(env, 'bank_account.update', { id: account.id, seamDate: null })).toMatchObject({ code: 'seam_in_use' });
    await run(env, 'bank_statement.discard', { id: old['statement'].id });
    // a statement of the old system that is only uploaded needs the seam, too
    const uploaded = await uploadOld(OLD);
    expect(await refused(env, 'bank_account.update', { id: account.id, seamDate: null })).toMatchObject({ code: 'seam_in_use' });
    await run(env, 'bank_statement.discard', { id: uploaded['statement'].id });
    // with only a bank file left, removing the seam is fine
    expect((await setSeam(null))['bankAccount']).toMatchObject({ seamDate: null });
    // other fields change without touching the seam
    await setSeam('2025-02-24');
    expect((await run(env, 'bank_account.update', { id: account.id, name: 'Neu' }))['bankAccount']).toMatchObject({ name: 'Neu', seamDate: '2025-02-24' });
  });

  it('keeps the start date rule: transactions before the start date are stored but not open', async () => {
    const early = await env.addAccount({ name: 'Alt', iban: OTHER_IBAN, startDate: '2025-02-01', seamDate: '2025-12-31' });
    const out = await importOld(OLD, '77', early.id);
    expect(out['counts']).toMatchObject({ added: 3, beforeStartDate: 2 });
    expect((await listAll(early.id)).map((t) => t['state'])).toEqual(['before_start', 'before_start', 'open']);
  });

  it('rejects bank_statement.upload at schema validation when contentBase64 is omitted', async () => {
    const missing = await env.executor.execute('bank_statement.upload', { fileName: 'statement.xml', bankAccountId: account.id }, context(user));
    expect(missing).toMatchObject({ status: 'rejected', reason: 'invalid_input' });
  });
});

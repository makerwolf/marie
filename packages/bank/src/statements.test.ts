import { CommandExecutor, CommandRegistry, InMemoryAuditLog, InMemoryPendingActionStore, StoreRegistryHandle, type Actor, type CommandContext, type UnitOfWork } from '@marie/core';
import { FILE_ACCESS_LOG, FILE_LOCATOR, FILE_STORE, InMemoryFileAccessLog, InMemoryFileStore, sha256Hex } from '@marie/files';
import { BANK_ACCOUNT_STORE, InMemoryBankAccountRepository, type BankAccount } from '@marie/ledger';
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

function setup() {
  const banks = new InMemoryBankAccountRepository();
  const statements = new InMemoryBankStatementRepository();
  const files = new InMemoryFileStore();
  const accessLog = new InMemoryFileAccessLog(ORG);
  const known = new Map<string, { sha256: string; size: number; storageKey: string; name: string }>();
  const tx = new StoreRegistryHandle([
    [BANK_ACCOUNT_STORE, banks],
    [BANK_STATEMENT_STORE, statements],
    [FILE_STORE, files],
    [FILE_ACCESS_LOG, accessLog],
    [
      FILE_LOCATOR,
      {
        locate: async (fileId: string) => {
          const file = known.get(fileId);
          return file === undefined ? undefined : { id: fileId, sha256: file.sha256, size: file.size, mimeType: 'application/octet-stream', originalName: file.name, storageKey: file.storageKey, owner: { kind: 'receipt' as const, id: crypto.randomUUID() } };
        },
      },
    ],
  ]);
  const unitOfWork: UnitOfWork = { run: (_context, work) => work({ audit: new InMemoryAuditLog(), pending: new InMemoryPendingActionStore(), tx, newId: () => crypto.randomUUID(), actAs: () => undefined }) };
  const registry = new CommandRegistry();
  registerBankStatementCommands(registry);
  let counter = 0;
  const addFile = async (bytes: Uint8Array | string): Promise<string> => {
    const data = typeof bytes === 'string' ? enc(bytes) : bytes;
    const blob = await files.put(ORG, data);
    counter += 1;
    const id = `00000000-0000-7000-8000-${String(counter).padStart(12, '0')}`;
    known.set(id, { sha256: sha256Hex(data), size: data.length, storageKey: blob.storageKey, name: `statement-${counter}` });
    return id;
  };
  const addAccount = (extra: Partial<{ name: string; iban: string | null; startDate: string; currency: string }> = {}): Promise<BankAccount> =>
    banks.insert({ name: extra.name ?? 'Girokonto', iban: extra.iban === undefined ? IBAN : extra.iban, currency: extra.currency ?? 'EUR', ledgerAccountId: crypto.randomUUID(), startDate: extra.startDate ?? '2025-01-01' });
  return { banks, statements, accessLog, registry, addFile, addAccount, executor: new CommandExecutor({ registry, unitOfWork }) };
}
type Env = ReturnType<typeof setup>;

const run = async (env: Env, name: string, input: unknown, actor: Actor = user) => {
  const result = await env.executor.execute(name, input, context(actor));
  if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
  return result.output as Record<string, any>;
};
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

  const importFile = async (xml: string, extra: Record<string, unknown> = {}) => run(env, 'bank_statement.import', { fileId: await env.addFile(xml), bankAccountId: account.id, ...extra });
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
      'bank_statement.preview': ['files:read', 'read', null],
      'bank_statement.import': ['bank:write', 'draft', 'bank_statement.discard'],
      'bank_statement.list': ['bank:read', 'read', null],
      'bank_statement.discard': ['bank:write', 'draft', 'bank_statement.import'],
      'bank_transaction.list': ['bank:read', 'read', null],
      'bank_transaction.get': ['bank:read', 'read', null],
      'bank_transaction.ignore': ['bank:write', 'draft', 'bank_transaction.unignore'],
      'bank_transaction.unignore': ['bank:write', 'draft', 'bank_transaction.ignore'],
    });
    for (const name of ['bank_statement.preview', 'bank_statement.import', 'bank_transaction.list', 'bank_transaction.get', 'bank_transaction.ignore']) {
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
    expect(env.accessLog.entries).toHaveLength(1);
    expect(await run(env, 'bank_transaction.get', { id: transactions[0]?.['id'] })).toMatchObject({ transaction: { amount: 20000, remittance: 'Rechnung 1' } });
  });

  it('an agent reads the file as an agent (logged as such)', async () => {
    await run(env, 'bank_statement.import', { fileId: await env.addFile(camt(january())), bankAccountId: account.id }, agent);
    expect(env.accessLog.entries.map((entry) => [entry.kind, entry.actorType])).toEqual([['agent', 'agent']]);
  });

  it('a person who only reads can list but not import or ignore', async () => {
    await importFile(camt(january()));
    expect((await run(env, 'bank_transaction.list', {}, read))['transactions']).toHaveLength(2);
    expect((await run(env, 'bank_statement.list', {}, read))['statements']).toHaveLength(1);
    expect(await refused(env, 'bank_statement.import', { fileId: await env.addFile(camt(january())), bankAccountId: account.id }, read)).toMatchObject({ reason: 'forbidden' });
    expect(await refused(env, 'bank_statement.preview', { fileId: await env.addFile(camt(january())) }, read)).toMatchObject({ reason: 'forbidden' });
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
    const again = await importFile(camt(overlap));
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
    expect((await importFile(camt(same(2))))['statements'][0].counts).toMatchObject({ added: 0, duplicates: 2 });
    expect((await importFile(camt(same(3))))['statements'][0].counts).toMatchObject({ added: 1, duplicates: 2 });
    expect(await listAll()).toHaveLength(3);
  });

  it('refuses the whole file for another IBAN, and accepts any IBAN for an account without one', async () => {
    const wrong: S = { ...january(), iban: OTHER_IBAN };
    expect(await refused(env, 'bank_statement.import', { fileId: await env.addFile(camt(january(), wrong)), bankAccountId: account.id })).toMatchObject({ reason: 'domain_error', code: 'iban_mismatch' });
    expect(await listAll()).toHaveLength(0);
    expect((await run(env, 'bank_statement.list', {}))['statements']).toHaveLength(0);
    const cardAccount = await env.addAccount({ name: 'Karte', iban: null });
    const out = await run(env, 'bank_statement.import', { fileId: await env.addFile(camt(wrong)), bankAccountId: cardAccount.id });
    expect(out['statements'][0].counts.added).toBe(2);
  });

  it('refuses a statement that does not add up and names the difference; nothing is stored', async () => {
    const bad: S = { ...january(), closing: '1140.00' };
    const result = await refused(env, 'bank_statement.import', { fileId: await env.addFile(camt(bad)), bankAccountId: account.id });
    expect(result).toMatchObject({ code: 'balance_mismatch', details: expect.stringContaining('2.50 EUR') });
    expect(await listAll()).toHaveLength(0);
  });

  it('refuses another currency', async () => {
    const usd: S = { ...january(), ccy: 'USD', entries: january().entries.map((e) => ({ ...e, ccy: 'USD' })) };
    expect(await refused(env, 'bank_statement.import', { fileId: await env.addFile(camt(usd)), bankAccountId: account.id })).toMatchObject({ code: 'currency_mismatch' });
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
    const out = await run(env, 'bank_statement.import', { fileId: await env.addFile(camt(file)), bankAccountId: dated.id });
    expect(out['statements'][0]).toMatchObject({
      statement: { entryCount: 3, addedCount: 2, duplicateCount: 0, skippedPending: 1 },
      counts: { added: 2, duplicates: 0, skippedPending: 1, skippedZero: 1, beforeStartDate: 1 },
    });
    const all = await listAll({ bankAccountId: dated.id });
    expect(all.map((t) => [t['bankReference'], t['state']])).toEqual([['B-1', 'before_start'], ['B-2', 'open']]);
    expect((await listAll({ bankAccountId: dated.id, state: 'open' })).map((t) => t['bankReference'])).toEqual(['B-2']);
    expect((await listAll({ bankAccountId: dated.id, state: 'before_start' })).map((t) => t['bankReference'])).toEqual(['B-1']);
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
      const fileId = await env.addFile(csv);
      expect(await refused(env, 'bank_statement.import', { fileId, bankAccountId: account.id })).toMatchObject({ code: 'csv_mapping_needed', details: expect.stringContaining('bank_statement.preview') });

      const preview = await run(env, 'bank_statement.preview', { fileId, bankAccountId: account.id });
      expect(preview).toMatchObject({ format: 'csv', statements: [], csv: { separator: ';', savedMapping: null } });
      expect(preview['csv'].rows).toHaveLength(3);
      expect(preview['csv'].suggestedMapping).toMatchObject({ separator: ';', headerRows: 1, dateFormat: 'DD.MM.YYYY' });

      const first = await run(env, 'bank_statement.import', { fileId, bankAccountId: account.id, csvMapping: mapping });
      expect(first).toMatchObject({ csvMappingSaved: true });
      expect(first['statements'][0]).toMatchObject({ statement: { format: 'csv', periodFrom: '2025-02-05', periodTo: '2025-02-06', openingBalance: null, closingBalance: null }, counts: { added: 2 } });
      expect((await env.banks.get(account.id))?.csvMapping).toMatchObject({ separator: ';' });
      expect((await run(env, 'bank_statement.preview', { fileId, bankAccountId: account.id }))['csv'].savedMapping).toMatchObject({ dateFormat: 'DD.MM.YYYY' });

      // the next file of the same bank: no mapping given, the saved one is used; the first rows are duplicates
      const next = await run(env, 'bank_statement.import', { fileId: await env.addFile(`${csv}07.02.2025;-1,00;Kiosk;XX99FAKE3;Zeitung\n`), bankAccountId: account.id });
      expect(next).toMatchObject({ csvMappingSaved: false });
      expect(next['statements'][0].counts).toMatchObject({ added: 1, duplicates: 2 });
    });

    it('does not save a mapping that failed', async () => {
      const fileId = await env.addFile(csv);
      const result = await refused(env, 'bank_statement.import', { fileId, bankAccountId: account.id, csvMapping: { ...mapping, dateFormat: 'YYYY-MM-DD' } });
      expect(result).toMatchObject({ reason: 'domain_error', code: 'bad_date' });
      expect((await env.banks.get(account.id))?.csvMapping).toBeNull();
    });
  });

  it('previews a camt file: per statement the IBAN, period, balances, counts and the balance check', async () => {
    const preview = await run(env, 'bank_statement.preview', { fileId: await env.addFile(camt(january(), { ...january(), from: '2025-02-01', to: '2025-02-28', closing: '9.00', iban: OTHER_IBAN })), bankAccountId: account.id });
    expect(preview['format']).toBe('camt.053.001.02');
    expect(preview['csv']).toBeNull();
    expect(preview['statements'][0]).toMatchObject({ accountIban: IBAN, periodFrom: '2025-01-01', periodTo: '2025-01-31', openingBalance: 100000, closingBalance: 113750, entryCount: 2, balanceCheck: 'ok', balanceDifference: null, ibanMatches: true });
    expect(preview['statements'][1]).toMatchObject({ accountIban: OTHER_IBAN, balanceCheck: 'failed', ibanMatches: false });
    expect(preview['statements'][1].balanceDifference).toBe(900 - 113750);
  });

  it('hands parse errors to the caller as rejections with their code', async () => {
    expect(await refused(env, 'bank_statement.import', { fileId: await env.addFile('<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.052.001.02"><x/></Document>'), bankAccountId: account.id })).toMatchObject({ reason: 'domain_error', code: 'file_not_supported', details: expect.stringContaining('camt.052.001.02') });
    expect(await refused(env, 'bank_statement.import', { fileId: await env.addFile('Just a sentence without any separator'), bankAccountId: account.id })).toMatchObject({ code: 'file_not_supported' });
    const broken = camt(january()).replace('<Amt Ccy="EUR">200.00</Amt>', '<Amt Ccy="EUR">abc</Amt>');
    expect(await refused(env, 'bank_statement.import', { fileId: await env.addFile(broken), bankAccountId: account.id })).toMatchObject({ reason: 'domain_error', code: 'bad_amount' });
    expect(await refused(env, 'bank_statement.import', { fileId: crypto.randomUUID(), bankAccountId: account.id })).toMatchObject({ code: 'file_not_found' });
    expect(await refused(env, 'bank_statement.import', { fileId: await env.addFile(camt(january())), bankAccountId: crypto.randomUUID() })).toMatchObject({ code: 'unknown_bank_account' });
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

    const listed = await run(env, 'bank_transaction.list', { order: 'newest', limit: 2 });
    expect(listed['transactions'].map((t: { id: string }) => t.id)).toEqual([third?.['id'], second?.['id']]);
    expect(listed['nextAfterId']).toBe(second?.['id']);
    expect((await run(env, 'bank_transaction.list', { order: 'newest', limit: 2, afterId: listed['nextAfterId'] }))['transactions'].map((t: { id: string }) => t.id)).toEqual([first?.['id']]);
    // the totals count open ones only, whatever the filter says, and cover all stored dates
    expect(listed['accounts']).toEqual([
      { bankAccountId: account.id, openCredits: { count: 1, sum: 10000 }, openDebits: { count: 1, sum: -6250 }, firstBookingDate: '2025-01-10', lastBookingDate: '2025-02-03' },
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

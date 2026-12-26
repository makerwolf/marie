/**
 * Transfers between own bank accounts on PostgreSQL (ADR-0076; migration 0124): the second switch per organization, the run after an import, and the
 * lock of the organization, which lets two imports of the two sides of one transfer at the same time make exactly one entry.
 */
import { registerBankMatchingCommands, registerBankSettingsCommands, registerBankStatementCommands, registerBankTransferCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { registerBankAccountCommands, registerLedgerCommands, registerTaxProfileCommands } from '@marie/ledger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'bank:read', 'bank:write', 'files:read']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const GIRO_IBAN = 'AT611904300234573201';
const SAVINGS_IBAN = 'AT483200000012345864';

const money = (minor: number): string => `${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
const camt = (account: string, ref: string, amount: number, date: string, counterparty: string): string => {
  const sign = amount > 0 ? 'CRDT' : 'DBIT';
  const party = amount > 0 ? 'Dbtr' : 'Cdtr';
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>${ref}</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>${ref}</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${account}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${money(amount)}</Amt><CdtDbtInd>${sign}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>` +
    `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${money(amount)}</Amt><CdtDbtInd>${sign}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${party}Acct><Id><IBAN>${counterparty}</IBAN></Id></${party}Acct></RltdPties></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`
  );
};

describe.skipIf(!databaseTestsEnabled)('transfers between own bank accounts on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let giro: { id: string };
  let savings: { id: string };

  const run = async (name: string, input: unknown) => {
    const context: CommandContext = { actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') };
    const result = await executor.execute(name, input, context);
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const upload = async (bankAccountId: string, xml: string): Promise<string> =>
    (await run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(xml)), bankAccountId }))['statement'].id as string;
  const count = async (query: string): Promise<number> => ((await t.admin.query(query, [org.id])).rows[0] as { n: number }).n;

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBankStatementCommands(registry, countries);
    registerBankMatchingCommands(registry, countries);
    registerBankTransferCommands(registry, countries);
    registerBankSettingsCommands(registry);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'main', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'main@example.test', ownerName: 'main' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    giro = (await run('bank_account.create', { name: 'Girokonto', iban: GIRO_IBAN, startDate: '2026-01-01' }))['bankAccount'];
    savings = (await run('bank_account.create', { name: 'Sparkonto', iban: SAVINGS_IBAN, startDate: '2026-01-01' }))['bankAccount'];
  });
  afterAll(async () => {
    await t.drop();
  });

  it('has the second switch, off at first, beside the first', async () => {
    expect(await run('bank_settings.get', {})).toMatchObject({ autoBookClear: false, autoBookTransfers: false });
    expect(await run('bank_settings.set', { autoBookTransfers: true })).toMatchObject({ autoBookClear: false, autoBookTransfers: true, previousTransfers: false });
    expect(await run('bank_settings.set', { autoBookClear: false })).toMatchObject({ autoBookTransfers: true, previousTransfers: true });
  });

  it('makes exactly one entry when both sides of a transfer are imported at once', async () => {
    const statements = [await upload(giro.id, camt(GIRO_IBAN, 'G1', -500_00, '2026-05-05', SAVINGS_IBAN)), await upload(savings.id, camt(SAVINGS_IBAN, 'S1', 500_00, '2026-05-06', GIRO_IBAN))];
    const results = await Promise.all(statements.map((id) => run('bank_statement.import', { id })));
    expect(results.map((result) => result['autoTransfers'])).toEqual([1, 1]);
    expect(await count(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`)).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM bank_match WHERE organization_id = $1 AND automatic`)).toBe(2);
  });

  it('books a transfer by hand once when both of its movements are confirmed at once', async () => {
    await run('bank_settings.set', { autoBookTransfers: false });
    for (const id of [await upload(giro.id, camt(GIRO_IBAN, 'G2', -70_00, '2026-06-05', SAVINGS_IBAN)), await upload(savings.id, camt(SAVINGS_IBAN, 'S2', 70_00, '2026-06-05', GIRO_IBAN))]) await run('bank_statement.import', { id });
    const listed = (await run('bank_transaction.transfer_proposals', {}))['proposals'] as Array<Record<string, any>>;
    expect(listed).toMatchObject([{ kind: 'transaction', clear: true }]);
    const ids = [listed[0]?.['transactionId'], listed[0]?.['otherTransactionId']];
    const results = await Promise.all(ids.map((id) => run('bank_transaction.book_transfer_proposals', { ids: [id] })));
    expect(results.map((result) => result['booked'].length).sort()).toEqual([0, 1]);
    expect(await count(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1`)).toBe(2);
    expect(await count(`SELECT count(*)::int AS n FROM journal_entry WHERE organization_id = $1 AND status = 'draft'`)).toBe(0);
  });
});

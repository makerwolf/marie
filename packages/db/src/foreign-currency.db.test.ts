/**
 * Documents in a foreign currency on PostgreSQL (ADR-0026, migration 0033): the rates table, the conversion snapshot of a receipt
 * that follows its link to the entry, the original amount of a journal line (also on a reversal), a booking matched to a bank
 * transaction, and the guards. The rules of the commands are in packages/server/src/foreign-currency.test.ts.
 */
import { registerBankMatchingCommands, registerBankStatementCommands } from '@marie/bank';
import { CommandExecutor, CommandRegistry, CountryRegistry, type Actor, type CommandContext } from '@marie/core';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { FX_RATE_SOURCE, registerBankAccountCommands, registerBookingCommands, registerFxRateCommands, registerLedgerCommands, registerTaxProfileCommands, registerVatReturnCommands, type FxRateSource } from '@marie/ledger';
import { registerReceiptCommands } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization } from './bootstrap.js';
import { createTestDatabase, databaseTestsEnabled, inOrganization, type TestDatabase } from './testing.js';
import { PgUnitOfWork } from './unit-of-work.js';

const SCOPES = new Set(['ledger:read', 'ledger:write', 'ledger:post', 'filings:read', 'filings:write', 'receipts:read', 'receipts:write', 'bank:read', 'bank:write', 'files:read', 'import:write']);
const user = (id: string): Actor => ({ type: 'user', id, scopes: SCOPES });
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const RC = 'AT:vat.reverse_charge.foreign_service';

const camt = (amount: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
  `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
  `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
  `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>` +
  `<Ntry><AcctSvcrRef>F1</AcctSvcrRef><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-05-21</Dt></BookgDt><ValDt><Dt>2026-05-21</Dt></ValDt>` +
  `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Cloud Tools</Nm></Cdtr></RltdPties><RmtInf><Ustrd>INV-4711</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`;

describe.skipIf(!databaseTestsEnabled)('foreign-currency receipts on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let other: { id: string; user: string };
  let bank: { id: string; ledgerAccountId: string };
  let software: string;
  let counter = 0;
  const asked: string[] = [];
  const source: FxRateSource = {
    baseCurrency: 'EUR',
    ratesFor: async (currency, from, to) => {
      asked.push(`${currency} ${from} ${to}`);
      return [{ date: '2026-05-01', rate: '1.1000' }];
    },
  };

  const ctx = (): CommandContext => ({ actor: user(org.user), channel: 'api', organizationId: org.id, now: new Date('2026-07-20T09:00:00Z') });
  const run = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Record<string, any>;
  };
  const refused = async (name: string, input: unknown) => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const rows = async (sql: string, params: unknown[] = []) => (await t.admin.query(sql, params)).rows;
  const receiptFx = async (id: string) =>
    (await rows('SELECT status, journal_entry_id, fx_vat_rate::text AS rate, fx_vat_rate_date::text AS day, fx_vat_rate_source AS source, fx_paid_base_amount::int AS paid FROM receipt WHERE id = $1', [id]))[0] as Record<string, unknown>;

  async function readyUsdReceipt(issueDate = '2026-05-03'): Promise<string> {
    const salt = `fx-${(counter += 1)}`;
    const id = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(salt)) }))['receipt'].id as string;
    await run('receipt.update', {
      id,
      supplierName: 'Cloud Tools Inc.',
      documentNumber: 'INV-4711',
      issueDate,
      currency: 'USD',
      netTotal: 100_00,
      taxTotal: 0,
      grossTotal: 100_00,
      lines: [{ description: 'Subscription', accountId: software, taxCodeKey: RC, net: 100_00, tax: 0 }],
    });
    await run('receipt.mark_ready', { id });
    return id;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    const countries = new CountryRegistry();
    countries.register(austria);
    const registry = new CommandRegistry();
    registerLedgerCommands(registry);
    registerTaxProfileCommands(registry, countries);
    registerBankAccountCommands(registry);
    registerBookingCommands(registry, countries);
    registerFxRateCommands(registry);
    registerVatReturnCommands(registry, countries);
    registerReceiptCommands(registry, countries);
    registerBankStatementCommands(registry, countries);
    registerBankMatchingCommands(registry, countries);
    expect(registry.problems()).toEqual([]);
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()], [FX_RATE_SOURCE, source]]) });
    const created = await createOrganization(t.db, { name: 'fx', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'fx@example.test', ownerName: 'fx' });
    org = { id: created.organizationId, user: created.ownerUserId };
    const second = await createOrganization(t.db, { name: 'fx2', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'fx2@example.test', ownerName: 'fx2' });
    other = { id: second.organizationId, user: second.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    bank = (await run('bank_account.create', { name: 'Girokonto', iban: 'AT611904300234573201', startDate: '2026-01-01' }))['bankAccount'];
    software = (await rows(`SELECT id FROM account WHERE organization_id = $1 AND template_key = 'AT:ea.software_subscriptions'`, [org.id]))[0]?.id as string;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('books by hand: the rate is fetched and stored, the snapshot and the original amount are written, posting and reversal follow', async () => {
    const id = await readyUsdReceipt();
    const booked = await run('receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank', baseAmount: 92_00 });
    expect(asked).toEqual(['USD 2026-04-26 2026-05-03']);
    const entryId = booked['entry'].id as string;
    expect(await receiptFx(id)).toEqual({ status: 'ready', journal_entry_id: entryId, rate: '1.10000000', day: '2026-05-01', source: 'ecb', paid: 92_00 });
    expect(await rows('SELECT currency, amount::int AS amount, original_amount::int AS original_amount, original_currency, tax_base_amount::int AS base FROM journal_line WHERE entry_id = $1 ORDER BY position', [entryId])).toEqual([
      { currency: 'EUR', amount: 92_00, original_amount: 100_00, original_currency: 'USD', base: 90_91 },
      { currency: 'EUR', amount: 18_18, original_amount: null, original_currency: null, base: null },
      { currency: 'EUR', amount: -18_18, original_amount: null, original_currency: null, base: null },
      { currency: 'EUR', amount: -92_00, original_amount: null, original_currency: null, base: null },
    ]);
    expect((await run('receipt.get', { id }))['fx']).toEqual({ vatRate: '1.10000000', vatRateDate: '2026-05-01', vatRateSource: 'ecb', paidBase: 92_00 });
    expect((await run('journal.get', { id: entryId }))['lines'][0]).toMatchObject({ original: { amount: 100_00, currency: 'USD' } });

    // while linked the snapshot cannot change
    await expect(rows('UPDATE receipt SET fx_paid_base_amount = 1 WHERE id = $1', [id])).rejects.toThrow(/receipt_frozen/);
    await run('journal.post', { id: entryId });
    expect((await receiptFx(id))['status']).toBe('booked');
    await expect(rows('UPDATE receipt SET fx_vat_rate = 2 WHERE id = $1', [id])).rejects.toThrow(/receipt_frozen/);

    const reversal = await run('journal.reverse', { id: entryId });
    expect(await rows('SELECT original_amount::int AS original_amount, original_currency FROM journal_line WHERE entry_id = $1 ORDER BY position LIMIT 1', [reversal['id']])).toEqual([{ original_amount: -100_00, original_currency: 'USD' }]);
    expect(await receiptFx(id)).toEqual({ status: 'ready', journal_entry_id: null, rate: null, day: null, source: null, paid: null });
  });

  it('discarding the draft clears the snapshot', async () => {
    const id = await readyUsdReceipt();
    const booked = await run('receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank', baseAmount: 92_00, vatRate: '1.2' });
    expect(await receiptFx(id)).toMatchObject({ rate: '1.20000000', source: 'manual', day: '2026-05-03' });
    await run('journal.draft.discard', { id: booked['entry'].id });
    expect(await receiptFx(id)).toEqual({ status: 'ready', journal_entry_id: null, rate: null, day: null, source: null, paid: null });
  });

  it('a matched bank transaction books its amount, and the link counts what the entry moved on the bank account', async () => {
    const id = await readyUsdReceipt();
    const uploaded = await run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(enc(camt('92.17'))), bankAccountId: bank.id });
    await run('bank_statement.import', { id: uploaded['statement'].id });
    const [tx] = (await run('bank_transaction.list', { bankAccountId: bank.id, order: 'oldest', limit: 10 }))['transactions'] as Array<{ id: string }>;
    const suggestions = (await run('bank_transaction.suggest', { id: (tx as { id: string }).id }))['suggestions'];
    // ready receipts of the other tests are candidates too; this one is found by its number only
    expect(suggestions.find((candidate: { id: string }) => candidate.id === id)).toMatchObject({ currency: 'USD', openAmount: 100_00, step: 2 });
    expect(suggestions.every((candidate: { step: number }) => candidate.step === 2)).toBe(true);
    const matched = await run('bank_transaction.match', { id: (tx as { id: string }).id, target: { receiptId: id } });
    expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: -92_17, openAmount: 0 });
    expect(await receiptFx(id)).toMatchObject({ paid: 92_17, journal_entry_id: matched['entry'].id });
    await run('journal.post', { id: matched['entry'].id });
    expect((await run('bank_transaction.get', { id: (tx as { id: string }).id }))['transaction']).toMatchObject({ state: 'matched' });
  });

  it('an imported receipt is booked with the rate of the old system through a bank match: the source import is stored (migration 0066), and is refused for another receipt', async () => {
    const id = await readyUsdReceipt();
    const imported = (
      await run('receipt.import_open', {
        sourceSystem: 'othersystem',
        sourceKind: 'voucher',
        sourceId: 'fx-1',
        kind: 'invoice',
        supplierName: 'Cloud Tools Inc.',
        supplierVatId: null,
        documentNumber: 'INV-9',
        issueDate: '2026-05-03',
        dueDate: null,
        currency: 'USD',
        netTotal: 100_00,
        taxTotal: 0,
        grossTotal: 100_00,
        paymentHints: {},
        lines: [{ description: 'Subscription', accountId: software, taxCodeKey: RC, net: 100_00, tax: 0 }],
        relatesTo: '2026-05-03',
        file: { fileName: 'v.pdf', contentBase64: encodeBase64(samplePdf('fx-imported')) },
      })
    )['id'] as string;
    const uploaded = await run('bank_statement.upload', { fileName: 'statement2.xml', contentBase64: encodeBase64(enc(camt('55.00'))), bankAccountId: bank.id });
    await run('bank_statement.import', { id: uploaded['statement'].id });
    const [tx] = (await run('bank_transaction.list', { bankAccountId: bank.id, state: 'open', order: 'oldest', limit: 10 }))['transactions'] as Array<{ id: string; amount: number }>;
    const transactionId = (tx as { id: string }).id;
    expect(await refused('bank_transaction.match', { id: transactionId, target: { receiptId: id, amount: 55_00, vatRate: '1.1', vatRateSource: 'import' } })).toMatchObject({ code: 'invalid_input' });
    const matched = await run('bank_transaction.match', { id: transactionId, target: { receiptId: imported, amount: 55_00, vatRate: '1.1', vatRateSource: 'import' } });
    expect(await receiptFx(imported)).toMatchObject({ rate: '1.10000000', source: 'import', paid: 55_00, journal_entry_id: matched['entry'].id });
  });

  it('the rates table: one row per (currency, day, source), a manual rate replaces itself, rows are never deleted, tenants are apart', async () => {
    await run('fx_rate.set', { currency: 'GBP', date: '2026-05-04', rate: '0.85' });
    await run('fx_rate.set', { currency: 'GBP', date: '2026-05-04', rate: '0.86' });
    expect((await run('fx_rate.list', { currency: 'GBP' }))['rates']).toEqual([{ currency: 'GBP', date: '2026-05-04', source: 'manual', rate: '0.86000000' }]);
    expect(await rows(`SELECT count(*)::int AS n FROM fx_rate WHERE currency = 'GBP'`)).toEqual([{ n: 1 }]);
    await expect(rows(`DELETE FROM fx_rate WHERE currency = 'GBP'`)).rejects.toThrow(/fx_rate_kept/);
    const insert = (date: string, rate: number) =>
      inOrganization(t.app, org.id, (client) => client.query(`INSERT INTO fx_rate (organization_id, currency, rate_date, source, rate) VALUES ($1, 'GBP', $2, 'manual', $3)`, [org.id, date, rate]), { type: 'user', id: org.user });
    await expect(insert('2026-05-04', 1)).rejects.toThrow(/duplicate key/);
    await expect(insert('2026-05-05', 0)).rejects.toThrow(/check/);
    const visible = await inOrganization(t.app, other.id, async (client) => (await client.query('SELECT count(*)::int AS n FROM fx_rate')).rows[0], { type: 'user', id: other.user });
    expect(visible).toEqual({ n: 0 });
  });

  it('the guards of the columns: both or none, and a snapshot needs an entry', async () => {
    const id = await readyUsdReceipt();
    await expect(rows('UPDATE receipt SET fx_vat_rate = 1.5 WHERE id = $1', [id])).rejects.toThrow(/receipt_fx_all_or_none/);
    await expect(rows(`UPDATE receipt SET fx_vat_rate = 1.5, fx_vat_rate_date = '2026-05-01', fx_vat_rate_source = 'ecb', fx_paid_base_amount = 5 WHERE id = $1`, [id])).rejects.toThrow(/receipt_fx_needs_entry/);
    await expect(rows(`UPDATE journal_line SET original_currency = 'USD' WHERE id = (SELECT id FROM journal_line LIMIT 1)`)).rejects.toThrow(/journal_line_original_all_or_none|immutable/);
  });

  it('computes and prepares a VAT return for a period with a foreign-currency reverse-charge receipt where paidBase differs from vatBase', async () => {
    const id = await readyUsdReceipt('2026-06-03');
    const booked = await run('receipt.book', { id, paymentDate: '2026-06-20', paymentAccount: 'bank', baseAmount: 92_00, vatRate: '1.1' });
    await run('journal.post', { id: booked['entry'].id });

    const period = { kind: 'month', year: 2026, month: 6 };
    const computed = await run('vat_return.compute', { period });
    expect(computed['problems']).toEqual([]);
    const byLine = Object.fromEntries((computed['lines'] as Array<{ lineKey: string; amount: number }>).map((l) => [l.lineKey, l.amount]));
    expect(byLine['057']).toBe(18_18);
    expect(byLine['066']).toBe(18_18);

    const prepared = await run('vat_return.prepare', { period });
    expect(prepared['status']).toBe('prepared');
  });

  it('the commands refuse what the rules refuse', async () => {
    const id = await readyUsdReceipt();
    expect(await refused('receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank' })).toMatchObject({ code: 'invalid_input' });
    expect(await refused('fx_rate.set', { currency: 'EUR', date: '2026-05-01', rate: '1' })).toMatchObject({ code: 'fx_rate_invalid' });
  });
});

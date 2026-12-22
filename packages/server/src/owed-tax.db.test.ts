/**
 * The tax the recipient owes on a purchase that is not paid yet (ADR-0070 sections 3 and 4) through the real command layer on
 * PostgreSQL (throw-away databases). Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { OWED_TAX_PORT } from '@marie/ledger';
import { owedTaxPort } from '@marie/receipts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

const camt = (reference: string, amount: number, date: string): string => {
  const text = `${Math.floor(Math.abs(amount) / 100)}.${String(Math.abs(amount) % 100).padStart(2, '0')}`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${text}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>` +
    `<Ntry><AcctSvcrRef>${reference}</AcctSvcrRef><Amt Ccy="EUR">${text}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Gegenpartei</Nm></Cdtr></RltdPties><RmtInf><Ustrd>Zahlung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`
  );
};

type Out = Record<string, any>;

const IC = 'AT:vat.intra_community_acquisition';
const RC = 'AT:vat.reverse_charge.foreign_service';
const CATEGORY = 'AT:ea.office_supplies';

describe.skipIf(!databaseTestsEnabled)('tax owed by the recipient, booked before the payment', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  const now = new Date('2026-12-23T10:00:00Z');
  const { registry, countries } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));

  interface Org {
    readonly run: (name: string, input: unknown) => Promise<Out>;
    readonly refused: (name: string, input: unknown) => Promise<string>;
    readonly accounts: Record<string, string>;
    readonly bankAccountId: string;
  }

  async function organization(name: string, scheme: 'AT:standard' | 'AT:small_business'): Promise<Org> {
    const created = await createOrganization(t.db, { name, country: 'AT', baseCurrency: 'EUR', ownerEmail: `${name}@example.test`, ownerName: name });
    const ctx = (): CommandContext => ({ actor: { type: 'user', id: created.ownerUserId, scopes }, channel: 'api', organizationId: created.organizationId, now });
    const run = async (command: string, input: unknown): Promise<Out> => {
      const result = await executor.execute(command, input, ctx());
      if (result.status !== 'executed') throw new Error(`${command}: ${JSON.stringify(result)}`);
      return result.output as Out;
    };
    const refused = async (command: string, input: unknown): Promise<string> => {
      const result = await executor.execute(command, input, ctx());
      if (result.status !== 'rejected') throw new Error(`${command} was not rejected: ${JSON.stringify(result)}`);
      return (result as unknown as { code: string }).code;
    };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template(scheme, '2026-03-15'), systemAccounts: austria.chart.systemAccounts(scheme) });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: scheme, vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: scheme === 'AT:small_business' ? 'gross' : 'net' });
    await run('organization_profile.set', { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 });
    const accounts: Record<string, string> = {};
    for (const account of (await run('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>) if (account.templateKey !== null) accounts[account.templateKey] = account.id;
    const bankAccountId = (await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'].id as string;
    return { run, refused, accounts, bankAccountId };
  }

  /** A receipt without tax on it, marked ready. */
  async function purchase(org: Org, seed: string, code: string, gross: number, date: string, extra: Record<string, unknown> = {}): Promise<string> {
    const id = (await org.run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(seed)) }))['receipt'].id as string;
    await org.run('receipt.update', {
      id, supplierName: 'Foto Handel GmbH', documentNumber: seed, issueDate: date, serviceDateFrom: date, serviceDateTo: date, currency: 'EUR', netTotal: gross, taxTotal: 0, grossTotal: gross,
      lines: [{ description: 'Material', accountId: org.accounts[CATEGORY], taxCodeKey: code, net: gross, tax: 0 }], ...extra,
    });
    await org.run('receipt.mark_ready', { id });
    return id;
  }

  const month = (n: number) => ({ period: { kind: 'month', year: 2026, month: n } });
  const figures = async (org: Org, n: number) => {
    const out = await org.run('vat_return.compute', month(n));
    const lines = Object.fromEntries((out['lines'] as Array<{ lineKey: string; amount: number }>).map((line) => [line.lineKey, line.amount]));
    return { lines, payable: (out['summary'] as Array<{ key: string; amount: number }>).find((item) => item.key === 'payable')?.amount, warnings: (out['warnings'] as Array<{ code: string }>).map((warning) => warning.code) };
  };
  const open = async (org: Org, from: string, to: string) => (await org.run('receipt.owed_tax_open', { from, to }))['receipts'] as Out[];
  const shape = (entry: Out) => (entry['lines'] as Out[]).map((line) => [line['accountId'], line['amount'], line['tax'] === undefined || line['tax'] === null ? null : line['tax'].code]);
  const expense = async (org: Org) => {
    const rows = (await t.admin.query('SELECT COALESCE(sum(l.amount), 0)::int AS total FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id WHERE l.account_id = $1 AND e.status = $2', [org.accounts[CATEGORY], 'posted'])).rows[0];
    return rows?.total as number;
  };
  const receiptOf = async (org: Org, id: string) => org.run('receipt.get', { id });

  let standard: Org;
  let small: Org;

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()], [OWED_TAX_PORT, owedTaxPort(countries)]]) });
    standard = await organization('owed', 'AT:standard');
    small = await organization('owedsmall', 'AT:small_business');
  });
  afterAll(async () => {
    await t.drop();
  });

  it('books the tax in the month of the invoice and only the payment later', async () => {
    const id = await purchase(standard, 'IC-1', IC, 898, '2026-10-10');
    expect(await open(standard, '2026-10-01', '2026-10-31')).toEqual([expect.objectContaining({ receiptId: id, status: 'ready', taxPointDate: '2026-10-10', base: 898, tax: 180, assumed: false })]);
    expect(await open(standard, '2026-11-01', '2026-11-30')).toEqual([]);
    expect((await figures(standard, 10)).warnings).toContain('owed_tax_not_booked');

    const booked = await standard.run('receipt.book_owed_tax', { id });
    expect(booked['entry']).toMatchObject({ entryDate: '2026-10-10', status: 'posted', sourceType: 'receipt' });
    expect(booked['warnings']).toEqual([]);
    expect(booked['receipt']).toMatchObject({ status: 'ready', owedTaxEntryId: booked['entry'].id, journalEntryId: null, entries: [expect.objectContaining({ owedTax: true })] });

    const october = await figures(standard, 10);
    expect(october.lines).toMatchObject({ '070': 898, '072': 898, '065': 180 });
    expect(october.payable).toBe(0);
    expect(october.warnings).not.toContain('owed_tax_not_booked');
    expect(await open(standard, '2026-10-01', '2026-10-31')).toEqual([]);

    // frozen, and not to be booked twice
    expect(await standard.refused('receipt.update', { id, supplierName: 'x' })).toBe('frozen');
    expect(await standard.refused('receipt.reject', { id, reason: 'x' })).toBe('frozen');
    expect(await standard.refused('receipt.book_owed_tax', { id })).toBe('already_booked');

    const prepared = await standard.run('vat_return.prepare', month(10));
    await standard.run('vat_return.mark_submitted', { filingId: prepared['filing']?.id ?? prepared['id'], submittedOn: '2026-11-10' });

    const payment = await standard.run('receipt.book', { id, paymentDate: '2026-12-02', paymentAccount: 'bank' });
    expect(payment['warnings']).toEqual([]);
    expect(shape(payment['entry'])).toEqual([[standard.accounts[CATEGORY], 898, null], [standard.accounts['AT:sys.bank'], -898, null]]);
    // the period of the tax is submitted now: that lock comes first
    expect(await standard.refused('journal.reverse', { id: booked['entry'].id })).toBe('period_filed');
    await standard.run('journal.post', { id: payment['entry'].id });
    expect((await receiptOf(standard, id))['status']).toBe('booked');

    expect((await figures(standard, 12)).lines['070'] ?? 0).toBe(0);
    expect((await figures(standard, 10)).lines).toMatchObject({ '070': 898, '065': 180 });
    expect(await expense(standard)).toBe(898);
    expect((await standard.run('annual_report.get', { year: 2026 }))['totals']['result']['amount']).toBe(-898);
    const rates = await t.admin.query('SELECT rate_bp_snapshot FROM receipt_line WHERE receipt_id = $1', [id]);
    expect(rates.rows[0]?.rate_bp_snapshot).toBe(2000);
  });

  it('reversal: the payment leaves the tax standing, the tax entry releases the receipt', async () => {
    const id = await purchase(standard, 'RC-1', RC, 100_00, '2026-11-05');
    const booked = await standard.run('receipt.book_owed_tax', { id });
    expect(booked['entry']['entryDate']).toBe('2026-11-30');
    expect((await figures(standard, 11)).lines).toMatchObject({ '057': 20_00, '066': 20_00 });

    const payment = await standard.run('receipt.book', { id, paymentDate: '2026-12-01', paymentAccount: 'bank' });
    // the entry of the tax cannot go while the payment sits on it, not even as a draft
    expect(await standard.refused('journal.reverse', { id: booked['entry'].id })).toBe('owed_tax_in_use');
    await standard.run('journal.post', { id: payment['entry'].id });
    expect(((await standard.run('journal.reverse_preview', { id: booked['entry'].id }))['blockers'] as Out[]).map((blocker) => blocker['code'])).toContain('owed_tax_in_use');
    await standard.run('journal.reverse', { id: payment['entry'].id });
    expect(await receiptOf(standard, id)).toMatchObject({ status: 'ready', journalEntryId: null, owedTaxEntryId: booked['entry'].id });

    const released = await standard.run('journal.reverse_preview', { id: booked['entry'].id });
    expect(released['blockers']).toEqual([]);
    expect(released['effects'].receipts).toEqual([expect.objectContaining({ id })]);
    await standard.run('journal.reverse', { id: booked['entry'].id });
    expect(await receiptOf(standard, id)).toMatchObject({ status: 'ready', owedTaxEntryId: null });
    expect((await figures(standard, 11)).lines['057'] ?? 0).toBe(0);
    await standard.run('receipt.update', { id, supplierName: 'Software Ltd' });
  });

  it('small business: no input tax, the tax is in the cost once', async () => {
    const before = await expense(small);
    const id = await purchase(small, 'IC-S', IC, 898, '2026-10-10');
    const booked = await small.run('receipt.book_owed_tax', { id });
    expect((await figures(small, 10)).lines['065'] ?? 0).toBe(0);
    expect((await figures(small, 10)).lines['072']).toBe(898);
    expect(shape(booked['entry'])).toContainEqual([small.accounts[CATEGORY], 180, null]);
    const payment = await small.run('receipt.book', { id, paymentDate: '2026-12-02', paymentAccount: 'bank' });
    await small.run('journal.post', { id: payment['entry'].id });
    expect((await expense(small)) - before).toBe(1078);
    // gross method: the tax counts when it is paid to the tax office, so until then the result holds the net only, once
    expect((await small.run('annual_report.get', { year: 2026 }))['totals']['result']['amount']).toBe(-898);
  });

  it('a credit note books the tax with turned signs', async () => {
    const id = await purchase(standard, 'IC-C', IC, 500, '2026-09-10', { kind: 'credit_note' });
    const booked = await standard.run('receipt.book_owed_tax', { id });
    expect((booked['entry']['lines'] as Out[]).map((line) => line['amount'])).toEqual([100, -100]);
    // the return puts a correction of this kind where the payment booking of a credit note would
    expect((await figures(standard, 9)).lines).toMatchObject({ '067': 100, '090': -100 });
  });

  it('the payment found on the bank statement books only what was paid', async () => {
    const id = await purchase(standard, 'IC-B', IC, 12_00, '2026-09-02');
    await standard.run('receipt.book_owed_tax', { id });
    const uploaded = await standard.run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt('R1', 12_00, '2026-12-04'))), bankAccountId: standard.bankAccountId });
    await standard.run('bank_statement.import', { id: uploaded['statement'].id });
    const [transaction] = (await standard.run('bank_transaction.list', { bankAccountId: standard.bankAccountId, order: 'oldest' }))['transactions'] as Array<{ id: string }>;
    const matched = await standard.run('bank_transaction.match', { id: transaction!.id, target: { receiptId: id } });
    expect(shape(matched['entry'])).toEqual([[standard.accounts[CATEGORY], 12_00, null], [standard.accounts['AT:sys.bank'], -12_00, null]]);
  });
});

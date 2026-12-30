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

  it('the payment and the tax booked at the same moment do not book the tax twice', async () => {
    const id = await purchase(standard, 'IC-RACE', IC, 898, '2026-11-12');
    const waiting = async (count: number): Promise<void> => {
      for (let tries = 0; tries < 200; tries += 1) {
        const rows = (await t.admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows;
        if (rows[0]?.n === count) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`${count} commands never waited for the receipt`);
    };
    // Somebody else holds the receipt, so that both commands stand in line: the tax first, the payment behind it.
    const holder = await t.admin.connect();
    let booked: Out[];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM receipt WHERE id = $1 FOR UPDATE', [id]);
      const tax = standard.run('receipt.book_owed_tax', { id });
      await waiting(1);
      const payment = standard.run('receipt.book', { id, paymentDate: '2026-12-02', paymentAccount: 'bank' });
      await waiting(2);
      await holder.query('COMMIT');
      booked = await Promise.all([tax, payment]);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(shape(booked[1]?.['entry'])).toEqual([[standard.accounts[CATEGORY], 898, null], [standard.accounts['AT:sys.bank'], -898, null]]);
    await standard.run('journal.post', { id: booked[1]?.['entry'].id });
    expect((await figures(standard, 11)).lines).toMatchObject({ '070': 898, '072': 898, '065': 180 });
  });

  it('the entry of the tax is released only without a payment, and a reversed one is not taken again', async () => {
    const id = await purchase(standard, 'IC-GUARD', RC, 500, '2026-12-01');
    const tax = (await standard.run('receipt.book_owed_tax', { id }))['entry'].id as string;
    const payment = await standard.run('receipt.book', { id, paymentDate: '2026-12-05', paymentAccount: 'bank' });
    const attach = (entryId: string | null) => t.admin.query('UPDATE receipt SET owed_tax_entry_id = $2 WHERE id = $1', [id, entryId]);
    await expect(attach(null)).rejects.toThrow(/owed_tax_in_use/);
    await standard.run('journal.draft.discard', { id: payment['entry'].id });
    await standard.run('journal.reverse', { id: tax });
    expect((await receiptOf(standard, id))['owedTaxEntryId']).toBeNull();
    await expect(attach(tax)).rejects.toThrow(/reversed already/);
  });

  const report = async (org: Org, year: number) => {
    const out = await org.run('annual_report.get', { year });
    // the overview counts the profit on its own way: both must agree
    expect((await org.run('overview.get', { on: `${year}-12-31` }))['profit'].result).toBe(out['totals']['result'].amount);
    const line = (key: string) => (out['lines'] as Array<{ lineKey: string; amount: number }>).find((candidate) => candidate.lineKey === key)?.amount ?? 0;
    return { received: line('9093'), paid: line('9233'), other: line('9230'), income: out['totals']['income'].amount as number, expenses: out['totals']['expenses'].amount as number, result: out['totals']['result'].amount as number };
  };

  it('small business, gross method: the tax counts only when it is paid to the tax office, however the purchase was booked', async () => {
    const id = await purchase(small, 'IC-S', IC, 898, '2026-10-10');
    const booked = await small.run('receipt.book_owed_tax', { id });
    expect((await figures(small, 10)).lines['065'] ?? 0).toBe(0);
    expect((await figures(small, 10)).lines['072']).toBe(898);
    expect(shape(booked['entry'])).toEqual([[small.accounts['AT:sys.vat_payable'], -180, IC], [small.accounts['AT:sys.owed_tax'], 180, null]]);
    expect(await report(small, 2026)).toEqual({ received: 0, paid: 0, other: 0, income: 0, expenses: 0, result: 0 });

    const payment = await small.run('receipt.book', { id, paymentDate: '2026-12-02', paymentAccount: 'bank' });
    expect(shape(payment['entry'])).toEqual([[small.accounts[CATEGORY], 898, null], [small.accounts[CATEGORY], 180, null], [small.accounts['AT:sys.owed_tax'], -180, null], [small.accounts['AT:sys.bank'], -898, null]]);
    await small.run('journal.post', { id: payment['entry'].id });
    expect(await report(small, 2026)).toMatchObject({ received: 0, paid: 0, income: 0, expenses: 898, result: -898 });
    const lines = (await small.run('annual_report.lines', { year: 2026, accountId: small.accounts[CATEGORY] }))['lines'] as Array<{ amount: number }>;
    expect(lines.reduce((sum, line) => sum + line.amount, 0)).toBe(898);

    // the same purchase booked with its payment, and one in a foreign currency, land in the same lines
    const direct = await purchase(small, 'IC-D', IC, 898, '2026-11-10');
    const usd = await purchase(small, 'RC-D', RC, 110_00, '2026-11-10', { currency: 'USD' });
    await small.run('journal.post', { id: (await small.run('receipt.book', { id: direct, paymentDate: '2026-12-03', paymentAccount: 'bank' }))['entry'].id });
    const foreign = await small.run('receipt.book', { id: usd, paymentDate: '2026-12-03', paymentAccount: 'bank', baseAmount: 101_50, vatRate: '1.10' });
    await small.run('journal.post', { id: foreign['entry'].id });
    const both = { received: 0, paid: 0, income: 0, expenses: 2 * 898 + 101_50, result: -(2 * 898 + 101_50) };
    expect(await report(small, 2026)).toMatchObject(both);

    // paid to the tax office: now it is an expense, in the line of that payment
    const other = (await report(small, 2026)).other;
    const office = await small.run('journal.draft.create', { entryDate: '2026-12-15', description: 'Finanzamt', lines: [{ accountId: small.accounts['AT:sys.vat_payable'], amount: 360, currency: 'EUR' }, { accountId: small.accounts['AT:sys.bank'], amount: -360, currency: 'EUR' }] });
    await small.run('journal.post', { id: office['entry']?.id ?? office['id'] });
    expect(await report(small, 2026)).toMatchObject({ received: 0, paid: 0, other: other + 360, result: both.result - 360 });

    // taking the payment back leaves nothing of it
    await small.run('journal.reverse', { id: payment['entry'].id, entryDate: '2026-12-20' });
    expect(await report(small, 2026)).toMatchObject({ received: 0, paid: 0, result: both.result - 360 + 898 });
  });

  it('net method: tax without deduction is an expense of the year the purchase is paid, not of the tax point', async () => {
    const org = await organization('owednet', 'AT:standard');
    const code = `${RC}_non_deductible`;
    const id = await purchase(org, 'CAR-N', code, 1000_00, '2026-12-05', { lines: [{ description: 'Leasing', accountId: org.accounts['AT:ea.vehicle_costs'], taxCodeKey: code, net: 1000_00, tax: 0 }] });
    await org.run('receipt.book_owed_tax', { id });
    expect((await figures(org, 12)).lines).toMatchObject({ '057': 200_00 });
    expect((await report(org, 2026)).result).toBe(0);
    const payment = await org.run('receipt.book', { id, paymentDate: '2027-01-10', paymentAccount: 'bank' });
    await org.run('journal.post', { id: payment['entry'].id });
    expect((await report(org, 2026)).result).toBe(0);
    expect((await report(org, 2027)).result).toBe(-1200_00);
  });

  it('an entry of the tax made before the account existed: the tax is in the category already, the payment adds the net', async () => {
    const id = await purchase(small, 'IC-OLD', IC, 500, '2026-09-10');
    const tax = (await small.run('receipt.book_owed_tax', { id }))['entry'].id as string;
    const client = await t.admin.connect();
    try {
      await client.query(`SET session_replication_role = replica`);
      await client.query('UPDATE journal_line SET account_id = $2 WHERE entry_id = $1 AND account_id = $3', [tax, small.accounts[CATEGORY], small.accounts['AT:sys.owed_tax']]);
    } finally {
      await client.query(`SET session_replication_role = DEFAULT`);
      client.release();
    }
    const payment = await small.run('receipt.book', { id, paymentDate: '2026-12-02', paymentAccount: 'bank' });
    expect(shape(payment['entry'])).toEqual([[small.accounts[CATEGORY], 500, null], [small.accounts['AT:sys.bank'], -500, null]]);
  });

  it('an organization whose chart is older than the account gets it with the first such entry', async () => {
    const org = await organization('owedold', 'AT:small_business');
    await t.admin.query('DELETE FROM account WHERE id = $1', [org.accounts['AT:sys.owed_tax']]);
    const id = await purchase(org, 'IC-O', IC, 500, '2026-10-10');
    const booked = await org.run('receipt.book_owed_tax', { id });
    const account = ((await org.run('account.list', { activeOnly: false }))['accounts'] as Out[]).find((candidate) => candidate['systemRole'] === 'owed_tax');
    expect(shape(booked['entry'])[1]).toEqual([account?.['id'], 100, null]);
  });

  it('lines that add up to no tax at all are read as deducted, and the return can be exported', async () => {
    const org = await organization('owedmixed', 'AT:standard');
    const id = await purchase(org, 'RC-MIX', RC, 0, '2026-10-10', { netTotal: 50_00, grossTotal: 50_00, lines: [100_00, -100_00].map((net) => ({ description: 'Abo', accountId: org.accounts[CATEGORY], taxCodeKey: RC, net, tax: 0 })).concat([{ description: 'Porto', accountId: org.accounts[CATEGORY], taxCodeKey: 'AT:vat.input.none', net: 50_00, tax: 0 }]) });
    await org.run('receipt.book_owed_tax', { id });
    expect((await figures(org, 10)).warnings).not.toContain('deductibility_mismatch');
    expect(((await org.run('vat_return.compute', month(10)))['issues'] as Out[] | undefined ?? []).map((issue) => issue['code'])).not.toContain('deductibility_mismatch');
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

  it('takes a description, and says when the payment gives another tax point than the one booked', async () => {
    const id = await purchase(standard, 'RC-P', RC, 50_00, '2026-08-20');
    const booked = await standard.run('receipt.book_owed_tax', { id, description: 'Umsatzsteuer vor der Zahlung: Foto Handel' });
    expect(booked['entry']).toMatchObject({ entryDate: '2026-08-31', description: 'Umsatzsteuer vor der Zahlung: Foto Handel' });
    // a prepayment of July is taxed in July
    const payment = await standard.run('receipt.book', { id, paymentDate: '2026-07-15', paymentAccount: 'bank' });
    expect((payment['warnings'] as Out[]).map((warning) => warning['code'])).toEqual(['owed_tax_point_differs']);
  });

  it('a foreign currency: the tax by the rate of the supply, the payment by what moved', async () => {
    const id = await purchase(standard, 'RC-USD', RC, 110_00, '2026-08-05', { currency: 'USD' });
    const booked = await standard.run('receipt.book_owed_tax', { id, vatRate: '1.10' });
    expect((booked['entry']['lines'] as Out[]).map((line) => line['amount'])).toEqual([-20_00, 20_00]);
    expect((booked['entry']['lines'] as Out[])[0]!['tax']).toMatchObject({ baseAmount: 100_00, amount: 20_00, pointDate: '2026-08-31' });
    const payment = await standard.run('receipt.book', { id, paymentDate: '2026-10-05', paymentAccount: 'bank', baseAmount: 101_50, vatRate: '1.10' });
    expect(shape(payment['entry'])).toEqual([[standard.accounts[CATEGORY], 101_50, null], [standard.accounts['AT:sys.bank'], -101_50, null]]);
  });

  it('every rate has its line, and an acquisition without deduction owes the tax without line 065', { timeout: 30_000 }, async () => {
    const org = await organization('owedrates', 'AT:standard');
    const pay = async (seed: string, code: string, gross: number, category = CATEGORY) => {
      const id = await purchase(org, seed, code, gross, '2026-10-12', { lines: [{ description: 'Ware', accountId: org.accounts[category], taxCodeKey: code, net: gross, tax: 0 }] });
      const receipt = await receiptOf(org, id);
      const entry = (await org.run('receipt.book', { id, paymentDate: '2026-10-20', paymentAccount: 'bank' }))['entry'] as Out;
      await org.run('journal.post', { id: entry['id'] });
      return { entry, checks: (receipt['checks'] as Out[]).map((check) => check['code']) };
    };
    await pay('R20', IC, 100_00);
    await pay('R10', `${IC}_10`, 200_00);
    await pay('R13', `${IC}_13`, 300_00);
    await pay('R49', `${IC}_4_9`, 400_00);
    await pay('R19', `${IC}_19`, 500_00);
    const before = await figures(org, 10);
    expect(before.lines).toMatchObject({ '070': 1500_00, '072': 100_00, '073': 200_00, '008': 300_00, '125': 400_00, '088': 500_00, '065': 20_00 + 20_00 + 39_00 + 19_60 + 95_00 });
    expect(before.payable).toBe(0);

    // the part of a car: taxed, not deducted, the tax is part of the cost
    const car = await pay('CAR', `${IC}_non_deductible`, 100_00, 'AT:ea.vehicle_costs');
    expect(shape(car.entry)).toEqual([[org.accounts['AT:ea.vehicle_costs'], 120_00, `${IC}_non_deductible`], [org.accounts['AT:sys.vat_payable'], -20_00, null], [org.accounts['AT:sys.bank'], -100_00, null]]);
    expect(car.checks).not.toContain('owed_tax_deducted_on_excluded_category');
    const after = await figures(org, 10);
    expect(after.lines).toMatchObject({ '070': 1600_00, '072': 200_00, '065': before.lines['065'] });
    expect(after.payable).toBe(20_00);
    expect((await pay('CAR2', IC, 10_00, 'AT:ea.vehicle_costs')).checks).toContain('owed_tax_deducted_on_excluded_category');

    // unpaid and not deductible: the tax is owed at the tax point and waits for the payment
    const id = await purchase(org, 'CAR3', `${IC}_non_deductible`, 100_00, '2026-11-12', { lines: [{ description: 'Ware', accountId: org.accounts['AT:ea.vehicle_costs'], taxCodeKey: `${IC}_non_deductible`, net: 100_00, tax: 0 }] });
    const owed = (await org.run('receipt.book_owed_tax', { id }))['entry'] as Out;
    expect(shape(owed)).toEqual([[org.accounts['AT:sys.vat_payable'], -20_00, `${IC}_non_deductible`], [org.accounts['AT:sys.owed_tax'], 20_00, null]]);
    const november = await figures(org, 11);
    expect(november.lines).toMatchObject({ '070': 100_00, '072': 100_00 });
    expect(november.lines['065'] ?? 0).toBe(0);
    expect(november.payable).toBe(20_00);
  });
});

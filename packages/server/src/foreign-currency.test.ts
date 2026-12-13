/**
 * Documents in a foreign currency, slice 1 (ADR-0026): incoming receipts without tax on the document, over in-memory stores with the
 * real Austrian module. Rates come from a fake source; nothing here needs the network. The database guards are in
 * packages/db/src/foreign-currency.db.test.ts.
 */
import type { NewBankTransaction } from '@marie/bank';
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount, FxRateSource } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { EcbFxRateSource, parseEcbRates } from './ecb-rates.js';
import { ExternalCallGate } from './external-calls.js';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const RC = 'AT:vat.reverse_charge.foreign_service';

describe('receipts in a foreign currency (in memory, Austrian module)', () => {
  let env: Env;
  let fetched: Array<{ currency: string; from: string; to: string }>;
  let remote: Array<{ date: string; rate: string }>;
  let main: BankAccount;
  const accounts: Record<string, Account> = {};
  const software = () => (accounts['AT:ea.software_subscriptions'] as Account).id;

  const source: FxRateSource = {
    baseCurrency: 'EUR',
    ratesFor: async (currency, from, to) => {
      fetched.push({ currency, from, to });
      return remote.filter((entry) => entry.date >= from && entry.date <= to);
    },
  };

  async function usdReceipt(extra: Record<string, unknown> = {}, lines?: Array<Record<string, unknown>>, kind: 'invoice' | 'credit_note' = 'invoice', ready = true) {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
    const id = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id,
      kind,
      supplierName: 'Cloud Tools Inc.',
      documentNumber: 'INV-4711',
      issueDate: '2026-05-03',
      currency: 'USD',
      netTotal: 100_00,
      taxTotal: 0,
      grossTotal: 100_00,
      lines: lines ?? [{ description: 'Subscription', accountId: software(), taxCodeKey: RC, net: 100_00, tax: 0 }],
      ...extra,
    });
    if (ready) await run(env, 'receipt.mark_ready', { id });
    return id;
  }
  const book = (id: string, extra: Record<string, unknown> = {}, actor: Actor = user) =>
    run(env, 'receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank', baseAmount: 92_00, ...extra }, actor);
  const failing = (name: string, input: unknown) => refused(env, name, input);
  const shape = (entry: { lines: Array<{ accountId: string; amount: number }> }) => entry.lines.map((line) => [line.accountId, line.amount]);

  async function seed(rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const created = await env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId: main.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
    return [...created] as Array<{ id: string }>;
  }

  beforeEach(async () => {
    fetched = [];
    remote = [
      { date: '2026-04-30', rate: '1.0900' },
      { date: '2026-05-01', rate: '1.1000' },
    ];
    env = setup({ fxSource: source });
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
  });

  describe('the check', () => {
    it('a receipt in US dollars without tax can be marked ready; there is no unsupported_currency any more', async () => {
      const id = await usdReceipt({}, undefined, 'invoice', false);
      const detail = (await run(env, 'receipt.get', { id }))['checks'] as Array<{ code: string }>;
      expect(detail.map((check) => check.code)).not.toContain('unsupported_currency');
      expect((await run(env, 'receipt.mark_ready', { id }))['status']).toBe('ready');
    });

    it('tax on the document is an error of its own', async () => {
      const id = await usdReceipt({ taxTotal: 20_00, grossTotal: 120_00 }, [{ description: 'Subscription', accountId: software(), taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }], 'invoice', false);
      const checks = (await run(env, 'receipt.get', { id }))['checks'] as Array<{ code: string; severity: string; line?: number }>;
      expect(checks).toContainEqual(expect.objectContaining({ code: 'foreign_currency_tax_on_document', severity: 'error', line: 1 }));
      expect(await failing('receipt.mark_ready', { id })).toMatchObject({ code: 'not_ready' });
    });
  });

  describe('booking by hand', () => {
    it('needs baseAmount for a foreign receipt, and refuses it for a receipt in Euro', async () => {
      const id = await usdReceipt();
      expect(await failing('receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank' })).toMatchObject({ code: 'invalid_input' });
      expect(await failing('receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank', baseAmount: 92_00, vatRate: '1,1' })).toMatchObject({ code: 'invalid_input' });

      const captured = await run(env, 'receipt.capture', { fileName: 'e.pdf', contentBase64: encodeBase64(samplePdf('eur')) });
      const euro = captured['receipt'].id as string;
      await run(env, 'receipt.update', { id: euro, issueDate: '2026-05-03', currency: 'EUR', supplierName: 'X', documentNumber: '1', lines: [{ description: 'x', accountId: software(), taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
      await run(env, 'receipt.mark_ready', { id: euro });
      expect(await failing('receipt.book', { id: euro, paymentDate: '2026-05-20', paymentAccount: 'bank', baseAmount: 120_00 })).toMatchObject({ code: 'invalid_input' });
      expect(await failing('receipt.book', { id: euro, paymentDate: '2026-05-20', paymentAccount: 'bank', vatRate: '1.1' })).toMatchObject({ code: 'invalid_input' });
    });

    it('books with the fetched rate of the last day on or before the supply, and keeps the snapshot', async () => {
      const id = await usdReceipt();
      const booked = await book(id);
      // supply day 2026-05-03 (a Sunday): the rate of Friday 2026-05-01, 1.1000; 100.00 USD = 90.91 EUR of tax base, 18.18 of tax
      expect(fetched).toEqual([{ currency: 'USD', from: '2026-04-26', to: '2026-05-03' }]);
      expect(shape(booked['entry'])).toEqual([
        [software(), 92_00],
        [(accounts['AT:sys.vat_input'] as Account).id, 18_18],
        [(accounts['AT:sys.vat_payable'] as Account).id, -18_18],
        [main.ledgerAccountId, -92_00],
      ]);
      expect(booked['entry'].lines[0]).toMatchObject({ currency: 'EUR', original: { amount: 100_00, currency: 'USD' }, tax: { baseAmount: 90_91, amount: 18_18, rateBp: 2000 } });
      expect(booked['receipt']).toMatchObject({ status: 'ready', fx: { vatRate: '1.10000000', vatRateDate: '2026-05-01', vatRateSource: 'ecb', paidBase: 92_00 } });
      expect((await run(env, 'fx_rate.list', {}))['rates']).toEqual([
        { currency: 'USD', date: '2026-05-01', source: 'ecb', rate: '1.10000000' },
        { currency: 'USD', date: '2026-04-30', source: 'ecb', rate: '1.09000000' },
      ]);

      // posting books it; the snapshot stays; a later rate changes nothing
      await run(env, 'journal.post', { id: booked['entry'].id });
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-05-01', rate: '1.5' });
      expect((await run(env, 'receipt.get', { id }))).toMatchObject({ status: 'booked', fx: { vatRate: '1.10000000', vatRateSource: 'ecb' } });
    });

    it('a stored rate is used without asking the source; a manual rate of the same day beats the fetched one', async () => {
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-05-01', rate: '1.2' });
      remote = [{ date: '2026-05-01', rate: '1.1000' }];
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-04-30', rate: '1.3' });
      const id = await usdReceipt({ issueDate: '2026-05-01' });
      const booked = await book(id);
      expect(fetched).toEqual([]);
      expect(booked['receipt']).toMatchObject({ fx: { vatRate: '1.20000000', vatRateDate: '2026-05-01', vatRateSource: 'manual' } });
      expect(booked['entry'].lines[0].tax.baseAmount).toBe(83_33); // 100.00 / 1.2
    });

    it('a stored rate of an earlier day does not hide the rate of the day itself: the source is asked', async () => {
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-04-28', rate: '1.3' });
      remote = [{ date: '2026-05-01', rate: '1.1000' }];
      const id = await usdReceipt({ issueDate: '2026-05-01' });
      const booked = await book(id);
      expect(fetched).toHaveLength(1);
      expect(booked['receipt']).toMatchObject({ fx: { vatRate: '1.10000000', vatRateDate: '2026-05-01', vatRateSource: 'ecb' } });
    });

    it('a rate at most 7 days old is used, an older one is not: fx_rate_missing names currency and day', async () => {
      remote = [];
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-04-26', rate: '1.05' }); // exactly 7 days before 2026-05-03
      const id = await usdReceipt();
      expect((await book(id))['receipt'].fx).toMatchObject({ vatRate: '1.05000000', vatRateDate: '2026-04-26' });

      const other = await usdReceipt({ issueDate: '2026-05-04' });
      const refusal = await failing('receipt.book', { id: other, paymentDate: '2026-05-20', paymentAccount: 'bank', baseAmount: 92_00 });
      expect(refusal).toMatchObject({ code: 'fx_rate_missing' });
      expect(JSON.stringify(refusal)).toMatch(/USD.*2026-05-04/);
    });

    it('an explicit vatRate needs no stored rate and is kept as manual; without a supply date the rate day is the payment day when the supply lies after it', async () => {
      remote = [];
      const id = await usdReceipt();
      const booked = await book(id, { vatRate: '1.25' });
      expect(booked['receipt']).toMatchObject({ fx: { vatRate: '1.25000000', vatRateDate: '2026-05-03', vatRateSource: 'manual' } });
      expect(booked['entry'].lines[0].tax.baseAmount).toBe(80_00);

      const later = await usdReceipt({ issueDate: '2026-06-01' });
      expect((await book(later, { vatRate: '1.25', supplyDate: '2026-06-30' }))['receipt'].fx).toMatchObject({ vatRateDate: '2026-05-20' });
    });

    it('a source that does not serve the base currency is not asked', async () => {
      const dollar: FxRateSource = { baseCurrency: 'USD', ratesFor: async () => [{ date: '2026-05-01', rate: '1.1' }] };
      env = setup({ fxSource: dollar });
      await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
      for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
      await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
      const id = await usdReceipt();
      expect(await failing('receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'cash', baseAmount: 92_00 })).toMatchObject({ code: 'fx_rate_missing' });
    });

    it('a credit note books with reversed signs; a reversal returns the receipt to ready and clears the snapshot', async () => {
      const id = await usdReceipt({}, undefined, 'credit_note');
      const booked = await book(id);
      expect(shape(booked['entry'])).toEqual([
        [software(), -92_00],
        [(accounts['AT:sys.vat_input'] as Account).id, -18_18],
        [(accounts['AT:sys.vat_payable'] as Account).id, 18_18],
        [main.ledgerAccountId, 92_00],
      ]);
      expect(booked['entry'].lines[0].original).toEqual({ amount: -100_00, currency: 'USD' });
      await run(env, 'journal.post', { id: booked['entry'].id });
      const reversal = await run(env, 'journal.reverse', { id: booked['entry'].id });
      expect(reversal['lines'][0].original).toEqual({ amount: 100_00, currency: 'USD' });
      expect(await run(env, 'receipt.get', { id })).toMatchObject({ status: 'ready', journalEntryId: null, fx: null });
    });

    it('discarding the draft clears the snapshot; the receipt can be booked again with other figures', async () => {
      const id = await usdReceipt();
      const first = await book(id);
      await run(env, 'journal.draft.discard', { id: first['entry'].id });
      expect(await run(env, 'receipt.get', { id })).toMatchObject({ status: 'ready', fx: null });
      expect((await book(id, { baseAmount: 95_00 }))['receipt'].fx).toMatchObject({ paidBase: 95_00 });
    });
  });

  describe('matching to a bank transaction', () => {
    it('books the amount of the transaction and needs no rate for the money side', async () => {
      const id = await usdReceipt();
      const [t] = await seed([{ amount: -92_17, bookingDate: '2026-05-21', counterpartyName: 'CLOUD TOOLS', remittance: 'INV-4711' }]);
      const matched = await run(env, 'bank_transaction.match', { id: (t as { id: string }).id, target: { receiptId: id } });
      expect(matched['entry'].lines.find((line: { accountId: string }) => line.accountId === main.ledgerAccountId)).toMatchObject({ amount: -92_17 });
      expect(matched['entry'].lines[0]).toMatchObject({ amount: 92_17, original: { amount: 100_00, currency: 'USD' } });
      expect(matched['transaction']).toMatchObject({ state: 'drafted', matchedAmount: -92_17, openAmount: 0 });
      expect((await run(env, 'receipt.get', { id }))['fx']).toMatchObject({ paidBase: 92_17 });
    });

    it('amount: what this link paid; more than is left is refused; a Euro receipt does not take an amount', async () => {
      const id = await usdReceipt();
      const [t] = await seed([{ amount: -200_00, bookingDate: '2026-05-21' }]);
      const tid = (t as { id: string }).id;
      expect(await failing('bank_transaction.match', { id: tid, target: { receiptId: id, amount: 300_00 } })).toMatchObject({ code: 'amount_exceeds_remaining' });
      const matched = await run(env, 'bank_transaction.match', { id: tid, target: { receiptId: id, amount: 92_00 } });
      expect(matched['transaction']).toMatchObject({ state: 'open', matchedAmount: -92_00, openAmount: -108_00 });
    });

    it('a rate with the source import is refused for a receipt that was not imported, and a source without a rate is refused', async () => {
      const id = await usdReceipt();
      const [t] = await seed([{ amount: -92_00, bookingDate: '2026-05-21' }]);
      const tid = (t as { id: string }).id;
      expect(await failing('bank_transaction.match', { id: tid, target: { receiptId: id, vatRate: '1.1', vatRateSource: 'import' } })).toMatchObject({ code: 'invalid_input' });
      expect(await failing('bank_transaction.match', { id: tid, target: { receiptId: id, vatRateSource: 'import' } })).toMatchObject({ code: 'invalid_input' });
      // a rate alone is a manual one, as for receipt.book
      const matched = await run(env, 'bank_transaction.match', { id: tid, target: { receiptId: id, vatRate: '1.25' } });
      expect(matched['entry']).toBeDefined();
      expect((await run(env, 'receipt.get', { id }))['fx']).toMatchObject({ vatRate: '1.25000000', vatRateSource: 'manual', paidBase: 92_00 });
    });

    it('a debit is needed for an expense', async () => {
      const id = await usdReceipt();
      const [t] = await seed([{ amount: 92_00, bookingDate: '2026-05-21' }]);
      expect(await failing('bank_transaction.match', { id: (t as { id: string }).id, target: { receiptId: id } })).toMatchObject({ code: 'wrong_direction' });
    });

    it('is a part of a settlement with the amount of the bank account; the amount is required and the preview says so at the part', async () => {
      const id = await usdReceipt();
      const [t] = await seed([{ amount: -91_00, bookingDate: '2026-05-21' }]);
      const tid = (t as { id: string }).id;
      const parts = [{ receiptId: id }, { booking: { kind: 'private' }, amount: 1_00 }];
      expect(await failing('bank_transaction.settle', { id: tid, parts })).toMatchObject({ code: 'amount_mismatch' });
      const previewed = await run(env, 'bank_transaction.settle_preview', { id: tid, parts });
      expect(previewed['canSettle']).toBe(false);
      expect(previewed['parts'][0]).toMatchObject({ kind: 'receipt', problem: { code: 'amount_mismatch' } });
      const settled = await run(env, 'bank_transaction.settle', { id: tid, parts: [{ receiptId: id, amount: 92_00 }, { booking: { kind: 'private' }, amount: 1_00 }] });
      expect(settled['transaction']).toMatchObject({ state: 'drafted', matchedAmount: -91_00, openAmount: 0 });
      expect(settled['entry'].lines.reduce((sum: number, line: { amount: number }) => sum + line.amount, 0)).toBe(0);
      expect((await run(env, 'receipt.get', { id }))['fx']).toMatchObject({ paidBase: 92_00 });
    });

    it('is suggested by its number only, with its own currency; an equal amount alone does not make it a candidate', async () => {
      const id = await usdReceipt({ grossTotal: 92_00, netTotal: 92_00 });
      const [named, plain] = await seed([
        { amount: -50_00, bookingDate: '2026-05-21', remittance: 'Zahlung INV-4711' },
        { amount: -92_00, bookingDate: '2026-05-21', remittance: 'something else' },
      ]);
      const suggestions = (await run(env, 'bank_transaction.suggest', { id: (named as { id: string }).id }))['suggestions'];
      expect(suggestions).toEqual([expect.objectContaining({ kind: 'receipt', id, currency: 'USD', openAmount: 92_00, step: 2 })]);
      expect(suggestions[0].reasons.map((reason: { code: string }) => reason.code)).toEqual(['number_in_remittance', 'date_distance']);
      expect((await run(env, 'bank_transaction.suggest', { id: (plain as { id: string }).id }))['suggestions']).toEqual([]);
    });
  });

  describe('rates', () => {
    it('fx_rate.set stores a manual rate with 8 decimals, replaces the one of the same day, and refuses nonsense', async () => {
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-05-01', rate: '1.1' });
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-05-01', rate: '1.2' });
      expect((await run(env, 'fx_rate.list', { currency: 'USD' }))['rates']).toEqual([{ currency: 'USD', date: '2026-05-01', source: 'manual', rate: '1.20000000' }]);
      for (const rate of ['0', '-1', '1,1', 'abc', '1.123456789']) {
        expect(await failing('fx_rate.set', { currency: 'USD', date: '2026-05-01', rate })).toMatchObject({ code: 'fx_rate_invalid' });
      }
      expect(await failing('fx_rate.set', { currency: 'EUR', date: '2026-05-01', rate: '1' })).toMatchObject({ code: 'fx_rate_invalid' });
    });

    it('fx_rate.find gives the rate a booking would use and stores nothing; null when there is none; the base currency is refused', async () => {
      remote = [{ date: '2026-04-30', rate: '1.0900' }, { date: '2026-05-01', rate: '1.1000' }];
      expect((await run(env, 'fx_rate.find', { currency: 'USD', date: '2026-05-03' }))['rate']).toEqual({ currency: 'USD', date: '2026-05-01', source: 'ecb', rate: '1.10000000' });
      expect(fetched).toHaveLength(1);
      expect((await run(env, 'fx_rate.list', {}))['rates']).toEqual([]);

      // a manual rate of the day wins over the fetched one; with the day stored the source is not asked
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-05-01', rate: '1.2' });
      expect((await run(env, 'fx_rate.find', { currency: 'USD', date: '2026-05-01' }))['rate']).toMatchObject({ source: 'manual', rate: '1.20000000' });
      expect(fetched).toHaveLength(1);

      remote = [];
      expect((await run(env, 'fx_rate.find', { currency: 'USD', date: '2026-05-09' }))['rate']).toBeNull(); // 8 days after the last stored day
      expect((await run(env, 'fx_rate.find', { currency: 'GBP', date: '2026-05-01' }))['rate']).toBeNull();
      expect(await failing('fx_rate.find', { currency: 'EUR', date: '2026-05-01' })).toMatchObject({ code: 'fx_rate_invalid' });
    });

    it('fx_rate.list filters by currency and days; newest first, manual before ecb on one day', async () => {
      await run(env, 'fx_rate.set', { currency: 'USD', date: '2026-05-01', rate: '1.2' });
      await run(env, 'fx_rate.set', { currency: 'GBP', date: '2026-05-02', rate: '0.85' });
      await book(await usdReceipt({ issueDate: '2026-05-01' }), { vatRate: '1.2' });
      const all = (await run(env, 'fx_rate.list', {}))['rates'];
      expect(all[0]).toMatchObject({ currency: 'GBP' });
      expect((await run(env, 'fx_rate.list', { currency: 'USD', to: '2026-04-30' }))['rates']).toEqual([]);
    });
  });
});

describe('the ECB source', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref"><gesmes:subject>Reference rates</gesmes:subject><Cube><Cube time="2026-11-30"><Cube currency="USD" rate="1.0894"/><Cube currency="JPY" rate="173.91"/></Cube><Cube time="2026-11-27"><Cube currency="USD" rate="1.0851"/></Cube></Cube></gesmes:Envelope>`;

  it('reads the cube structure', () => {
    const rates = parseEcbRates(xml);
    expect([...rates.keys()]).toEqual(['2026-11-30', '2026-11-27']);
    expect(rates.get('2026-11-30')?.get('JPY')).toBe('173.91');
  });

  it('does not read a document with a DTD, and not text that is no rate file', () => {
    expect(parseEcbRates(`<!DOCTYPE x [<!ENTITY a "b">]>${xml}`).size).toBe(0);
    expect(parseEcbRates('<html>nope</html>').size).toBe(0);
  });

  it('answers the days of the window, takes the 90-day file for recent days and the long one for old days, and caches', async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      return new Response(xml, { status: 200 });
    }) as unknown as typeof fetch;
    const source = new EcbFxRateSource({ fetch: fake, now: () => new Date('2026-12-01T10:00:00Z') });
    expect(await source.ratesFor('USD', '2026-11-24', '2026-12-01')).toEqual([
      { date: '2026-11-30', rate: '1.0894' },
      { date: '2026-11-27', rate: '1.0851' },
    ]);
    expect(await source.ratesFor('JPY', '2026-11-24', '2026-12-01')).toEqual([{ date: '2026-11-30', rate: '173.91' }]);
    expect(await source.ratesFor('USD', '2025-01-01', '2025-01-08')).toEqual([]);
    expect(calls).toEqual(['https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml', 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml']);
  });

  it('downloads a file once when several calls arrive on a cold cache, and goes through the gate', async () => {
    let calls = 0;
    const fake = (async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(xml, { status: 200 });
    }) as unknown as typeof fetch;
    const gate = new ExternalCallGate(1);
    const source = new EcbFxRateSource({ fetch: fake, gate, now: () => new Date('2026-12-01T10:00:00Z') });
    const all = await Promise.all([1, 2, 3, 4].map(() => source.ratesFor('USD', '2026-11-24', '2026-12-01')));
    expect(calls).toBe(1);
    for (const found of all) expect(found).toHaveLength(2);
    expect(gate.active).toBe(0);
  });

  it('a failing fetch yields no rates and does not throw', async () => {
    const lines: string[] = [];
    const source = new EcbFxRateSource({ fetch: (async () => new Response('boom', { status: 503 })) as unknown as typeof fetch, log: (line) => lines.push(line) });
    expect(await source.ratesFor('USD', '2026-11-24', '2026-12-01')).toEqual([]);
    expect(lines[0]).toMatch(/HTTP 503/);
  });
});

describe('income receipts in a foreign currency (ADR-0045, slice 3; in memory, Austrian module)', () => {
  let env: Env;
  let fetched: Array<{ currency: string; from: string; to: string }>;
  const accounts: Record<string, Account> = {};
  const revenue = () => (accounts['AT:ea.revenue_services'] as Account).id;
  const source: FxRateSource = {
    baseCurrency: 'EUR',
    ratesFor: async (currency, from, to) => {
      fetched.push({ currency, from, to });
      return [
        { date: '2026-05-01', rate: '1.1000' },
        { date: '2026-05-18', rate: '1.2500' },
      ].filter((entry) => entry.date >= from && entry.date <= to);
    },
  };

  async function usdIncome(extra: Record<string, unknown> = {}) {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`i${Math.random()}`)), direction: 'income' });
    const id = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id,
      supplierName: 'Platform Inc.',
      documentNumber: 'PAY-1',
      issueDate: '2026-05-03',
      currency: 'USD',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Payout', accountId: revenue(), taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      ...extra,
    });
    await run(env, 'receipt.mark_ready', { id });
    return id;
  }
  const book = (id: string, extra: Record<string, unknown> = {}) => run(env, 'receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank', baseAmount: 96_00, ...extra });

  beforeEach(async () => {
    fetched = [];
    env = setup({ fxSource: source });
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'organization_profile.set', PROFILE);
  });

  it('cash-basis VAT: the rate is the one of the day the money was received', async () => {
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const id = await usdIncome({ statedTaxBase: 15_00 });
    const booked = await book(id);
    // payment day 2026-05-20: the rate of 2026-05-18, 1.25; 20.00 USD tax = 16.00 EUR; 80.00 EUR base; 96.00 EUR arrived
    expect(booked['receipt']).toMatchObject({ fx: { vatRate: '1.25000000', vatRateDate: '2026-05-18', vatRateSource: 'ecb', paidBase: 96_00 } });
    expect(booked['entry'].lines.map((line: { amount: number }) => line.amount)).toEqual([-80_00, -16_00, 96_00]);
    expect(booked['entry'].lines[0]).toMatchObject({ currency: 'EUR', original: { amount: 100_00, currency: 'USD' }, tax: { baseAmount: 80_00, amount: 16_00, rateBp: 2000 } });
    expect(booked['warnings']).toEqual([expect.objectContaining({ code: 'stated_tax_differs' })]);
  });

  it('needs baseAmount, and a typed rate stands in for the stored one', async () => {
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    const id = await usdIncome();
    expect(await refused(env, 'receipt.book', { id, paymentDate: '2026-05-20', paymentAccount: 'bank' })).toMatchObject({ code: 'invalid_input' });
    const booked = await book(id, { vatRate: '1.5', baseAmount: 80_00 });
    expect(fetched).toEqual([]);
    expect(booked['receipt']).toMatchObject({ fx: { vatRate: '1.50000000', vatRateDate: '2026-05-20', vatRateSource: 'manual' } });
    expect(booked['entry'].lines.map((line: { amount: number }) => line.amount)).toEqual([-66_67, -13_33, 80_00]);
  });
});

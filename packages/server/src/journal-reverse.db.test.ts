/**
 * `journal.reverse` and `journal.reverse_preview` on PostgreSQL (a throw-away database): the reversal points back from the original
 * (`reversedByEntryId`), a reversal is not reversed, the refusals of the triggers come back as domain errors, and the preview names the
 * same code as the real reversal for each blocker. Needs MARIE_TEST_DATABASE_URL (pnpm test:db); skipped otherwise.
 */
import { CommandExecutor, type Actor, type CommandContext } from '@marie/core';
import { PgUnitOfWork, createOrganization } from '@marie/db';
import { createTestDatabase, databaseTestsEnabled, type TestDatabase } from '@marie/db/testing';
import { austria } from '@marie/country-at';
import { FILE_STORE, InMemoryFileStore, encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandRegistry } from './commands.js';

const PROFILE = { legalName: 'Muster Fotografie e.U.', addressLine1: 'Beispielgasse 1', postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: 'ATU12345678', taxNumber: '91 123/4567', email: 'office@muster.example', iban: 'AT611904300234573201', bic: 'BKAUATWW', defaultPaymentDays: 14 };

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

describe.skipIf(!databaseTestsEnabled)('journal.reverse and journal.reverse_preview on PostgreSQL', () => {
  let t: TestDatabase;
  let executor: CommandExecutor;
  let org: { id: string; user: string };
  let contact: string;
  let bankAccountId: string;
  const accounts: Record<string, string> = {};
  const now = new Date('2026-12-05T10:00:00Z');
  const { registry } = createCommandRegistry();
  const scopes = new Set(registry.list().map((command) => command.scope));
  const ctx = (actor?: Actor): CommandContext => ({ actor: actor ?? ({ type: 'user', id: org.user, scopes } as Actor), channel: 'api', organizationId: org.id, now });
  const run = async (name: string, input: unknown, actor?: Actor): Promise<Out> => {
    const result = await executor.execute(name, input, ctx(actor));
    if (result.status !== 'executed') throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.output as Out;
  };
  const refused = async (name: string, input: unknown): Promise<{ code: string }> => {
    const result = await executor.execute(name, input, ctx());
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result as unknown as { code: string };
  };
  const preview = (entryId: string, actor?: Actor) => run('journal.reverse_preview', { id: entryId }, actor);
  const codes = (out: Out): string[] => (out['blockers'] as Array<{ code: string }>).map((blocker) => blocker.code);
  /** The preview names a blocker, and the real reversal is refused with one of the codes it names (the first one). */
  async function blocked(entryId: string): Promise<Out> {
    const out = await preview(entryId);
    expect(codes(out).length).toBeGreaterThan(0);
    expect((await refused('journal.reverse', { id: entryId })).code).toBe(codes(out)[0]);
    return out;
  }
  const post = async (entryId: string) => run('journal.post', { id: entryId });
  const manual = async (entryDate: string, amount = 10_00) => {
    const draft = await run('journal.draft.create', {
      entryDate,
      description: `Manual ${entryDate}`,
      lines: [
        { accountId: accounts['AT:ea.bank_fees'], amount, currency: 'EUR' },
        { accountId: accounts['AT:ea.revenue_services'], amount: -amount, currency: 'EUR' },
      ],
    });
    return post(draft['id']);
  };
  const invoice = async (net = 1000_00) => {
    const draft = await run('invoice.draft.create', { contactId: contact, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ description: 'Fotoshooting', unitPrice: net }] });
    return run('invoice.issue', { id: draft['id'] });
  };
  const pay = async (invoiceId: string, amount: number, paymentDate = '2026-06-03') => {
    const payment = await run('invoice.record_payment', { id: invoiceId, paymentDate, amount, account: 'bank' });
    await post(payment['entry'].id);
    return payment['entry'].id as string;
  };
  const refund = async (invoiceId: string, amount: number, refundDate = '2026-07-08') => {
    const made = await run('invoice.record_refund', { id: invoiceId, refundDate, amount, account: 'bank' });
    await post(made['entry'].id);
    return made['entry'].id as string;
  };
  const capture = async (seed: string, lines: Array<Record<string, unknown>>, net: number) => {
    const id = (await run('receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(seed)) }))['receipt'].id as string;
    await run('receipt.update', { id, supplierName: 'Foto Handel GmbH', documentNumber: seed, issueDate: '2026-03-01', currency: 'EUR', netTotal: net, taxTotal: 0, grossTotal: net, lines });
    await run('receipt.mark_ready', { id });
    const booked = await run('receipt.book', { id, paymentDate: '2026-03-02', paymentAccount: 'bank' });
    await post(booked['entry'].id);
    return { receiptId: id, entryId: booked['entry'].id as string };
  };
  const cameraLine = (net: number) => ({ description: 'Kamera', accountId: null, taxCodeKey: 'AT:vat.standard', net, tax: 0, asset: { designation: 'Kamera', assetClass: 'AT:asset.camera', inServiceDate: '2026-01-01', usefulLifeYears: 4 } });
  const status = async (table: string, id: string) => (await t.admin.query(`SELECT status FROM ${table} WHERE id = $1`, [id])).rows[0]?.status as string;

  beforeAll(async () => {
    t = await createTestDatabase();
    executor = new CommandExecutor({ registry, unitOfWork: new PgUnitOfWork(t.db, [[FILE_STORE, new InMemoryFileStore()]]) });
    const created = await createOrganization(t.db, { name: 'reverse', country: 'AT', baseCurrency: 'EUR', ownerEmail: 'reverse@example.test', ownerName: 'reverse' });
    org = { id: created.organizationId, user: created.ownerUserId };
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run('organization_profile.set', PROFILE);
    for (const account of (await run('account.list', { activeOnly: false }))['accounts'] as Array<{ id: string; templateKey: string | null }>) if (account.templateKey !== null) accounts[account.templateKey] = account.id;
    contact = (await run('contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    bankAccountId = (await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'].id;
  });
  afterAll(async () => {
    await t.drop();
  });

  it('a plain manual entry: nothing stops it; the original then knows its reversal, and neither can be reversed again', async () => {
    const entry = await manual('2026-01-15');
    const out = await preview(entry['id']);
    expect(out).toMatchObject({ blockers: [], ownRoute: null, notes: [], entryDate: '2026-01-15', effects: { receipts: [], assets: [], payments: [], bankTransactions: [], depreciation: null } });
    expect(out['mirroredLines']).toEqual([
      { accountId: accounts['AT:ea.bank_fees'], amount: -10_00, currency: 'EUR' },
      { accountId: accounts['AT:ea.revenue_services'], amount: 10_00, currency: 'EUR' },
    ]);
    expect(out['entry'].reversedByEntryId).toBeNull();
    const reversal = await run('journal.reverse', { id: entry['id'] });
    expect(reversal).toMatchObject({ reversesEntryId: entry['id'], reversedByEntryId: null });
    expect((await run('journal.get', { id: entry['id'] }))['reversedByEntryId']).toBe(reversal['id']);
    const listed = (await run('journal.list', { from: '2026-01-15', to: '2026-01-15' }))['entries'] as Array<{ id: string; reversedByEntryId: string | null; reversesEntryId: string | null }>;
    expect(listed.find((row) => row.id === entry['id'])?.reversedByEntryId).toBe(reversal['id']);
    expect(listed.find((row) => row.id === reversal['id'])?.reversedByEntryId).toBeNull();
    // already reversed
    expect((await blocked(entry['id']))['blockers'][0]).toMatchObject({ code: 'already_reversed', reversedByEntryId: reversal['id'] });
    // a reversal is not reversed (refused before anything is written)
    expect((await blocked(reversal['id']))['blockers'][0]).toMatchObject({ code: 'reversal_not_reversible', reversesEntryId: entry['id'] });
    expect(((await run('journal.list', { from: '2026-01-15', to: '2026-01-15' }))['entries'] as unknown[]).length).toBe(2);
  });

  it('a draft is not posted', async () => {
    const draft = await run('journal.draft.create', {
      entryDate: '2026-01-16',
      description: 'draft',
      lines: [
        { accountId: accounts['AT:ea.bank_fees'], amount: 100, currency: 'EUR' },
        { accountId: accounts['AT:ea.revenue_services'], amount: -100, currency: 'EUR' },
      ],
    });
    expect(codes(await blocked(draft['id']))).toEqual(['not_posted']);
  });

  it('a booked receipt becomes ready again', async () => {
    const { receiptId, entryId } = await capture('plain-1', [{ description: 'Papier', accountId: accounts['AT:ea.bank_fees'], taxCodeKey: 'AT:vat.standard', net: 50_00, tax: 0 }], 50_00);
    const out = await preview(entryId);
    expect(out['blockers']).toEqual([]);
    expect(out['effects']['receipts']).toEqual([{ id: receiptId, label: 'Foto Handel GmbH · plain-1' }]);
    // a caller without receipts:read gets no list, not an empty one
    expect((await preview(entryId, { type: 'user', id: org.user, scopes: new Set(['ledger:read']) } as Actor))['effects']).toMatchObject({ receipts: null, payments: null, bankTransactions: null });
    await run('journal.reverse', { id: entryId });
    expect(await status('receipt', receiptId)).toBe('ready');
  });

  it('an asset with a standing depreciation: the cost entry is blocked until the depreciation is reversed', async () => {
    const { entryId } = await capture('asset-1', [cameraLine(1_200_00)], 1_200_00);
    const asset = (await t.admin.query(`SELECT id FROM fixed_asset WHERE journal_entry_id = $1`, [entryId])).rows[0]?.id as string;
    // nothing depreciated yet: the reversal would void the asset
    expect((await preview(entryId))['effects']['assets']).toEqual([{ id: asset, designation: 'Kamera' }]);
    await run('asset.post_depreciation', { year: 2026 });
    const depreciationEntry = (await t.admin.query(`SELECT id FROM journal_entry WHERE source_type = 'fixed_asset' AND source_id = $1 AND reverses_entry_id IS NULL`, [asset])).rows[0]?.id as string;
    const cost = await blocked(entryId);
    expect(cost['blockers']).toEqual([expect.objectContaining({ code: 'asset_has_depreciation', assetId: asset, designation: 'Kamera', depreciationEntryIds: [depreciationEntry] })]);
    const depreciation = await preview(depreciationEntry);
    expect(depreciation['blockers']).toEqual([]);
    expect(depreciation['effects']['depreciation']).toEqual({ assetId: asset, designation: 'Kamera', year: 2026, laterYearStands: false });
    await run('journal.reverse', { id: depreciationEntry });
    expect((await preview(entryId))['blockers']).toEqual([]);
    await run('journal.reverse', { id: entryId });
    expect((await t.admin.query(`SELECT state FROM fixed_asset WHERE id = $1`, [asset])).rows[0]?.state).toBe('void');
  });

  it('a disposal: its entries are blocked and point to asset.undo_disposal', async () => {
    const { entryId } = await capture('asset-2', [cameraLine(1_200_00)], 1_200_00);
    const asset = (await t.admin.query(`SELECT id FROM fixed_asset WHERE journal_entry_id = $1`, [entryId])).rows[0]?.id as string;
    await run('asset.dispose', { id: asset, date: '2026-09-30', kind: 'sold', proceeds: 500_00 });
    const row = (await t.admin.query(`SELECT disposal_depreciation_entry_id AS depreciation, disposal_book_value_entry_id AS book_value FROM fixed_asset WHERE id = $1`, [asset])).rows[0];
    for (const disposalEntry of [row.depreciation, row.book_value] as string[]) {
      const out = await blocked(disposalEntry);
      expect(out['blockers']).toEqual([expect.objectContaining({ code: 'asset_disposed', assetId: asset })]);
      expect(out['ownRoute']).toEqual({ route: 'asset_undo_disposal', assetId: asset });
    }
    // the cost entry: the depreciation of the disposal year stands (the first group the trigger meets), and the disposal is the way back
    const cost = await blocked(entryId);
    expect(codes(cost)).toEqual(['asset_has_depreciation']);
    expect(cost['ownRoute']).toEqual({ route: 'asset_undo_disposal', assetId: asset });
    await run('asset.undo_disposal', { id: asset });
  });

  it('an invoice payment: the payment is retired, the invoice goes back to issued', async () => {
    const issued = await invoice();
    const entryId = await pay(issued['id'], 400_00);
    const out = await preview(entryId);
    expect(out['blockers']).toEqual([]);
    expect(out['effects']['payments']).toEqual([{ documentId: issued['id'], documentNumber: issued['number'], amount: 400_00, kind: 'payment', invoiceStatusAfter: 'issued' }]);
    await run('journal.reverse', { id: entryId });
    expect(await status('document', issued['id'])).toBe('issued');
  });

  it('a payment that was paid back: overrefund, until the refund is reversed; reversing a refund restores the payment', async () => {
    const issued = await invoice();
    const gross = issued['totals'].gross as number;
    const paymentEntry = await pay(issued['id'], gross);
    const refundEntry = await refund(issued['id'], 300_00);
    const out = await blocked(paymentEntry);
    expect(out['blockers']).toEqual([expect.objectContaining({ code: 'overrefund', documentId: issued['id'] })]);
    const refundPreview = await preview(refundEntry);
    expect(refundPreview['blockers']).toEqual([]);
    expect(refundPreview['effects']['payments']).toEqual([expect.objectContaining({ amount: 300_00, kind: 'refund', invoiceStatusAfter: 'paid' })]);
    await run('journal.reverse', { id: refundEntry });
    expect(await status('document', issued['id'])).toBe('paid');
  });

  it('the refund of a cancelled invoice cannot be reversed (the payment would count again)', async () => {
    const issued = await invoice();
    const gross = issued['totals'].gross as number;
    const paymentEntry = await pay(issued['id'], gross);
    const refundEntry = await refund(issued['id'], gross);
    await run('invoice.cancel', { id: issued['id'], acknowledgedWarnings: ['AT:invoice.late_invoice@issueDate'] });
    expect(await status('document', issued['id'])).toBe('cancelled');
    const out = await blocked(refundEntry);
    expect(out['blockers']).toEqual([expect.objectContaining({ code: 'refund_of_cancelled_invoice', documentId: issued['id'] })]);
    expect(codes(await blocked(paymentEntry))).toEqual(['overrefund']);
    expect(await status('document', issued['id'])).toBe('cancelled');
    expect((await t.admin.query(`SELECT count(*)::int AS n FROM document_payment WHERE document_id = $1 AND state = 'posted'`, [issued['id']])).rows[0]?.n).toBe(2);
  });

  it('the payment of an advance invoice that a final invoice settles', async () => {
    const advanceDraft = await run('invoice.draft.create', { contactId: contact, kind: 'advance', issueDate: '2026-05-02', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Anzahlung', unitPrice: 1000_00 }] });
    const advance = await run('invoice.issue', { id: advanceDraft['id'] });
    const paymentEntry = await pay(advance['id'], 1200_00, '2026-05-10');
    const finalDraft = await run('invoice.draft.create', { contactId: contact, kind: 'final', advanceInvoiceIds: [advance['id']], issueDate: '2026-06-15', serviceFrom: '2026-06-01', serviceTo: '2026-06-30', lines: [{ description: 'Fotoshooting', unitPrice: 2000_00 }] });
    await run('invoice.issue', { id: finalDraft['id'] });
    expect(await status('document', advance['id'])).toBe('settled');
    const out = await blocked(paymentEntry);
    expect(out['blockers']).toEqual([expect.objectContaining({ code: 'settled_by_final_invoice', documentId: advance['id'] })]);
  });

  it('a bank-matched entry: the transaction is open again afterwards', async () => {
    const uploaded = await run('bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt('R1', 12_00, '2026-05-04'))), bankAccountId });
    await run('bank_statement.import', { id: uploaded['statement'].id });
    const listed = (await run('bank_transaction.list', { bankAccountId, order: 'oldest' }))['transactions'] as Array<{ id: string; bankReference: string }>;
    const transaction = listed.find((row) => row.bankReference === 'R1') as { id: string };
    const booked = await run('bank_transaction.book', { id: transaction.id, booking: { kind: 'category', lines: [{ accountId: accounts['AT:ea.bank_fees'], taxCodeKey: 'AT:vat.standard', net: 10_00, tax: 2_00 }] } });
    await post(booked['entry'].id);
    const out = await preview(booked['entry'].id);
    expect(out['effects']['bankTransactions']).toEqual([{ id: transaction.id, bankAccountId, bookingDate: '2026-05-04', amount: -12_00, currency: 'EUR', linkedAmount: -12_00 }]);
    await run('journal.reverse', { id: booked['entry'].id });
    expect((await run('bank_transaction.get', { id: transaction.id }))['transaction']).toMatchObject({ state: 'open' });
  });

  it('opening entries point to their own commands', async () => {
    const set = await run('opening.set_balance', { target: 'bank_account', bankAccountId, amount: 500_00 });
    const out = await preview(set['entry'].id);
    expect(out['ownRoute']).toEqual({ route: 'opening', assetId: null });
    expect(out['blockers']).toEqual([]);
  });

  it('a filed period: an entry with a tax line is blocked, one without only gets a note', async () => {
    const taxed = await run('booking.record_expense', { paymentDate: '2026-04-10', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: accounts['AT:ea.bank_fees'], taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] });
    await post(taxed['entry'].id);
    const untaxed = await manual('2026-04-20');
    await run('vat_return.record_external', { period: { kind: 'month', year: 2026, month: 4 }, submittedOn: '2026-05-20', reference: 'FON-1' });
    const out = await blocked(taxed['entry'].id);
    expect(out['blockers']).toEqual([expect.objectContaining({ code: 'period_filed', periodKind: 'month', periodFrom: '2026-04-01', periodTo: '2026-04-30', origin: 'external', submittedOn: '2026-05-20' })]);
    const quiet = await preview(untaxed['id']);
    expect(quiet).toMatchObject({ blockers: [], notes: ['untaxed_in_filed_period'] });
    await run('journal.reverse', { id: untaxed['id'] });
  });

  it('a closed year', async () => {
    const entry = await manual('2025-05-05');
    await run('fiscal_year.close', { year: 2025 });
    const out = await blocked(entry['id']);
    expect(out['blockers']).toEqual([expect.objectContaining({ code: 'period_closed', year: 2025, imported: false })]);
  });
});

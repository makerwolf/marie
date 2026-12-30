/**
 * The clear proposals booked by themselves when a document becomes available (ADR-0020, "when a document becomes available"): the movement is on
 * the account first, then a receipt is marked ready or an invoice issued, and the rule books that one document. Over in-memory stores with the real
 * Austrian module.
 */
import type { NewBankTransaction } from '@marie/bank';
import { DomainError, type Actor } from '@marie/core';
import { austria } from '@marie/country-at';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { ORG, PROFILE, SCOPES, agent, context, run, setup, user, type Env } from './invoicing-setup.js';

type Row = Record<string, any>;

describe('the clear proposals booked when a document becomes available (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  const accounts: Record<string, Account> = {};

  const receipt = async (number: string, extra: Record<string, unknown> = {}) => {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
    const id = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id,
      kind: 'invoice',
      supplierName: 'Papier Müller GmbH',
      documentNumber: number,
      issueDate: '2026-05-03',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      ...extra,
    });
    return id;
  };
  const markReady = (id: string, actor: Actor = user) => run(env, 'receipt.mark_ready', { id }, actor);
  async function seed(rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    return env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId: main.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
  }
  const transactions = async () => (await run(env, 'bank_transaction.list', { limit: 200, order: 'oldest' }))['transactions'] as Row[];
  const switchOn = () => run(env, 'bank_settings.set', { autoBookClear: true });
  const paid = (number: string, amount = -120_00) => seed([{ amount, bookingDate: '2026-05-13', remittance: `Zahlung ${number}` }]);

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
  });

  it('books a receipt that is marked ready after its payment was on the account, and names it in the output and the audit log', async () => {
    await switchOn();
    await paid('ER-2026-77');
    const id = await receipt('ER-2026-77');
    const out = await markReady(id);
    const [t] = await transactions();
    expect(t).toMatchObject({ state: 'matched', automatic: true, links: [{ entryStatus: 'posted', automatic: true, receiptId: id }] });
    expect(out).toMatchObject({ status: 'booked', autoBooked: { booked: [{ transactionId: t?.['id'] }], refused: 0 } });
    const event = env.audit.events(ORG).find((candidate) => candidate.command === 'receipt.mark_ready');
    expect(JSON.stringify(event?.output)).toContain('"autoBooked"');
  });

  it('books nothing while the setting is off, and the receipt is just ready', async () => {
    await paid('ER-2026-77');
    const out = await markReady(await receipt('ER-2026-77'));
    expect(out).toMatchObject({ status: 'ready' });
    expect(out['autoBooked']).toBeUndefined();
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
  });

  it('does nothing when an agent marks the receipt ready', async () => {
    await switchOn();
    await paid('ER-2026-77');
    const agentWithAll: Actor = { ...agent, scopes: new Set([...SCOPES].filter((scope) => scope !== 'bank_fetch_key:read')) };
    const out = await markReady(await receipt('ER-2026-77'), agentWithAll);
    expect(out).toMatchObject({ status: 'ready' });
    expect(out['autoBooked']).toBeUndefined();
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
  });

  it('does nothing when a second candidate exists', async () => {
    await switchOn();
    await markReady(await receipt('ER-2026-78', { issueDate: '2026-05-04' }));
    await paid('ER-2026-77');
    const out = await markReady(await receipt('ER-2026-77'));
    expect(out['autoBooked']).toBeUndefined();
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
  });

  it('does nothing when a second movement could be the payment, also one without the number', async () => {
    await switchOn();
    await paid('ER-2026-77');
    await seed([{ amount: -120_00, bookingDate: '2026-05-04', counterpartyName: 'Papier Müller GmbH' }]);
    const out = await markReady(await receipt('ER-2026-77'));
    expect(out['autoBooked']).toBeUndefined();
    expect((await transactions()).map((t) => t['state'])).toEqual(['open', 'open']);
  });

  it('does not book another clear movement for another document', async () => {
    // the setting is off while the other receipt is made ready, so its clear movement stays open; then it is switched on
    const other = await receipt('ER-2026-90', { netTotal: 50_00, taxTotal: 10_00, grossTotal: 60_00, lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 50_00, tax: 10_00 }] });
    // the other receipt is ready; its payment is on the account but stays open (nothing ran for it)
    await markReady(other);
    await paid('ER-2026-90', -60_00);
    await switchOn();
    await paid('ER-2026-77');
    const out = await markReady(await receipt('ER-2026-77'));
    expect(out).toMatchObject({ autoBooked: { booked: [{}] } });
    const states = (await transactions()).map((t) => t['state']).sort();
    expect(states).toEqual(['matched', 'open']);
    expect(await run(env, 'receipt.get', { id: other })).toMatchObject({ status: 'ready' });
  });

  it('a refused posting leaves the receipt ready and the movement open, and mark_ready succeeds', async () => {
    await switchOn();
    await paid('ER-2026-77');
    const id = await receipt('ER-2026-77');
    env.ledger.postEntry = async () => {
      throw new DomainError('period_closed', 'The year is closed.');
    };
    const out = await markReady(id);
    expect(out).toMatchObject({ status: 'ready', autoBooked: { booked: [], refused: 1 } });
    expect(await transactions()).toMatchObject([{ state: 'open', links: [] }]);
    expect((await run(env, 'journal.list', {}))['entries']).toEqual([]);
  });

  it('books an invoice that is issued after its payment was on the account', async () => {
    await switchOn();
    const contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 500_00 }] });
    const issued = await run(env, 'invoice.issue', { id: draft['id'] });
    expect(issued['autoBooked']).toBeUndefined();
    // a second invoice of the same series: its number follows the first, the payment names it
    const next = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-11', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }] });
    const expected = String(issued['number']).replace(/(\d+)$/u, (digits) => String(Number(digits) + 1).padStart(digits.length, '0'));
    await seed([{ amount: 1200_00, bookingDate: '2026-05-20', remittance: `Rechnung ${expected}` }]);
    const out = await run(env, 'invoice.issue', { id: next['id'] });
    expect(out['number']).toBe(expected);
    expect(out).toMatchObject({ autoBooked: { booked: [{}], refused: 0 } });
    expect(await run(env, 'invoice.get', { id: next['id'] })).toMatchObject({ document: { status: 'paid' } });
    expect(await transactions()).toMatchObject([{ state: 'matched', automatic: true }]);
  });
});

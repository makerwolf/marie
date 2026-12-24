/**
 * `bank_transaction.strong_proposals` over in-memory stores with the real Austrian module: the open movements with one very likely
 * proposal (a document, a collective payment, an entry booked already), by the rules of the three suggest commands, without the
 * movements that have their own proposals and without a document that two movements both propose (ADR-0020, 2026-12-20).
 */
import type { NewBankTransaction } from '@marie/bank';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';
import type { Actor } from '@marie/core';


type Found = { transactionId: string; kind: string; bookingDate: string; openAmount: number; currency: string; counterpartyName: string | null; suggestion?: Record<string, unknown>; entry?: Record<string, unknown> };
type Out = { proposals: Found[]; capped: boolean };
const bankOnly: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read', 'bank:write']) };

describe('bank_transaction.strong_proposals (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  let second: BankAccount;
  const accounts: Record<string, Account> = {};
  let contactId: string;

  async function seed(bankAccountId: string, rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    return env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
  }
  const one = async (row: Partial<NewBankTransaction> & { amount: number; bookingDate: string }, bankAccountId = main.id) => (await seed(bankAccountId, [row]))[0] as { id: string };
  const strong = (extra: Record<string, unknown> = {}, actor: Actor = user) => run(env, 'bank_transaction.strong_proposals', extra, actor) as Promise<Out>;
  const match = (id: string, target: Record<string, unknown>) => run(env, 'bank_transaction.match', { id, target });

  async function readyReceipt(extra: Record<string, unknown> = {}) {
    const captured = await run(env, 'receipt.capture', { fileName: 'scan.pdf', contentBase64: encodeBase64(samplePdf(`r${Math.random()}`)) });
    const id = captured['receipt'].id as string;
    await run(env, 'receipt.update', {
      id,
      kind: 'invoice',
      supplierName: 'Papier Müller GmbH',
      documentNumber: 'ER-2026-77',
      issueDate: '2026-05-03',
      currency: 'EUR',
      netTotal: 100_00,
      taxTotal: 20_00,
      grossTotal: 120_00,
      lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }],
      ...extra,
    });
    await run(env, 'receipt.mark_ready', { id });
    return id;
  }
  const bookEarly = async (receiptId: string, paymentDate = '2026-05-12', bankAccountId = main.id) => (await run(env, 'receipt.book', { id: receiptId, paymentDate, paymentAccount: 'bank', bankAccountId }))['entry'] as { id: string };

  async function handPaid(amount: number, paymentDate = '2026-05-18', bankAccountId?: string) {
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }] });
    const invoice = await run(env, 'invoice.issue', { id: draft['id'] });
    const paid = await run(env, 'invoice.record_payment', { id: invoice['id'], paymentDate, amount, account: 'bank', ...(bankAccountId !== undefined && { bankAccountId }) });
    return { invoice, entry: paid['entry'] as { id: string } };
  }
  const manual = async (amount: number, description: string, entryDate = '2026-05-10', ledgerAccountId = main.ledgerAccountId) =>
    (
      await run(env, 'journal.draft.create', {
        entryDate,
        description,
        lines: [
          { accountId: ledgerAccountId, amount, currency: 'EUR' },
          { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: -amount, currency: 'EUR' },
        ],
      })
    )['id'] as string;

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    second = (await run(env, 'bank_account.create', { name: 'PayPal', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
  });

  it('is a read command with the neighbours\' texts', () => {
    const command = env.registry.get('bank_transaction.strong_proposals');
    expect([command?.scope, command?.risk]).toEqual(['bank:read', 'read']);
    expect(command?.description).toMatch(/Nothing is matched or booked/);
    expect(command?.description).toMatch(/written by third parties/);
    expect(env.registry.problems()).toEqual([]);
  });

  it('proposes a document that the remittance names, with the suggestion and the name as the list shows it', async () => {
    const receiptId = await readyReceipt();
    const t = await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77', counterpartyName: 'Papier Müller GmbH' });
    await one({ amount: -33_00, bookingDate: '2026-05-14', remittance: 'Kaffee', counterpartyIban: 'AT611904300234573201' });
    await one({ amount: -44_00, bookingDate: '2026-05-15', remittance: 'Tee' });
    const out = await strong();
    expect(out.capped).toBe(false);
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0]).toMatchObject({
      transactionId: t.id,
      bankAccountId: main.id,
      bookingDate: '2026-05-13',
      openAmount: -120_00,
      currency: 'EUR',
      counterpartyName: 'Papier Müller GmbH',
      kind: 'document',
      suggestion: { kind: 'receipt', id: receiptId, number: 'ER-2026-77', step: 1, strong: true },
    });
    // only of the bank account asked for, and nothing once it is matched
    expect((await strong({ bankAccountId: second.id })).proposals).toEqual([]);
    await match(t.id, { receiptId });
    expect((await strong()).proposals).toEqual([]);
  });

  it('gives the whole movement with every proposal, null where the bank gave nothing', async () => {
    await readyReceipt();
    await readyReceipt({ documentNumber: 'ER-2026-99' });
    await one({ amount: -120_00, bookingDate: '2026-05-13', valueDate: '2026-05-12', remittance: 'Zahlung ER-2026-77', counterpartyName: 'Papier Müller GmbH', counterpartyIban: 'AT611904300234573201', endToEndId: 'E2E-1', bankReference: 'REF-1' });
    await one({ amount: -120_00, bookingDate: '2026-05-14', remittance: 'Zahlung ER-2026-99' });
    const [full, bare] = (await strong()).proposals.sort((a, b) => a.bookingDate.localeCompare(b.bookingDate));
    expect(full).toMatchObject({ amount: -120_00, valueDate: '2026-05-12', counterpartyIban: 'AT611904300234573201', remittance: 'Zahlung ER-2026-77', endToEndId: 'E2E-1', bankReference: 'REF-1' });
    expect(bare).toMatchObject({ amount: -120_00, valueDate: null, counterpartyIban: null, endToEndId: null, bankReference: null });
  });

  it('proposes an entry that is booked already, and it beats the document of the same number', async () => {
    const receiptId = await readyReceipt();
    const entry = await bookEarly(receiptId);
    const t = await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77', counterpartyName: 'Papier Müller GmbH' });
    const out = await strong();
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0]).toMatchObject({ transactionId: t.id, kind: 'entry', entry: { entryId: entry.id, status: 'draft', step: 1, strong: true } });
  });

  it('proposes a collective payment with its documents, and it beats the single document', async () => {
    const one77 = await readyReceipt();
    const other = await readyReceipt({ documentNumber: 'ER-2026-78', grossTotal: 60_00, netTotal: 50_00, taxTotal: 10_00, lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 50_00, tax: 10_00 }] });
    const t = await one({ amount: -180_00, bookingDate: '2026-05-13', remittance: 'ER-2026-77 ER-2026-78', counterpartyName: 'Papier Müller GmbH' });
    const out = await strong();
    expect(out.proposals).toHaveLength(1);
    const proposal = out.proposals[0] as unknown as { transactionId: string; kind: string; settlement: { strong: boolean; difference: number; documents: Array<{ id: string }> } };
    expect(proposal.transactionId).toBe(t.id);
    expect(proposal.kind).toBe('settlement');
    expect(proposal.settlement).toMatchObject({ strong: true, difference: 0 });
    expect(proposal.settlement.documents.map((document) => document.id).sort()).toEqual([one77, other].sort());
  });

  it('proposes nothing for two movements that name the same document (ambiguous across transactions), and again when one is gone', async () => {
    const receiptId = await readyReceipt();
    const a = await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77' });
    const b = await one({ amount: -120_00, bookingDate: '2026-05-14', remittance: 'Mahnung ER-2026-77' });
    expect((await strong()).proposals).toEqual([]);
    await run(env, 'bank_transaction.ignore', { id: b.id, reason: 'doppelt' });
    expect((await strong()).proposals.map((proposal) => proposal.transactionId)).toEqual([a.id]);
    expect(receiptId).toBeDefined();
  });

  it('proposes nothing for the same entry of two movements', async () => {
    const entry = await bookEarly(await readyReceipt());
    await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77' });
    await one({ amount: -120_00, bookingDate: '2026-05-14', remittance: 'ER-2026-77 nochmal' });
    expect((await strong()).proposals).toEqual([]);
    expect(entry.id).toBeDefined();
  });

  it('leaves out a movement of a private IBAN, which has its own proposal', async () => {
    await readyReceipt();
    await run(env, 'organization_profile.set', { ...PROFILE, privateIbans: ['AT611904300234573201'] });
    await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77', counterpartyIban: 'AT611904300234573201' });
    expect((await strong()).proposals).toEqual([]);
  });

  it('leaves a kind out without its scope, silently', async () => {
    const receiptId = await readyReceipt();
    const entryReceipt = await readyReceipt({ documentNumber: 'ER-2026-99' });
    const entry = await bookEarly(entryReceipt);
    const t = await one({ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77' });
    const u = await one({ amount: -120_00, bookingDate: '2026-05-14', remittance: 'Zahlung ER-2026-99' });
    const kinds = async (actor: Actor) => Object.fromEntries((await strong({}, actor)).proposals.map((proposal) => [proposal.transactionId, proposal.kind]));
    expect(await kinds(user)).toEqual({ [t.id]: 'document', [u.id]: 'entry' });
    expect(await kinds(bankOnly)).toEqual({});
    expect(await kinds({ type: 'user', id: 'u8', scopes: new Set(['bank:read', 'receipts:read']) })).toEqual({ [t.id]: 'document' });
    // the entry is found by the number of its receipt: without receipts:read that number is not read, so it is no strong entry
    expect(await kinds({ type: 'user', id: 'u9', scopes: new Set(['bank:read', 'ledger:read']) })).toEqual({});
    expect(await kinds({ type: 'user', id: 'u10', scopes: new Set(['bank:read', 'ledger:read', 'receipts:read']) })).toEqual({ [t.id]: 'document', [u.id]: 'entry' });
    expect(receiptId).toBeDefined();
    expect(entry.id).toBeDefined();
  });

  it('looks at the newest open movements up to the limit and says it was capped', async () => {
    await readyReceipt();
    await one({ amount: -1_00, bookingDate: '2026-05-13' });
    await one({ amount: -2_00, bookingDate: '2026-05-14' });
    const first = await one({ amount: -120_00, bookingDate: '2026-05-15', remittance: 'Zahlung ER-2026-77' });
    const cut = await strong({ limit: 2 });
    expect(cut.capped).toBe(true);
    expect(cut.proposals.map((proposal) => proposal.transactionId)).toEqual([first.id]);
    expect((await strong({ limit: 3 })).capped).toBe(false);
  });
});

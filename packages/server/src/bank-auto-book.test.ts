/**
 * The clear proposals booked by themselves (ADR-0020, amendment of 2026-12-20) over in-memory stores with the real Austrian module: off by
 * default, on by `bank_settings.set`; after an import a clear proposal is matched and posted and its link is marked; a second candidate, a
 * foreign currency or a link that was made before keep it from the rule; a refusal leaves the movement open; an agent triggers nothing.
 */
import type { NewBankTransaction } from '@marie/bank';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { austria } from '@marie/country-at';
import { beforeEach, describe, expect, it } from 'vitest';
import { PROFILE, ORG, SCOPES, agent, context, run, setup, user, type Env } from './invoicing-setup.js';
import { DomainError, type Actor } from '@marie/core';

const ntry = (ref: string, amount: number, date: string, remittance: string): string => {
  const credit = amount > 0;
  const party = credit ? 'Dbtr' : 'Cdtr';
  const text = `${Math.floor(Math.abs(amount) / 100)}.${String(Math.abs(amount) % 100).padStart(2, '0')}`;
  return (
    `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${text}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${party}><Nm>Papier Müller GmbH</Nm></${party}></RltdPties><RmtInf><Ustrd>${remittance}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`
  );
};
const camt = (rows: Array<[string, number, string, string]>): string => {
  const closing = rows.reduce((sum, row) => sum + row[1], 0);
  const text = `${Math.floor(Math.abs(closing) / 100)}.${String(Math.abs(closing) % 100).padStart(2, '0')}`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>S1</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>AT611904300234573201</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${text}</Amt><CdtDbtInd>${closing >= 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>${rows.map((row) => ntry(...row)).join('')}</Stmt></BkToCstmrStmt></Document>`
  );
};

type Row = Record<string, any>;

describe('the clear proposals booked by themselves (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  const accounts: Record<string, Account> = {};

  const readyReceipt = async (extra: Record<string, unknown> = {}) => {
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
  };
  const upload = async (rows: Array<[string, number, string, string]>, actor: Actor = user) => {
    const uploaded = await run(env, 'bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt(rows))), bankAccountId: main.id });
    return run(env, 'bank_statement.import', { id: uploaded['statement'].id }, actor);
  };
  async function seed(rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>, bank: BankAccount = main) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: bank.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    return env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId: bank.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
  }
  const transactions = async (extra: Record<string, unknown> = {}) => (await run(env, 'bank_transaction.list', { limit: 200, order: 'oldest', ...extra }))['transactions'] as Row[];
  const switchOn = () => run(env, 'bank_settings.set', { autoBookClear: true });

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) accounts[account.templateKey ?? account.key] = account;
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
  });

  it('registers the setting and the run with the approval rule of an agent', () => {
    const byName = (name: string) => [env.registry.get(name)?.scope, env.registry.get(name)?.risk];
    expect(byName('bank_settings.get')).toEqual(['bank:read', 'read']);
    expect(byName('bank_settings.set')).toEqual(['bank:write', 'irreversible']);
    expect(byName('bank_transaction.book_clear_proposals')).toEqual(['bank:write', 'irreversible']);
    expect(env.registry.problems()).toEqual([]);
  });

  it('is off by default, and the change is in the audit log', async () => {
    expect(await run(env, 'bank_settings.get', {})).toMatchObject({ autoBookClear: false, changedAt: null });
    expect(await switchOn()).toMatchObject({ autoBookClear: true, previous: false });
    expect(await run(env, 'bank_settings.get', {})).toMatchObject({ autoBookClear: true, changedBy: { type: 'user' } });
    expect(env.audit.events(ORG).some((event) => event.command === 'bank_settings.set' && JSON.stringify(event.input).includes('true'))).toBe(true);
  });

  it('books nothing while it is off, although the proposal is clear', async () => {
    const receiptId = await readyReceipt();
    const out = await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']]);
    expect(out).toMatchObject({ autoBooked: 0, autoRefused: 0, autoBookings: [] });
    const [t] = await transactions();
    expect(t).toMatchObject({ state: 'open', automatic: false, links: [] });
    const proposals = (await run(env, 'bank_transaction.strong_proposals', {}))['proposals'] as Row[];
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ kind: 'document', clear: true, suggestion: { id: receiptId } });
    expect(await env.registry.get('bank_transaction.book_clear_proposals') !== undefined).toBe(true);
    const refusal = await env.executor.execute('bank_transaction.book_clear_proposals', {}, context(user));
    expect(refusal).toMatchObject({ status: 'rejected', code: 'auto_booking_off' });
  });

  it('matches and posts a clear proposal after an import when it is on, marked as automatic, and lists it by the filter', async () => {
    await switchOn();
    const receiptId = await readyReceipt();
    const out = await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77'], ['R2', -5_00, '2026-05-14', 'Kaffee']]);
    expect(out).toMatchObject({ autoBooked: 1, autoRefused: 0, autoBookings: [{ documentKind: 'receipt', documentId: receiptId, documentNumber: 'ER-2026-77' }] });
    const [booked, other] = await transactions();
    expect(booked).toMatchObject({ state: 'matched', automatic: true, links: [{ entryStatus: 'posted', automatic: true, receiptId }] });
    expect(other).toMatchObject({ state: 'open', automatic: false });
    expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ status: 'booked' });
    expect((await transactions({ automatic: true })).map((t) => t['id'])).toEqual([booked?.['id']]);
    expect((await run(env, 'bank_transaction.get', { id: booked?.['id'] }))['transaction'].links[0]).toMatchObject({ automatic: true });
    // the audit event of the import names the booking
    const event = env.audit.events(ORG).find((candidate) => candidate.command === 'bank_statement.import');
    expect(JSON.stringify(event?.output)).toContain('"autoBookings":[{');
    expect(JSON.stringify(event?.output)).toContain(receiptId);
  });

  it('does not book by the payment reference alone, which is often the same every month: the open payment of the month before stays with the person', async () => {
    await switchOn();
    await seed([{ amount: -120_00, bookingDate: '2026-04-05', remittance: 'Kundennummer 1234567' }]);
    const receiptId = await readyReceipt({ paymentHints: { reference: '1234567' } });
    const out = await upload([['R1', -5_00, '2026-05-14', 'Kaffee']]);
    expect(out).toMatchObject({ autoBooked: 0, autoRefused: 0 });
    expect((await transactions())[0]).toMatchObject({ state: 'open' });
    expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ status: 'ready' });
    // it is still proposed as very likely
    const proposals = (await run(env, 'bank_transaction.strong_proposals', {}))['proposals'] as Row[];
    expect(proposals).toMatchObject([{ kind: 'document', clear: false, suggestion: { id: receiptId, step: 1 } }]);
  });

  it('books an invoice paid by a credit the same way', async () => {
    await switchOn();
    const contactId = (await run(env, 'contact.create', { name: 'Beispiel Handels GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 1000_00 }] });
    const invoice = await run(env, 'invoice.issue', { id: draft['id'] });
    const out = await upload([['R1', 1200_00, '2026-05-20', `Rechnung ${invoice['number']}`]]);
    expect(out).toMatchObject({ autoBooked: 1, autoBookings: [{ documentKind: 'invoice', documentId: invoice['id'] }] });
    expect(await transactions()).toMatchObject([{ state: 'matched', automatic: true }]);
    expect(await run(env, 'invoice.get', { id: invoice['id'] })).toMatchObject({ document: { status: 'paid' } });
  });

  it('leaves a proposal with a second candidate to the person, and the explicit run books only clear ones', async () => {
    await switchOn();
    await readyReceipt();
    // another ready receipt of the same supplier and amount, with another number: a candidate at a lower step
    await readyReceipt({ documentNumber: 'ER-2026-78', issueDate: '2026-05-04' });
    const out = await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']]);
    expect(out).toMatchObject({ autoBooked: 0 });
    const proposals = (await run(env, 'bank_transaction.strong_proposals', {}))['proposals'] as Row[];
    expect(proposals.every((proposal) => proposal['clear'] === false)).toBe(true);
    expect(await run(env, 'bank_transaction.book_clear_proposals', {})).toEqual({ booked: [], refused: [] });
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
  });

  it('books by itself neither a nearly equal amount, nor less because a nearly equal receipt stands beside a clear one', async () => {
    await switchOn();
    // 2 cents below the movement, named by its supplier: proposed to a person, never very likely
    const near = await readyReceipt({ documentNumber: 'ER-2026-90', netTotal: 99_99, taxTotal: 19_99, grossTotal: 119_98, lines: [{ description: 'Papier', accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 99_99, tax: 19_99 }] });
    // a cent above the near receipt, two below the clear one that comes later
    await upload([['R1', -119_99, '2026-05-04', 'Papier']]);
    const [first] = await transactions();
    expect((await run(env, 'bank_transaction.suggest', { id: first?.['id'] }))['suggestions']).toMatchObject([{ id: near, step: 6, strong: false }]);
    expect(first?.['state']).toBe('open');
    expect((await run(env, 'bank_transaction.strong_proposals', {}))['proposals']).toEqual([]);
    expect(await run(env, 'bank_transaction.book_clear_proposals', {})).toEqual({ booked: [], refused: [] });
    // the same receipt as a step 6 beside a clear one does not keep that one from being booked
    const clear = await readyReceipt();
    const out = await upload([['R2', -120_00, '2026-05-05', 'Zahlung ER-2026-77']]);
    expect(out).toMatchObject({ autoBooked: 1, autoBookings: [{ documentId: clear }] });
  });

  it('does not book a document that a movement on another account pays as well', async () => {
    await switchOn();
    const second = (await run(env, 'bank_account.create', { name: 'Zweitkonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
    await seed([{ amount: -120_00, bookingDate: '2026-05-04', counterpartyName: 'Papier Müller GmbH' }], second);
    await readyReceipt();
    expect(await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']])).toMatchObject({ autoBooked: 0 });
    expect((await run(env, 'bank_transaction.strong_proposals', { bankAccountId: main.id }))['proposals']).toEqual([]);
    expect((await run(env, 'bank_transaction.strong_proposals', { limit: 1 }))['proposals']).toEqual([]);
  });

  it('does not book a payment that is booked by hand already', async () => {
    await switchOn();
    const draft = await run(env, 'journal.draft.create', {
      entryDate: '2026-05-13',
      description: 'Papier Müller GmbH',
      lines: [
        { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: 120_00, currency: 'EUR' },
        { accountId: main.ledgerAccountId, amount: -120_00, currency: 'EUR' },
      ],
    });
    await run(env, 'journal.post', { id: draft['id'] ?? draft['entry'].id });
    await readyReceipt();
    expect(await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']])).toMatchObject({ autoBooked: 0 });
    expect(await run(env, 'bank_transaction.strong_proposals', {})).toMatchObject({ proposals: [{ kind: 'document', clear: false }] });
  });

  it('counts a receipt the actor may not book as a rival', async () => {
    await switchOn();
    const contactId = (await run(env, 'contact.create', { name: 'Papier Müller GmbH', addressLine1: 'Musterstraße 12', postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU87654321' }))['contact'].id;
    const draft = await run(env, 'invoice.draft.create', { contactId, issueDate: '2026-05-10', serviceFrom: '2026-05-02', serviceTo: '2026-05-02', lines: [{ name: 'Fotoshooting', quantity: '1', unit: 'day', unitPrice: 100_00 }] });
    const invoice = await run(env, 'invoice.issue', { id: draft['id'] });
    await readyReceipt({ kind: 'credit_note' });
    await seed([{ amount: 120_00, bookingDate: '2026-05-13', remittance: `Rechnung ${invoice['number']}`, counterpartyName: 'Papier Müller GmbH' }]);
    const noReceipts: Actor = { type: 'user', id: 'u3', scopes: new Set([...SCOPES].filter((scope) => !scope.startsWith('receipts:'))) };
    expect(await run(env, 'bank_transaction.book_clear_proposals', {}, noReceipts)).toEqual({ booked: [], refused: [] });
  });

  it('does not take a movement that was linked before, also when the booking was reversed', async () => {
    const receiptId = await readyReceipt();
    const [t] = await seed([{ amount: -120_00, bookingDate: '2026-05-13', remittance: 'Zahlung ER-2026-77' }]);
    const made = await run(env, 'bank_transaction.match', { id: (t as { id: string }).id, target: { receiptId } });
    await run(env, 'journal.post', { id: made['entry'].id });
    await run(env, 'journal.reverse', { id: made['entry'].id });
    await run(env, 'receipt.reopen', { id: receiptId }).catch(() => undefined);
    await switchOn();
    expect(await run(env, 'bank_transaction.book_clear_proposals', {})).toEqual({ booked: [], refused: [] });
  });

  it('refuses nothing silently: a filed VAT period leaves the movement open and is reported', async () => {
    await switchOn();
    await readyReceipt({ issueDate: '2026-06-03' });
    const form = austria.forms.versions('2026-06-10').find((version) => version.purpose === 'periodic_vat_return');
    const filing = await env.filings.create({ formKey: (form as { formKey: string }).formKey, formVersion: (form as { version: string }).version, periodKind: 'month', periodStart: '2026-06-01', periodEnd: '2026-06-30', lines: [], summary: [], diagnostics: { problems: [] } as never, correctsFilingId: null, actor: { type: 'user', id: 'u1' } });
    await env.filings.markSubmitted(filing.id, { submittedOn: '2026-07-10', actor: { type: 'user', id: 'u1' } });
    const out = await upload([['R1', -120_00, '2026-06-12', 'Zahlung ER-2026-77']]);
    expect(out).toMatchObject({ autoBooked: 0, autoRefused: 1 });
    expect(await transactions()).toMatchObject([{ state: 'open', links: [] }]);
    expect((await run(env, 'journal.list', {}))['entries']).toEqual([]);
  });

  it('a refused posting undoes the match: the movement stays open, no draft is left, the receipt is ready again', async () => {
    await switchOn();
    const receiptId = await readyReceipt();
    env.ledger.postEntry = async () => {
      throw new DomainError('period_closed', 'The year is closed.');
    };
    const out = await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']]);
    expect(out).toMatchObject({ autoBooked: 0, autoRefused: 1 });
    expect(await transactions()).toMatchObject([{ state: 'open', automatic: false, links: [] }]);
    expect((await run(env, 'journal.list', {}))['entries']).toEqual([]);
    expect(await run(env, 'receipt.get', { id: receiptId })).toMatchObject({ status: 'ready' });
  });

  it('is not run for an agent: its import books nothing, its run of the command waits for a person', async () => {
    await switchOn();
    await readyReceipt();
    const agentWithBank: Actor = { ...agent, scopes: new Set([...SCOPES].filter((scope) => scope !== 'bank_fetch_key:read')) };
    const uploaded = await run(env, 'bank_statement.upload', { fileName: 'statement.xml', contentBase64: encodeBase64(new TextEncoder().encode(camt([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']]))), bankAccountId: main.id });
    const out = await run(env, 'bank_statement.import', { id: uploaded['statement'].id }, agentWithBank);
    expect(out).toMatchObject({ autoBooked: 0 });
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
    const asked = await env.executor.execute('bank_transaction.book_clear_proposals', {}, context(agentWithBank));
    expect(asked.status).toBe('confirmation_required');
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
    const change = await env.executor.execute('bank_settings.set', { autoBookClear: false }, context(agentWithBank));
    expect(change.status).toBe('confirmation_required');
    expect(await run(env, 'bank_settings.get', {})).toMatchObject({ autoBookClear: true });
  });

  it('skips a receipt without the scope to write receipts, silently', async () => {
    await switchOn();
    await readyReceipt();
    const noReceipts: Actor = { type: 'user', id: 'u5', scopes: new Set([...SCOPES].filter((scope) => scope !== 'receipts:write')) };
    const out = await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']], noReceipts);
    expect(out).toMatchObject({ autoBooked: 0, autoRefused: 0 });
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
  });

  it('a failing run does not fail the import', async () => {
    await switchOn();
    await readyReceipt();
    const original = env.statements.listTransactions.bind(env.statements);
    let calls = 0;
    env.statements.listTransactions = async (filter) => {
      calls += 1;
      if (filter.state === 'open' && filter.limit === 201) throw new Error('boom');
      return original(filter);
    };
    const out = await upload([['R1', -120_00, '2026-05-13', 'Zahlung ER-2026-77']]);
    expect(calls).toBeGreaterThan(0);
    expect(out).toMatchObject({ autoBooked: 0, autoRefused: 0, counts: { added: 1 } });
    expect(await transactions()).toMatchObject([{ state: 'open' }]);
  });
});

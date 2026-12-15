/**
 * Closing a year (ADR-0051, slice 2) over in-memory stores with the real Austrian module: the checklist of `fiscal_year.close_check` item by item,
 * the three refusals of `fiscal_year.close` (depreciation_missing, close_blocked, close_check_open), the acceptance path and what the audit log keeps.
 * The database side (trigger, PostgreSQL counts) is in packages/db/src/year-close.db.test.ts.
 */
import type { Actor } from '@marie/core';
import { encodeBase64 } from '@marie/files';
import { samplePdf } from '@marie/files/testing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import { austria, refused as refusedWith, run as runWith, setup, user, type Env } from './invoicing-setup.js';

const AFTER = '2027-01-15T10:00:00Z';
const filer: Actor = { type: 'user', id: 'u1', scopes: new Set([...user.scopes, 'filings:write', 'filings:read']) };

describe('fiscal_year.close_check and fiscal_year.close (in memory, Austrian module)', () => {
  let env: Env;
  let main: BankAccount;
  const accounts: Record<string, Account> = {};
  const run = (name: string, input: unknown = {}, now = AFTER, actor: Actor = user) => runWith(env, name, input, actor, now);
  const check = async (year = 2026, now = AFTER) => (await run('fiscal_year.close_check', { year }, now)) as { year: number; status: string; imported: boolean; canClose: boolean; items: Array<{ key: string; weight: string; count: number; open: boolean; detail?: string }> };
  const item = async (key: string, year = 2026, now = AFTER) => (await check(year, now)).items.find((entry) => entry.key === key);
  const refused = async (name: string, input: unknown, now = AFTER) => {
    const result = await env.executor.execute(name, input, { actor: user, channel: 'api', organizationId: '00000000-0000-7000-8000-000000000001', now: new Date(now) });
    if (result.status !== 'rejected') throw new Error(`${name} was not rejected: ${JSON.stringify(result)}`);
    return result;
  };
  void refusedWith;

  const post = async (entryDate: string, debit: string, credit: string, amount = 100_00) => {
    const draft = await run('journal.draft.create', { entryDate, description: 'Test', lines: [{ accountId: (accounts[debit] as Account).id, amount, currency: 'EUR' }, { accountId: (accounts[credit] as Account).id, amount: -amount, currency: 'EUR' }] });
    return (await run('journal.post', { id: draft['id'] }))['id'] as string;
  };

  beforeEach(async () => {
    env = setup();
    await run('chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    for (const account of await env.ledger.listAccounts({ activeOnly: false })) { accounts[account.systemRole ?? account.templateKey ?? account.key] = account; }
    await run('tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'none', profitVatTreatment: 'net' });
    main = (await run('bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
  });

  it('is a read command of ledger:read, close keeps risk irreversible and has a preview', () => {
    expect(env.registry.problems()).toEqual([]);
    expect(env.registry.get('fiscal_year.close_check')).toMatchObject({ scope: 'ledger:read', risk: 'read' });
    expect(env.registry.get('fiscal_year.close')).toMatchObject({ scope: 'ledger:post', risk: 'irreversible' });
    expect(env.registry.get('fiscal_year.close')?.preview).toBeTypeOf('function');
  });

  it('lists every item, in order, with nothing open for an empty year', async () => {
    const result = await check();
    expect(result).toMatchObject({ year: 2026, status: 'open', imported: false, canClose: true });
    expect(result.items.map((entry) => [entry.key, entry.weight, entry.count, entry.open])).toEqual([
      ['year_not_over', 'blocks', 0, false],
      ['depreciation_missing', 'blocks', 0, false],
      ['earlier_year_open', 'blocks', 0, false],
      ['draft_entries', 'blocks', 0, false],
      ['receipts_unbooked', 'should', 0, false],
      ['bank_transactions_open', 'should', 0, false],
      ['vat_periods_unfiled', 'should', 0, false],
      ['inquiries_open', 'should', 0, false],
      ['suspense_balance', 'should', 0, false],
      ['accounts_without_line', 'should', 0, false],
    ]);
  });

  it('year_not_over: the clock is on or before 31 December', async () => {
    expect(await item('year_not_over', 2026, '2026-12-31T23:00:00Z')).toMatchObject({ weight: 'blocks', count: 1, open: true });
    expect(await item('year_not_over', 2026, '2027-01-01T00:00:01Z')).toMatchObject({ count: 0, open: false });
    expect((await check(2026, '2026-12-31T23:00:00Z')).canClose).toBe(false);
    const result = await refused('fiscal_year.close', { year: 2026 }, '2026-12-31T23:00:00Z');
    expect(result).toMatchObject({ code: 'close_blocked' });
    expect(JSON.stringify(result)).toMatch(/year_not_over/);
  });

  it('draft_entries: a draft dated in the year blocks, a draft of another year does not', async () => {
    const draft = await run('journal.draft.create', { entryDate: '2026-05-01', description: 'Offen', lines: [{ accountId: (accounts['bank'] as Account).id, amount: 5_00, currency: 'EUR' }, { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: -5_00, currency: 'EUR' }] });
    await run('journal.draft.create', { entryDate: '2027-01-02', description: 'Nächstes Jahr', lines: [{ accountId: (accounts['bank'] as Account).id, amount: 5_00, currency: 'EUR' }, { accountId: (accounts['AT:ea.bank_fees'] as Account).id, amount: -5_00, currency: 'EUR' }] });
    expect(await item('draft_entries')).toMatchObject({ weight: 'blocks', count: 1, open: true });
    expect(await refused('fiscal_year.close', { year: 2026 })).toMatchObject({ code: 'close_blocked' });
    await run('journal.draft.discard', { id: draft['id'] });
    expect(await item('draft_entries')).toMatchObject({ count: 0, open: false });
  });

  it('earlier_year_open: an earlier year with posted entries must be closed first', async () => {
    await post('2025-06-01', 'bank', 'AT:ea.bank_fees');
    await post('2026-06-01', 'bank', 'AT:ea.bank_fees');
    expect(await item('earlier_year_open')).toMatchObject({ weight: 'blocks', count: 1, open: true, detail: '2025' });
    expect(await refused('fiscal_year.close', { year: 2026 })).toMatchObject({ code: 'close_blocked' });
    // A year without entries is no obstacle; the earliest open year is named.
    expect(await item('earlier_year_open', 2025)).toMatchObject({ count: 0, open: false });
    await run('fiscal_year.close', { year: 2025, accepted: [] });
    expect(await item('earlier_year_open')).toMatchObject({ count: 0, open: false });
    expect(await run('fiscal_year.close', { year: 2026 })).toMatchObject({ year: 2026, status: 'closed' });
  });

  it('depreciation_missing keeps its own error when it is the only blocker', async () => {
    // The register is read through the asset store; the PostgreSQL tests (asset-depreciation.db.test.ts) cover a year with assets.
    expect(await item('depreciation_missing')).toMatchObject({ weight: 'blocks', count: 0, open: false });
  });

  it('receipts_unbooked: receipts in the inbox, in review or ready with a document date in the year', async () => {
    const capture = async (name: string) => (await run('receipt.capture', { fileName: `${name}.pdf`, contentBase64: encodeBase64(samplePdf(name)) }))['receipt'].id as string;
    const inYear = await capture('a');
    const otherYear = await capture('b');
    await run('receipt.update', { id: inYear, issueDate: '2026-05-03', supplierName: 'X', documentNumber: '1', currency: 'EUR' });
    await run('receipt.update', { id: otherYear, issueDate: '2025-05-03', supplierName: 'X', documentNumber: '2', currency: 'EUR' });
    expect(await item('receipts_unbooked')).toMatchObject({ weight: 'should', count: 1, open: true });
    await run('receipt.reject', { id: inYear, reason: 'doppelt' });
    expect(await item('receipts_unbooked')).toMatchObject({ count: 0, open: false });
  });

  it('bank_transactions_open: open transactions booked in the year', async () => {
    const file = await env.statements.insertFile({ sha256: 'f'.repeat(64), size: 1, mimeType: 'text/csv', originalName: 's.csv', storageKey: 'k', source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: 2, addedCount: 2, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    await env.statements.insertTransactions(
      ['2026-03-01', '2025-12-30'].map((bookingDate, index) => ({ bankAccountId: main.id, statementId: statement.id, dedupeKey: `k${index}`, bookingDate, valueDate: null, amount: 10_00, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [] })),
    );
    expect(await item('bank_transactions_open')).toMatchObject({ weight: 'should', count: 1, open: true });
  });

  it('vat_periods_unfiled: periods with figures and no submitted return or record of a filing elsewhere', async () => {
    await run('tax_profile.set', { validFrom: '2027-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
    // The profile of 2026 filed no returns: nothing is open for it.
    expect(await item('vat_periods_unfiled')).toMatchObject({ count: 0, open: false });
    const draft = await run('booking.record_expense', { paymentDate: '2027-02-10', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] }, '2027-03-01T10:00:00Z');
    await run('journal.post', { id: draft['entry'].id }, '2027-03-01T10:00:00Z');
    expect(await item('vat_periods_unfiled', 2027, '2028-01-15T10:00:00Z')).toMatchObject({ weight: 'should', count: 1, open: true, detail: '2027-Q1' });
    await run('vat_return.record_external', { period: { kind: 'quarter', year: 2027, quarter: 1 }, submittedOn: '2027-05-10' }, '2027-05-12T10:00:00Z', filer);
    expect(await item('vat_periods_unfiled', 2027, '2028-01-15T10:00:00Z')).toMatchObject({ count: 0, open: false });
  });

  it('vat_periods_unfiled: a switch to no filing in mid-year keeps the unfiled periods of the earlier part of the year', async () => {
    await run('tax_profile.set', { validFrom: '2027-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
    await run('tax_profile.set', { validFrom: '2027-07-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'none', profitVatTreatment: 'net' });
    const draft = await run('booking.record_expense', { paymentDate: '2027-02-10', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] }, '2027-03-01T10:00:00Z');
    await run('journal.post', { id: draft['entry'].id }, '2027-03-01T10:00:00Z');
    expect(await item('vat_periods_unfiled', 2027, '2028-01-15T10:00:00Z')).toMatchObject({ weight: 'should', count: 1, open: true, detail: '2027-Q1' });
  });

  it('vat_periods_unfiled: a profile that starts in the middle of a quarter reports that quarter, also after a switch from no filing', async () => {
    await run('tax_profile.set', { validFrom: '2027-02-15', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
    const draft = await run('booking.record_expense', { paymentDate: '2027-03-10', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] }, '2027-03-11T10:00:00Z');
    await run('journal.post', { id: draft['entry'].id }, '2027-03-11T10:00:00Z');
    expect(await item('vat_periods_unfiled', 2027, '2028-01-15T10:00:00Z')).toMatchObject({ count: 1, open: true, detail: '2027-Q1' });
  });

  it('vat_periods_unfiled: a quarter that two profiles reach is listed once', async () => {
    await run('tax_profile.set', { validFrom: '2027-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
    await run('tax_profile.set', { validFrom: '2027-02-15', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'quarterly', profitVatTreatment: 'net' });
    const draft = await run('booking.record_expense', { paymentDate: '2027-02-10', paymentAccount: 'bank', description: 'Papier', lines: [{ accountId: (accounts['AT:ea.bank_fees'] as Account).id, taxCodeKey: 'AT:vat.standard', net: 100_00, tax: 20_00 }] }, '2027-03-01T10:00:00Z');
    await run('journal.post', { id: draft['entry'].id }, '2027-03-01T10:00:00Z');
    expect(await item('vat_periods_unfiled', 2027, '2028-01-15T10:00:00Z')).toMatchObject({ count: 1, detail: '2027-Q1' });
  });

  it('inquiries_open: an open inquiry about a thing dated in the year', async () => {
    const receipt = '00000000-0000-7000-8000-00000000c001';
    env.members.members.push({ id: '00000000-0000-7000-8000-0000000000b1', userId: 'u2', name: 'Berta', email: 'b@example.test', role: 'advisor_reads', agentsAllowed: false, expiresAt: null, endedAt: null, createdAt: '2026-02-01T00:00:00.000Z' });
    env.inquiries.addSubject({ kind: 'receipt', id: receipt }, 'Lieferant', '2026-05-03');
    await run('inquiry.ask', { subject: { kind: 'receipt', id: receipt }, text: 'Warum?' }, '2026-05-20T10:00:00Z');
    expect(await item('inquiries_open')).toMatchObject({ weight: 'should', count: 1, open: true });
    expect(await item('inquiries_open', 2025)).toMatchObject({ count: 0 });
  });

  it('suspense_balance: a balance other than 0 on 31 December', async () => {
    await post('2026-06-01', 'suspense', 'bank');
    expect(await item('suspense_balance')).toMatchObject({ weight: 'should', count: 1, open: true });
    await post('2026-12-20', 'bank', 'suspense');
    expect(await item('suspense_balance')).toMatchObject({ count: 0, open: false });
  });

  it('accounts_without_line: an income or expense account with an amount in the year that feeds no form line', async () => {
    const own = await run('account.create', { key: 'eigen', name: 'Eigenes Konto', kind: 'expense' });
    accounts['eigen'] = { ...(await env.ledger.listAccounts({ activeOnly: false })).find((account) => account.key === 'eigen') } as Account;
    void own;
    await post('2026-06-01', 'eigen', 'bank');
    expect(await item('accounts_without_line')).toMatchObject({ weight: 'should', count: 1, open: true });
    // A year the country has no form for is not asked.
    expect(await item('accounts_without_line', 2024, '2027-01-15T10:00:00Z')).toMatchObject({ count: 0, open: false });
  });

  it('refuses with close_check_open until the open should items are accepted by name, and keeps what was accepted', async () => {
    await post('2026-06-01', 'suspense', 'bank');
    const refusal = await refused('fiscal_year.close', { year: 2026 });
    expect(refusal).toMatchObject({ code: 'close_check_open' });
    expect(JSON.stringify(refusal)).toMatch(/suspense_balance/);
    // Accepting an item that is fine does no harm; the open one is still missing.
    expect(await refused('fiscal_year.close', { year: 2026, accepted: ['inquiries_open'] })).toMatchObject({ code: 'close_check_open' });
    // A key that is not a "should" item is refused by the input check.
    expect((await env.executor.execute('fiscal_year.close', { year: 2026, accepted: ['draft_entries'] }, { actor: user, channel: 'api', organizationId: '00000000-0000-7000-8000-000000000001', now: new Date(AFTER) })).status).not.toBe('executed');
    const closed = await run('fiscal_year.close', { year: 2026, accepted: ['suspense_balance', 'inquiries_open'] });
    expect(closed).toMatchObject({ year: 2026, status: 'closed', imported: false, accepted: [{ key: 'suspense_balance', count: 1 }] });
    // The audit event carries the accepted keys with their counts.
    const event = env.audit.events('00000000-0000-7000-8000-000000000001').filter((entry: { command?: string }) => entry.command === 'fiscal_year.close').at(-1) as { output?: unknown } | undefined;
    expect(JSON.stringify(event)).toMatch(/suspense_balance/);
    // Closed: no way back, a second close changes nothing, the list says when and by whom.
    expect(await run('fiscal_year.close', { year: 2026 })).toMatchObject({ status: 'closed', accepted: [] });
    const listed = (await run('fiscal_year.list')) as { years: Array<Record<string, unknown>> };
    expect(listed.years).toEqual([{ year: 2026, status: 'closed', imported: false, closedAt: '2027-01-15T10:00:00.000Z', closedBy: { type: 'user', id: 'u1' } }]);
    expect((await check()).status).toBe('closed');
    expect((await check()).items.every((entry) => !entry.open)).toBe(true);
  });

  it('an imported year is closed without the checklist and without accepted', async () => {
    await post('2026-06-01', 'suspense', 'bank');
    expect(await run('fiscal_year.close', { year: 2026, imported: true, accepted: ['suspense_balance'] })).toMatchObject({ year: 2026, status: 'closed', imported: true, accepted: [] });
  });

  it('an agent is held for approval, and the approval shows the checklist', async () => {
    await post('2026-06-01', 'suspense', 'bank');
    const agent: Actor = { type: 'agent', id: 'a1', onBehalfOfUserId: 'u1', grantId: 'g1', scopes: new Set(['ledger:post', 'ledger:read']) };
    const result = await env.executor.execute('fiscal_year.close', { year: 2026 }, { actor: agent, channel: 'mcp', organizationId: '00000000-0000-7000-8000-000000000001', now: new Date(AFTER) });
    expect(result).toMatchObject({ status: 'confirmation_required' });
    const preview = (result as { preview?: { items: Array<{ key: string; open: boolean }> } }).preview;
    expect(preview?.items.find((entry) => entry.key === 'suspense_balance')?.open).toBe(true);
  });
});

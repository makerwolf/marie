/**
 * The owner's private IBANs and the proposals they give a bank transaction (ADR-0040, section 4), over in-memory stores with the
 * Austrian module: the list on the organization profile, the proposal on `bank_transaction.suggest`, the list of open proposals, and
 * the bulk confirmation that books drafts and refuses anything that is not a private proposal.
 */
import type { NewBankTransaction } from '@marie/bank';
import { checkedIban } from '@marie/invoicing';
import type { Account, BankAccount } from '@marie/ledger';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '@marie/core';
import { ORG, PROFILE, austria, refused, run, setup, user, type Env } from './invoicing-setup.js';

const PRIVATE_IBAN = 'AT483200000012345864';
const OTHER_IBAN = 'DE89370400440532013000';
const bankOnly: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read', 'bank:write']) };

describe('private IBANs and private proposals', () => {
  let env: Env;
  let main: BankAccount;

  async function seed(rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: main.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const created = await env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId: main.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: 'EUR', counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
    return created.map((transaction) => transaction.id);
  }
  const setIbans = (privateIbans: string[]) => run(env, 'organization_profile.set', { ...PROFILE, privateIbans });

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    main = (await run(env, 'bank_account.create', { name: 'Girokonto', startDate: '2026-01-01' }))['bankAccount'] as BankAccount;
  });

  it('checks IBANs by shape and check digits', () => {
    expect(checkedIban('at48 3200 0000 1234 5864')).toBe(PRIVATE_IBAN);
    expect(checkedIban('AT483200000012345865')).toBeUndefined();
    expect(checkedIban('nonsense')).toBeUndefined();
  });

  it('stores the list normalised without duplicates, refuses a bad IBAN and more than ten, and keeps it out of the snapshot', async () => {
    const set = await setIbans(['at48 3200 0000 1234 5864', PRIVATE_IBAN, OTHER_IBAN]);
    expect(set['profile']).toMatchObject({ privateIbans: [PRIVATE_IBAN, OTHER_IBAN] });
    expect(((await run(env, 'organization_profile.get', {}))['current'] as Record<string, unknown>)['privateIbans']).toEqual([PRIVATE_IBAN, OTHER_IBAN]);
    expect(await refused(env, 'organization_profile.set', { ...PROFILE, privateIbans: ['AT483200000012345865'] })).toMatchObject({ code: 'private_iban_invalid' });
    expect(await refused(env, 'organization_profile.set', { ...PROFILE, privateIbans: Array.from({ length: 11 }, () => PRIVATE_IBAN) })).toMatchObject({ reason: expect.any(String) });
    // an organization profile without the field keeps working (default: none)
    expect(((await run(env, 'organization_profile.set', PROFILE))['profile'] as Record<string, unknown>)['privateIbans']).toEqual([]);
  });

  it('refuses a wrong IBAN or BIC of the organization itself, and stores right ones as typed (ADR-0039)', async () => {
    expect(await refused(env, 'organization_profile.set', { ...PROFILE, iban: 'AT61 1904 3002 3457 3210' })).toMatchObject({ code: 'iban_invalid' });
    for (const bic of ['BKAUATWWX', 'BKAU1TWW', 'BKAU ATWW']) {
      expect(await refused(env, 'organization_profile.set', { ...PROFILE, bic })).toMatchObject({ code: 'bic_invalid' });
    }
    const set = await run(env, 'organization_profile.set', { ...PROFILE, iban: 'AT61 1904 3002 3457 3201', bic: 'bkauatwwxxx' });
    expect(set['profile']).toMatchObject({ iban: 'AT61 1904 3002 3457 3201', bic: 'bkauatwwxxx' });
    expect((await run(env, 'organization_profile.set', { ...PROFILE, iban: null, bic: null }))['profile']).toMatchObject({ iban: null, bic: null });
  });

  it('proposes a withdrawal or a deposit for the private IBAN only, and never books by itself', async () => {
    await setIbans([PRIVATE_IBAN]);
    const [out, inn, stranger, noIban, spaced] = await seed([
      { amount: -500_00, bookingDate: '2026-05-05', counterpartyIban: PRIVATE_IBAN, counterpartyName: 'Wolfgang' },
      { amount: 300_00, bookingDate: '2026-05-06', counterpartyIban: PRIVATE_IBAN },
      { amount: -10_00, bookingDate: '2026-05-07', counterpartyIban: OTHER_IBAN },
      { amount: -20_00, bookingDate: '2026-05-08' },
      { amount: -5_00, bookingDate: '2026-05-09', counterpartyIban: 'at48 3200 0000 1234 5864' },
    ]) as [string, string, string, string, string];
    const proposalOf = async (id: string) => (await run(env, 'bank_transaction.suggest', { id }))['privateProposal'];
    // the IBAN is compared without spaces and case (the import stores it normalised, so the list does not offer this one)
    expect(await proposalOf(spaced)).toMatchObject({ direction: 'withdrawal' });
    expect(await proposalOf(out)).toEqual({ kind: 'private', direction: 'withdrawal', iban: PRIVATE_IBAN });
    expect(await proposalOf(inn)).toEqual({ kind: 'private', direction: 'deposit', iban: PRIVATE_IBAN });
    expect(await proposalOf(stranger)).toBeNull();
    expect(await proposalOf(noIban)).toBeNull();
    const listed = (await run(env, 'bank_transaction.private_proposals', {}))['proposals'] as Array<Record<string, unknown>>;
    expect(listed.map((p) => [p['transactionId'], p['direction']])).toEqual([[out, 'withdrawal'], [inn, 'deposit']]);
    expect(((await run(env, 'bank_transaction.get', { id: out }))['transaction'] as Record<string, unknown>)['state']).toBe('open');
  });

  it('has no proposal without a list', async () => {
    const [out] = await seed([{ amount: -500_00, bookingDate: '2026-05-05', counterpartyIban: PRIVATE_IBAN }]) as [string];
    expect((await run(env, 'bank_transaction.suggest', { id: out }))['privateProposal']).toBeNull();
    expect(await run(env, 'bank_transaction.private_proposals', {})).toEqual({ proposals: [] });
  });

  it('books all proposals at once as drafts against the private account, and a booked transaction is no proposal any more', async () => {
    await setIbans([PRIVATE_IBAN]);
    const [out, inn] = await seed([
      { amount: -500_00, bookingDate: '2026-05-05', counterpartyIban: PRIVATE_IBAN },
      { amount: 300_00, bookingDate: '2026-05-06', counterpartyIban: PRIVATE_IBAN },
    ]) as [string, string];
    const done = (await run(env, 'bank_transaction.book_private_proposals', { ids: [out, inn] }, user))['booked'] as Array<{ transaction: Record<string, unknown>; entry: { status: string; lines: Array<{ accountId: string; amount: number }> } }>;
    expect(done).toHaveLength(2);
    const privateAccount = (await env.ledger.listAccounts({ activeOnly: false })).find((account: Account) => account.systemRole === 'private') as Account;
    expect(done[0]?.entry.status).toBe('draft');
    expect(done[0]?.entry.lines.find((line) => line.accountId === privateAccount.id)?.amount).toBe(500_00);
    expect(done[1]?.entry.lines.find((line) => line.accountId === privateAccount.id)?.amount).toBe(-300_00);
    expect(await run(env, 'bank_transaction.private_proposals', {})).toEqual({ proposals: [] });
  });

  it('refuses everything when one id is not an open private proposal, and needs ledger:write', async () => {
    await setIbans([PRIVATE_IBAN]);
    const [good, stranger, ignored] = await seed([
      { amount: -500_00, bookingDate: '2026-05-05', counterpartyIban: PRIVATE_IBAN },
      { amount: -10_00, bookingDate: '2026-05-07', counterpartyIban: OTHER_IBAN },
      { amount: -30_00, bookingDate: '2026-05-09', counterpartyIban: PRIVATE_IBAN },
    ]) as [string, string, string];
    expect(await refused(env, 'bank_transaction.book_private_proposals', { ids: [good, stranger] })).toMatchObject({ code: 'transaction_not_private' });
    expect(((await run(env, 'bank_transaction.get', { id: good }))['transaction'] as Record<string, unknown>)['state']).toBe('open');
    await run(env, 'bank_transaction.ignore', { id: ignored, reason: 'test' });
    expect(await refused(env, 'bank_transaction.book_private_proposals', { ids: [ignored] })).toMatchObject({ code: 'transaction_ignored' });
    expect(await refused(env, 'bank_transaction.book_private_proposals', { ids: [good, good] })).toMatchObject({ code: 'duplicate_transaction' });
    expect(await refused(env, 'bank_transaction.book_private_proposals', { ids: [good] }, bankOnly)).toMatchObject({ code: 'missing_scope' });
  });

  it('keeps the private IBANs out of the audit log', async () => {
    await setIbans([PRIVATE_IBAN]);
    const logged = JSON.stringify(env.audit.events(ORG).filter((event) => event.command === 'organization_profile.set'));
    expect(logged).not.toContain(PRIVATE_IBAN);
  });
});

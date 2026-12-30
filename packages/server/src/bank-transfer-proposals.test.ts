/**
 * Transfers between own bank accounts (ADR-0076) over in-memory stores with the Austrian module: the three kinds of proposal, when one is clear,
 * the booking by hand and the run after an import. Invented names and amounts; the IBANs are the usual test ones.
 */
import type { NewBankTransaction } from '@marie/bank';
import { encodeBase64 } from '@marie/files';
import type { BankAccount } from '@marie/ledger';
import { austria } from '@marie/country-at';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '@marie/core';
import { PROFILE, SCOPES, agent, context, refused, run, setup, user, type Env } from './invoicing-setup.js';

const GIRO_IBAN = 'AT611904300234573201';
const SAVINGS_IBAN = 'AT483200000012345864';
const DOLLAR_IBAN = 'DE89370400440532013000';

type Row = Record<string, any>;

const money = (minor: number): string => `${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`;
/** A camt.053 with one entry, its counterparty named by its IBAN. */
const camt = (account: string, ref: string, amount: number, date: string, counterparty: string): string => {
  const credit = amount > 0;
  const party = credit ? 'Dbtr' : 'Cdtr';
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>${ref}</MsgId><CreDtTm>2026-07-01T00:00:00</CreDtTm></GrpHdr>` +
    `<Stmt><Id>${ref}</Id><FrToDt><FrDtTm>2026-01-01T00:00:00</FrDtTm><ToDtTm>2026-12-31T23:59:59</ToDtTm></FrToDt><Acct><Id><IBAN>${account}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt></Dt></Bal>` +
    `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${money(amount)}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>` +
    `<Ntry><AcctSvcrRef>${ref}</AcctSvcrRef><Amt Ccy="EUR">${money(amount)}</Amt><CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${date}</Dt></BookgDt><ValDt><Dt>${date}</Dt></ValDt>` +
    `<NtryDtls><TxDtls><RltdPties><${party}><Nm>Eigenes Konto</Nm></${party}><${party}Acct><Id><IBAN>${counterparty}</IBAN></Id></${party}Acct></RltdPties><RmtInf><Ustrd>Umbuchung</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`
  );
};

describe('transfers between own bank accounts (in memory, Austrian module)', () => {
  let env: Env;
  let giro: BankAccount;
  let savings: BankAccount;

  const account = async (name: string, extra: Record<string, unknown>) => (await run(env, 'bank_account.create', { name, startDate: '2026-01-01', ...extra }))['bankAccount'] as BankAccount;

  /** The commands make accounts in the currency of the books only; an account in another one comes from the store. */
  const foreign = async (name: string, iban: string) => env.banks.insert({ name, iban, currency: 'USD', ledgerAccountId: crypto.randomUUID(), startDate: '2026-01-01', seamDate: null });
  async function seed(bank: BankAccount, rows: Array<Partial<NewBankTransaction> & { amount: number; bookingDate: string }>) {
    const file = await env.statements.insertFile({ sha256: crypto.randomUUID(), size: 1, mimeType: 'text/csv', originalName: 'statement.csv', storageKey: crypto.randomUUID(), source: 'upload', retainUntil: '2036-12-31' });
    const statement = await env.statements.insertStatement({ bankAccountId: bank.id, fileId: file.id, format: 'csv', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null });
    await env.statements.markImported(statement.id, { periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, entryCount: rows.length, addedCount: rows.length, duplicateCount: 0, skippedPending: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, warnings: [] });
    const created = await env.statements.insertTransactions(
      rows.map((row) => ({ bankAccountId: bank.id, statementId: statement.id, dedupeKey: crypto.randomUUID(), valueDate: null, currency: bank.currency, counterpartyName: null, counterpartyIban: null, remittance: null, endToEndId: null, bankReference: null, details: [], ...row })),
    );
    return created.map((transaction) => transaction.id);
  }
  /** A debit of the giro account to the savings account. */
  const out = async (date = '2026-05-05', amount = -500_00, iban: string | null = SAVINGS_IBAN) => (await seed(giro, [{ amount, bookingDate: date, counterpartyIban: iban }]))[0] as string;
  const back = async (date = '2026-05-05', amount = 500_00, iban: string | null = GIRO_IBAN) => (await seed(savings, [{ amount, bookingDate: date, counterpartyIban: iban }]))[0] as string;

  const proposals = async (input: Record<string, unknown> = {}) => (await run(env, 'bank_transaction.transfer_proposals', input))['proposals'] as Row[];
  const proposalOf = async (id: string) => (await run(env, 'bank_transaction.suggest', { id }))['transferProposal'] as Row | null;
  const book = async (ids: string[], actor: Actor = user) => (await run(env, 'bank_transaction.book_transfer_proposals', { ids }, actor)) as { booked: Row[]; refused: Row[] };
  const transaction = async (id: string) => (await run(env, 'bank_transaction.get', { id }))['transaction'] as Row;
  const entries = async () => (await run(env, 'journal.list', {}))['entries'] as Row[];
  const entryByHand = async (date: string, amount: number, posted = true) => {
    const draft = await run(env, 'journal.draft.create', {
      entryDate: date,
      description: 'Umbuchung von Hand',
      lines: [
        { accountId: giro.ledgerAccountId, amount, currency: 'EUR' },
        { accountId: savings.ledgerAccountId, amount: -amount, currency: 'EUR' },
      ],
    });
    const id = (draft['id'] ?? draft['entry']?.id) as string;
    if (posted) await run(env, 'journal.post', { id });
    return id;
  };
  const switchOn = () => run(env, 'bank_settings.set', { autoBookTransfers: true });
  const upload = async (bank: BankAccount, counterparty: BankAccount, ref: string, amount: number, date: string, actor: Actor = user) => {
    const uploaded = await run(env, 'bank_statement.upload', { fileName: `${ref}.xml`, contentBase64: encodeBase64(new TextEncoder().encode(camt(bank.iban as string, ref, amount, date, counterparty.iban as string))), bankAccountId: bank.id });
    return run(env, 'bank_statement.import', { id: uploaded['statement'].id }, actor);
  };

  beforeEach(async () => {
    env = setup();
    await run(env, 'chart.install_template', { locale: 'de-AT', accounts: austria.chart.template('AT:standard', '2026-03-15'), systemAccounts: austria.chart.systemAccounts('AT:standard') });
    await run(env, 'tax_profile.set', { validFrom: '2026-01-01', vatScheme: 'AT:standard', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitVatTreatment: 'net' });
    await run(env, 'organization_profile.set', PROFILE);
    giro = await account('Girokonto', { iban: GIRO_IBAN });
    savings = await account('Sparkonto', { iban: SAVINGS_IBAN });
  });

  it('registers the commands with their scopes and risk', () => {
    const byName = (name: string) => [env.registry.get(name)?.scope, env.registry.get(name)?.risk];
    expect(byName('bank_transaction.transfer_proposals')).toEqual(['bank:read', 'read']);
    expect(byName('bank_transaction.book_transfer_proposals')).toEqual(['bank:write', 'irreversible']);
    expect(env.registry.problems()).toEqual([]);
  });

  it('keeps the other switch when one is set, and wants at least one', async () => {
    expect(await run(env, 'bank_settings.get', {})).toMatchObject({ autoBookClear: false, autoBookTransfers: false });
    expect(await switchOn()).toMatchObject({ autoBookClear: false, autoBookTransfers: true, previous: false, previousTransfers: false });
    expect(await run(env, 'bank_settings.set', { autoBookClear: true })).toMatchObject({ autoBookClear: true, autoBookTransfers: true, previousTransfers: true });
    expect((await env.executor.execute('bank_settings.set', {}, context(user))).status).toBe('rejected');
  });

  it('account: proposes one entry against the other account, and links the second side when it arrives', async () => {
    const debit = await out();
    expect(await proposalOf(debit)).toMatchObject({ kind: 'account', otherBankAccountId: savings.id, otherBankAccountName: 'Sparkonto', entryId: null, otherTransactionId: null, clear: true });
    expect(await proposals()).toMatchObject([{ transactionId: debit, kind: 'account', openAmount: -500_00, currency: 'EUR' }]);
    const done = await book([debit]);
    expect(done).toMatchObject({ booked: [{ transactionId: debit, otherBankAccountId: savings.id, otherTransactionId: null }], refused: [] });
    expect(await transaction(debit)).toMatchObject({ state: 'matched', automatic: false });
    const credit = await back('2026-05-07');
    expect(await proposalOf(credit)).toMatchObject({ kind: 'entry', entryId: done.booked[0]?.['entryId'], clear: true });
    expect((await book([credit])).booked).toHaveLength(1);
    expect(await transaction(credit)).toMatchObject({ state: 'matched' });
    expect(await entries()).toHaveLength(1);
    expect(await proposals()).toEqual([]);
  });

  it('transaction: one entry for both movements, the pair listed once, and booking both ids is no error', async () => {
    const debit = await out();
    const credit = await back('2026-05-06');
    expect(await proposalOf(debit)).toMatchObject({ kind: 'transaction', otherTransactionId: credit, clear: true });
    expect(await proposals()).toHaveLength(1);
    const done = await book([debit, credit]);
    expect(done.booked).toHaveLength(1);
    expect(done.refused).toEqual([]);
    expect(await transaction(debit)).toMatchObject({ state: 'matched' });
    expect(await transaction(credit)).toMatchObject({ state: 'matched' });
    expect(await entries()).toHaveLength(1);
  });

  it('entry: links an entry that is there; a draft stays a draft and is never linked by the rule', async () => {
    const entryId = await entryByHand('2026-05-08', -500_00, false);
    const debit = await out();
    expect(await proposalOf(debit)).toMatchObject({ kind: 'entry', entryId, clear: false });
    await switchOn();
    expect(await proposalOf(debit)).not.toBeNull();
    expect((await book([debit])).booked).toMatchObject([{ entryId, posted: false }]);
    expect(await entries()).toMatchObject([{ status: 'draft' }]);
    expect(await proposals()).toEqual([]);
    await run(env, 'journal.post', { id: entryId });
    expect(await transaction(debit)).toMatchObject({ state: 'matched' });
  });

  it('without a counterparty IBAN: kind entry only, never clear', async () => {
    const debit = await out('2026-05-05', -500_00, null);
    expect(await proposalOf(debit)).toBeNull();
    await back('2026-05-05');
    expect(await proposalOf(debit)).toBeNull();
    const entryId = await entryByHand('2026-05-05', -500_00);
    expect(await proposalOf(debit)).toMatchObject({ kind: 'entry', entryId, clear: false });
  });

  it('is not clear with two movements or two entries that fit', async () => {
    const debit = await out();
    const [a, b] = [await back('2026-05-06'), await back('2026-05-09')];
    expect(await proposalOf(debit)).toMatchObject({ kind: 'transaction', otherTransactionId: a, clear: false });
    // seen from the other side the debit is the only one, but the debit has two
    expect(await proposalOf(b)).toMatchObject({ clear: false });
    const second = await out('2026-06-20', -70_00);
    await entryByHand('2026-06-20', -70_00);
    await entryByHand('2026-06-22', -70_00);
    expect(await proposalOf(second)).toMatchObject({ kind: 'entry', clear: false });
  });

  it('is not clear when two movements on this side compete for one on the other', async () => {
    const [first, second] = [await out(), await out('2026-05-06')];
    await back();
    expect(await proposalOf(first)).toMatchObject({ kind: 'transaction', clear: false });
    expect(await proposalOf(second)).toMatchObject({ kind: 'transaction', clear: false });
  });

  it('account is not clear when something fits within 30 days', async () => {
    const debit = await out();
    await back('2026-05-25');
    expect(await proposalOf(debit)).toMatchObject({ kind: 'account', clear: false });
    const other = await out('2026-08-05', -80_00);
    await entryByHand('2026-08-20', -80_00);
    expect(await proposalOf(other)).toMatchObject({ kind: 'account', clear: false });
    // the same entry keeps a pair from being clear: it may be this very transfer
    await back('2026-08-05', 80_00);
    expect(await proposalOf(other)).toMatchObject({ kind: 'transaction', clear: false });
  });

  it('account is not clear when the other side is ignored or booked elsewhere', async () => {
    const debit = await out();
    const ignored = await back('2026-05-05');
    await run(env, 'bank_transaction.ignore', { id: ignored, reason: 'test' });
    expect(await proposalOf(debit)).toMatchObject({ kind: 'account', clear: false });
    const other = await out('2026-07-05', -80_00);
    const booked = await back('2026-07-05', 80_00);
    await run(env, 'bank_transaction.book', { id: booked, booking: { kind: 'private' } });
    expect(await proposalOf(other)).toMatchObject({ kind: 'account', clear: false });
  });

  it('account is not clear when the other side is booked with charges that touch this account, or by an entry far away', async () => {
    const debit = await out('2026-05-05', 1_000_00, SAVINGS_IBAN);
    const theirs = await back('2026-05-05', -1_000_00, GIRO_IBAN);
    // 2 of charges: the savings account gave 1000, 998 arrived here
    const fees = (await env.ledger.listAccounts({ activeOnly: false })).find((candidate) => candidate.templateKey === 'AT:ea.bank_fees')?.id;
    const draft = await run(env, 'journal.draft.create', {
      entryDate: '2026-05-05',
      description: 'Umbuchung mit Spesen',
      lines: [
        { accountId: giro.ledgerAccountId, amount: 998_00, currency: 'EUR' },
        { accountId: fees, amount: 2_00, currency: 'EUR' },
        { accountId: savings.ledgerAccountId, amount: -1_000_00, currency: 'EUR' },
      ],
    });
    await run(env, 'bank_transaction.match', { id: theirs, target: { entryId: draft['id'] ?? draft['entry'].id } });
    expect(await proposalOf(debit)).toMatchObject({ kind: 'account', clear: false });

    // an entry between the two accounts, too far away to be found, linked over there and not here
    const other = await out('2026-08-01', -70_00);
    const entryId = await entryByHand('2026-06-15', -70_00);
    await run(env, 'bank_transaction.match', { id: await back('2026-08-02', 70_00), target: { entryId } });
    expect(await proposalOf(other)).toMatchObject({ kind: 'account', clear: false });
  });

  it('account stays clear beside an earlier transfer of the same amount that is linked on both sides', async () => {
    const first = await out('2026-05-05');
    await back('2026-05-05');
    expect((await book([first])).booked).toHaveLength(1);
    expect(await proposalOf(await out('2026-05-25'))).toMatchObject({ kind: 'account', clear: true });
  });

  it('is not clear across the start date of one of the accounts: an opening balance may hold one side', async () => {
    const late = await account('Neues Konto', { iban: DOLLAR_IBAN, startDate: '2026-06-01' });
    // the late account paid before its start, the giro account received after it
    await seed(late, [{ amount: -70_00, bookingDate: '2026-05-31', counterpartyIban: GIRO_IBAN }]);
    const [credit] = (await seed(giro, [{ amount: 70_00, bookingDate: '2026-06-02', counterpartyIban: late.iban }])) as [string];
    expect(await proposalOf(credit)).toMatchObject({ kind: 'account', clear: false });
    // the other way round
    await out('2026-05-31', -90_00, late.iban);
    const [received] = (await seed(late, [{ amount: 90_00, bookingDate: '2026-06-02', counterpartyIban: GIRO_IBAN }])) as [string];
    expect(await proposalOf(received)).toMatchObject({ kind: 'account', clear: false });
  });

  it('is not clear in a currency other than the one of the books', async () => {
    const first = await foreign('Dollar 1', DOLLAR_IBAN);
    const second = await foreign('Dollar 2', 'GB82WEST12345698765432');
    const [id] = (await seed(first, [{ amount: -10_00, bookingDate: '2026-05-05', counterpartyIban: second.iban }])) as [string];
    expect(await proposalOf(id)).toMatchObject({ kind: 'account', clear: false });
  });

  it('proposes nothing before the other start date, for an inactive account or one in another currency', async () => {
    const late = await account('Neues Konto', { iban: DOLLAR_IBAN, startDate: '2026-06-01' });
    expect(await proposalOf(await out('2026-05-05', -500_00, late.iban))).toBeNull();
    const dollar = await foreign('Dollar', 'GB82WEST12345698765432');
    expect(await proposalOf(await out('2026-05-05', -500_00, dollar.iban))).toBeNull();
    await run(env, 'bank_account.update', { id: savings.id, active: false });
    expect(await proposalOf(await out())).toBeNull();
  });

  it('wins over a private IBAN and a document, also with spaces in the stored IBAN', async () => {
    await run(env, 'organization_profile.set', { ...PROFILE, privateIbans: [SAVINGS_IBAN] });
    const debit = await out('2026-05-05', -500_00, 'at48 3200 0000 1234 5864');
    const answer = await run(env, 'bank_transaction.suggest', { id: debit });
    expect(answer['transferProposal']).toMatchObject({ kind: 'account' });
    expect(answer['privateProposal']).toBeNull();
    const listed = await out();
    expect(await run(env, 'bank_transaction.private_proposals', {})).toEqual({ proposals: [] });
    expect(await refused(env, 'bank_transaction.book_private_proposals', { ids: [listed] })).toMatchObject({ code: 'transaction_not_private' });
    expect((await run(env, 'bank_transaction.strong_proposals', {}))['proposals']).toEqual([]);
  });

  it('refuses in a filed period and leaves everything open, and what is no transfer', async () => {
    const debit = await out('2026-06-12');
    const credit = await back('2026-06-12');
    const form = austria.forms.versions('2026-06-10').find((version) => version.purpose === 'periodic_vat_return') as { formKey: string; version: string };
    const filing = await env.filings.create({ formKey: form.formKey, formVersion: form.version, periodKind: 'month', periodStart: '2026-06-01', periodEnd: '2026-06-30', lines: [], summary: [], diagnostics: { problems: [] } as never, correctsFilingId: null, actor: { type: 'user', id: 'u1' } });
    await env.filings.markSubmitted(filing.id, { submittedOn: '2026-07-10', actor: { type: 'user', id: 'u1' } });
    const stranger = await out('2026-05-05', -3_00, DOLLAR_IBAN);
    const done = await book([debit, stranger]);
    expect(done.booked).toEqual([]);
    expect(done.refused).toMatchObject([{ transactionId: debit }, { transactionId: stranger, code: 'transaction_not_transfer' }]);
    expect(await transaction(debit)).toMatchObject({ state: 'open', links: [] });
    expect(await transaction(credit)).toMatchObject({ state: 'open', links: [] });
    expect(await entries()).toEqual([]);
  });

  it('refuses a pair whose other movement lies in a filed period or a closed year', async () => {
    const debit = await out('2026-07-01');
    await back('2026-06-30');
    const form = austria.forms.versions('2026-06-10').find((version) => version.purpose === 'periodic_vat_return') as { formKey: string; version: string };
    const filing = await env.filings.create({ formKey: form.formKey, formVersion: form.version, periodKind: 'month', periodStart: '2026-06-01', periodEnd: '2026-06-30', lines: [], summary: [], diagnostics: { problems: [] } as never, correctsFilingId: null, actor: { type: 'user', id: 'u1' } });
    await env.filings.markSubmitted(filing.id, { submittedOn: '2026-07-10', actor: { type: 'user', id: 'u1' } });
    expect(await book([debit])).toMatchObject({ booked: [], refused: [{ transactionId: debit, code: 'period_filed' }] });

    const january = await out('2027-01-02', -80_00);
    await back('2026-12-31', 80_00);
    await env.ledger.closeFiscalYear(2026, { imported: true });
    expect(await book([january])).toMatchObject({ booked: [], refused: [{ transactionId: january, code: 'period_closed' }] });
    expect(await entries()).toEqual([]);
  });

  it('needs ledger:post to book and ledger:read to list, and waits for a person for an agent', async () => {
    const debit = await out();
    const noLedger: Actor = { type: 'user', id: 'u2', scopes: new Set(['bank:read', 'bank:write']) };
    expect(await refused(env, 'bank_transaction.book_transfer_proposals', { ids: [debit] }, noLedger)).toMatchObject({ code: 'missing_scope' });
    expect(await refused(env, 'bank_transaction.transfer_proposals', {}, noLedger)).toMatchObject({ code: 'missing_scope' });
    const asked = await env.executor.execute('bank_transaction.book_transfer_proposals', { ids: [debit] }, context({ ...agent, scopes: new Set(SCOPES) }));
    expect(asked.status).toBe('confirmation_required');
  });

  it('is off by default, and books nothing by itself', async () => {
    const out1 = await upload(giro, savings, 'R1', -500_00, '2026-05-05');
    expect(out1).toMatchObject({ autoTransfers: 0, autoTransferBookings: [] });
    expect(await entries()).toEqual([]);
  });

  it('books clear transfers after an import, marked on both movements, and a second run changes nothing', async () => {
    const credit = await back();
    await switchOn();
    const result = await upload(giro, savings, 'R1', -500_00, '2026-05-05');
    expect(result).toMatchObject({ autoTransfers: 1, autoBooked: 0, autoRefused: 0, autoTransferBookings: [{ otherBankAccountId: savings.id, otherTransactionId: credit }] });
    const debit = result['autoTransferBookings'][0].transactionId as string;
    expect(await transaction(debit)).toMatchObject({ state: 'matched', automatic: true });
    expect(await transaction(credit)).toMatchObject({ state: 'matched', automatic: true });
    expect(await entries()).toMatchObject([{ status: 'posted' }]);
    const again = await upload(giro, savings, 'R2', -1_00, '2026-05-30');
    expect(again).toMatchObject({ autoTransfers: 1 });
    expect(await entries()).toHaveLength(2);
    expect((await upload(savings, giro, 'R3', 1_00, '2026-05-30'))).toMatchObject({ autoTransfers: 1, autoTransferBookings: [{ otherTransactionId: null }] });
    expect(await entries()).toHaveLength(2);
  });

  it('is not run by an agent\'s own import', async () => {
    await switchOn();
    const result = await upload(giro, savings, 'R1', -500_00, '2026-05-05', { ...agent, scopes: new Set([...SCOPES].filter((scope) => scope !== 'bank_fetch_key:read')) });
    expect(result).toMatchObject({ autoTransfers: 0 });
    expect(await entries()).toEqual([]);
  });

  it('leaves a refused posting open in the run, without a draft', async () => {
    await switchOn();
    env.ledger.postEntry = async () => {
      throw new Error('boom');
    };
    const result = await upload(giro, savings, 'R1', -500_00, '2026-05-05');
    expect(result).toMatchObject({ autoTransfers: 0, autoRefused: 1 });
    expect(await entries()).toEqual([]);
  });
});

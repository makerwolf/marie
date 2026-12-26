import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

/** Transfers between own bank accounts on the bank page (ADR-0076): the row, the block that books them all, and the button of the panel. */
const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const transaction = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: -50_000, links: [], automatic: false,
  bookingDate: '2026-04-09', valueDate: '2026-04-09', amount: -50_000, currency: 'EUR', counterpartyName: 'Muster Beratung', counterpartyIban: 'AT483200000012345864', remittance: 'Ruecklage', endToEndId: null, bankReference: id,
  details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-04-10T08:00:00.000Z', ...overrides,
});
type Kind = 'entry' | 'transaction' | 'account';
const proposal = (kind: Kind) => ({ kind, otherBankAccountId: 'ba-2', otherBankAccountName: 'Sparkonto', entryId: kind === 'entry' ? 'e-1' : null, otherTransactionId: kind === 'transaction' ? 'tx-9' : null, clear: true });
const listed = (id: string, amount = -50_000) => ({ ...proposal('account'), transactionId: id, bankAccountId: 'ba-1', bookingDate: '2026-04-09', openAmount: amount, currency: 'EUR' });
const entry = (status: 'draft' | 'posted') => ({ id: 'e-1', entryDate: '2026-04-09', description: 'Umbuchung', sourceType: 'manual', status, sequenceNo: status === 'posted' ? 42 : null, postedAt: null, reversesEntryId: null, lines: [] });

function server({ kind = 'account' as Kind, clear = true, credit = false, posted = true, refuse = false, scopes = SCOPES } = {}) {
  const sign = credit ? 1 : -1;
  let booked = false;
  const current = () =>
    transaction('tx-1', {
      amount: sign * 50_000,
      openAmount: booked ? 0 : sign * 50_000,
      matchedAmount: booked ? 50_000 : 0,
      state: booked ? (posted ? 'matched' : 'drafted') : 'open',
      links: booked ? [{ entryId: 'e-1', entryStatus: posted ? 'posted' : 'draft', amount: sign * 50_000, invoice: null, receiptId: null, createdAt: '2026-04-10T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }] : [],
    });
  const routes: Record<string, Handler> = signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [current()], nextAfterId: null, accounts: [] }),
    'POST /api/commands/bank_transaction.get': () => ok({ transaction: current() }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.private_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_settings.get': () => ok({ autoBookClear: false, autoBookTransfers: false, changedAt: null, changedBy: null }),
    'POST /api/commands/inquiry.for_subjects': () => ok({ subjects: [] }),
    'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals: [], capped: false }),
    'POST /api/commands/bank_transaction.transfer_proposals': () => ok({ proposals: booked ? [] : [listed('tx-1', sign * 50_000)] }),
    'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 50_000, suggestions: [], transferProposal: booked ? null : { ...proposal(kind), clear } }),
    'POST /api/commands/bank_transaction.suggest_entries': () => ok({ remaining: 50_000, entries: [], cut: false }),
    'POST /api/commands/bank_transaction.suggest_settlement': () => ok({ proposals: [], searchCut: false }),
    'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
    'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
    'POST /api/commands/account.list': () => ok({ accounts: [] }),
    'POST /api/commands/tax_code.list': () => ok({ codes: [] }),
    'POST /api/commands/tax_profile.options': () => ok({ country: 'AT', knowledgeFrom: '2024-01-01', knowledgeUntil: '2027-12-31', schemes: [] }),
    'POST /api/commands/journal.documents': () => ok({ documents: [] }),
    'POST /api/commands/bank_connection.list': () => ok({ available: false, accounts: [] }),
    'POST /api/commands/journal.get': () => ok(entry(posted ? 'posted' : 'draft')),
    'POST /api/commands/bank_transaction.book_transfer_proposals': () => {
      if (refuse) return ok({ booked: [], refused: [{ transactionId: 'tx-1', code: 'period_filed', message: 'The period was submitted.' }] });
      booked = true;
      return ok({ booked: [{ transactionId: 'tx-1', entryId: 'e-1', posted, otherBankAccountId: 'ba-2', otherTransactionId: null }], refused: [] });
    },
  });
  return mockApi(routes);
}

describe('the list', () => {
  it.each([
    ['money out', false, 'Umbuchung auf „Sparkonto“'],
    ['money in', true, 'Umbuchung von „Sparkonto“'],
  ])('names the other account in the row of %s', async (_, credit, words) => {
    server({ credit });
    renderApp('/bank');
    expect(await screen.findByTestId('bank-transfer-proposal')).toHaveTextContent(words);
  });

  it('books the clear ones, marks the others, and says what was booked, what has a draft and why the rest stayed open', async () => {
    const api = mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
        'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
        'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
        'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction('tx-1'), transaction('tx-2'), transaction('tx-3'), transaction('tx-4')], nextAfterId: null, accounts: [] }),
        'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
        'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals: [], capped: false }),
        'POST /api/commands/bank_transaction.transfer_proposals': () => ok({ proposals: [listed('tx-1'), listed('tx-2'), listed('tx-3'), { ...listed('tx-4'), clear: false }] }),
        'POST /api/commands/bank_transaction.book_transfer_proposals': () =>
          ok({
            booked: [
              { transactionId: 'tx-1', entryId: 'e-1', posted: true, otherBankAccountId: 'ba-2', otherTransactionId: null },
              { transactionId: 'tx-2', entryId: 'e-2', posted: false, otherBankAccountId: 'ba-2', otherTransactionId: null },
            ],
            refused: [{ transactionId: 'tx-3', code: 'period_filed', message: 'The period was submitted.' }],
          }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    const block = await screen.findByTestId('bank-transfer-bulk');
    expect(block).toHaveTextContent('Geld zwischen Ihren eigenen Konten.');
    expect(screen.getAllByText(/bitte prüfen\)/u)).toHaveLength(1);
    await user.click(within(block).getByRole('button', { name: 'Eindeutige Umbuchungen buchen (3)' }));
    const done = await screen.findByTestId('bank-transfer-done');
    expect(done).toHaveTextContent('1 Umbuchung gebucht.');
    expect(done).toHaveTextContent('1 mit einem Entwurf verknüpft, der noch zu buchen ist.');
    expect(done).toHaveTextContent(/1 Umbuchung blieb offen: .*Umsatzsteuer/u);
    expect(api.callsTo('POST /api/commands/bank_transaction.book_transfer_proposals')[0]?.body).toEqual({ ids: ['tx-1', 'tx-2', 'tx-3'] });
  });

  it('shows the rows but no button to a person who cannot post', async () => {
    server({ scopes: SCOPES.filter((scope) => scope !== 'ledger:post') });
    renderApp('/bank');
    await screen.findByTestId('bank-transfer-proposal');
    expect(screen.queryByTestId('bank-transfer-bulk')).toBeNull();
  });

  it('asks nothing without the right to read the books', async () => {
    const api = server({ scopes: SCOPES.filter((scope) => scope !== 'ledger:read') });
    renderApp('/bank');
    await screen.findByTestId('bank-tx-list');
    expect(api.callsTo('POST /api/commands/bank_transaction.transfer_proposals')).toHaveLength(0);
  });
});

describe('the panel', () => {
  it.each<[Kind, boolean, string, string]>([
    ['account', false, 'Als Umbuchung auf „Sparkonto“ buchen', 'ist nicht da. Kommt sie später'],
    ['transaction', true, 'Als Umbuchung von „Sparkonto“ buchen', 'ist auch offen'],
    ['entry', false, 'Mit vorhandener Umbuchung verknüpfen', 'gibt es schon'],
  ])('offers kind %s first and books it with one click', async (kind, credit, label, hint) => {
    const api = server({ kind, credit });
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const row = await screen.findByRole('group', { name: 'Schnell buchen' });
    const buttons = within(row).getAllByRole('button');
    expect(buttons[0]).toHaveTextContent(label);
    expect(buttons[0]).toHaveClass('btn-primary');
    expect(within(row).getByTestId('quick-private')).not.toHaveClass('btn-primary');
    expect(screen.getByTestId('transfer-hint')).toHaveTextContent(hint);
    await user.click(buttons[0] as HTMLElement);
    expect(await screen.findByTestId(kind === 'entry' ? 'linked-message' : 'created-message')).toHaveTextContent(kind === 'entry' ? 'mit Buchung 42 verknüpft' : 'Nr. 42');
    expect(api.callsTo('POST /api/commands/bank_transaction.book_transfer_proposals')[0]?.body).toEqual({ ids: ['tx-1'] });
    expect(screen.queryByTestId('quick-actions')).toBeNull();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Verknüpfte Buchungen' })).toHaveFocus());
  });

  it('shows the draft to post when the existing entry is one', async () => {
    server({ kind: 'entry', posted: false });
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByTestId('quick-own-transfer'));
    const draft = await screen.findByTestId('draft-entry');
    await waitFor(() => expect(within(draft).getByTestId('post-entry')).toHaveFocus());
  });

  it('asks to check a proposal that is not clear', async () => {
    server({ clear: false });
    renderApp('/bank?tx=tx-1');
    expect(await screen.findByTestId('transfer-hint')).toHaveTextContent('Bitte prüfen, das ist nicht eindeutig');
    expect(screen.getByTestId('quick-own-transfer')).toBeEnabled();
  });

  it('says why it was refused and leaves the movement open', async () => {
    server({ refuse: true });
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByTestId('quick-own-transfer'));
    expect(await screen.findByTestId('transfer-refused')).toHaveTextContent('Umsatzsteuer');
    expect(screen.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'open');
    expect(screen.getByTestId('quick-own-transfer')).toBeEnabled();
  });

  it('has no transfer button for a person who cannot post', async () => {
    server({ scopes: SCOPES.filter((scope) => scope !== 'ledger:post') });
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('quick-actions');
    expect(screen.queryByTestId('quick-own-transfer')).toBeNull();
    expect(screen.queryByTestId('transfer-hint')).toBeNull();
  });
});

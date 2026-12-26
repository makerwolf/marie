import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

/** The clearest proposals booked by themselves (ADR-0020, amendment of 2026-12-20): the switch, the mark, the filter, the note. */
const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };
const SUMMARY = { bankAccountId: 'ba-1', openCredits: { count: 1, sum: 0 }, openDebits: { count: 0, sum: 0 }, draftedCredits: { count: 0, sum: 0 }, draftedDebits: { count: 0, sum: 0 }, firstBookingDate: null, lastBookingDate: null };
const link = (over: Record<string, unknown> = {}) => ({ entryId: 'e-1', entryStatus: 'posted', amount: 12_000, invoice: null, receiptId: 'r-1', documents: [{ kind: 'receipt', id: 'r-1', documentNumber: 'ER-1', supplierName: 'Papier' }], automatic: true, createdAt: '2026-03-06T08:00:00.000Z', createdBy: { type: 'user', id: 'u1' }, ...over });
const transaction = (id: string, over: Record<string, unknown> = {}) => ({
  id, bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: 12_000, links: [], automatic: false, bookingDate: '2026-03-05', valueDate: '2026-03-05', amount: 12_000, currency: 'EUR',
  counterpartyName: 'Erika Beispiel', counterpartyIban: null, remittance: 'RE-2026-0001', endToEndId: null, bankReference: id, details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-03-06T08:00:00.000Z', ...over,
});
const proposal = (clear: boolean) => ({
  bankAccountId: 'ba-1', bookingDate: '2026-03-05', currency: 'EUR', transactionId: 'tx-1', openAmount: 12_000, counterpartyName: 'Erika Beispiel', clear, kind: 'document',
  suggestion: { kind: 'invoice', id: 'inv-1', number: 'RE-2026-0001', name: 'Erika Beispiel', openAmount: 12_000, currency: 'EUR', date: '2026-03-01', step: 1, reasons: [{ code: 'number_in_remittance', number: 'RE-2026-0001' }], strong: true },
});
const setting = (on: boolean, transfers = false) => ({ autoBookClear: on, autoBookTransfers: transfers, changedAt: null, changedBy: null });

function routes(overrides: Record<string, Handler> = {}, scopes = SCOPES) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction('tx-1')], nextAfterId: null, accounts: [SUMMARY] }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals: [], capped: false }),
    'POST /api/commands/bank_settings.get': () => ok(setting(false)),
    ...overrides,
  });
}

describe('the setting "Eindeutige Zuordnungen automatisch buchen"', () => {
  it('is off, explains what counts as clear, and is switched on with one click', async () => {
    let on = false;
    const api = mockApi(
      routes({
        'POST /api/commands/bank_settings.get': () => ok(setting(on)),
        'POST /api/commands/bank_settings.set': (call) => {
          on = (call.body as { autoBookClear: boolean }).autoBookClear;
          return ok({ ...setting(on), previous: !on });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/bank-accounts');
    const section = await screen.findByTestId('auto-book-setting');
    const toggle = within(section).getByRole('checkbox', { name: /^Eindeutige Zuordnungen automatisch buchen/u });
    expect(toggle).not.toBeChecked();
    expect(section).toHaveTextContent('Die Nummer des Belegs oder der Rechnung steht im Text der Bewegung');
    expect(section).toHaveTextContent('„bereit“ markiert');
    expect(section).toHaveTextContent('stornieren');
    expect(section).toHaveTextContent('Der Schalter ist aus, bis Sie ihn einschalten.');
    await user.click(toggle);
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_settings.set')[0]?.body).toEqual({ autoBookClear: true }));
    await waitFor(() => expect(within(screen.getByTestId('auto-book-setting')).getByTestId('auto-book-switch')).toBeChecked());
  });

  it('has a second switch for transfers that sends only its own field (ADR-0076)', async () => {
    let transfers = false;
    const api = mockApi(
      routes({
        'POST /api/commands/bank_settings.get': () => ok(setting(false, transfers)),
        'POST /api/commands/bank_settings.set': (call) => {
          transfers = (call.body as { autoBookTransfers: boolean }).autoBookTransfers;
          return ok({ ...setting(false, transfers), previous: false });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/bank-accounts');
    const toggle = await screen.findByRole('checkbox', { name: /^Umbuchungen zwischen eigenen Konten automatisch buchen/u });
    expect(toggle).not.toBeChecked();
    expect(screen.getByTestId('auto-book-setting')).toHaveTextContent('Beim ersten Mal werden auch ältere offene Umbuchungen gebucht.');
    await user.click(toggle);
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_settings.set')[0]?.body).toEqual({ autoBookTransfers: true }));
    await waitFor(() => expect(toggle).toBeChecked());
    expect(screen.getByTestId('auto-book-switch')).not.toBeChecked();
  });

  it('is shown but not changeable without the right to write bank bookings', async () => {
    mockApi(routes({}, SCOPES.filter((scope) => scope !== 'bank:write')));
    renderApp('/settings/bank-accounts');
    const section = await screen.findByTestId('auto-book-setting');
    for (const box of within(section).getAllByRole('checkbox')) expect(box).toBeDisabled();
  });
});

describe('the list of the bank page', () => {
  it('marks a transaction the rule booked and filters for them', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes({
        'POST /api/commands/bank_transaction.list': (call) => {
          const body = call.body as Record<string, unknown>;
          return ok({ transactions: body['automatic'] === true ? [transaction('tx-2', { state: 'matched', automatic: true, links: [link()] })] : [transaction('tx-1'), transaction('tx-2', { state: 'matched', automatic: true, links: [link()] })], nextAfterId: null, accounts: [SUMMARY] });
        },
      }),
    );
    renderApp('/bank?state=all');
    const list = await screen.findByTestId('bank-tx-list');
    await waitFor(() => expect(within(list).getAllByRole('link')).toHaveLength(2));
    expect(within(list).getAllByTestId('bank-automatic-mark')).toHaveLength(1);
    expect(within(list).getAllByTestId('bank-automatic-mark')[0]).toHaveTextContent('Automatisch gebucht');
    await user.click(screen.getByRole('button', { name: /^Filter( ·|$)/u }));
    await user.click(screen.getByTestId('automatic-filter'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.list').some((call) => (call.body as Record<string, unknown>)['automatic'] === true)).toBe(true));
    await waitFor(() => expect(within(screen.getByTestId('bank-tx-list')).getAllByRole('link')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Filter entfernen: Automatisch gebucht' })).toBeInTheDocument();
  });

  it('names the automatic booking at the linked entry, with the way to reverse it', async () => {
    mockApi(routes({ 'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction('tx-2', { state: 'matched', automatic: true, links: [link()] }) }) }));
    renderApp('/bank?tx=tx-2');
    const note = await screen.findByTestId('tx-link-automatic');
    expect(note).toHaveTextContent('MARIE hat diese Bewegung nach Ihrer Einstellung selbst zugeordnet und gebucht.');
    expect(within(note).getByRole('link', { name: /stornieren/u })).toHaveAttribute('href', '/journal/e-1');
  });

  it('points to the setting in one quiet line while it is off and a shown proposal is clear', async () => {
    mockApi(routes({ 'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals: [proposal(true)], capped: false }) }));
    renderApp('/bank');
    const note = await screen.findByTestId('auto-book-note');
    expect(note).toHaveTextContent('Solche eindeutigen Zuordnungen kann MARIE auch selbst buchen.');
    expect(within(note).getByRole('link', { name: 'Einstellung öffnen' })).toHaveAttribute('href', expect.stringContaining('/settings/bank-accounts'));
  });

  it('shows no such line when it is on, or when no shown proposal is clear', async () => {
    mockApi(routes({ 'POST /api/commands/bank_settings.get': () => ok(setting(true)), 'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals: [proposal(true)], capped: false }) }));
    const first = renderApp('/bank');
    await screen.findByTestId('bank-strong-proposal');
    expect(screen.queryByTestId('auto-book-note')).not.toBeInTheDocument();
    first.unmount();
    mockApi(routes({ 'POST /api/commands/bank_transaction.strong_proposals': () => ok({ proposals: [proposal(false)], capped: false }) }));
    renderApp('/bank');
    await screen.findByTestId('bank-strong-proposal');
    expect(screen.queryByTestId('auto-book-note')).not.toBeInTheDocument();
  });
});

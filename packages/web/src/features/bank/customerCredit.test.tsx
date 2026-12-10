import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { matchedInvoiceIds } from './CustomerCredit';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1', bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 12_000, openAmount: 5000,
    links: [{ entryId: 'e-1', entryStatus: 'posted', amount: 12_000, invoice: { id: 'inv-1', number: '2026-0001' }, receiptId: null, createdAt: '2026-03-06T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }],
    bookingDate: '2026-03-05', valueDate: '2026-03-05', amount: 17_000, currency: 'EUR', counterpartyName: 'Moser GmbH', counterpartyIban: null, remittance: 'RE 2026-0001', endToEndId: null, bankReference: null,
    details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-03-06T08:00:00.000Z', ...overrides,
  };
}

const INVOICE = { id: 'inv-1', kind: 'regular', contactId: 'c-1', contactName: 'Moser GmbH', language: 'en', lines: [{ accountId: 'a-inc', taxCodeKey: 'AT:vat.reduced_10' }] };

function routes(tx: Record<string, unknown>, extra: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [tx], nextAfterId: null, accounts: [] }),
    'POST /api/commands/bank_transaction.get': () => ok({ transaction: tx }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 5000, suggestions: [] }),
    'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
    'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
    'POST /api/commands/invoice.get': () => ok({ document: INVOICE, issues: [], numberToBe: null, advancePlan: null }),
    'POST /api/commands/contact.list': () => ok({ contacts: [{ id: 'c-1', name: 'Moser GmbH', vatId: null, city: 'Linz', email: null }, { id: 'c-2', name: 'Anderer GmbH', vatId: null, city: 'Wien', email: null }], next: null }),
    'POST /api/commands/account.list': () =>
      ok({ accounts: [{ id: 'a-inc', key: 'income', name: 'Erlöse', kind: 'income', defaultTaxCode: 'AT:vat.standard' }, { id: 'a-exp', key: 'expense', name: 'Aufwand', kind: 'expense', defaultTaxCode: null }] }),
    'POST /api/commands/tax_code.list': () =>
      ok({ codes: [{ key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', direction: 'output', labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }, { key: 'AT:vat.reduced_10', rateBp: 1000, category: 'taxable', direction: 'output', labels: { 'de-AT': '10 % ermäßigt', en: '10% reduced' } }, { key: 'AT:input', rateBp: 2000, category: 'taxable', direction: 'input', labels: { 'de-AT': 'Vorsteuer 20 %', en: 'Input 20%' } }] }),
    ...extra,
  });
}

describe('matchedInvoiceIds', () => {
  it('lists each matched invoice once and leaves out reversed links', () => {
    const link = (invoiceId: string | null, entryStatus: string) => ({ entryStatus, invoice: invoiceId === null ? null : { id: invoiceId, number: null } });
    expect(matchedInvoiceIds({ links: [link('a', 'posted'), link('a', 'draft'), link('b', 'reversed'), link(null, 'posted')] } as never)).toEqual(['a']);
  });
});

describe('"Guthaben des Kunden" on the bank page', () => {
  it('creates the draft of an advance invoice over the rest, with the customer and the tax code of the matched invoice', async () => {
    const created: Record<string, unknown>[] = [];
    const api = mockApi(
      routes(transaction(), {
        'POST /api/commands/invoice.draft.create': (call) => {
          created.push(call.body);
          return ok({ id: 'inv-9' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const section = await screen.findByTestId('customer-credit');
    await user.click(within(section).getByTestId('customer-credit-open'));
    const dialog = await screen.findByTestId('customer-credit-dialog');
    expect(dialog).toHaveTextContent('Sie stellen eine Anzahlungsrechnung über 50,00');
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Kunde' })).toHaveValue('Moser GmbH'));
    await waitFor(() => expect(within(dialog).getByLabelText('Steuercode')).toHaveValue('AT:vat.reduced_10'));
    expect(within(dialog).getByLabelText('Kategorie')).toHaveValue('a-inc');
    // Only income accounts and output-side codes are offered.
    expect(within(within(dialog).getByLabelText('Kategorie')).queryByRole('option', { name: 'Aufwand' })).toBeNull();
    expect(within(within(dialog).getByLabelText('Steuercode')).queryByRole('option', { name: 'Vorsteuer 20 %' })).toBeNull();
    await user.click(within(dialog).getByTestId('customer-credit-confirm'));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toEqual({
      contactId: 'c-1',
      kind: 'advance',
      noSupplyTimeAgreed: true,
      priceMode: 'gross',
      language: 'en',
      lines: [{ description: 'Credit from overpayment', unitPrice: 5000, accountId: 'a-inc', taxCodeKey: 'AT:vat.reduced_10' }],
    });
    await waitFor(() => expect(api.callsTo('POST /api/commands/invoice.get').some((call) => call.body.id === 'inv-9')).toBe(true));
  });

  it('is offered on a transaction with nothing matched yet, asks for the customer and sends none of the optional fields unchosen', async () => {
    const created: Record<string, unknown>[] = [];
    mockApi(
      routes(transaction({ links: [], matchedAmount: 0, openAmount: 17_000 }), {
        'POST /api/commands/invoice.draft.create': (call) => {
          created.push(call.body);
          return ok({ id: 'inv-9' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByTestId('customer-credit-open'));
    const dialog = await screen.findByTestId('customer-credit-dialog');
    const confirm = within(dialog).getByTestId('customer-credit-confirm');
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByRole('combobox', { name: 'Kunde' }));
    await user.click(await screen.findByRole('option', { name: /Anderer GmbH/u }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toEqual({ contactId: 'c-2', kind: 'advance', noSupplyTimeAgreed: true, priceMode: 'gross', lines: [{ description: 'Guthaben aus Überzahlung', unitPrice: 17_000 }] });
  });

  it('is not offered on a debit or when nothing is left', async () => {
    mockApi(routes(transaction({ amount: -5000, openAmount: -5000, links: [], matchedAmount: 0 })));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('transaction-detail');
    await screen.findByTestId('book-without-toggle');
    expect(screen.queryByTestId('customer-credit')).toBeNull();
  });
});

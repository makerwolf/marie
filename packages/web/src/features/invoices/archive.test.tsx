import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const ROW = (overrides: Record<string, unknown> = {}) => ({
  id: 'ar-1', number: 'RE-2019-0007', sourceType: 'RE', contactId: 'c-1', contactName: 'Muster GmbH', customerName: 'Muster Handels GmbH',
  issueDate: '2024-03-01', dueDate: null, currency: 'EUR', netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000, fileId: null, ...overrides,
});

const ARCHIVED = {
  invoice: { ...ROW(), serviceFrom: '2024-02-01', serviceTo: '2024-02-28', buyerAddress: 'Muster Handels GmbH\nBeispielgasse 3', headerText: 'Vielen Dank', footerText: null, lines: [{ description: 'Fotoshooting', net: 10_000, tax: 2000, rateBp: 2000 }] },
  entries: [{ id: 'e-7', date: '2024-03-10', sequenceNo: 12, amount: 12_000 }],
};

const list = (rows: readonly Record<string, unknown>[]): Handler => () => ok({ invoices: rows, total: rows.length, nextAfterId: null });

const routes = (extra: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
    'POST /api/commands/archived_invoice.list': list([ROW(), ROW({ id: 'ar-2', number: null, sourceType: 'AR', contactId: null, contactName: null, customerName: 'Anna Alt', grossTotal: null, currency: null }), ROW({ id: 'ar-3', number: 'RE-2019-0009', sourceType: 'XY' })]),
    'POST /api/commands/archived_invoice.get': () => ok(ARCHIVED),
    ...extra,
  });

describe('the invoice archive', () => {
  it('has a tab after "Alle", with rows, the word of the type and no filters the archive does not have', async () => {
    mockApi(routes());
    renderApp('/invoices?tab=archive');
    const table = await screen.findByTestId('archive-table');
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs.slice(-2)).toEqual(['Alle', 'Archiv']);
    expect(within(table).getByRole('link', { name: 'RE-2019-0007' })).toHaveAttribute('href', '/invoices/archive/ar-1');
    expect(within(table).getByRole('link', { name: 'ohne Nummer' })).toBeInTheDocument();
    expect(within(table).getByText('Anna Alt')).toBeInTheDocument();
    expect(within(table).getAllByTestId('archive-type').map((mark) => mark.textContent)).toEqual(['Anzahlungsrechnung', 'XY']);
    await userEvent.setup().click(screen.getByTestId('filter-button'));
    expect(screen.queryByLabelText('Art der Rechnung')).not.toBeInTheDocument();
    expect(screen.queryByText('Zahlungsdatum')).not.toBeInTheDocument();
  });

  it('sends search, period and amount, and no other date', async () => {
    const api = mockApi(routes());
    renderApp('/invoices?tab=archive&q=Muster&period=2024-03&date=payment&min=5000');
    await screen.findByTestId('archive-table');
    await waitFor(() =>
      expect(api.callsTo('POST /api/commands/archived_invoice.list').map((call) => call.body)).toContainEqual({ search: 'Muster', from: '2024-03-01', to: '2024-03-31', amountFrom: 5000, limit: 100, sort: 'date', order: 'newest' }),
    );
    expect(api.callsTo('POST /api/commands/invoice.list')).toHaveLength(0);
  });

  it('is not offered without archived invoices', async () => {
    mockApi(routes({ 'POST /api/commands/archived_invoice.list': list([]) }));
    renderApp('/invoices');
    await screen.findByRole('tab', { name: 'Alle' });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Archiv' })).not.toBeInTheDocument());
  });

  it('says on another tab that a search has hits there, and the link keeps search, period and amount', async () => {
    mockApi(routes());
    renderApp('/invoices?tab=paid&q=Muster&period=2024-03&min=5000');
    const note = await screen.findByTestId('archive-hits');
    const link = within(note).getByRole('link', { name: '3 Treffer im Archiv der abgeschlossenen Jahre' });
    const href = new URL(link.getAttribute('href') as string, 'http://localhost');
    expect(href.pathname).toBe('/invoices');
    expect(Object.fromEntries(href.searchParams)).toEqual({ tab: 'archive', q: 'Muster', period: '2024-03', min: '5000' });
  });

  it('says nothing without a search', async () => {
    mockApi(routes());
    renderApp('/invoices?tab=all');
    await screen.findByRole('tab', { name: 'Archiv' });
    expect(screen.queryByTestId('archive-hits')).not.toBeInTheDocument();
  });

  it('shows one invoice with its values, lines and the entries of its payments, and says when there is no PDF', async () => {
    mockApi(routes());
    renderApp('/invoices/archive/ar-1');
    expect(await screen.findByRole('heading', { name: 'RE-2019-0007', level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('archive-note')).toHaveTextContent('nur zum Nachschlagen');
    expect(screen.getByRole('link', { name: 'Muster GmbH' })).toHaveAttribute('href', '/contacts/c-1');
    expect(screen.getByTestId('buyer-address')).toHaveTextContent('Beispielgasse 3');
    expect(within(screen.getByTestId('archive-lines')).getByText('Fotoshooting')).toBeInTheDocument();
    expect(screen.getByTestId('archive-gross')).toHaveTextContent('120,00');
    expect(within(screen.getByTestId('archive-entries')).getByRole('link')).toHaveAttribute('href', '/journal/e-7');
    expect(screen.getByTestId('archive-no-pdf')).toBeInTheDocument();
    expect(screen.queryByTestId('download-pdf')).not.toBeInTheDocument();
  });

  it('offers the download when there is a PDF', async () => {
    mockApi(
      routes({
        'POST /api/commands/archived_invoice.get': () => ok({ ...ARCHIVED, invoice: { ...ARCHIVED.invoice, fileId: 'file-7' } }),
        'GET /api/files/file-7': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      }),
    );
    renderApp('/invoices/archive/ar-1');
    expect(await screen.findByTestId('download-pdf')).toBeInTheDocument();
  });

  it('is linked from the entry of a payment', async () => {
    mockApi(
      routes({
        'POST /api/commands/journal.get': () => ok(ENTRY),
        'POST /api/commands/journal.documents': () => ok({ settlement: false, invoices: [], receipts: [], bankTransactions: [], movements: [], archivedInvoices: [{ id: 'ar-1', number: 'RE-2019-0007', customerName: 'Muster Handels GmbH', grossTotal: 12_000, currency: 'EUR' }] }),
        'POST /api/commands/inquiry.for_subjects': () => ok({ subjects: [] }),
      }),
    );
    renderApp('/journal/e-1');
    expect(await screen.findByTestId('entry-archive-link')).toHaveAttribute('href', '/invoices/archive/ar-1');
  });
});

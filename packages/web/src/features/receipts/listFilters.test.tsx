import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PERIOD, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const receipt = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, origin: 'capture', kind: 'invoice', direction: 'expense', status: 'booked', supplierName: `Lieferant ${id}`, supplierVatId: null, documentNumber: `R-${id}`, issueDate: '2026-03-10',
  serviceDateFrom: null, serviceDateTo: '2026-03-08', dueDate: null, currency: 'EUR', netTotal: 4000, taxTotal: 800, grossTotal: 4800, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null,
  createdAt: '2026-03-10T10:00:00Z', createdBy: { type: 'user', id: 'u-1' }, journalEntryId: null, fx: null, fileName: null, fileMimeType: 'application/pdf', series: null, ...overrides,
});

const routes = (list: (body: any) => unknown, overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: ['receipts:read', 'receipts:write', 'ledger:read'] })),
    'POST /api/commands/receipt.list': (call) => ok(list(call.body)),
    ...overrides,
  });

const page = (receipts: unknown[], extra: Record<string, unknown> = {}) => ({ receipts, nextAfterId: null, withoutDate: 0, withoutAmount: 0, ...extra });

describe('the receipt list filters (ADR-0053)', () => {
  it('sends what the address holds: period, second date, amount, direction and the order by date', async () => {
    const api = mockApi(routes(() => page([receipt('1')])));
    renderApp('/receipts?status=booked&period=2026-03&date=payment&min=1000&max=5000&dir=income');
    await screen.findByText('Lieferant 1');
    const body = api.callsTo('POST /api/commands/receipt.list').at(-1)?.body;
    expect(body).toMatchObject({ status: 'booked', order: 'newest', from: '2026-03-01', to: '2026-03-31', dateField: 'payment', amountFrom: 1000, amountTo: 5000, direction: 'income' });
    expect(body.missing).toBeUndefined();
  });

  it('still reads the old address key `direction`', async () => {
    const api = mockApi(routes(() => page([receipt('1')])));
    renderApp('/receipts?direction=income');
    await screen.findByText('Lieferant 1');
    expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body).toMatchObject({ direction: 'income' });
  });

  it('removes a chip from the address and keeps the tab and the other filters', async () => {
    const user = userEvent.setup();
    const { history } = (mockApi(routes(() => page([receipt('1')]))), renderApp('/receipts?status=booked&period=2026-03&min=1000'));
    const chips = await screen.findByTestId('list-filter-chips');
    await user.click(within(chips).getByRole('button', { name: /Betrag|ab 10,00|10,00/u }));
    await waitFor(() => expect(history.location.search).not.toContain('min='));
    expect(history.location.search).toContain('status=booked');
    expect(history.location.search).toContain('period=2026-03');
  });

  it('says what dropped out, and "anzeigen" puts `missing` in the address; its chip takes it back', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes((body) => (body.missing === 'date' ? page([receipt('9', { issueDate: null })]) : page([receipt('1')], { withoutDate: 3, withoutAmount: 2 }))));
    const { history } = renderApp('/receipts?status=booked&period=this-year');
    expect(await screen.findByText(/3 Belege ohne Belegdatum/u)).toBeInTheDocument();
    expect(screen.getByText(/2 Belege ohne Betrag/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /3 Belege ohne Belegdatum anzeigen/u }));
    await waitFor(() => expect(history.location.search).toContain('missing=date'));
    await screen.findByText('Lieferant 9');
    expect(api.callsTo('POST /api/commands/receipt.list').at(-1)?.body).toMatchObject({ missing: 'date' });
    expect(screen.queryByTestId('dropped-notice')).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId('list-filter-chips')).getByRole('button', { name: /Ohne Datum/u }));
    await waitFor(() => expect(history.location.search).not.toContain('missing='));
  });

  it('names unpaid receipts under the payment date', async () => {
    mockApi(routes(() => page([receipt('1')], { withoutDate: 4 })));
    renderApp('/receipts?status=booked&period=2026-03&date=payment');
    expect(await screen.findByText(/4 Belege noch nicht bezahlt erfasst/u)).toBeInTheDocument();
  });

  it('shows the filtered empty state instead of the normal one, and clears the filters', async () => {
    const user = userEvent.setup();
    mockApi(routes(() => page([])));
    const { history } = renderApp('/receipts?status=booked&period=2026-03&min=100');
    const empty = await screen.findByTestId('filtered-empty');
    expect(screen.queryByTestId('receipts-empty')).not.toBeInTheDocument();
    await user.click(within(empty).getByRole('button'));
    await waitFor(() => expect(history.location.search).not.toContain('period='));
    expect(history.location.search).toContain('status=booked');
    expect(await screen.findByTestId('receipts-empty')).toBeInTheDocument();
  });

  it('keeps the filters in the links of the tabs, and a note when an amount meets a foreign currency', async () => {
    mockApi(routes(() => page([receipt('1', { currency: 'USD' })])));
    renderApp('/receipts?status=booked&period=2026-03&min=100');
    expect(await screen.findByTestId('filter-currency-note')).toBeInTheDocument();
    const href = screen.getByRole('tab', { name: 'Bereit' }).getAttribute('href') ?? '';
    expect(href).toContain('status=ready');
    expect(href).toContain('period=2026-03');
    expect(href).toContain('min=100');
  });

  it('shows the supply date in the row under that choice', async () => {
    mockApi(routes(() => page([receipt('1')]), { 'POST /api/commands/tax_profile.list': () => ok({ periods: [{ ...PERIOD, vatBasis: 'accrual' }] }) }));
    renderApp('/receipts?status=booked&period=2026-03&date=supply');
    const row = (await screen.findByText('Lieferant 1')).closest('a') as HTMLElement;
    await waitFor(() => expect(row).toHaveTextContent('08.03.2026'));
  });
});

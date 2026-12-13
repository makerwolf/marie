import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PERIOD, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const doc = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, type: 'invoice', status: 'issued', reopened: false, overdue: false, expired: false, number: `RE-${id}`, revision: 1, contactId: 'c-1', contactName: 'Muster GmbH', origin: 'marie', kind: 'regular',
  issueDate: '2026-03-10', dueDate: '2026-04-10', validUntil: null, currency: 'EUR', totals: { discountNet: 0, net: 5000, tax: 1000, gross: 6000, byRate: [] }, paidAmount: 0, openAmount: 6000, ...overrides,
});

const routes = (list: (body: any) => unknown, overrides: Record<string, Handler> = {}) =>
  signedInRoutes({ 'POST /api/commands/invoice.list': (call) => ok(list(call.body)), 'POST /api/commands/estimate.list': (call) => ok(list(call.body)), ...overrides });
const page = (documents: unknown[]) => ({ documents, nextAfterId: null });

describe('the invoice list filters (ADR-0053)', () => {
  it('the tab "Alle" sends no status and names the state of each row', async () => {
    const bodies: any[] = [];
    mockApi(routes((body) => (bodies.push(body), page([doc('1'), doc('2', { status: 'paid', openAmount: 0 }), doc('3', { status: 'draft', number: null })]))));
    renderApp('/invoices?tab=all');
    const table = await screen.findByTestId('invoice-table');
    expect(bodies[0]).not.toHaveProperty('status');
    const markers = within(table).getAllByTestId('status-marker').map((el) => el.getAttribute('data-status'));
    expect(markers).toEqual(['issued', 'paid', 'draft']);
    expect(screen.getAllByRole('tab').at(-1)?.textContent).toBe('Alle');
  });

  it('a state tab sends its status and shows no state label', async () => {
    const bodies: any[] = [];
    mockApi(routes((body) => (bodies.push(body), page([doc('1')]))));
    renderApp('/invoices');
    await screen.findByTestId('invoice-table');
    expect(bodies[0]).toMatchObject({ status: 'issued' });
    expect(screen.queryByTestId('status-marker')).not.toBeInTheDocument();
  });

  it('sends period, second date and amount from the address next to tab and search', async () => {
    const api = mockApi(routes(() => page([doc('1')])));
    renderApp('/invoices?tab=paid&q=Muster&period=2026-Q1&date=payment&min=5000');
    await screen.findByText('RE-1');
    await waitFor(() => expect(api.callsTo('POST /api/commands/invoice.list').at(-1)?.body).toMatchObject({ status: 'paid', search: 'Muster', from: '2026-01-01', to: '2026-03-31', dateField: 'payment', amountFrom: 5000 }));
  });

  it('removes a chip from the address and keeps tab and search', async () => {
    const user = userEvent.setup();
    mockApi(routes(() => page([doc('1')])));
    const { history } = renderApp('/invoices?tab=paid&q=Muster&period=2026-03&min=5000');
    const chips = await screen.findByTestId('list-filter-chips');
    await user.click(within(chips).getAllByRole('button')[0] as HTMLElement);
    await waitFor(() => expect(history.location.search).not.toMatch(/period=/u));
    expect(history.location.search).toContain('tab=paid');
    expect(history.location.search).toContain('q=Muster');
    expect(history.location.search).toContain('min=5000');
  });

  it('shows the filtered empty state, and the tab links keep the filters', async () => {
    const user = userEvent.setup();
    mockApi(routes(() => page([])));
    const { history } = renderApp('/invoices?period=2026-03&min=100');
    const empty = await screen.findByTestId('filtered-empty');
    expect(screen.queryByText('Keine offenen Rechnungen')).not.toBeInTheDocument();
    const href = screen.getByRole('tab', { name: 'Bezahlt' }).getAttribute('href') ?? '';
    expect(href).toContain('tab=paid');
    expect(href).toContain('period=2026-03');
    expect(href).toContain('min=100');
    await user.click(within(empty).getByRole('button'));
    await waitFor(() => expect(history.location.search).toBe(''));
    expect(await screen.findByText('Keine offenen Rechnungen')).toBeInTheDocument();
  });

  it('notes the currency of the rows when an amount is set', async () => {
    mockApi(routes(() => page([doc('1', { currency: 'USD' })])));
    renderApp('/invoices?min=100');
    expect(await screen.findByTestId('filter-currency-note')).toBeInTheDocument();
  });

  it('offers no direction and no records without a date', async () => {
    mockApi(routes(() => page([doc('1')])));
    renderApp('/invoices?dir=income&missing=date');
    await screen.findByText('RE-1');
    expect(screen.queryByTestId('list-filter-chips')?.querySelector('ul')).toBeNull();
    expect(screen.queryByTestId('dropped-notice')).not.toBeInTheDocument();
  });
});

describe('the estimate list filters (ADR-0053)', () => {
  it('sends period and amount, offers the estimate date and no second date', async () => {
    const api = mockApi(routes(() => page([doc('1', { type: 'estimate', number: 'AN-1' })]), { 'POST /api/commands/tax_profile.list': () => ok({ periods: [PERIOD] }) }));
    renderApp('/estimates?period=2026-03&date=payment&min=100&max=900');
    await screen.findByText('AN-1');
    const body = api.callsTo('POST /api/commands/estimate.list').at(-1)?.body;
    expect(body).toMatchObject({ status: 'issued', from: '2026-03-01', to: '2026-03-31', amountFrom: 100, amountTo: 900 });
    expect(body).not.toHaveProperty('dateField');
    expect(screen.getByLabelText('Zeitraum')).toBeInTheDocument();
  });

  it('keeps the filters in the tab links and clears them from the filtered empty state', async () => {
    const user = userEvent.setup();
    mockApi(routes(() => page([])));
    const { history } = renderApp('/estimates?period=2026-03&min=100');
    const empty = await screen.findByTestId('filtered-empty');
    const href = screen.getByRole('tab', { name: 'Angenommen' }).getAttribute('href') ?? '';
    expect(href).toContain('tab=accepted');
    expect(href).toContain('period=2026-03');
    await user.click(within(empty).getByRole('button'));
    await waitFor(() => expect(history.location.search).toBe(''));
  });

  it('removes a chip', async () => {
    const user = userEvent.setup();
    mockApi(routes(() => page([doc('1', { type: 'estimate', number: 'AN-1' })])));
    const { history } = renderApp('/estimates?tab=accepted&min=100');
    const chips = await screen.findByTestId('list-filter-chips');
    await user.click(within(chips).getAllByRole('button')[0] as HTMLElement);
    await waitFor(() => expect(history.location.search).not.toContain('min='));
    expect(history.location.search).toContain('tab=accepted');
  });
});

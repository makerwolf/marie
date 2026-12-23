import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
});

const doc = {
  id: 'i-1', type: 'invoice', status: 'issued', reopened: false, overdue: false, expired: false, number: 'RE-1', revision: 1, contactId: 'c-1', contactName: 'Muster GmbH', origin: 'marie', kind: 'regular',
  issueDate: '2026-03-10', dueDate: '2026-04-10', validUntil: null, currency: 'EUR', totals: { discountNet: 0, net: 5000, tax: 1000, gross: 6000, byRate: [] }, paidAmount: 0, openAmount: 6000,
};
const archived = { id: 'ar-1', number: 'RE-2019-0007', sourceType: 'RE', contactId: null, contactName: null, customerName: 'Anna Alt', issueDate: '2024-03-01', dueDate: null, currency: 'EUR', netTotal: 1000, taxTotal: 200, grossTotal: 1200, fileId: null, title: null };

const routes = (overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/invoice.list': () => ok({ documents: [doc], nextAfterId: null }),
    'POST /api/commands/estimate.list': () => ok({ documents: [{ ...doc, type: 'estimate', number: 'AN-1', validUntil: '2026-05-01' }], nextAfterId: null }),
    'POST /api/commands/archived_invoice.list': () => ok({ invoices: [archived], total: 1, nextAfterId: null }),
    ...overrides,
  });

/** The sort of the last request of the list itself (the archive's count asks with limit 1). */
const sent = (api: ReturnType<typeof mockApi>, command: string) => {
  const body = api.callsTo(`POST /api/commands/${command}`).map((call) => call.body as Record<string, unknown>).filter((entry) => entry['limit'] === 100).at(-1);
  return { sort: body?.['sort'], order: body?.['order'] };
};
const table = (testId: string) => within(screen.getByTestId(testId));
const header = (testId: string, name: string) => table(testId).getByRole('columnheader', { name });
const sortBy = (testId: string, name: string) => within(header(testId, name)).getByRole('button', { name });

describe('the sort buttons of the invoice list', () => {
  it('sorts by date, newest first, and keeps that out of the address', async () => {
    const api = mockApi(routes());
    const { history } = renderApp('/invoices');
    await screen.findByTestId('invoice-table');
    expect(sent(api, 'invoice.list')).toEqual({ sort: 'date', order: 'newest' });
    expect(header('invoice-table', 'Datum')).toHaveAttribute('aria-sort', 'descending');
    expect(header('invoice-table', 'Brutto')).toHaveAttribute('aria-sort', 'none');
    expect(sortBy('invoice-table', 'Datum')).not.toHaveAttribute('aria-pressed');
    expect(history.location.search).toBe('');
  });

  it('turns on a second click, keeps the focus, and survives tab, filter, search, kind and clear all', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const { history } = renderApp('/invoices?min=100&q=Muster');
    await screen.findByTestId('invoice-table');
    await user.click(sortBy('invoice-table', 'Offen'));
    await waitFor(() => expect(sent(api, 'invoice.list')).toEqual({ sort: 'open', order: 'newest' }));
    expect(sortBy('invoice-table', 'Offen')).toHaveFocus();
    await user.click(sortBy('invoice-table', 'Kunde'));
    await waitFor(() => expect(sent(api, 'invoice.list')).toEqual({ sort: 'name', order: 'oldest' }));
    await user.click(sortBy('invoice-table', 'Kunde'));
    await waitFor(() => expect(sent(api, 'invoice.list')).toEqual({ sort: 'name', order: 'newest' }));
    expect(header('invoice-table', 'Kunde')).toHaveAttribute('aria-sort', 'descending');
    const kept = () => {
      expect(history.location.search).toContain('sort=name');
      expect(history.location.search).toContain('order=desc');
    };
    kept();
    expect(history.location.search).toContain('min=100');
    await user.click(screen.getByRole('tab', { name: 'Bezahlt' }));
    await waitFor(() => expect(history.location.search).toContain('tab=paid'));
    kept();
    screen.getByRole('tab', { name: 'Bezahlt' }).focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(history.location.search).toContain('tab=settled'));
    kept();
    await user.click(screen.getByTestId('filter-button'));
    await user.selectOptions(screen.getByLabelText('Art'), 'final');
    await waitFor(() => expect(history.location.search).toContain('kind=final'));
    kept();
    await user.click(screen.getByRole('button', { name: 'Alle Filter entfernen' }));
    await waitFor(() => expect(history.location.search).not.toContain('min='));
    kept();
    await waitFor(() => expect(sent(api, 'invoice.list')).toEqual({ sort: 'name', order: 'newest' }));
  });

  it('sorts the archive by its columns and falls back to the date for one it does not have', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const { history } = renderApp('/invoices?tab=archive&sort=due');
    await screen.findByTestId('archive-table');
    expect(sent(api, 'archived_invoice.list')).toEqual({ sort: 'date', order: 'newest' });
    expect(header('archive-table', 'Datum')).toHaveAttribute('aria-sort', 'descending');
    expect(history.location.search).toContain('sort=due');
    await user.click(sortBy('archive-table', 'Nummer'));
    await waitFor(() => expect(sent(api, 'archived_invoice.list')).toEqual({ sort: 'number', order: 'oldest' }));
    await user.click(screen.getByRole('tab', { name: 'Alle' }));
    await screen.findByTestId('invoice-table');
    await waitFor(() => expect(sent(api, 'invoice.list')).toEqual({ sort: 'number', order: 'oldest' }));
  });
});

describe('the sort buttons of the estimate list', () => {
  it('sorts by the clicked column, turns it, and keeps it over a change of tab', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const { history } = renderApp('/estimates');
    await screen.findByTestId('estimate-table');
    expect(sent(api, 'estimate.list')).toEqual({ sort: 'date', order: 'newest' });
    await user.click(sortBy('estimate-table', 'Gültig bis'));
    await waitFor(() => expect(sent(api, 'estimate.list')).toEqual({ sort: 'validUntil', order: 'oldest' }));
    expect(sortBy('estimate-table', 'Gültig bis')).toHaveFocus();
    await user.click(sortBy('estimate-table', 'Gültig bis'));
    await waitFor(() => expect(sent(api, 'estimate.list')).toEqual({ sort: 'validUntil', order: 'newest' }));
    expect(header('estimate-table', 'Gültig bis')).toHaveAttribute('aria-sort', 'descending');
    await user.click(screen.getByRole('tab', { name: 'Angenommen' }));
    await waitFor(() => expect(history.location.search).toContain('tab=accepted'));
    expect(history.location.search).toContain('sort=validUntil');
    expect(history.location.search).toContain('order=desc');
  });
});

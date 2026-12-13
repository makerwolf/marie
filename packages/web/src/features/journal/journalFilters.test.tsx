import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const entry = (id: string) => ({
  id, entryDate: '2026-03-05', description: 'Büromaterial', sourceType: 'manual', status: 'posted', sequenceNo: 7, postedAt: '2026-03-05T08:00:00.000Z', reversesEntryId: null, reversedByEntryId: null,
  sourceId: null, debitTotals: [{ currency: 'EUR', amount: 4990 }],
});

function routes(entries: unknown[] = [entry('e-1')], overrides: Record<string, Handler> = {}) {
  return signedInRoutes({ 'POST /api/commands/journal.list': () => ok({ entries, nextAfterId: null }), ...overrides });
}
const calls = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/journal.list').map((call) => call.body as Record<string, unknown>);

describe('the filters of the journal', () => {
  it('sends the period and the amount from the address and keeps the order by date', async () => {
    const api = mockApi(routes());
    renderApp('/journal?period=2026-03&min=4000&max=5000');
    await screen.findByText('Büromaterial');
    expect(calls(api)[0]).toMatchObject({ order: 'date', from: '2026-03-01', to: '2026-03-31', amountFrom: 4000, amountTo: 5000 });
    expect(screen.getByLabelText('Zeitraum')).toHaveValue('month');
  });

  it('offers no direction and filters by "Dieses Jahr" from the bar into the address', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const view = renderApp('/journal');
    await screen.findByText('Büromaterial');
    expect(screen.queryByLabelText('Richtung')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Zeitraum'), 'thisYear');
    await waitFor(() => expect(view.history.location.search).toContain('period=this-year'));
    const year = new Date().getFullYear();
    await waitFor(() => expect(calls(api).some((body) => body['from'] === `${year}-01-01` && body['to'] === `${year}-12-31`)).toBe(true));
  });

  it('keeps the status of the address when a chip is removed', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    const second = renderApp('/journal?status=draft&min=100');
    await user.click(await screen.findByRole('button', { name: /Filter entfernen: ab/u }));
    await waitFor(() => expect(second.history.location.search).not.toContain('min='));
    expect(second.history.location.search).toContain('status=draft');
  });

  it('says the list is empty because of its filters, not that the journal is empty', async () => {
    mockApi(routes([]));
    renderApp('/journal?period=2026-03');
    expect(await screen.findByTestId('filtered-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('journal-empty')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('filtered-empty')).getByRole('button', { name: 'Alle Filter entfernen' })).toBeInTheDocument();
  });
});

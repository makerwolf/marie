import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const entry = {
  id: 'e-1', entryDate: '2026-03-05', description: 'Büromaterial', sourceType: 'manual', status: 'posted', sequenceNo: 7, postedAt: '2026-03-05T08:00:00.000Z', reversesEntryId: null, reversedByEntryId: null,
  sourceId: null, debitTotals: [{ currency: 'EUR', amount: 4990 }],
};
const routes = () => signedInRoutes({ 'POST /api/commands/journal.list': () => ok({ entries: [entry], nextAfterId: null }) });
const last = (api: ReturnType<typeof mockApi>) => {
  const body = api.callsTo('POST /api/commands/journal.list').map((call) => call.body as Record<string, unknown>).at(-1);
  return { sort: body?.['sort'], order: body?.['order'] };
};
const header = (name: string) => within(screen.getByRole('table')).getByRole('columnheader', { name });
const sortBy = (name: string) => within(header(name)).getByRole('button', { name });

describe('the sort buttons of the journal', () => {
  it('keeps the order by date as the default, without a sort', async () => {
    const api = mockApi(routes());
    renderApp('/journal');
    await screen.findByText('Büromaterial');
    expect(last(api)).toEqual({ sort: undefined, order: 'date' });
    expect(header('Datum')).toHaveAttribute('aria-sort', 'descending');
    expect(within(screen.getByRole('table')).getByRole('columnheader', { name: 'Status' })).not.toHaveAttribute('aria-sort');
  });

  it('sorts by the clicked column, turns it, and keeps the status and the filters', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const { history } = renderApp('/journal?min=100');
    await screen.findByText('Büromaterial');
    await user.selectOptions(screen.getByLabelText('Anzeigen'), 'posted');
    await screen.findByText('Büromaterial');
    await user.click(sortBy('Nr.'));
    await waitFor(() => expect(last(api)).toEqual({ sort: 'number', order: 'newest' }));
    expect(sortBy('Nr.')).toHaveFocus();
    await user.click(sortBy('Beschreibung'));
    await waitFor(() => expect(last(api)).toEqual({ sort: 'description', order: 'oldest' }));
    await user.click(sortBy('Beschreibung'));
    await waitFor(() => expect(last(api)).toEqual({ sort: 'description', order: 'newest' }));
    expect(header('Beschreibung')).toHaveAttribute('aria-sort', 'descending');
    expect(history.location.search).toContain('sort=description');
    expect(history.location.search).toContain('order=desc');
    expect(history.location.search).toContain('min=100');
    expect(screen.getByLabelText('Anzeigen')).toHaveValue('posted');
    expect(api.callsTo('POST /api/commands/journal.list').at(-1)?.body).toMatchObject({ status: 'posted', amountFrom: 100 });
    // the buttons above the rows (narrow screens) say the same
    const group = screen.getByTestId('journal-sort');
    expect(within(group).getByRole('button', { name: /Beschreibung: absteigend/u })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(group).getByRole('button', { name: 'Betrag' }));
    await waitFor(() => expect(last(api)).toEqual({ sort: 'amount', order: 'newest' }));
  });
});

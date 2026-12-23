import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const contact = { id: 'c-1', name: 'Muster GmbH', vatId: null, city: 'Wien', country: 'AT', isCustomer: true, isSupplier: false, archivedAt: null };
const routes = () => signedInRoutes({ 'POST /api/commands/contact.list': () => ok({ contacts: [contact], next: null }) });
const last = (api: ReturnType<typeof mockApi>) => {
  const body = api.callsTo('POST /api/commands/contact.list').map((call) => call.body as Record<string, unknown>).at(-1);
  return { sort: body?.['sort'], order: body?.['order'] };
};
const header = (name: string) => within(screen.getByTestId('contact-table')).getByRole('columnheader', { name });
const sortBy = (name: string) => within(header(name)).getByRole('button', { name });

describe('the sort buttons of the list of contacts', () => {
  it('sorts by name ascending, then by the clicked column, and keeps the view choices', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes());
    const { history } = renderApp('/contacts');
    await screen.findByTestId('contact-table');
    expect(last(api)).toEqual({ sort: 'name', order: 'oldest' });
    expect(header('Name')).toHaveAttribute('aria-sort', 'ascending');
    expect(history.location.search).toBe('');
    await user.click(screen.getByLabelText('Archivierte anzeigen'));
    await screen.findByTestId('contact-table');
    await user.click(sortBy('Ort'));
    await waitFor(() => expect(last(api)).toEqual({ sort: 'place', order: 'oldest' }));
    expect(sortBy('Ort')).toHaveFocus();
    await user.click(sortBy('Ort'));
    await waitFor(() => expect(last(api)).toEqual({ sort: 'place', order: 'newest' }));
    expect(history.location.search).toContain('sort=place');
    expect(history.location.search).toContain('order=desc');
    expect(screen.getByLabelText('Archivierte anzeigen')).toBeChecked();
    await user.click(sortBy('UID-Nummer'));
    await waitFor(() => expect(last(api)).toEqual({ sort: 'vatId', order: 'oldest' }));
  });
});

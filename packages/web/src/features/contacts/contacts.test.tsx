import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.localStorage.clear();
});

describe('the new contact form', () => {
  it('starts with business for the first contact and afterwards with what the person chose last', async () => {
    mockApi(signedInRoutes());
    const user = userEvent.setup();
    const first = renderApp('/contacts/new');
    expect(await screen.findByRole('radio', { name: 'Unternehmen' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Person' }));
    expect(screen.getByRole('radio', { name: 'Person' })).toBeChecked();
    first.unmount();

    renderApp('/contacts/new');
    expect(await screen.findByRole('radio', { name: 'Person' })).toBeChecked();
  });
});

describe('the default layout of a contact', () => {
  const LAYOUTS = (own: boolean) => ({
    layouts: [
      { builtIn: true, key: 'marie_standard', id: null, name: 'MARIE Standard', versionNo: null, isStandard: !own, logoFileId: null },
      ...(own ? [{ builtIn: false, key: null, id: 'l-1', name: 'Briefpapier', versionNo: 2, isStandard: true, logoFileId: null }, { builtIn: false, key: null, id: 'l-2', name: 'Schlicht', versionNo: 1, isStandard: false, logoFileId: null }] : []),
    ],
  });
  const CONTACT = (defaultLayoutRef: string | null) => ({ id: 'c-1', kind: 'company', isBusiness: true, name: 'Muster GmbH', addressLine1: 'Hauptstraße 1', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', email: null, phone: null, vatId: null, isCustomer: true, isSupplier: false, defaultPaymentDays: null, defaultLanguage: null, defaultLayoutRef, eInvoiceConsent: false, eInvoiceConsentDate: null, notes: null, archivedAt: null, createdAt: '', updatedAt: '' });
  const routes = (own: boolean, stored: string | null, saved: any[]) =>
    signedInRoutes({
      'POST /api/commands/layout.list': () => ok(LAYOUTS(own)),
      'POST /api/commands/contact.get': () => ok({ contact: CONTACT(stored), inUse: false }),
      'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
      'POST /api/commands/contact.update': (call) => {
        saved.push(call.body);
        return ok({ contact: CONTACT(call.body.defaultLayoutRef), hints: [] });
      },
    });

  it('is not shown while the organization has no own layout', async () => {
    mockApi(routes(false, null, []));
    renderApp('/contacts/c-1');
    await screen.findByLabelText('Name');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByLabelText('Layout für Belege an diesen Kontakt')).toBeNull();
  });

  it('offers the standard, MARIE Standard and the own layouts, shows the stored one and saves the choice', async () => {
    const saved: any[] = [];
    mockApi(routes(true, 'l-2', saved));
    const user = userEvent.setup();
    renderApp('/contacts/c-1');
    const select = await screen.findByLabelText('Layout für Belege an diesen Kontakt');
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Standard (Briefpapier)', 'MARIE Standard', 'Briefpapier', 'Schlicht']);
    expect(select).toHaveValue('l-2');
    await user.selectOptions(select, 'marie_standard');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(saved.at(-1)).toMatchObject({ id: 'c-1', defaultLayoutRef: 'marie_standard' }));
    await user.selectOptions(screen.getByLabelText('Layout für Belege an diesen Kontakt'), '');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(saved.at(-1)).toMatchObject({ defaultLayoutRef: null }));
  });

  it('shows the standard with a hint for a layout that was deleted and does not send it back', async () => {
    const saved: any[] = [];
    mockApi(routes(true, 'l-gone', saved));
    const user = userEvent.setup();
    renderApp('/contacts/c-1');
    const select = await screen.findByLabelText('Layout für Belege an diesen Kontakt');
    expect(select).toHaveValue('');
    expect(screen.getByText(/Das gewählte Layout wurde gelöscht/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(saved.at(-1)).toMatchObject({ defaultLayoutRef: null }));
  });
});

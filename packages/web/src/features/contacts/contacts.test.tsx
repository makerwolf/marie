import { act, screen, waitFor, within } from '@testing-library/react';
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

describe('going from one contact to another', () => {
  it('shows and saves the fields of the contact on the page, not those of the one before', async () => {
    const contact = (id: string, name: string) => ({ id, kind: 'company', isBusiness: true, name, addressLine1: null, addressLine2: null, postalCode: null, city: null, country: 'AT', email: null, phone: null, vatId: null, isCustomer: true, isSupplier: false, defaultPaymentDays: null, notes: null, customerNumber: null, defaultLayoutRef: null, archivedAt: null, eInvoiceAddress: null, eInvoiceAddressScheme: null, buyerReference: null });
    const contacts: Record<string, unknown> = { 'c-1': contact('c-1', 'Anfang GmbH'), 'c-2': contact('c-2', 'Berger KG') };
    const saved: any[] = [];
    mockApi(
      signedInRoutes({
        'POST /api/commands/layout.list': () => ok({ layouts: [] }),
        'POST /api/commands/contact.get': (call) => ok({ contact: contacts[call.body.id], inUse: false, persons: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/contact_person.list': () => ok({ persons: [] }),
        'POST /api/commands/contact.update': (call) => {
          saved.push(call.body);
          return ok({ contact: contacts[call.body.id], hints: [] });
        },
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/contacts/c-2');
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Berger KG'));
    // both are in the cache now, so nothing is loaded in between that would build the form anew
    act(() => history.push('/contacts/c-1'));
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Anfang GmbH'));
    act(() => history.push('/contacts/c-2'));
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Berger KG'));
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(saved.at(-1)).toMatchObject({ id: 'c-2', name: 'Berger KG' }));
  });
});

describe('contact persons and the e-invoice fields', () => {
  const CONTACT = { id: 'c-1', kind: 'company', isBusiness: true, name: 'Muster GmbH', addressLine1: null, addressLine2: null, postalCode: null, city: null, country: 'AT', email: null, phone: null, vatId: null, isCustomer: true, isSupplier: false, defaultPaymentDays: null, defaultLanguage: null, defaultLayoutRef: null, eInvoiceConsent: false, eInvoiceConsentDate: null, notes: null, eInvoiceAddress: null, eInvoiceAddressScheme: null, buyerReference: null, archivedAt: null, createdAt: '', updatedAt: '' };
  const PERSON = (extra: Record<string, unknown> = {}) => ({ id: 'p-1', contactId: 'c-1', name: 'Anna Berger', department: null, function: 'Einkauf', email: 'anna@muster.example', phone: null, forInvoices: true, forEstimates: false, notes: null, archivedAt: null, createdAt: '', updatedAt: '', ...extra });
  const routes = (persons: unknown[], sent: Array<{ command: string; body: any }>) => {
    const record = (command: string) => (call: { body: any }) => {
      sent.push({ command, body: call.body });
      return ok(command.startsWith('contact.') ? { contact: CONTACT, hints: [] } : { person: PERSON(), changedFields: [], id: 'p-1', contactId: 'c-1' });
    };
    return signedInRoutes({
      'POST /api/commands/layout.list': () => ok({ layouts: [] }),
      'POST /api/commands/contact.get': () => ok({ contact: CONTACT, inUse: false, persons: [] }),
      'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
      'POST /api/commands/contact_person.list': () => ok({ persons }),
      ...Object.fromEntries(['contact.update', 'contact_person.create', 'contact_person.update', 'contact_person.archive', 'contact_person.restore', 'contact_person.delete'].map((command) => [`POST /api/commands/${command}`, record(command)])),
    });
  };

  it('lists the persons, hides archived ones until asked, and archives and restores', async () => {
    const sent: Array<{ command: string; body: any }> = [];
    mockApi(routes([PERSON(), PERSON({ id: 'p-2', name: null, department: 'Buchhaltung', function: null, email: null, forInvoices: false, archivedAt: '2026-01-01T00:00:00Z' })], sent));
    const user = userEvent.setup();
    renderApp('/contacts/c-1');
    const list = await screen.findByTestId('contact-persons');
    expect(within(list).getByText('Anna Berger')).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: 'anna@muster.example' })).toHaveAttribute('href', 'mailto:anna@muster.example');
    expect(within(list).getByText('Standard für: Rechnungen')).toBeInTheDocument();
    expect(within(list).queryByText('Buchhaltung')).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Archivierte anzeigen' }));
    await user.click(within(list).getByRole('button', { name: 'Buchhaltung wiederherstellen' }));
    await user.click(within(list).getByRole('button', { name: 'Anna Berger archivieren' }));
    await waitFor(() => expect(sent).toEqual([{ command: 'contact_person.restore', body: { id: 'p-2' } }, { command: 'contact_person.archive', body: { id: 'p-1' } }]));
  });

  it('adds a person after asking for a name or a department, and edits one', async () => {
    const sent: Array<{ command: string; body: any }> = [];
    mockApi(routes([PERSON()], sent));
    const user = userEvent.setup();
    renderApp('/contacts/c-1');
    await user.click(await screen.findByRole('button', { name: 'Neue Ansprechperson' }));
    let dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(within(dialog).getByText('Geben Sie einen Namen oder eine Abteilung an.')).toBeInTheDocument();
    expect(sent).toEqual([]);
    await user.type(within(dialog).getByLabelText('Abteilung'), 'Buchhaltung');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Rechnungen' }));
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ command: 'contact_person.create', body: { contactId: 'c-1', name: null, department: 'Buchhaltung', forInvoices: true, forEstimates: false } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Anna Berger bearbeiten' }));
    dialog = screen.getByRole('dialog');
    const name = within(dialog).getByLabelText('Name');
    expect(name).toHaveValue('Anna Berger');
    await user.clear(name);
    await user.type(name, 'Anna Huber');
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ command: 'contact_person.update', body: { id: 'p-1', name: 'Anna Huber', function: 'Einkauf', forInvoices: true } }));
  });

  it('deletes a person only after the question', async () => {
    const sent: Array<{ command: string; body: any }> = [];
    mockApi(routes([PERSON()], sent));
    const user = userEvent.setup();
    renderApp('/contacts/c-1');
    await user.click(await screen.findByRole('button', { name: 'Anna Berger löschen' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abbrechen' }));
    expect(sent).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Anna Berger löschen' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Endgültig löschen' }));
    await waitFor(() => expect(sent).toEqual([{ command: 'contact_person.delete', body: { id: 'p-1' } }]));
  });

  it('saves the e-invoice address with its kind and the customer reference; without an address no kind is sent', async () => {
    const sent: Array<{ command: string; body: any }> = [];
    mockApi(routes([], sent));
    const user = userEvent.setup();
    renderApp('/contacts/c-1');
    const form = await screen.findByTestId('contact-form');
    const save = within(form).getByRole('button', { name: 'Speichern' });
    expect(within(form).getByLabelText('Art der Adresse')).toHaveValue('EM');
    await user.click(save);
    await waitFor(() => expect(sent.at(-1)?.body).toMatchObject({ eInvoiceAddress: null, eInvoiceAddressScheme: null, buyerReference: null }));
    await user.type(within(form).getByLabelText('Adresse für E-Rechnungen'), 'rechnung@muster.example');
    await user.type(within(form).getByLabelText('Referenz des Kunden'), 'KST 4711');
    await user.click(save);
    await waitFor(() => expect(sent.at(-1)?.body).toMatchObject({ eInvoiceAddress: 'rechnung@muster.example', eInvoiceAddressScheme: 'EM', buyerReference: 'KST 4711' }));
    await user.selectOptions(within(form).getByLabelText('Art der Adresse'), '0204');
    await user.click(save);
    await waitFor(() => expect(sent.at(-1)?.body).toMatchObject({ eInvoiceAddressScheme: '0204' }));
  });
});

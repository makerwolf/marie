import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const OWNER_SCOPES = ['invoices:read', 'invoices:write', 'invoices:issue', 'documents:send', 'mail_settings:read', 'mail_settings:write'];

const SETTINGS = (overrides: Record<string, unknown> = {}) => ({
  host: 'smtp.example.test', port: 587, security: 'starttls', username: 'maria', fromName: 'Muster Beratung', fromAddress: 'office@example.test', replyTo: null, bccSelf: false, passwordSet: true, configured: true, ...overrides,
});
const UNSET = SETTINGS({ host: '', username: null, fromName: '', fromAddress: '', passwordSet: false, configured: false });

describe('the mail settings screen', () => {
  const routes = (settings: Record<string, unknown>, extra: Record<string, Handler> = {}) =>
    signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: OWNER_SCOPES })), 'POST /api/commands/mail_settings.get': () => ok(settings), ...extra });

  it('is linked from the settings only with mail_settings:read', async () => {
    mockApi(routes(SETTINGS()));
    const { unmount } = renderApp('/settings');
    expect(await screen.findByTestId('mail-link')).toHaveAttribute('href', '/settings/mail');
    unmount();
    mockApi(signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['invoices:read'] })) }));
    renderApp('/settings');
    await screen.findByTestId('company-link');
    expect(screen.queryByTestId('mail-link')).not.toBeInTheDocument();
  });

  it('shows a stored password only as "Gespeichert", keeps it when saving, changes it and removes it', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes(SETTINGS(), { 'POST /api/commands/mail_settings.set': () => ok(SETTINGS()) }));
    renderApp('/settings/mail');
    const stored = await screen.findByTestId('mail-password-stored');
    expect(stored).toHaveTextContent('Gespeichert');
    expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Server')).toHaveValue('smtp.example.test');

    await user.click(screen.getByTestId('mail-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/mail_settings.set')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/mail_settings.set')[0]?.body).not.toHaveProperty('password');

    await user.click(screen.getByRole('button', { name: 'Passwort ändern' }));
    await user.type(screen.getByLabelText('Neues Passwort'), 'geheim-123');
    await user.click(screen.getByTestId('mail-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/mail_settings.set')).toHaveLength(2));
    expect(api.callsTo('POST /api/commands/mail_settings.set')[1]?.body).toMatchObject({ password: 'geheim-123', host: 'smtp.example.test', port: 587, security: 'starttls' });

    await user.click(await screen.findByRole('button', { name: 'Passwort entfernen' }));
    expect(screen.getByTestId('mail-password-stored')).toHaveTextContent('beim Speichern entfernt');
    await user.click(screen.getByTestId('mail-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/mail_settings.set')).toHaveLength(3));
    expect(api.callsTo('POST /api/commands/mail_settings.set')[2]?.body.password).toBeNull();
  });

  it('saves a new configuration, validates it, and sends a test mail to the signed-in address with success or the server text', async () => {
    const user = userEvent.setup();
    let configured = false;
    let testResult: { ok: boolean; error: string | null } = { ok: false, error: 'Authentication failed (535)' };
    const api = mockApi(
      routes(UNSET, {
        'POST /api/commands/mail_settings.get': () => ok(configured ? SETTINGS() : UNSET),
        'POST /api/commands/mail_settings.set': () => ((configured = true), ok(SETTINGS())),
        'POST /api/commands/mail_settings.test': () => ok(testResult),
      }),
    );
    renderApp('/settings/mail');
    await user.click(await screen.findByTestId('mail-save'));
    expect(screen.getAllByText('Bitte füllen Sie dieses Feld aus.').length).toBeGreaterThan(0);
    expect(api.callsTo('POST /api/commands/mail_settings.set')).toHaveLength(0);
    expect(screen.getByTestId('mail-test-send')).toBeDisabled();

    await user.type(screen.getByLabelText('Server'), 'smtp.example.test');
    await user.selectOptions(screen.getByLabelText('Verschlüsselung'), 'none');
    expect(screen.getAllByText(/nur localhost und 127\.0\.0\.1/u).length).toBeGreaterThan(0);
    await user.click(screen.getByTestId('mail-save'));
    expect(api.callsTo('POST /api/commands/mail_settings.set')).toHaveLength(0);
    await user.selectOptions(screen.getByLabelText('Verschlüsselung'), 'starttls');
    await user.type(screen.getByLabelText('Benutzername'), 'maria');
    await user.type(screen.getByLabelText('Passwort'), 'pw');
    await user.type(screen.getByLabelText('Absendername'), 'Muster Beratung');
    await user.type(screen.getByLabelText('Absenderadresse'), 'office@example.test');
    await user.click(screen.getByLabelText(/Blindkopie/u));
    await user.click(screen.getByTestId('mail-save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/mail_settings.set')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/mail_settings.set')[0]?.body).toEqual({
      host: 'smtp.example.test', port: 587, security: 'starttls', username: 'maria', password: 'pw', fromName: 'Muster Beratung', fromAddress: 'office@example.test', replyTo: null, bccSelf: true,
    });

    await waitFor(() => expect(screen.getByTestId('mail-test-send')).toBeEnabled());
    expect(screen.getByLabelText('Empfängeradresse')).toHaveValue('maria@example.test');
    await user.click(screen.getByTestId('mail-test-send'));
    expect(await screen.findByTestId('mail-test-error')).toHaveTextContent('Der Mailserver meldet: Authentication failed (535)');
    testResult = { ok: true, error: null };
    await user.click(screen.getByTestId('mail-test-send'));
    expect(await screen.findByTestId('mail-test-ok')).toHaveTextContent('maria@example.test');
    expect(api.callsTo('POST /api/commands/mail_settings.test')[1]?.body).toEqual({ to: 'maria@example.test' });
  });
});

const DOC = {
  id: 'est-1', type: 'estimate', deductions: [], deductedBy: [], creditLeft: null, advanceDeductions: [], status: 'issued', reopened: false, overdue: false, expired: false, number: 'AN-2026-0001', revision: 1, contactId: 'c-1', contactName: 'Muster GmbH', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26',
  dueDate: null, validUntil: '2026-12-26', currency: 'EUR', language: 'de-AT', priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null, totals: { discountNet: 0, net: 0, tax: 0, gross: 0, byRate: [] }, paidAmount: 0, openAmount: 0,
  lines: [], organizationSnapshot: null, contactSnapshot: null, taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: 'file-1', contentHash: 'abc', embeddedXml: null, xmlSkippedReason: null, issuedAt: '2026-11-26T10:00:00.000Z',
  payments: [], links: [], createdAt: '',
};
const DELIVERY = { id: 'd-1', sentAt: '2026-11-27T09:30:00.000Z', to: ['kunde@example.test'], cc: ['kopie@example.test'], subject: 'Angebot AN-2026-0001', revision: 1, actor: { type: 'user', id: 'u-1' } };
const WARNING = { id: 'estimate_expired@document', severity: 'warning', path: 'document', messageKey: 'estimate_expired', message: { 'de-AT': 'Das Angebot ist seit 2026-12-26 abgelaufen.', en: 'The estimate expired.' }, source: null };
const DEFAULTS = (overrides: Record<string, unknown> = {}) => ({ to: ['kunde@example.test'], cc: [], toSource: 'contact', choices: [], subject: 'Angebot AN-2026-0001', body: 'Guten Tag,\nanbei unser Angebot.', attachmentName: 'AN-2026-0001.pdf', warnings: [], mailConfigured: true, ...overrides });

describe('sending an issued document', () => {
  const routes = (state: { deliveries: unknown[]; defaults: Record<string, unknown> }, extra: Record<string, Handler> = {}, scopes = [...OWNER_SCOPES, 'estimates:read']) =>
    signedInRoutes({
      'GET /api/auth/session': () => ok(sessionView({ scopes })),
      'POST /api/commands/estimate.get': () => ok({ document: DOC, issues: [], numberToBe: null, deliveries: state.deliveries }),
      'POST /api/commands/document.send.defaults': () => ok(state.defaults),
      'GET /api/files/file-1': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      ...extra,
    });

  it('shows the empty state and the deliveries, and hides the button without documents:send', async () => {
    const { unmount } = (() => {
      mockApi(routes({ deliveries: [], defaults: DEFAULTS() }));
      return renderApp('/estimates/est-1');
    })();
    expect(await screen.findByTestId('deliveries-none')).toHaveTextContent('noch nicht per E-Mail versendet');
    unmount();
    mockApi(routes({ deliveries: [DELIVERY], defaults: DEFAULTS() }));
    const second = renderApp('/estimates/est-1');
    const table = await screen.findByTestId('deliveries');
    expect(table).toHaveTextContent('kunde@example.test');
    expect(table).toHaveTextContent('Kopie: kopie@example.test');
    expect(table).toHaveTextContent('Angebot AN-2026-0001');
    expect(table).toHaveTextContent('Sie');
    second.unmount();
    mockApi(routes({ deliveries: [], defaults: DEFAULTS() }, {}, ['estimates:read', 'invoices:read']));
    renderApp('/estimates/est-1');
    await screen.findByTestId('deliveries-none');
    expect(screen.queryByTestId('send-document')).not.toBeInTheDocument();
  });

  it('loads the defaults, validates the addresses, needs every warning ticked, sends, closes and refetches', async () => {
    const user = userEvent.setup();
    const state = { deliveries: [] as unknown[], defaults: DEFAULTS({ warnings: [WARNING] }) };
    const api = mockApi(routes(state, { 'POST /api/commands/document.send': () => ((state.deliveries = [DELIVERY]), ok({ deliveryId: 'd-1' })) }));
    renderApp('/estimates/est-1');
    await user.click(await screen.findByTestId('send-document'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('send-to')).toHaveValue('kunde@example.test');
    expect(within(dialog).getByTestId('send-subject')).toHaveValue('Angebot AN-2026-0001');
    expect(within(dialog).getByTestId('send-attachment')).toHaveTextContent('AN-2026-0001.pdf');
    // A quote does not "leave MARIE": that sentence is for invoices.
    expect(dialog).not.toHaveTextContent('aus MARIE hinausgegeben');
    const confirm = within(dialog).getByTestId('confirm-send');
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByLabelText('Das Angebot ist seit 2026-12-26 abgelaufen.'));
    expect(confirm).toBeEnabled();

    await user.clear(within(dialog).getByTestId('send-to'));
    await user.type(within(dialog).getByTestId('send-to'), 'kunde@example.test, kaputt');
    await user.click(confirm);
    expect(dialog).toHaveTextContent('Keine gültige E-Mail-Adresse: kaputt');
    expect(api.callsTo('POST /api/commands/document.send')).toHaveLength(0);

    await user.clear(within(dialog).getByTestId('send-to'));
    await user.type(within(dialog).getByTestId('send-to'), 'kunde@example.test, zweite@example.test');
    await user.type(within(dialog).getByTestId('send-cc'), 'kopie@example.test');
    await user.click(confirm);
    await waitFor(() => expect(api.callsTo('POST /api/commands/document.send')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/document.send')[0]?.body).toMatchObject({
      id: 'est-1', to: ['kunde@example.test', 'zweite@example.test'], cc: ['kopie@example.test'], subject: 'Angebot AN-2026-0001', acknowledgedWarnings: ['estimate_expired@document'],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByTestId('deliveries')).toHaveTextContent('kunde@example.test');
  });

  it('shows where the proposal came from and offers the addresses that are not used yet, for "An" and for "Kopie"', async () => {
    const user = userEvent.setup();
    const choice = (email: string, label: string, detail: string | null = null) => ({ email, label, detail, source: 'person' });
    const defaults = DEFAULTS({
      to: ['rechnung@example.test'],
      cc: ['anna@example.test'],
      toSource: 'e_invoice_address',
      choices: [choice('rechnung@example.test', 'Muster GmbH'), choice('anna@example.test', 'Anna Berger', 'Einkauf'), choice('carl@example.test', 'Carl'), choice('dora@example.test', 'Dora', 'Lager')],
    });
    const api = mockApi(routes({ deliveries: [], defaults }, { 'POST /api/commands/document.send': () => ok({ deliveryId: 'd-1' }) }));
    renderApp('/estimates/est-1');
    await user.click(await screen.findByTestId('send-document'));
    const dialog = await screen.findByRole('dialog');
    const to = await within(dialog).findByTestId('send-to');
    const cc = within(dialog).getByTestId('send-cc');
    expect(to).toHaveValue('rechnung@example.test');
    expect(cc).toHaveValue('anna@example.test');
    expect(within(dialog).getByTestId('send-proposal')).toHaveTextContent('Vorgeschlagen: die Adresse für E-Rechnungen dieses Kunden. Die Ansprechperson des Belegs steht in Kopie.');
    const offered = within(dialog).getByTestId('send-choices');
    expect(offered).not.toHaveTextContent('anna@example.test');
    expect(offered).not.toHaveTextContent('rechnung@example.test');

    within(offered).getByRole('button', { name: '+ Carl, carl@example.test, zu „An“ hinzufügen' }).focus();
    await user.keyboard('{Enter}');
    expect(to).toHaveValue('rechnung@example.test, carl@example.test');
    expect(within(offered).getByRole('button', { name: '+ Dora (Lager), dora@example.test, zu „An“ hinzufügen' })).toHaveFocus();
    await user.click(within(offered).getByRole('button', { name: 'Kopie an Dora (Lager), dora@example.test' }));
    expect(cc).toHaveValue('anna@example.test, dora@example.test');
    expect(within(dialog).queryByTestId('send-choices')).not.toBeInTheDocument();
    expect(cc).toHaveFocus();

    // Taken out by hand, an address is offered again.
    await user.clear(cc);
    expect(within(dialog).getByTestId('send-choices')).toHaveTextContent('anna@example.test');
    await user.click(within(dialog).getByTestId('confirm-send'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/document.send')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/document.send')[0]?.body).toMatchObject({ to: ['rechnung@example.test', 'carl@example.test'], cc: [] });
  });

  it('says so when mail is not configured: a link for owners, a sentence for everyone else', async () => {
    const user = userEvent.setup();
    const state = { deliveries: [], defaults: DEFAULTS({ mailConfigured: false }) };
    mockApi(routes(state));
    const { unmount } = renderApp('/estimates/est-1');
    await user.click(await screen.findByTestId('send-document'));
    expect(await screen.findByTestId('send-setup-link')).toHaveAttribute('href', '/settings/mail');
    expect(screen.queryByTestId('confirm-send')).not.toBeInTheDocument();
    unmount();
    mockApi(routes(state, {}, ['estimates:read', 'invoices:read', 'documents:send']));
    renderApp('/estimates/est-1');
    await user.click(await screen.findByTestId('send-document'));
    expect(await screen.findByTestId('send-ask-owner')).toHaveTextContent('Inhaberin oder den Inhaber');
    expect(screen.queryByTestId('send-setup-link')).not.toBeInTheDocument();
  });

  it('keeps the dialog open with the server text when the mail server refuses', async () => {
    const user = userEvent.setup();
    mockApi(routes({ deliveries: [], defaults: DEFAULTS() }, { 'POST /api/commands/document.send': () => fail(422, 'domain_error', '550 Mailbox unavailable', { code: 'mail_failed' }) }));
    renderApp('/estimates/est-1');
    await user.click(await screen.findByTestId('send-document'));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByTestId('confirm-send'));
    expect(await within(dialog).findByTestId('send-failed-text')).toHaveTextContent('550 Mailbox unavailable');
    expect(dialog).toHaveTextContent('Es wurde nichts gesendet');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('sending an issued invoice', () => {
  it('says that the invoice counts as having left MARIE, and lists its deliveries with the version', async () => {
    const user = userEvent.setup();
    const invoice = { ...DOC, id: 'inv-1', type: 'invoice', number: '2026-0001', dueDate: '2026-12-26', validUntil: null, openAmount: 12_000 };
    mockApi(
      signedInRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: OWNER_SCOPES })),
        'POST /api/commands/invoice.get': () =>
          ok({ document: invoice, issues: [], numberToBe: null, policy: 'until_released', revisions: [], reopen: { allowed: false, reasonCode: 'policy_strict', requiresReason: false, warning: null }, reopenEpisode: null, deliveries: [DELIVERY] }),
        'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
        'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
        'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Muster GmbH' }, inUse: true }),
        'POST /api/commands/document.send.defaults': () => ok(DEFAULTS({ attachmentName: '2026-0001.pdf' })),
        'GET /api/files/file-1': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      }),
    );
    renderApp('/invoices/inv-1');
    const table = await screen.findByTestId('deliveries');
    expect(within(table).getByRole('columnheader', { name: 'Version' })).toBeInTheDocument();
    await user.click(screen.getByTestId('send-document'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Nach dem Senden gilt das Dokument als aus MARIE hinausgegeben.');
  });
});

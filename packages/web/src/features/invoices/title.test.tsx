/** The title of a document (ADR-0068): in the lists, changed on the pages of issued documents, saved by the draft editors. */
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

const DOC = (overrides: Record<string, unknown> = {}) => ({
  id: 'd-1', type: 'invoice', status: 'issued', origin: 'marie', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 12_000, reopened: false, overdue: false, expired: false,
  number: '2026-0001', revision: 1, contactId: 'c-1', contactName: 'Muster GmbH', buyerAddress: null, issueDate: '2026-12-01', serviceFrom: '2026-12-01', serviceTo: '2026-12-01', dueDate: '2026-12-15', validUntil: null, currency: 'EUR', language: 'de-AT', priceMode: 'net',
  title: 'Sommerfest', printedTitle: 'Sommerfest', headerText: null, footerText: null, paymentTerms: null, discount: null, totals: { discountNet: 0, net: 10_000, tax: 2000, gross: 12_000, byRate: [] }, paidAmount: 0, openAmount: 12_000, lines: [],
  organizationSnapshot: null, contactSnapshot: null, taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: 'file-1', contentHash: 'abc', embeddedXml: null, xmlSkippedReason: null, issuedAt: '2026-12-01T10:00:00.000Z', payments: [], links: [], createdAt: '', ...overrides,
});

const DETAIL = (document: Record<string, unknown>) => ({ document, issues: [], numberToBe: '2026-0002', policy: 'until_released', revisions: [], reopen: { allowed: false, reasonCode: 'imported', requiresReason: false, warning: null }, reopenEpisode: null, deliveries: [] });

const routes = (extra: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
    'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
    'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Muster GmbH' }, inUse: true }),
    'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
    'GET /api/files/file-1': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
    ...extra,
  });

describe('the title in the lists', () => {
  const rows = [DOC(), DOC({ id: 'd-2', number: '2026-0002', title: null })];

  it('stands below the customer of an invoice, only where there is one', async () => {
    mockApi(routes({ 'POST /api/commands/invoice.list': () => ok({ documents: rows, nextAfterId: null }) }));
    renderApp('/invoices');
    const table = await screen.findByTestId('invoice-table');
    const titles = within(table).getAllByTestId('row-title');
    expect(titles).toHaveLength(1);
    expect(titles[0]).toHaveTextContent('Sommerfest');
    expect(titles[0]?.closest('td')).toHaveTextContent('Muster GmbH');
    expect(screen.getByRole('searchbox', { name: 'Suchen' })).toHaveAttribute('placeholder', 'Nummer, Kunde, Titel, Betrag, Notiz');
  });

  it('stands below the customer of an estimate', async () => {
    mockApi(routes({ 'POST /api/commands/estimate.list': () => ok({ documents: rows, nextAfterId: null }) }));
    renderApp('/estimates');
    const table = await screen.findByTestId('estimate-table');
    expect(within(table).getByTestId('row-title').closest('td')).toHaveTextContent('Muster GmbH');
  });

  it('stands below the customer in the archive', async () => {
    const archived = { id: 'ar-1', number: 'RE-2019-0007', sourceType: 'RE', contactId: null, contactName: null, customerName: 'Anna Alt', issueDate: '2024-03-01', dueDate: null, currency: 'EUR', netTotal: 100, taxTotal: 20, grossTotal: 120, fileId: null, title: 'Hochzeit' };
    mockApi(routes({ 'POST /api/commands/archived_invoice.list': () => ok({ invoices: [archived], total: 1, nextAfterId: null }), 'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }) }));
    renderApp('/invoices?tab=archive');
    const table = await screen.findByTestId('archive-table');
    expect(within(table).getByTestId('row-title')).toHaveTextContent('Hochzeit');
  });
});

describe('the title of an issued document', () => {
  it('is changed there: the field takes the focus, Escape gives it back, Enter saves, and the PDF is said to keep the old one', async () => {
    let title: string | null = 'Sommerfest';
    const api = mockApi(
      routes({
        'POST /api/commands/invoice.get': () => ok(DETAIL(DOC({ title }))),
        'POST /api/commands/document.set_title': (call) => {
          title = call.body.title as string | null;
          return ok({ id: 'd-1', title });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices/d-1');
    expect(await screen.findByTestId('document-title-text')).toHaveTextContent('Sommerfest');
    expect(screen.queryByTestId('title-not-printed')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Titel ändern' }));
    expect(screen.getByLabelText('Titel')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByLabelText('Titel')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Titel ändern' })).toHaveFocus();
    expect(api.callsTo('POST /api/commands/document.set_title')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Titel ändern' }));
    await user.clear(screen.getByLabelText('Titel'));
    await user.type(screen.getByLabelText('Titel'), 'Winterfest{Enter}');
    await waitFor(() => expect(screen.getByTestId('document-title-text')).toHaveTextContent('Winterfest'));
    expect(api.callsTo('POST /api/commands/document.set_title').map((call) => call.body)).toEqual([{ id: 'd-1', title: 'Winterfest' }]);
    expect(screen.getByTestId('title-not-printed')).toHaveTextContent('Dort steht noch der Titel „Sommerfest“.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Titel ändern' })).toHaveFocus());
  });

  it('keeps the form and shows the error when saving fails', async () => {
    mockApi(routes({ 'POST /api/commands/invoice.get': () => ok(DETAIL(DOC({ title: null, printedTitle: null }))), 'POST /api/commands/document.set_title': () => fail(500, 'internal', 'boom') }));
    const user = userEvent.setup();
    renderApp('/invoices/d-1');
    await user.click(await screen.findByRole('button', { name: 'Titel hinzufügen' }));
    await user.type(screen.getByLabelText('Titel'), 'Neu{Enter}');
    expect(await within(screen.getByTestId('document-title')).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('Titel')).toHaveValue('Neu');
  });

  it.each([
    ['says that the PDF has none', { title: 'Neu', printedTitle: null }, 'Dort steht kein Titel.'],
    ['says nothing about the PDF of another system', { title: 'Neu', printedTitle: null, origin: 'import' }, null],
  ])('%s', async (_name, overrides, sentence) => {
    mockApi(routes({ 'POST /api/commands/invoice.get': () => ok(DETAIL(DOC(overrides))) }));
    renderApp('/invoices/d-1');
    expect(await screen.findByTestId('document-title-text')).toHaveTextContent('Neu');
    if (sentence === null) expect(screen.queryByTestId('title-not-printed')).not.toBeInTheDocument();
    else expect(screen.getByTestId('title-not-printed')).toHaveTextContent(sentence);
  });

  it('has no button without the right to write invoices', async () => {
    mockApi(routes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'invoices:read'] })), 'POST /api/commands/invoice.get': () => ok(DETAIL(DOC())) }));
    renderApp('/invoices/d-1');
    expect(await screen.findByTestId('document-title-text')).toBeInTheDocument();
    expect(screen.queryByTestId('edit-title')).not.toBeInTheDocument();
  });

  it('of an archived invoice goes to the command of the archive', async () => {
    const invoice = { id: 'ar-1', number: 'RE-2019-0007', sourceType: 'RE', contactId: null, contactName: null, customerName: 'Anna Alt', issueDate: '2024-03-01', dueDate: null, currency: 'EUR', netTotal: 100, taxTotal: 20, grossTotal: 120, fileId: null, title: null, serviceFrom: null, serviceTo: null, buyerAddress: null, headerText: null, footerText: null, lines: [] };
    const api = mockApi(routes({ 'POST /api/commands/archived_invoice.get': () => ok({ invoice, entries: [] }), 'POST /api/commands/archived_invoice.set_title': () => ok({ id: 'ar-1', title: 'Hochzeit' }) }));
    const user = userEvent.setup();
    renderApp('/invoices/archive/ar-1');
    await user.click(await screen.findByRole('button', { name: 'Titel hinzufügen' }));
    await user.type(screen.getByLabelText('Titel'), 'Hochzeit{Enter}');
    await waitFor(() => expect(api.callsTo('POST /api/commands/archived_invoice.set_title').map((call) => call.body)).toEqual([{ id: 'ar-1', title: 'Hochzeit' }]));
  });
});

describe('the title in a draft', () => {
  it.each([
    ['invoice', '/invoices/d-1'],
    ['estimate', '/estimates/d-1'],
  ])('of an %s is a field above the introduction, saved by itself', async (kind, path) => {
    const draft = DOC({ type: kind, status: 'draft', number: null, title: null, printedTitle: null, pdfFileId: null, issuedAt: null });
    const api = mockApi(
      routes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'invoices:read', 'invoices:write', 'estimates:read', 'estimates:write', 'contacts:read'] })),
        [`POST /api/commands/${kind}.get`]: () => ok({ document: draft, issues: [], numberToBe: '2026-0001' }),
        'POST /api/commands/invoice.tax_suggestion': () => ok({ suggestions: [], noSuggestionReason: null, allowedCodes: [] }),
        'POST /api/commands/invoice.validate': () => ok({ issues: [], canIssue: false, requiredNotes: [], simplified: false, numberToBe: '2026-0001', embeddedXml: true, xmlSkippedReason: null }),
        [`POST /api/commands/${kind}.draft.update`]: (call) => ok({ ...draft, title: call.body.title }),
        [`GET /api/${kind}s/d-1/preview.pdf`]: () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      }),
    );
    const user = userEvent.setup();
    renderApp(path);
    const field = await screen.findByLabelText('Titel');
    expect(field).toHaveAttribute('maxlength', '200');
    expect(field.compareDocumentPosition(screen.getByLabelText('Einleitungstext')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.type(field, 'Sommerfest');
    await waitFor(() => expect(api.callsTo(`POST /api/commands/${kind}.draft.update`).at(-1)?.body).toMatchObject({ title: 'Sommerfest' }), { timeout: 4000 });
  });
});

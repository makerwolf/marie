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

const SCOPES = ['ledger:read', 'ledger:write', 'receipts:read', 'invoices:read', 'invoices:write', 'invoices:issue', 'contacts:read', 'contacts:write', 'estimates:read', 'estimates:write', 'estimates:issue'];

const LINE = {
  position: 1, name: 'Beratung', description: null, quantity: '1', quantityMilli: 1000, unit: 'piece', unitPrice: 5000, discountBp: null, discountAmount: null, accountId: 'a-inc', taxCodeKey: 'AT:vat.standard', rateBp: 2000,
  unitPriceNet: 5000, discountNet: 0, net: 5000, tax: 1000, gross: 6000,
};
const TOTALS = { discountNet: 0, net: 5000, tax: 1000, gross: 6000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 5000, tax: 1000 }] };

const DOC = (overrides: Record<string, unknown> = {}) => ({
  id: 'est-1', type: 'estimate', status: 'draft', reopened: false, overdue: false, expired: false, number: null, revision: 1, contactId: 'c-1', contactName: 'Muster GmbH', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26',
  dueDate: null, validUntil: '2026-12-26', currency: 'EUR', language: 'de-AT', priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null, totals: { discountNet: 0, net: 0, tax: 0, gross: 0, byRate: [] }, paidAmount: 0, openAmount: 0,
  lines: [], organizationSnapshot: null, contactSnapshot: null, taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: null, contentHash: null, embeddedXml: null, xmlSkippedReason: null, issuedAt: null,
  payments: [], links: [], createdAt: '', ...overrides,
});
const ISSUED = (overrides: Record<string, unknown> = {}) => DOC({ status: 'issued', number: 'AN-2026-0001', pdfFileId: 'file-1', issuedAt: '2026-11-26T10:00:00.000Z', lines: [LINE], totals: TOTALS, ...overrides });

const SUGGESTION = {
  suggestions: [{ taxCodeKey: 'AT:vat.standard', reason: { 'de-AT': 'Inlandsumsatz: 20 %.', en: 'Domestic supply: 20 %.' }, noteKeys: [], isDefault: true, source: { citation: 'UStG § 10', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } }],
  noSuggestionReason: null,
  allowedCodes: [{ key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }],
};

const ROW = (overrides: Record<string, unknown> = {}) => {
  const { lines: _lines, payments: _payments, links: _links, organizationSnapshot: _o, contactSnapshot: _c, legalNotes: _l, acknowledgedWarnings: _a, ...row } = ISSUED(overrides) as Record<string, unknown>;
  return row;
};

const routes = (overrides: Record<string, Handler> = {}) =>
  signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: SCOPES })),
    'POST /api/commands/invoice.tax_suggestion': () => ok(SUGGESTION),
    'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
    'GET /api/estimates/est-1/preview.pdf': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
    'GET /api/files/file-1': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
    ...overrides,
  });

const LAYOUT_LIST = (own: boolean) => ({
  layouts: [
    { builtIn: true, key: 'marie_standard', id: null, name: 'MARIE Standard', versionNo: null, isStandard: !own, logoFileId: null },
    ...(own ? [{ builtIn: false, key: null, id: 'l-1', name: 'Briefpapier', versionNo: 2, isStandard: true, logoFileId: null }, { builtIn: false, key: null, id: 'l-2', name: 'Schlicht', versionNo: 1, isStandard: false, logoFileId: null }] : []),
  ],
});

describe('the estimate list', () => {
  it('has a tab per state, asks the server for the state, and marks expired estimates among the open ones', async () => {
    const asked: unknown[] = [];
    const user = userEvent.setup();
    mockApi(
      routes({
        'POST /api/commands/estimate.list': (call) => {
          asked.push(call.body.status);
          const documents = call.body.status === 'issued' ? [ROW({ id: 'est-1' }), ROW({ id: 'est-2', number: 'AN-2026-0002', contactName: 'Beispiel KG', expired: true, validUntil: '2026-11-01' })] : [ROW({ id: 'est-2', number: 'AN-2026-0002', contactName: 'Beispiel KG', expired: true, validUntil: '2026-11-01' })];
          return ok({ documents, nextAfterId: null });
        },
      }),
    );
    renderApp('/estimates');
    expect(await screen.findByRole('heading', { level: 1, name: 'Angebote' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Entwürfe', 'Offen', 'Angenommen', 'Abgelehnt', 'Abgelaufen']);
    expect(screen.getByRole('tab', { name: 'Offen' })).toHaveAttribute('aria-selected', 'true');
    const table = await screen.findByTestId('estimate-table');
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Nummer', 'Kunde', 'Datum', 'Gültig bis', 'Brutto']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).queryByTestId('expired-marker')).not.toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByTestId('expired-marker')).toHaveTextContent('abgelaufen');
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'AN-2026-0001' })).toHaveAttribute('href', '/estimates/est-1');
    expect(rows[0]).toHaveTextContent('60,00');
    await user.click(screen.getByRole('tab', { name: 'Abgelaufen' }));
    await waitFor(() => expect(asked).toContain('expired'));
    expect(asked[0]).toBe('issued');
    expect(screen.getByRole('link', { name: 'Neues Angebot' })).toHaveAttribute('href', '/estimates/new');
  });
});

describe('the draft editor', () => {
  const editorRoutes = (overrides: Record<string, Handler> = {}) =>
    routes({
      'POST /api/commands/estimate.get': () => ok({ document: DOC(), issues: [], numberToBe: 'AN-2026-0001' }),
      ...overrides,
    });

  it('shows the number to be, the validity and no service period or due date', async () => {
    mockApi(editorRoutes());
    renderApp('/estimates/est-1');
    const number = await screen.findByLabelText('Angebotsnummer');
    await waitFor(() => expect(number).toHaveValue('AN-2026-0001'));
    expect(number).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Gültig bis')).toHaveValue('26.12.2026');
    expect(screen.getByLabelText('Angebotsdatum')).toHaveValue('26.11.2026');
    expect(screen.queryByLabelText('Fällig am')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Leistungsdatum')).not.toBeInTheDocument();
  });

  it('saves by itself, sends the validity as the person set it (empty means no limit), and shows the server totals', async () => {
    const saved: any[] = [];
    const user = userEvent.setup();
    mockApi(
      editorRoutes({
        'POST /api/commands/estimate.draft.update': (call) => {
          saved.push(call.body);
          return ok(DOC({ lines: [LINE], totals: TOTALS, validUntil: null }));
        },
      }),
    );
    renderApp('/estimates/est-1');
    await user.click(await screen.findByRole('button', { name: 'Position hinzufügen' }));
    await user.type(screen.getByLabelText('Bezeichnung'), 'Beratung');
    await user.type(screen.getByLabelText('Einzelpreis netto'), '50,00');
    await user.click(screen.getByTestId('clear-valid-until'));
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
    const last = saved[saved.length - 1];
    expect(last).toMatchObject({ id: 'est-1', contactId: 'c-1', issueDate: '2026-11-26', validUntil: null, language: 'de-AT', priceMode: 'net' });
    expect(last.lines).toEqual([{ name: 'Beratung', quantity: '1', unit: 'piece', unitPrice: 5000 }]);
    expect(last).not.toHaveProperty('dueDate');
    expect(last).not.toHaveProperty('serviceFrom');
    expect(await screen.findByTestId('save-state')).toHaveTextContent('Gespeichert');
    expect((await screen.findByTestId('total-gross')).textContent).toMatch(/60,00/);
  }, 15_000);

  it('stops autosave retrying on server failure until manual retry or a new edit', async () => {
    let attempts = 0;
    let shouldFail = true;
    const api = mockApi(
      editorRoutes({
        'POST /api/commands/estimate.draft.update': () => {
          attempts += 1;
          if (shouldFail) return fail(500, 'internal', 'boom');
          return ok(DOC({ headerText: 'Angebot Kopf' }));
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/estimates/est-1');
    const headField = await screen.findByLabelText('Einleitungstext');
    await user.type(headField, 'Test');
    await waitFor(() => expect(attempts).toBe(1), { timeout: 4000 });
    expect(await screen.findByTestId('save-state')).toHaveAttribute('data-state', 'error');
    const retry = screen.getByTestId('save-retry');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(api.callsTo('POST /api/commands/estimate.draft.update')).toHaveLength(1);

    shouldFail = false;
    await user.click(retry);
    await waitFor(() => expect(attempts).toBe(2), { timeout: 2000 });
    await waitFor(() => expect(screen.getByTestId('save-state')).toHaveAttribute('data-state', 'saved'));
  }, 15_000);

  it('issues through a dialog with the number, the recipient, the total and the acknowledged warnings', async () => {
    const issued: unknown[] = [];
    const user = userEvent.setup();
    mockApi(
      editorRoutes({
        'POST /api/commands/estimate.get': () =>
          ok({
            document: DOC({ lines: [LINE], totals: TOTALS }),
            issues: [{ id: 'w@x', severity: 'warning', path: 'issueDate', messageKey: 'w', message: { 'de-AT': 'Spät datiert.', en: 'Late.' }, source: null }],
            numberToBe: 'AN-2026-0001',
          }),
        'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', kind: 'company', isBusiness: true, name: 'Muster GmbH', addressLine1: 'Hauptstraße 1', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678' }, inUse: false }),
        'POST /api/commands/estimate.issue': (call) => {
          issued.push(call.body);
          return ok(ISSUED());
        },
      }),
    );
    renderApp('/estimates/est-1');
    const open = await screen.findByTestId('open-issue');
    expect(open).toHaveTextContent('Angebot fertigstellen');
    await waitFor(() => expect(open).toBeDisabled());
    await user.click(await screen.findByRole('checkbox', { name: 'Zur Kenntnis genommen' }));
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('issue-number')).toHaveTextContent('AN-2026-0001');
    expect(await within(dialog).findByText('Hauptstraße 1')).toBeInTheDocument();
    expect(within(dialog).getByText(/60,00/)).toBeInTheDocument();
    expect(within(dialog).getByText(/gültig bis 26\.12\.2026/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('issue-acknowledged')).toHaveTextContent('Spät datiert.');
    await user.click(within(dialog).getByRole('button', { name: 'Fertigstellen als AN-2026-0001' }));
    await waitFor(() => expect(issued).toEqual([{ id: 'est-1', acknowledgedWarnings: ['w@x'] }]));
  });

  it('asks to acknowledge a text that does not fit a frame of the layout, and sends the warning with the next try', async () => {
    const issued: { acknowledgedWarnings: string[] }[] = [];
    const user = userEvent.setup();
    mockApi(
      editorRoutes({
        'POST /api/commands/estimate.get': () => ok({ document: DOC({ lines: [LINE], totals: TOTALS }), issues: [], numberToBe: 'AN-2026-0001' }),
        'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', kind: 'company', isBusiness: true, name: 'Muster GmbH', addressLine1: 'Hauptstraße 1', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: 'ATU12345678' }, inUse: false }),
        'POST /api/commands/estimate.issue': (call) => {
          const body = call.body as { acknowledgedWarnings: string[] };
          issued.push(body);
          if (!body.acknowledgedWarnings.includes('layout_content_overflows@layout')) {
            return fail(422, 'domain_error', 'Warnings need to be acknowledged (acknowledgedWarnings): layout_content_overflows@layout (the text does not fit the frame of footerColumn 1 in the layout: lines are cut off)', { code: 'warnings_not_acknowledged' });
          }
          return ok(ISSUED());
        },
      }),
    );
    renderApp('/estimates/est-1');
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Fertigstellen als AN-2026-0001' }));
    expect(await within(dialog).findByTestId('layout-overflow-notice')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Zur Kenntnis nehmen und ausstellen' }));
    await waitFor(() => expect(issued).toHaveLength(2));
    expect(issued[1]).toEqual({ id: 'est-1', acknowledgedWarnings: ['layout_content_overflows@layout'] });
  });

  describe('the layout choice', () => {
    const LAYOUT = (own: boolean) => ({ 'POST /api/commands/layout.list': () => ok(LAYOUT_LIST(own)) });
    const withStored = (own: boolean, stored: () => string | null, saved: any[]) =>
      routes({
        ...LAYOUT(own),
        'POST /api/commands/estimate.get': () => ok({ document: DOC({ layoutRef: stored(), effectiveLayout: { ref: null, name: 'Briefpapier', versionNo: 2 } }), issues: [], numberToBe: 'AN-2026-0001' }),
        'POST /api/commands/estimate.draft.update': (call) => {
          saved.push(call.body);
          return ok(DOC({ layoutRef: call.body.layoutRef ?? null, effectiveLayout: { ref: null, name: 'Briefpapier', versionNo: 2 } }));
        },
      });

    it('is not shown while the organization has no own layout', async () => {
      mockApi(withStored(false, () => null, []));
      renderApp('/estimates/est-1');
      await screen.findByRole('button', { name: 'Position hinzufügen' });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByTestId('layout-choice')).toBeNull();
    });

    it('offers the standard, MARIE Standard and the own layouts, and sends the choice with the draft', async () => {
      const saved: any[] = [];
      mockApi(withStored(true, () => null, saved));
      const user = userEvent.setup();
      renderApp('/estimates/est-1');
      const select = await screen.findByLabelText('Layout');
      expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Standard (Briefpapier)', 'MARIE Standard', 'Briefpapier', 'Schlicht']);
      expect(select).toHaveValue('');
      await user.selectOptions(select, 'l-2');
      await waitFor(() => expect(saved.at(-1)).toMatchObject({ layoutRef: 'l-2' }), { timeout: 4000 });
      await user.selectOptions(screen.getByLabelText('Layout'), 'marie_standard');
      await waitFor(() => expect(saved.at(-1)).toMatchObject({ layoutRef: 'marie_standard' }), { timeout: 4000 });
      await user.selectOptions(screen.getByLabelText('Layout'), '');
      await waitFor(() => expect(saved.at(-1)).toMatchObject({ layoutRef: null }), { timeout: 4000 });
    }, 15_000);

    it('names the contact as the source of the first option when the contact\'s layout is in use', async () => {
      mockApi(
        routes({
          'POST /api/commands/layout.list': () => ok(LAYOUT_LIST(true)),
          'POST /api/commands/estimate.get': () => ok({ document: DOC({ layoutRef: null, effectiveLayout: { ref: 'l-2', name: 'Schlicht', versionNo: 1, source: 'contact' } }), issues: [], numberToBe: 'AN-2026-0001' }),
        }),
      );
      renderApp('/estimates/est-1');
      const select = await screen.findByLabelText('Layout');
      expect(within(select).getAllByRole('option')[0]).toHaveTextContent('Vom Kontakt (Schlicht)');
    });

    it('shows the stored choice; a layout that was deleted shows the standard with a hint and is not sent again', async () => {
      const saved: any[] = [];
      mockApi(withStored(true, () => 'l-2', saved));
      const first = renderApp('/estimates/est-1');
      expect(await screen.findByLabelText('Layout')).toHaveValue('l-2');
      expect(screen.queryByTestId('layout-choice-gone')).toBeNull();
      first.unmount();
      mockApi(withStored(true, () => 'l-gone', saved));
      renderApp('/estimates/est-1');
      expect(await screen.findByLabelText('Layout')).toHaveValue('');
      expect(screen.getByTestId('layout-choice-gone')).toHaveTextContent('Das gewählte Layout wurde gelöscht');
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText('Einleitungstext'), 'x');
      await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
      expect('layoutRef' in (saved.at(-1) ?? {})).toBe(false);
    }, 15_000);
  });
});

describe('an issued estimate', () => {
  const issuedRoutes = (document: Record<string, unknown>, overrides: Record<string, Handler> = {}) =>
    routes({ 'POST /api/commands/estimate.get': () => ok({ document, issues: [], numberToBe: 'AN-2026-0001' }), ...overrides });

  it('offers accepted and declined while open, and reopening once decided; each is the mark command', async () => {
    const marked: unknown[] = [];
    const user = userEvent.setup();
    let current = ISSUED();
    mockApi(
      routes({
        'POST /api/commands/estimate.get': () => ok({ document: current, issues: [], numberToBe: 'AN-2026-0001' }),
        'POST /api/commands/estimate.mark': (call) => {
          marked.push(call.body);
          current = ISSUED({ status: call.body.status });
          return ok(current);
        },
      }),
    );
    renderApp('/estimates/est-1');
    expect(await screen.findByRole('heading', { level: 1, name: 'AN-2026-0001' })).toBeInTheDocument();
    expect(screen.queryByTestId('mark-issued')).not.toBeInTheDocument();
    expect(screen.getByTestId('convert-estimate')).toBeInTheDocument();
    expect(screen.getByTestId('download-pdf')).toBeInTheDocument();
    await user.click(screen.getByTestId('mark-accepted'));
    await waitFor(() => expect(marked).toEqual([{ id: 'est-1', status: 'accepted' }]));
    expect(await screen.findByTestId('mark-issued')).toHaveTextContent('Wieder offen');
    expect(screen.queryByTestId('mark-accepted')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('mark-declined'));
    await waitFor(() => expect(marked[1]).toEqual({ id: 'est-1', status: 'declined' }));
    // A declined estimate cannot be converted.
    await waitFor(() => expect(screen.queryByTestId('convert-estimate')).not.toBeInTheDocument());
  });

  it('folds the PDF away, keeps the download button, and remembers the choice for the next visit', async () => {
    const user = userEvent.setup();
    mockApi(issuedRoutes(ISSUED()));
    const { unmount } = renderApp('/estimates/est-1');
    const toggle = await screen.findByTestId('toggle-pdf');
    const region = () => document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('Vorschau ausblenden');
    expect(region()?.childElementCount).toBeGreaterThan(0);
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('Vorschau einblenden');
    expect(region()?.childElementCount).toBe(0);
    expect(screen.getByTestId('download-pdf')).toBeInTheDocument();
    expect(globalThis.localStorage.getItem('marie.issued.pdf')).toBe('off');
    unmount();
    mockApi(issuedRoutes(ISSUED()));
    renderApp('/estimates/est-1');
    expect(await screen.findByTestId('toggle-pdf')).toHaveAttribute('aria-expanded', 'false');
  });

  it('says "abgelaufen" next to the state of an expired estimate', async () => {
    mockApi(issuedRoutes(ISSUED({ expired: true, validUntil: '2026-11-01' })));
    renderApp('/estimates/est-1');
    expect(await screen.findByTestId('expired-marker')).toHaveTextContent('abgelaufen');
  });

  it('converts into an invoice draft and opens it, with the line "Aus Angebot" back to the estimate', async () => {
    const converted: unknown[] = [];
    const user = userEvent.setup();
    const invoice = {
      ...DOC({ id: 'inv-9', type: 'invoice', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], dueDate: '2026-12-26', validUntil: null, lines: [LINE], totals: TOTALS }),
      links: [{ fromDocumentId: 'est-1', toDocumentId: 'inv-9', relation: 'converted_to', fromNumber: 'AN-2026-0001', toNumber: null }],
    };
    mockApi(
      issuedRoutes(ISSUED(), {
        'POST /api/commands/estimate.convert': (call) => {
          converted.push(call.body);
          return ok({ invoice, estimate: ISSUED({ status: 'accepted' }) });
        },
        'POST /api/commands/invoice.get': () => ok({ document: invoice, issues: [], numberToBe: '2026-0001' }),
        'POST /api/commands/invoice.validate': () => ok({ issues: [], canIssue: true, requiredNotes: [], simplified: false, numberToBe: '2026-0001', embeddedXml: true, xmlSkippedReason: null }),
        'GET /api/invoices/inv-9/preview.pdf': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      }),
    );
    const { history } = renderApp('/estimates/est-1');
    await user.click(await screen.findByTestId('convert-estimate'));
    await waitFor(() => expect(converted).toEqual([{ id: 'est-1' }]));
    await waitFor(() => expect(history.location.pathname).toBe('/invoices/inv-9'));
    const line = await screen.findByTestId('from-estimate');
    expect(line).toHaveTextContent('Aus Angebot AN-2026-0001');
    expect(within(line).getByRole('link', { name: 'AN-2026-0001' })).toHaveAttribute('href', '/estimates/est-1');
  });

  it('lists the invoices made from it, linking to them', async () => {
    mockApi(
      issuedRoutes(
        ISSUED({
          status: 'accepted',
          links: [
            { fromDocumentId: 'est-1', toDocumentId: 'inv-1', relation: 'converted_to', fromNumber: 'AN-2026-0001', toNumber: '2026-0007' },
            { fromDocumentId: 'est-1', toDocumentId: 'inv-2', relation: 'converted_to', fromNumber: 'AN-2026-0001', toNumber: null },
          ],
        }),
      ),
    );
    renderApp('/estimates/est-1');
    const list = await screen.findByTestId('estimate-invoices');
    expect(within(list).getByRole('link', { name: '2026-0007' })).toHaveAttribute('href', '/invoices/inv-1');
    expect(within(list).getByRole('link', { name: 'Rechnungsentwurf' })).toHaveAttribute('href', '/invoices/inv-2');
  });

  it('duplicates into a new estimate draft and opens it', async () => {
    const duplicated: unknown[] = [];
    mockApi(
      routes({
        'POST /api/commands/estimate.get': (call) => ok(call.body.id === 'est-2' ? { document: DOC({ id: 'est-2' }), issues: [], numberToBe: 'AN-2026-0002' } : { document: ISSUED(), issues: [], numberToBe: 'AN-2026-0001' }),
        'POST /api/commands/estimate.duplicate': (call) => {
          duplicated.push(call.body);
          return ok(DOC({ id: 'est-2' }));
        },
        'GET /api/estimates/est-2/preview.pdf': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      }),
    );
    const { history } = renderApp('/estimates/est-1');
    await userEvent.setup().click(await screen.findByTestId('duplicate-estimate'));
    await waitFor(() => expect(duplicated).toEqual([{ id: 'est-1' }]));
    await waitFor(() => expect(history.location.pathname).toBe('/estimates/est-2'));
    expect(await screen.findByLabelText('Angebotsnummer')).toBeInTheDocument();
  });
});

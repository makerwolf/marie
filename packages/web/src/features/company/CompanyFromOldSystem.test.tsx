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

// An invented string; it must not occur anywhere but in the request body of the one command that carries it.
const TOKEN = 'invented-token-0123456789abcdef';
const SCOPES = ['ledger:read', 'invoices:read', 'invoices:write', 'import:read', 'import:write'];

const PROFILE = {
  id: 'p-1', validFrom: '2026-11-01T00:00:00.000Z', createdBy: { type: 'user', id: 'u-1' },
  legalName: 'Muster e.U.', addressLine1: 'Gasse 1', addressLine2: null, postalCode: '5020', city: 'Salzburg', country: 'AT', vatId: null, taxNumber: null, email: null, phone: null, web: null,
  bankAccountHolder: null, iban: null, bic: null, companyRegisterNumber: null, invoiceFooterText: null, defaultPaymentDays: null, defaultIncomeAccountId: null, logoFileId: null,
};

const DRAFT = (exportName: string | null) => ({
  configured: true,
  draft: null,
  source: { exportName, manifestSha256: null, seal: 'unchecked', sealProblems: [] },
  scope: { cutoverDate: null, closedThroughYear: null, closedThroughChosen: false, assumeBaseCurrency: false },
  plan: { state: 'source_missing', code: null },
  mappings: { bank: { state: 'unchecked', problems: [], rows: null }, account: { state: 'unchecked', problems: [], rows: null }, invoice: { state: 'unchecked', problems: [], rows: null } },
  undecided: null,
  invoiceArchive: { planned: null, archived: 0, available: false },
  decisions: { stored: 0, stale: null, unknown: null },
});

const PROPOSAL = {
  proposal: { legalName: 'Zzyzx Beispiel Werkstatt', addressLine1: 'Gasse 1', postalCode: '9999', city: 'Zzyzxdorf', vatId: 'ATU00000000', iban: 'AT000000000000000000', defaultPaymentDays: 14 },
  notTaken: [
    { field: 'country', code: 'country_reference_unresolved' },
    { field: 'smallSettlement', code: 'tax_treatment_not_taken' },
    { field: 'taxNumber', code: 'not_in_old_record' },
    { field: 'invoiceFooterText', code: 'not_plain_text' },
  ],
};

const GET = 'POST /api/commands/import_draft.get';
const FETCH = 'POST /api/commands/import_draft.fetch_company_proposal';
const FROM_EXPORT = 'POST /api/commands/import_draft.company_proposal';
const SET = 'POST /api/commands/organization_profile.set';

function routes(overrides: Record<string, Handler> = {}, scopes = SCOPES) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/organization_profile.get': () => ok({ current: PROFILE, history: [], missing: [] }),
    'POST /api/commands/number_sequence.list': () => ok({ sequences: [], defaults: {} }),
    'POST /api/commands/invoice_policy.get': () => ok({ policy: 'strict', history: [] }),
    [GET]: () => ok(DRAFT(null)),
    ...overrides,
  });
}

const section = async (): Promise<HTMLElement> => (await screen.findByRole('heading', { level: 3, name: 'Aus dem alten System übernehmen' })).closest('section') as HTMLElement;
const row = (field: string): HTMLElement => document.querySelector(`[data-field="${field}"]`) as HTMLElement;

describe('the company data from the old system', () => {
  it('is not offered to a person without the import scope, and asks nothing', async () => {
    const api = mockApi(routes({}, ['ledger:read', 'invoices:write']));
    renderApp('/settings/company');
    await screen.findByTestId('company-form');
    expect(screen.queryByText('Aus dem alten System übernehmen')).not.toBeInTheDocument();
    expect(api.callsTo(GET)).toHaveLength(0);
  });

  it('fetches with a token, preselects only the empty fields, saves nothing by taking over, and keeps the token out of every cache', async () => {
    const api = mockApi(routes({ [FETCH]: () => ok(PROPOSAL), [SET]: () => ok({ profile: PROFILE, hints: [] }) }));
    const user = userEvent.setup();
    const view = renderApp('/settings/company');
    const box = await section();
    const field = within(box).getByLabelText('Token des alten Systems') as HTMLInputElement;
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAttribute('autocomplete', 'off');
    await user.type(field, TOKEN);
    await user.click(within(box).getByRole('button', { name: 'Firmendaten abrufen' }));
    await waitFor(() => expect(api.callsTo(FETCH)).toHaveLength(1));
    expect(api.callsTo(FETCH)[0]?.body).toEqual({ token: TOKEN });
    expect(field.value).toBe('');
    await screen.findByTestId('company-proposal');
    // nowhere else: not in a URL, not in another body, not in a cache or storage, not on the page
    expect(api.calls.filter((call) => call.path.includes(TOKEN) || call.query.toString().includes(TOKEN))).toHaveLength(0);
    expect(api.calls.filter((call) => call !== api.callsTo(FETCH)[0] && JSON.stringify(call.body ?? null).includes(TOKEN))).toHaveLength(0);
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    for (const mutation of view.queryClient.getMutationCache().getAll()) expect(JSON.stringify(mutation.state.variables ?? null)).not.toContain(TOKEN);
    for (const query of view.queryClient.getQueryCache().getAll()) expect(JSON.stringify([query.queryKey, query.state.data])).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);

    // preselection: empty fields only; a different value is offered but not ticked; an equal value has no box
    const box2 = within(screen.getByTestId('company-proposal'));
    const tick = (name: string): HTMLInputElement => within(row(name)).getByRole('checkbox') as HTMLInputElement;
    expect(tick('vatId').checked).toBe(true);
    expect(tick('iban').checked).toBe(true);
    expect(tick('defaultPaymentDays').checked).toBe(true);
    expect(tick('legalName').checked).toBe(false);
    expect(tick('postalCode').checked).toBe(false);
    expect(tick('city').checked).toBe(false);
    expect(within(row('addressLine1')).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(row('addressLine1')).getByText('gleich')).toBeInTheDocument();
    // the sentences for what was not taken: the country and the small-business flag are clear about it
    expect(box2.getByText(/Das Land wird nicht übernommen/u)).toBeInTheDocument();
    expect(box2.getByRole('link', { name: 'Zum Feld Land' })).toHaveAttribute('href', '#company-identity');
    expect(box2.getByText(/Die Umsatzsteuer-Behandlung .* wird nicht übernommen/u)).toBeInTheDocument();
    expect(box2.getByRole('link', { name: 'Zur Umsatzsteuer' })).toBeInTheDocument();
    expect(box2.getByText(/Im alten System leer oder nicht vorhanden: Steuernummer\./u)).toBeInTheDocument();
    expect(box2.getByText(/Enthält Formatierung \(HTML\).*Fußzeile der Rechnung/u)).toBeInTheDocument();

    // taking over one more field by hand, then into the form: nothing is saved
    await user.click(tick('city'));
    await user.click(box2.getByRole('button', { name: 'Ausgewählte ins Formular übernehmen' }));
    expect(api.callsTo(SET)).toHaveLength(0);
    expect(await screen.findByTestId('company-taken-status')).toHaveTextContent('4 Angaben ins Formular übernommen');
    expect(screen.queryByTestId('company-proposal')).not.toBeInTheDocument();
    expect((screen.getByLabelText(/^UID-Nummer/u) as HTMLInputElement).value).toBe('ATU00000000');
    expect((screen.getByLabelText('IBAN') as HTMLInputElement).value).toBe('AT000000000000000000');
    expect((screen.getByLabelText('Zahlungsziel in Tagen') as HTMLInputElement).value).toBe('14');
    expect((screen.getByLabelText('Ort') as HTMLInputElement).value).toBe('Zzyzxdorf');
    expect((screen.getByLabelText(/^Name laut/u) as HTMLInputElement).value).toBe('Muster e.U.'); // not ticked: not taken
    expect(screen.getByTestId('taken-vatId')).toBeInTheDocument();
    expect(screen.queryByTestId('taken-legalName')).not.toBeInTheDocument();

    // the ordinary save button saves, and the marks go
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.callsTo(SET)).toHaveLength(1));
    expect(api.callsTo(SET)[0]?.body).toMatchObject({ legalName: 'Muster e.U.', vatId: 'ATU00000000', iban: 'AT000000000000000000', defaultPaymentDays: 14, city: 'Zzyzxdorf', country: 'AT' });
    await waitFor(() => expect(screen.queryByTestId('taken-vatId')).not.toBeInTheDocument());
  });

  it('reads from the chosen export, and says why when there is nothing to read', async () => {
    let available = false;
    const api = mockApi(
      routes({
        [GET]: () => ok(DRAFT('sevdesk-2026-11-29-1015')),
        [FROM_EXPORT]: () => ok(available ? { available: true, code: null, exportName: 'sevdesk-2026-11-29-1015', ...PROPOSAL } : { available: false, code: 'company_record_missing', exportName: 'sevdesk-2026-11-29-1015', proposal: {}, notTaken: [] }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/company');
    const box = await section();
    const button = await within(box).findByRole('button', { name: 'Aus dem gewählten Export lesen' });
    expect(within(box).getByText(/Der Import hat den Export sevdesk-2026-11-29-1015 gewählt/u)).toBeInTheDocument();
    await user.click(button);
    expect(await within(box).findByTestId('company-unavailable')).toHaveTextContent('enthält keinen Firmendatensatz');
    available = true;
    await user.click(button);
    expect(await within(box).findByTestId('company-proposal')).toBeInTheDocument();
    expect(api.callsTo(FROM_EXPORT)).toHaveLength(2);
    expect(api.callsTo(SET)).toHaveLength(0);
    // the token form is there as well
    expect(within(box).getByLabelText('Token des alten Systems')).toBeInTheDocument();
  });

  it('says in words what went wrong with the token, and empties the field', async () => {
    mockApi(routes({ [FETCH]: () => fail(422, 'domain_error', 'no', { code: 'import_fetch_unauthorized' }) }));
    const user = userEvent.setup();
    renderApp('/settings/company');
    const box = await section();
    const field = within(box).getByLabelText('Token des alten Systems') as HTMLInputElement;
    await user.type(field, TOKEN);
    await user.click(within(box).getByRole('button', { name: 'Firmendaten abrufen' }));
    expect(await within(box).findByText('Das alte System hat den Token nicht angenommen. Prüfen Sie ihn und versuchen Sie es noch einmal.')).toBeInTheDocument();
    expect(field.value).toBe('');
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it('offers only the export to a person who may not change the import', async () => {
    mockApi(routes({ [GET]: () => ok(DRAFT('sevdesk-x')) }, ['ledger:read', 'invoices:write', 'import:read']));
    renderApp('/settings/company');
    const box = await section();
    expect(await within(box).findByRole('button', { name: 'Aus dem gewählten Export lesen' })).toBeInTheDocument();
    expect(within(box).queryByLabelText('Token des alten Systems')).not.toBeInTheDocument();
    expect(within(box).getByText(/brauchen Sie das Recht, den Import zu ändern/u)).toBeInTheDocument();
  });
});

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const STATUS = (state: 'missing' | 'incomplete' | 'ok' | 'unchecked', extra: Record<string, unknown> = {}) => ({ state, problems: [], rows: null, ...extra });

const DRAFT = (overrides: Record<string, unknown> = {}) => ({
  configured: true,
  draft: { id: 'd-1', version: 3, updatedAt: '2026-12-01T08:00:00.000Z' },
  source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'ok', sealProblems: [] },
  scope: { cutoverDate: '2026-11-30', closedThroughYear: 2025, closedThroughChosen: true, assumeBaseCurrency: false },
  plan: { state: 'ready', code: null },
  mappings: { bank: STATUS('missing'), account: STATUS('incomplete', { rows: 2 }), invoice: STATUS('missing') },
  undecided: 0,
  decisions: { stored: 0, stale: 0, unknown: 0 },
  ...overrides,
});

const SCOPES = ['ledger:read', 'import:read', 'import:write'];

const CATEGORIES = [
  { key: 'at:ea.office', label: 'Büromaterial', examples: 'z. B. Papier, Stifte, Druckerpatronen, Ordner' },
  { key: 'at:ea.travel', label: 'Reisekosten', examples: null },
  { key: 'at:ea.vehicle', label: 'Kfz-Kosten', examples: null, defaultTaxCodeKey: 'AT:vat.input.0' },
  { key: 'at:ea.hospitality', label: 'Bewirtung', examples: null, defaultTaxCodeKey: 'AT:vat.input.20' },
];
const TAX_CODES = [
  { key: 'AT:vat.input.20', ratePercent: 20, reverseCharge: false, label: 'Vorsteuer 20 %' },
  { key: 'AT:vat.input.0', ratePercent: 0, reverseCharge: false, label: null },
];

const ACCOUNT_ROW = (accountId: string, name: string, overrides: Record<string, unknown> = {}, entry: Record<string, unknown> = {}) => ({
  row: {
    accountId,
    accountNumber: accountId === 'acc-1' ? '4200' : '7700',
    accountName: name,
    taxType: 'default',
    taxSetId: null,
    ratePercent: 20,
    positions: 12,
    firstDate: '2026-01-05',
    lastDate: '2026-11-20',
    target: 'receipt',
    category: null,
    taxCodeKey: null,
    ...overrides,
  },
  state: 'undecided',
  problems: [],
  categories: CATEGORIES,
  taxCodes: TAX_CODES,
  ...entry,
});

const ACCOUNT_READ = (rows = [ACCOUNT_ROW('acc-1', 'Büromaterial'), ACCOUNT_ROW('acc-2', 'Reisen', { category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20' }, { state: 'decided' })]) => ({
  state: 'incomplete',
  problems: [
    { code: 'account_mapping_undecided', count: 1 },
    { code: 'brand_new_code', count: 2 },
  ],
  until: '2026-11-30',
  closedThroughYear: 2025,
  openYears: [{ year: 2026, inside: true }],
  rows,
});

const INVOICE_READ = () => ({
  state: 'missing',
  problems: [],
  until: '2026-11-30',
  closedThroughYear: 2025,
  openYears: [{ year: 2026, inside: true }],
  rows: [
    {
      row: { taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 20, positions: 5, firstDate: '2026-02-01', lastDate: '2026-10-01', category: null, taxCodeKey: null },
      state: 'undecided',
      problems: [],
      categories: [{ key: 'at:ea.revenue', label: 'Erlöse', examples: null }],
      taxCodes: [{ key: 'AT:vat.output.20', ratePercent: 20, reverseCharge: false, label: 'Umsatzsteuer 20 %' }],
    },
  ],
});

const BANK_READ = () => ({
  state: 'missing',
  problems: [],
  mapping: {
    version: 1,
    until: '2026-11-30',
    checkAccounts: [
      { id: 'chk-1', name: 'Girokonto', iban: 'AT611904300234573201', type: 'online', transactionsBeforeUntil: 40, firstTransaction: '2024-01-03', lastTransaction: '2026-11-28', target: null, bankAccount: { name: 'Girokonto', iban: 'AT611904300234573201' }, seamDate: '2026-11-28' },
      { id: 'chk-2', name: 'Kasse', iban: null, type: 'offline', transactionsBeforeUntil: 0, firstTransaction: null, lastTransaction: null, target: null, bankAccount: { name: null, iban: null }, seamDate: null },
    ],
  },
});

const SAVED = { state: 'incomplete', problems: [{ code: 'account_mapping_undecided', count: 1 }], rows: 2, plan: { state: 'ready', code: null }, version: 4 };

function routes(overrides: Record<string, Handler> = {}, scopes = SCOPES, draft: Record<string, unknown> = {}) {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/import_draft.get': () => ok(DRAFT(draft)),
    'POST /api/commands/import_draft.run_status': () => ok({ state: 'idle', origin: 'none', startedAt: null, finishedAt: null, progress: [], report: null, failure: null, run: null }),
    'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ()),
    'POST /api/commands/import_draft.invoice_mapping': () => ok(INVOICE_READ()),
    'POST /api/commands/import_draft.bank_mapping': () => ok(BANK_READ()),
    ...overrides,
  });
}

const rowOf = async (name: RegExp) => within(await screen.findByRole('region', { name }));

describe('import: booking accounts', () => {
  it('shows a row per combination with only the offered targets, nothing preselected, and the state of the saved mapping', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const state = await screen.findByTestId('import-mapping-state');
    expect(within(state).getByText('Unvollständig')).toBeInTheDocument();
    expect(within(state).getByText(/Für eine Kombination fehlen Kategorie oder Steuercode/u)).toBeInTheDocument();
    // a code without a sentence shows as the raw code
    expect(within(state).getAllByText('brand_new_code').length).toBeGreaterThan(0);

    const row = await rowOf(/4200 Büromaterial/u);
    expect(row.getByText('Offen')).toBeInTheDocument();
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('');
    expect(row.getByRole('combobox', { name: 'Steuercode' })).toHaveValue('');
    expect(row.getByRole('combobox', { name: 'Art' })).toHaveValue('receipt');
    await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
    expect(within(row.getByRole('listbox', { name: 'Kategorie' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Büromaterialz. B. Papier, Stifte, Druckerpatronen, Ordner', 'Reisekosten', 'Kfz-Kosten', 'Bewirtung']);
    // the examples are searched: a word that is not in any name finds the category
    await user.keyboard('{Escape}');
    await user.type(row.getByRole('combobox', { name: 'Kategorie' }), 'Druckerpatronen');
    expect(within(row.getByRole('listbox', { name: 'Kategorie' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Büromaterialz. B. Papier, Stifte, Druckerpatronen, Ordner']);
    await user.clear(row.getByRole('combobox', { name: 'Kategorie' }));
    await user.keyboard('{Escape}');
    await user.click(row.getByRole('combobox', { name: 'Steuercode' }));
    expect(within(row.getByRole('listbox', { name: 'Steuercode' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['Vorsteuer 20 % (20 %)', 'AT:vat.input.0 (0 %)']);

    // the saved row is shown as it is saved
    const decided = await rowOf(/7700 Reisen/u);
    expect(decided.getByText('Entschieden')).toBeInTheDocument();
    expect(decided.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('Reisekosten');
  });

  it('saves the whole form in the shape of the command, even while a row is still open, and asks the server again', async () => {
    let saved: Record<string, unknown> | undefined;
    const api = mockApi(
      routes({
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    expect(screen.queryByTestId('import-mapping-dirty')).not.toBeInTheDocument();
    await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(row.getByRole('option', { name: /Büromaterial/u }));
    expect(screen.getByTestId('import-mapping-dirty')).toHaveTextContent('Ungespeicherte Änderungen');
    expect(row.getByText('Geändert')).toBeInTheDocument();
    const before = api.callsTo('POST /api/commands/import_draft.account_mapping').length;
    await user.click(screen.getByTestId('import-mapping-save'));

    await waitFor(() => expect(saved).toBeDefined());
    expect(saved).toEqual({
      version: 1,
      until: '2026-11-30',
      closedThrough: 2025,
      combinations: [
        { accountId: 'acc-1', accountNumber: '4200', accountName: 'Büromaterial', taxType: 'default', taxSetId: null, ratePercent: 20, positions: 12, firstDate: '2026-01-05', lastDate: '2026-11-20', target: 'receipt', category: 'at:ea.office', taxCodeKey: null },
        { accountId: 'acc-2', accountNumber: '7700', accountName: 'Reisen', taxType: 'default', taxSetId: null, ratePercent: 20, positions: 12, firstDate: '2026-01-05', lastDate: '2026-11-20', target: 'receipt', category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20' },
      ],
    });
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.account_mapping').length).toBeGreaterThan(before));
  });

  it('a row that is not an expense sends no category and no tax code', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/7700 Reisen/u);
    await user.selectOptions(row.getByRole('combobox', { name: 'Art' }), 'not_an_expense');
    expect(row.queryByRole('combobox', { name: 'Kategorie' })).not.toBeInTheDocument();
    expect(row.getByText(/Zu diesem Konto wird kein Beleg angelegt/u)).toBeInTheDocument();
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[1]).toMatchObject({ accountId: 'acc-2', target: 'not_an_expense', category: null, taxCodeKey: null });
  });

  it('a row that is VAT to the tax office sends no category and no tax code, and says what happens to the payment', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/7700 Reisen/u);
    await user.selectOptions(row.getByRole('combobox', { name: 'Art' }), 'tax_office_vat');
    expect(row.queryByRole('combobox', { name: 'Kategorie' })).not.toBeInTheDocument();
    expect(row.getByText(/als Zahlung an das Finanzamt gebucht/u)).toBeInTheDocument();
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[1]).toMatchObject({ accountId: 'acc-2', target: 'tax_office_vat', category: null, taxCodeKey: null });
  });

  it('a vehicle account booked at 0 % shows the hint, a proposal in the fields, and sends the proposal when saved', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping': () =>
          ok(ACCOUNT_READ([ACCOUNT_ROW('acc-1', 'Benzin', { ratePercent: 0, category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20' }, { vehicleZeroRate: true }), ACCOUNT_ROW('acc-2', 'Reisen')])),
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Benzin/u);
    expect(row.getByTestId('import-vehicle-zero-rate')).toHaveTextContent('Im alten System mit 0 % gebucht. Der Beleg weist meist 20 % Vorsteuer aus');
    // a row without the flag has no hint
    expect((await rowOf(/7700 Reisen/u)).queryByTestId('import-vehicle-zero-rate')).not.toBeInTheDocument();
        await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[0]).toMatchObject({ accountId: 'acc-1', target: 'receipt', category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20' });
  });

  it('sets the default tax code of a chosen category while the field is empty or holds the default of the category chosen before, and keeps a code of the person', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    const category = async (name: RegExp) => {
      await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
      await user.click(row.getByRole('option', { name }));
    };
    const tax = () => row.getByRole('combobox', { name: 'Steuercode' });
    // a category without a default leaves an empty field empty
    await category(/Reisekosten/u);
    expect(tax()).toHaveValue('');
    // empty: set to the default of the category
    await category(/Kfz-Kosten/u);
    expect(tax()).toHaveValue('AT:vat.input.0 (0 %)');
    // still the default of the category before: follows the next default
    await category(/Bewirtung/u);
    expect(tax()).toHaveValue('Vorsteuer 20 % (20 %)');
    // a category without a default keeps what is there
    await category(/Reisekosten/u);
    expect(tax()).toHaveValue('Vorsteuer 20 % (20 %)');
    // a code of the person's own stays
    await user.click(tax());
    await user.click(row.getByRole('option', { name: /^AT:vat\.input\.0/u }));
    await category(/Bewirtung/u);
    expect(tax()).toHaveValue('AT:vat.input.0 (0 %)');
    await category(/Kfz-Kosten/u);
    expect(tax()).toHaveValue('AT:vat.input.0 (0 %)');
  });

  it('asks before another step is opened while input is unsaved; staying keeps it, discarding leaves', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(row.getByRole('option', { name: /Büromaterial/u }));
    await user.click(screen.getByTestId('import-step-bank'));
    const dialog = await screen.findByRole('dialog', { name: 'Nicht gespeicherte Änderungen' });
    await user.click(within(dialog).getByRole('button', { name: 'Hierbleiben' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('Büromaterial');
    await user.click(screen.getByTestId('import-step-bank'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Nicht gespeicherte Änderungen' })).getByRole('button', { name: 'Änderungen verwerfen' }));
    expect(await screen.findByTestId('import-bank-form')).toBeInTheDocument();
  });

  it('leaves a step without a question when nothing was changed', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    await rowOf(/4200 Büromaterial/u);
    await user.click(screen.getByTestId('import-step-bank'));
    expect(await screen.findByTestId('import-bank-form')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('names the tax types the import knows and shows any other one as it is', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ([ACCOUNT_ROW('acc-1', 'Büromaterial', { taxType: 'custom', taxSetId: 's-1' }), ACCOUNT_ROW('acc-2', 'Reisen', { taxType: 'default' })])) }));
    renderApp('/settings/import?step=accounts');
    expect((await rowOf(/4200 Büromaterial/u)).getByText('Benutzerdefiniert (Steuerset)')).toBeInTheDocument();
    expect((await rowOf(/7700 Reisen/u)).getByText('default')).toBeInTheDocument();
  });

  it('the filter shows only the rows that are undecided', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    await rowOf(/7700 Reisen/u);
    await user.click(screen.getByRole('checkbox', { name: 'Nur offene Zeilen zeigen (1)' }));
    expect(screen.getByRole('region', { name: /4200 Büromaterial/u })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /7700 Reisen/u })).not.toBeInTheDocument();
  });

  it('shows the problems of an invalid row in words', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ([ACCOUNT_ROW('acc-1', 'Büromaterial', { category: 'at:ea.gone', taxCodeKey: 'AT:vat.input.20' }, { state: 'invalid', problems: ['account_mapping_category_unknown'] })])) }));
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    expect(row.getByText('Ungültig')).toBeInTheDocument();
    expect(row.getByText(/keine Ausgabenkategorie/u)).toBeInTheDocument();
    // the saved value is kept visible although it is not offered
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('at:ea.gone');
  });

  it('keeps the input and shows the refusal when the server refuses the mapping', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.set_account_mapping': () => fail(409, 'domain_error', 'No export.', { code: 'import_source_missing' }) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(row.getByRole('option', { name: /Reisekosten/u }));
    await user.click(screen.getByTestId('import-mapping-save'));
    expect(await screen.findByText('Wählen Sie zuerst den Export.')).toBeInTheDocument();
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('Reisekosten');
    expect(screen.getByTestId('import-mapping-dirty')).toBeInTheDocument();
  });

  it('sends the draft version it read and says so when the draft changed meanwhile', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/import_draft.set_bank_mapping': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'import_draft_changed', message: 'x' } } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=bank');
    const block = await rowOf(/Girokonto/u);
    await user.selectOptions(block.getByRole('combobox', { name: 'Zuordnung' }), 'bank_account');
    await user.click(screen.getByTestId('import-mapping-save'));
    expect(await screen.findByText(/von jemand anderem geändert/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/import_draft.set_bank_mapping')[0]?.body).toMatchObject({ expectedVersion: 3 });
  });

  it('is read-only without the right to change the import', async () => {
    mockApi(routes({}, ['ledger:read', 'import:read']));
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toBeDisabled();
    expect(row.getByRole('combobox', { name: 'Art' })).toBeDisabled();
    expect(screen.queryByTestId('import-mapping-save')).not.toBeInTheDocument();
  });

  it('says which step comes first when there is no plan, and asks for no mapping', async () => {
    const api = mockApi(routes({}, SCOPES, { plan: { state: 'scope_missing', code: null }, scope: { cutoverDate: null, closedThroughYear: null, closedThroughChosen: false, assumeBaseCurrency: false } }));
    renderApp('/settings/import?step=accounts');
    expect(await screen.findByText(/Zuerst kommt der Schritt „Jahre“/u)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zum Schritt „Jahre“' })).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/import_draft.account_mapping')).toHaveLength(0);
  });
});

describe('import: issued invoices', () => {
  it('has no target, only category and output tax code from the offer, and saves them', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.set_invoice_mapping': (call) => {
          saved = call.body.mapping;
          return ok({ ...SAVED, state: 'ok', problems: [] });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=invoices');
    const row = await rowOf(/default, 20 %/u);
    expect(row.queryByRole('combobox', { name: 'Art' })).not.toBeInTheDocument();
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('');
    await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(row.getByRole('option', { name: /Erlöse/u }));
    await user.click(row.getByRole('combobox', { name: 'Steuercode' }));
    await user.click(row.getByRole('option', { name: /Umsatzsteuer 20 %/u }));
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved).toEqual({
      version: 1,
      until: '2026-11-30',
      closedThrough: 2025,
      combinations: [{ taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 20, positions: 5, firstDate: '2026-02-01', lastDate: '2026-10-01', category: 'at:ea.revenue', taxCodeKey: 'AT:vat.output.20' }],
    });
  });
});

describe('import: bank accounts', () => {
  it('shows a block per check account, undecided, and explains the seam date', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import?step=bank');
    const block = await rowOf(/Girokonto/u);
    expect(block.getByText('AT611904300234573201')).toBeInTheDocument();
    expect(block.getByText(/40 vom 03\.01\.2024 bis 28\.11\.2026/u)).toBeInTheDocument();
    expect(block.getByRole('combobox', { name: 'Zuordnung' })).toHaveValue('');
    expect(block.queryByRole('textbox', { name: 'Nahtdatum' })).not.toBeInTheDocument();
    await user.selectOptions(block.getByRole('combobox', { name: 'Zuordnung' }), 'bank_account');
    // the server's proposal is there, the person did not type it
    expect(block.getByRole('textbox', { name: 'Name des Bankkontos in MARIE' })).toHaveValue('Girokonto');
    expect(block.getByRole('textbox', { name: 'IBAN des Bankkontos' })).toHaveValue('AT611904300234573201');
    expect(block.getByRole('textbox', { name: 'Nahtdatum' })).toHaveValue('28.11.2026');
    expect(block.getByText(/bis zu diesem Tag übernommen/u)).toBeInTheDocument();
    const cash = await rowOf(/^Kasse$/u);
    expect(cash.getByText('keine vor dem 30.11.2026')).toBeInTheDocument();
  });

  it('saves the targets, the bank account and the seam date in the shape of the command', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.set_bank_mapping': (call) => {
          saved = call.body.mapping;
          return ok({ ...SAVED, state: 'ok', problems: [] });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=bank');
    const block = await rowOf(/Girokonto/u);
    await user.selectOptions(block.getByRole('combobox', { name: 'Zuordnung' }), 'bank_account');
    const seam = block.getByRole('textbox', { name: 'Nahtdatum' });
    await user.clear(seam);
    await user.type(seam, '27.11.2026');
    const cash = await rowOf(/^Kasse$/u);
    await user.selectOptions(cash.getByRole('combobox', { name: 'Zuordnung' }), 'cash');
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.version).toBe(1);
    expect(saved.until).toBe('2026-11-30');
    expect(saved.checkAccounts[0]).toEqual({
      id: 'chk-1',
      name: 'Girokonto',
      iban: 'AT611904300234573201',
      type: 'online',
      transactionsBeforeUntil: 40,
      firstTransaction: '2024-01-03',
      lastTransaction: '2026-11-28',
      target: 'bank_account',
      bankAccount: { name: 'Girokonto', iban: 'AT611904300234573201' },
      seamDate: '2026-11-27',
    });
    expect(saved.checkAccounts[1]).toMatchObject({ id: 'chk-2', target: 'cash', seamDate: null });
  });

  it('does not send a seam date that cannot be read', async () => {
    const api = mockApi(routes({ 'POST /api/commands/import_draft.set_bank_mapping': () => ok(SAVED) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=bank');
    const block = await rowOf(/Girokonto/u);
    await user.selectOptions(block.getByRole('combobox', { name: 'Zuordnung' }), 'bank_account');
    const seam = block.getByRole('textbox', { name: 'Nahtdatum' });
    await user.clear(seam);
    await user.type(seam, 'gestern');
    await user.click(screen.getByTestId('import-mapping-save'));
    expect((await screen.findAllByText(/Nahtdatum ist nicht lesbar/u)).length).toBeGreaterThan(0);
    expect(api.callsTo('POST /api/commands/import_draft.set_bank_mapping')).toHaveLength(0);
  });

  it('is read-only without the right to change the import', async () => {
    mockApi(routes({}, ['ledger:read', 'import:read']));
    renderApp('/settings/import?step=bank');
    const block = await rowOf(/Girokonto/u);
    expect(block.getByRole('combobox', { name: 'Zuordnung' })).toBeDisabled();
    expect(screen.queryByTestId('import-mapping-save')).not.toBeInTheDocument();
  });
});

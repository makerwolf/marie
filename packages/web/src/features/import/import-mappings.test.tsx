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
    origin: 'person',
    reason: null,
    confirmed: true,
    ...overrides,
  },
  state: 'undecided',
  problems: [],
  groupable: false,
  computed: false,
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
      row: { taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 20, positions: 5, firstDate: '2026-02-01', lastDate: '2026-10-01', category: null, taxCodeKey: null, origin: 'person', reason: null, confirmed: true },
      state: 'undecided',
      problems: [],
      groupable: false,
      computed: false,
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

  it('shows the single positions of a combination in a dialog and leaves the form as it was', async () => {
    const positions = {
      total: 2,
      truncated: false,
      positions: [
        { sourceId: '7002:0', voucherId: '7002', date: '2026-03-05', supplierName: 'Zzyzx Papier', documentNumber: 'R-17', text: 'Bürobedarf', net: 10000, tax: 2000, gross: 12000, currency: 'EUR', payment: 'paid', hasFile: true, template: null },
        { sourceId: '7001:0', voucherId: '7001', date: '2026-01-02', supplierName: null, documentNumber: null, text: 'Kauf', net: 1000, tax: 0, gross: 1000, currency: 'USD', payment: 'none', hasFile: false, template: null },
      ],
    };
    let asked: Record<string, unknown> | undefined;
    mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping_positions': (call) => {
          asked = call.body;
          return ok(positions);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(row.getByRole('option', { name: /Büromaterial/u }));
    expect(screen.getByTestId('import-mapping-dirty')).toBeInTheDocument();
    await user.click(row.getByRole('button', { name: /Buchungen ansehen/u }));
    const dialog = await screen.findByTestId('import-positions');
    const rows = await within(dialog).findAllByTestId('import-position');
    expect(asked).toEqual({ accountId: 'acc-1', taxType: 'default', taxSetId: null, ratePercent: 20 });
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('Zzyzx Papier')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('100,00')).toBeInTheDocument();
    // a currency other than the base currency is named
    expect(within(rows[1] as HTMLElement).getAllByText(/10,00.*\$/u)).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).queryByText(/€/u)).not.toBeInTheDocument();
    await user.click(screen.getByTestId('import-positions-close'));
    await waitFor(() => expect(screen.queryByTestId('import-positions')).not.toBeInTheDocument());
    // the choice made before is still there; looking changed and saved nothing
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('Büromaterial');
    expect(screen.getByTestId('import-mapping-dirty')).toBeInTheDocument();
  });

  it('names the recurring voucher of a position and offers the document of its template where the voucher has no file', async () => {
    const template = { voucherId: '7100', name: 'Zzyzx Papier – Miete Lager', intervalMonths: 1, hasFile: true };
    const base = { date: '2026-03-05', supplierName: 'Zzyzx Papier', documentNumber: null, text: 'Miete', net: 10000, tax: 2000, gross: 12000, currency: 'EUR', payment: 'none' };
    const positions = {
      total: 4,
      truncated: false,
      positions: [
        { ...base, sourceId: '7101:0', voucherId: '7101', hasFile: false, template },
        { ...base, sourceId: '7102:0', voucherId: '7102', hasFile: true, template },
        { ...base, sourceId: '7103:0', voucherId: '7103', hasFile: false, template: { ...template, voucherId: '7200', hasFile: false } },
        { ...base, sourceId: '7104:0', voucherId: '7104', hasFile: false, template: null },
      ],
    };
    const api = mockApi(routes({ 'POST /api/commands/import_draft.account_mapping_positions': () => ok(positions), 'GET /api/import/sevdesk/files/voucher/7100': () => ({ body: {}, headers: { 'Content-Type': 'application/pdf' } }) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    await user.click(row.getByRole('button', { name: /Buchungen ansehen/u }));
    const dialog = await screen.findByTestId('import-positions');
    const rows = await within(dialog).findAllByTestId('import-position');
    expect(rows).toHaveLength(4);
    // no file of its own, the template has one: the document of the template is offered, named as such
    expect(within(rows[0] as HTMLElement).getByRole('button', { name: 'Wiederkehrender Beleg: Dokument der Vorlage ansehen' })).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('Gehört zum wiederkehrenden Beleg „Zzyzx Papier – Miete Lager“.')).toBeInTheDocument();
    // its own file: the ordinary button, and the line about the recurring voucher all the same
    expect(within(rows[1] as HTMLElement).getByRole('button', { name: 'Original zeigen' })).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).queryByRole('button', { name: /Vorlage/u })).not.toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByTestId('import-position-template')).toBeInTheDocument();
    // a template without a file, and no template: no file
    expect(within(rows[2] as HTMLElement).getByText('Keine Datei')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByTestId('import-position-template')).toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).getByText('Keine Datei')).toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).queryByTestId('import-position-template')).not.toBeInTheDocument();
    // the template's file is fetched under the template's id
    await user.click(within(rows[0] as HTMLElement).getByRole('button', { name: /Vorlage ansehen/u }));
    await waitFor(() => expect(api.callsTo('GET /api/import/sevdesk/files/voucher/7100')[0]).toBeDefined());
    expect(api.callsTo('GET /api/import/sevdesk/files/voucher/7101')).toHaveLength(0);
  });

  it('shows the form as clean after opening the positions of a row that was not touched', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping_positions': () => ok({ total: 0, truncated: false, positions: [] }) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Büromaterial/u);
    await user.click(row.getByRole('button', { name: /Buchungen ansehen/u }));
    expect(await screen.findByText('Zu dieser Kombination gibt es keine Positionen.')).toBeInTheDocument();
    expect(screen.queryByTestId('import-mapping-dirty')).not.toBeInTheDocument();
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
    const person = { origin: 'person', reason: null, confirmed: true };
    expect(saved).toEqual({
      version: 2,
      until: '2026-11-30',
      closedThrough: 2025,
      combinations: [
        { accountId: 'acc-1', accountNumber: '4200', accountName: 'Büromaterial', taxType: 'default', taxSetId: null, ratePercent: 20, positions: 12, firstDate: '2026-01-05', lastDate: '2026-11-20', target: 'receipt', category: 'at:ea.office', taxCodeKey: null, ...person },
        { accountId: 'acc-2', accountNumber: '7700', accountName: 'Reisen', taxType: 'default', taxSetId: null, ratePercent: 20, positions: 12, firstDate: '2026-01-05', lastDate: '2026-11-20', target: 'receipt', category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20', ...person },
      ],
    });
    await waitFor(() => expect(api.callsTo('POST /api/commands/import_draft.account_mapping').length).toBeGreaterThan(before));
  });

  it('shows the rows of revenue vouchers apart, with income categories and output codes only, and saves them with the direction (ADR-0045 slice 4)', async () => {
    let saved: any;
    const income = ACCOUNT_ROW('acc-3', 'Beratung', { direction: 'income' }, { categories: [{ key: 'at:ea.revenue', label: 'Erlöse', examples: null }], taxCodes: [{ key: 'AT:vat.output.20', ratePercent: 20, reverseCharge: false, label: 'Umsatzsteuer 20 %' }] });
    mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ([ACCOUNT_ROW('acc-1', 'Büromaterial'), income])),
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const section = await screen.findByTestId('import-income-rows');
    expect(within(section).getByRole('heading', { name: 'Einnahmen ohne eigene Rechnung' })).toBeInTheDocument();
    expect(within(section).getByText(/Auszahlungsabrechnungen/u)).toBeInTheDocument();
    // the expense row is not in that section
    expect(within(section).queryByText(/4200 Büromaterial/u)).not.toBeInTheDocument();
    const row = await rowOf(/7700 Beratung/u);
    // only two targets: an income receipt or "not an expense"
    expect(row.getByRole('combobox', { name: 'Art' }).querySelectorAll('option')).toHaveLength(2);
    await user.click(row.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(row.getByRole('option', { name: /Erlöse/u }));
    await user.click(row.getByRole('combobox', { name: 'Steuercode' }));
    await user.click(row.getByRole('option', { name: /Umsatzsteuer 20 %/u }));
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[0]['direction']).toBeUndefined();
    expect(saved.combinations[1]).toMatchObject({ accountId: 'acc-3', direction: 'income', target: 'receipt', category: 'at:ea.revenue', taxCodeKey: 'AT:vat.output.20' });
  });

  it('offers the refund of an expense on a revenue voucher row, takes over category and code of the expense row of the same account, and saves it with the expense lists (ADR-0045)', async () => {
    let saved: any;
    const expense = ACCOUNT_ROW('acc-3', 'Beratung', { category: 'at:ea.office', taxCodeKey: 'AT:vat.input.20' }, { state: 'decided' });
    const income = ACCOUNT_ROW(
      'acc-3',
      'Beratung',
      { direction: 'income' },
      {
        categories: [{ key: 'at:ea.revenue', label: 'Erlöse', examples: null }],
        taxCodes: [{ key: 'AT:vat.output.20', ratePercent: 20, reverseCharge: false, label: 'Umsatzsteuer 20 %' }],
        refundCategories: CATEGORIES,
        refundTaxCodes: TAX_CODES,
      },
    );
    mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ([expense, income])),
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const section = await screen.findByTestId('import-income-rows');
    expect(within(section).getByText(/Rücksendung/u)).toBeInTheDocument();
    const row = within(section);
    const target = row.getByRole('combobox', { name: 'Art' });
    expect(target.querySelectorAll('option')).toHaveLength(3);
    await user.selectOptions(target, 'expense_refund');
    // the expense lists are offered, and the expense row's values are taken over
    expect(row.getByText(/Erstattung einer Ausgabe: wird eine Gutschrift eines Lieferanten/u)).toBeInTheDocument();
    expect(row.getByRole('combobox', { name: 'Kategorie' })).toHaveDisplayValue(/Büromaterial/u);
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[1]).toMatchObject({ accountId: 'acc-3', direction: 'income', target: 'expense_refund', category: 'at:ea.office', taxCodeKey: 'AT:vat.input.20' });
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

  it.each([
    ['private', /als Privatentnahme/u],
    ['income_tax', /Teil Einkommensteuer/u],
  ] as const)('a row that is %s sends no category and no tax code, and says what happens to the payment', async (target, hint) => {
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
    await user.selectOptions(row.getByRole('combobox', { name: 'Art' }), target);
    expect(row.queryByRole('combobox', { name: 'Kategorie' })).not.toBeInTheDocument();
    expect(row.getByText(hint)).toBeInTheDocument();
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[1]).toMatchObject({ accountId: 'acc-2', target, category: null, taxCodeKey: null });
  });

  it('a vehicle account booked at 0 % shows the hint, a proposal in the fields, and sends the proposal once it is confirmed', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping': () =>
          ok(ACCOUNT_READ([ACCOUNT_ROW('acc-1', 'Benzin', { ratePercent: 0, category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20', origin: 'rule', reason: 'rule_name_vehicle', confirmed: false }, { vehicleZeroRate: true, state: 'proposal', groupable: true, computed: true }), ACCOUNT_ROW('acc-2', 'Reisen')])),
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
    // a proposal nobody confirmed is not stored: only the other row is sent
    expect(saved.combinations.map((row: any) => row.accountId)).toEqual(['acc-2']);
    saved = undefined;
    await user.click(row.getByTestId('import-confirm-row'));
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[0]).toMatchObject({ accountId: 'acc-1', target: 'receipt', category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20', origin: 'rule', reason: 'rule_name_vehicle', confirmed: true });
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

const PROPOSAL = (origin: 'standard' | 'rule' | 'agent', reason: string, over: Record<string, unknown> = {}) => ({ origin, reason, confirmed: false, ...over });

describe('import: proposals (ADR-0038)', () => {
  const proposalRows = () => [
    // two checked entries of the table with the same category: one group
    ACCOUNT_ROW('acc-1', 'Büromaterial', { category: 'at:ea.office', taxCodeKey: 'AT:vat.input.20', ...PROPOSAL('standard', 'standard_checked') }, { state: 'proposal', groupable: true, computed: true }),
    ACCOUNT_ROW('acc-2', 'Papier', { category: 'at:ea.office', taxCodeKey: 'AT:vat.input.20', ...PROPOSAL('standard', 'standard_checked') }, { state: 'proposal', groupable: true, computed: true }),
    // a rule that proposes only the tax code: it is in a group of its own and cannot be confirmed yet
    ACCOUNT_ROW('acc-3', 'Sonstiges', { taxCodeKey: 'AT:vat.input.20', ...PROPOSAL('rule', 'rule_single_tax_code') }, { state: 'proposal', groupable: true, computed: true }),
    // an unchecked entry of the table is confirmed row by row, and so is an agent's proposal that is stored
    ACCOUNT_ROW('acc-4', 'Reisen', { category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20', ...PROPOSAL('standard', 'standard_unchecked') }, { state: 'proposal', groupable: false, computed: true }),
    ACCOUNT_ROW('acc-5', 'Bewirtung', { category: 'at:ea.hospitality', taxCodeKey: 'AT:vat.input.20', ...PROPOSAL('agent', 'sieht nach Essen aus') }, { state: 'proposal', groupable: false, computed: false }),
    ACCOUNT_ROW('acc-6', 'Telefon'),
  ];

  it('shows groupable proposals filled in and grouped, the others to confirm one by one, with the origin in plain words', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(proposalRows())) }));
    renderApp('/settings/import?step=accounts');
    await rowOf(/4200 Büromaterial/u);
    const groups = await screen.findAllByTestId('import-proposal-group');
    expect(groups).toHaveLength(2);
    expect(within(groups[0] as HTMLElement).getByRole('heading', { name: 'Büromaterial (2 Kombinationen)' })).toBeInTheDocument();
    expect(within(groups[0] as HTMLElement).getByTestId('import-confirm-group')).toHaveTextContent('Alle 2 Vorschläge übernehmen');
    expect(within(groups[1] as HTMLElement).getByRole('heading', { name: /Ohne Kategorie/u })).toBeInTheDocument();
    // nothing in this group can be confirmed yet
    expect(within(groups[1] as HTMLElement).getByTestId('import-confirm-group')).toBeDisabled();
    expect(within(groups[1] as HTMLElement).getByText(/Eine Kombination ist unvollständig/u)).toBeInTheDocument();
    const singles = screen.getByTestId('import-proposal-singles');
    expect(within(singles).getByRole('heading', { name: 'Vorschläge einzeln bestätigen (2)' })).toBeInTheDocument();
    // filled in, with the origin and the reason; never "richtig" / "correct"
    const office = await rowOf(/4200 Büromaterial/u);
    expect(office.getByRole('combobox', { name: 'Kategorie' })).toHaveValue('Büromaterial');
    expect(office.getByTestId('import-row-origin')).toHaveTextContent('Übliche Zuordnung (Standardtabelle)');
    expect(office.getByText('Vorschlag')).toBeInTheDocument();
    expect((await rowOf(/7700 Bewirtung/u)).getByTestId('import-row-origin')).toHaveTextContent('Vorschlag eines Agenten – sieht nach Essen aus');
    expect(screen.getByText(/keine Aussage, dass er richtig ist/u)).toBeInTheDocument();
    // the row without a proposal is open and has no origin line
    expect((await rowOf(/7700 Telefon/u)).queryByTestId('import-row-origin')).not.toBeInTheDocument();
  });

  it('confirms a group with one action and saves the confirmed rows with their origin; what is not confirmed and was only computed is not sent', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(proposalRows())),
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const group = within((await screen.findAllByTestId('import-proposal-group'))[0] as HTMLElement);
    await user.click(group.getByTestId('import-confirm-group'));
    // confirmed: the origin stays, the group has nothing left to confirm
    expect((await rowOf(/4200 Büromaterial/u)).getByTestId('import-row-origin')).toHaveTextContent('Übliche Zuordnung (Standardtabelle), bestätigt');
    expect(group.queryByTestId('import-confirm-group')).not.toBeInTheDocument();
    expect(group.getByTestId('import-group-confirmed')).toHaveTextContent('Übernommen, noch nicht gespeichert');
    expect(screen.getByTestId('import-mapping-dirty')).toBeInTheDocument();
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.version).toBe(2);
    expect(saved.combinations.map((row: any) => [row.accountId, row.origin, row.reason, row.confirmed, row.category])).toEqual([
      ['acc-1', 'standard', 'standard_checked', true, 'at:ea.office'],
      ['acc-2', 'standard', 'standard_checked', true, 'at:ea.office'],
      // the agent's proposal is stored, and stays one until it is confirmed
      ['acc-5', 'agent', 'sieht nach Essen aus', false, 'at:ea.hospitality'],
      ['acc-6', 'person', null, true, null],
    ]);
  });

  it('counts the combinations not confirmed yet, drops the count after a group confirm and jumps to the first open row', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(proposalRows())) }));
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const group = within((await screen.findAllByTestId('import-proposal-group'))[0] as HTMLElement);
    const before = Number(/\d+/u.exec(screen.getByTestId('import-mapping-open-count').textContent ?? '')?.[0]);
    expect(before).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('import-mapping-open-count')).toHaveTextContent('noch nicht übernommen');
    await user.click(group.getByTestId('import-confirm-group'));
    expect(Number(/\d+/u.exec(screen.getByTestId('import-mapping-open-count').textContent ?? '')?.[0])).toBe(before - 2);
    await user.click(screen.getByTestId('import-mapping-jump-open'));
    const first = document.querySelector('[data-confirmed="no"] h3');
    expect(first).not.toBeNull();
    expect(first).toHaveFocus();
  });

  it('confirms a single proposal row by row, and a value the person changes becomes theirs', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(proposalRows())),
        'POST /api/commands/import_draft.set_account_mapping': (call) => {
          saved = call.body.mapping;
          return ok(SAVED);
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const trip = await rowOf(/7700 Reisen/u);
    await user.click(trip.getByTestId('import-confirm-row'));
    const food = await rowOf(/7700 Bewirtung/u);
    await user.click(food.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(food.getByRole('option', { name: /Reisekosten/u }));
    expect(food.queryByTestId('import-row-origin')).not.toBeInTheDocument();
    // the person completes a partial proposal: it is their decision, not the rule's
    const other = await rowOf(/7700 Sonstiges/u);
    expect(other.getByTestId('import-confirm-row')).toBeDisabled();
    await user.click(other.getByRole('combobox', { name: 'Kategorie' }));
    await user.click(other.getByRole('option', { name: /Reisekosten/u }));
    expect(other.queryByTestId('import-confirm-row')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    const byId = Object.fromEntries(saved.combinations.map((row: any) => [row.accountId, row]));
    expect(byId['acc-4']).toMatchObject({ origin: 'standard', reason: 'standard_unchecked', confirmed: true });
    expect(byId['acc-5']).toMatchObject({ origin: 'person', reason: null, confirmed: true, category: 'at:ea.travel' });
    expect(byId['acc-3']).toMatchObject({ origin: 'person', confirmed: true, category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20' });
    // the two checked ones were not touched: computed again at the next read
    expect(byId['acc-1']).toBeUndefined();
    expect(byId['acc-2']).toBeUndefined();
  });

  it('is read-only without the right to change the import: no confirm buttons', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(proposalRows())) }, ['ledger:read', 'import:read']));
    renderApp('/settings/import?step=accounts');
    await rowOf(/4200 Büromaterial/u);
    expect(screen.queryByTestId('import-confirm-group')).not.toBeInTheDocument();
    expect(screen.queryByTestId('import-confirm-row')).not.toBeInTheDocument();
  });

  it('groups the invoice mapping the same way', async () => {
    let saved: any;
    mockApi(
      routes({
        'POST /api/commands/import_draft.invoice_mapping': () => {
          const read = INVOICE_READ();
          const entry = read.rows[0] as any;
          return ok({ ...read, rows: [{ ...entry, row: { ...entry.row, category: 'at:ea.revenue', taxCodeKey: 'AT:vat.output.20', ...PROPOSAL('rule', 'rule_default_services') }, state: 'proposal', groupable: true, computed: true }] });
        },
        'POST /api/commands/import_draft.set_invoice_mapping': (call) => {
          saved = call.body.mapping;
          return ok({ ...SAVED, state: 'ok', problems: [] });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=invoices');
    const group = within(await screen.findByTestId('import-proposal-group'));
    expect(group.getByRole('heading', { name: 'Erlöse (1 Kombination)' })).toBeInTheDocument();
    await user.click(group.getByTestId('import-confirm-group'));
    await user.click(screen.getByTestId('import-mapping-save'));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved.combinations[0]).toMatchObject({ category: 'at:ea.revenue', taxCodeKey: 'AT:vat.output.20', origin: 'rule', reason: 'rule_default_services', confirmed: true });
  });

  it('says in English that a proposal is a proposal', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(proposalRows())) }));
    renderApp('/settings/import?step=accounts', { locale: 'en' });
    expect(await screen.findByText(/not a statement that it is right/u)).toBeInTheDocument();
    expect(screen.getAllByText('Usual mapping (standard table)').length).toBeGreaterThan(0);
  });
});

describe('import: vehicles (ADR-0038, section 8)', () => {
  const VEHICLE_ROW = (vehicle: 'none' | 'several' | 'covered') =>
    ACCOUNT_ROW('acc-1', 'Benzin', vehicle === 'covered' ? { category: 'at:ea.vehicle', taxCodeKey: 'AT:vat.input.20', origin: 'rule', reason: 'rule_vehicle_passenger_car', confirmed: false } : { category: 'at:ea.vehicle', taxCodeKey: null, origin: 'rule', reason: 'rule_name_vehicle', confirmed: false }, { vehicle, state: 'proposal', groupable: vehicle === 'covered', computed: true });

  it('asks for the vehicles above the rows, says why a tax code stays open, and reads the mapping again after a vehicle was added', async () => {
    let vehicles: any[] = [];
    let reads = 0;
    const api = mockApi(
      routes({
        'POST /api/commands/import_draft.account_mapping': () => {
          reads += 1;
          return ok({ ...ACCOUNT_READ([VEHICLE_ROW(vehicles.length === 0 ? 'none' : 'covered')]), vehicleQuestion: true, vehicles });
        },
        'POST /api/commands/vehicle.list': () => ok({ vehicles }),
        'POST /api/commands/vehicle.create': (call) => {
          const created = { id: '0198f0a0-0000-7000-8000-000000000003', createdAt: '2026-12-07T08:00:00.000Z', ...call.body };
          vehicles = [created];
          return ok({ vehicle: created });
        },
      }, [...SCOPES, 'ledger:write']),
    );
    const user = userEvent.setup();
    renderApp('/settings/import?step=accounts');
    const box = await screen.findByTestId('import-vehicles');
    expect(within(box).getByRole('heading', { name: 'Fahrzeuge' })).toBeInTheDocument();
    const row = await rowOf(/4200 Benzin/u);
    expect(row.getByTestId('import-vehicle-open')).toHaveTextContent('Kein Fahrzeug war im ganzen Zeitraum');

    const before = reads;
    await user.click(within(box).getByTestId('vehicle-new'));
    const form = within(box).getByTestId('vehicle-form');
    await user.type(within(form).getByLabelText(/Bezeichnung/u), 'Kombi');
    await user.type(within(form).getByLabelText(/Genutzt ab/u), '1.1.2026');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/vehicle.create')).toHaveLength(1));
    await waitFor(() => expect(reads).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByTestId('import-vehicle-open')).not.toBeInTheDocument());
    expect(within(await screen.findByTestId('import-vehicles')).getAllByTestId('vehicle-row')).toHaveLength(1);
  });

  it('has no box when no vehicle combination occurs', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok({ ...ACCOUNT_READ(), vehicleQuestion: false, vehicles: [] }) }));
    renderApp('/settings/import?step=accounts');
    await rowOf(/4200 Büromaterial/u);
    expect(screen.queryByTestId('import-vehicles')).not.toBeInTheDocument();
  });

  it('names the reason of a vehicle proposal and a tax code that stays open for several vehicles', async () => {
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok({ ...ACCOUNT_READ([VEHICLE_ROW('several')]), vehicleQuestion: true, vehicles: [] }), 'POST /api/commands/vehicle.list': () => ok({ vehicles: [] }) }));
    renderApp('/settings/import?step=accounts');
    const row = await rowOf(/4200 Benzin/u);
    expect(row.getByTestId('import-vehicle-open')).toHaveTextContent('Mehrere Fahrzeuge waren im Zeitraum');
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
      version: 2,
      until: '2026-11-30',
      closedThrough: 2025,
      combinations: [{ taxType: 'default', taxSetId: null, smallSettlement: false, ratePercent: 20, positions: 5, firstDate: '2026-02-01', lastDate: '2026-10-01', category: 'at:ea.revenue', taxCodeKey: 'AT:vat.output.20', origin: 'person', reason: null, confirmed: true }],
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

describe('import: an agent for the mappings (ADR-0038, section 7)', () => {
  it('shows a folded box with what the provider sees while a row is open, on both mapping pages', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    const { unmount } = renderApp('/settings/import?step=accounts');
    const box = await screen.findByTestId('import-agent-box');
    expect(box.tagName).toBe('DETAILS');
    expect(box).not.toHaveAttribute('open');
    await user.click(within(box).getByText('Mit einem Agenten bearbeiten (freiwillig)'));
    expect(box).toHaveAttribute('open');
    expect(within(box).getByText(/Namen der Buchungskonten, die Namen Ihrer Lieferanten und die Texte der Positionen/u)).toBeInTheDocument();
    expect(within(box).getByText(/Jede Zeile bestätigen Sie selbst, einzeln/u)).toBeInTheDocument();
    expect(within(box).getByTestId('import-agent-help-link')).toHaveAttribute('href', '/settings/import/agent');
    unmount();

    renderApp('/settings/import?step=invoices');
    const invoiceBox = await screen.findByTestId('import-agent-box');
    await user.click(within(invoiceBox).getByText('Mit einem Agenten bearbeiten (freiwillig)'));
    expect(within(invoiceBox).getByText(/Namen Ihrer Kunden und die Texte der Positionen/u)).toBeInTheDocument();
  });

  it('is gone once every row is decided', async () => {
    const decided = [ACCOUNT_ROW('acc-2', 'Reisen', { category: 'at:ea.travel', taxCodeKey: 'AT:vat.input.20' }, { state: 'decided' })];
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(decided)) }));
    renderApp('/settings/import?step=accounts');
    await rowOf(/7700 Reisen/u);
    expect(screen.queryByTestId('import-agent-box')).not.toBeInTheDocument();
  });

  it('confirms an agent proposal row by row: it is never in a group', async () => {
    const rows = [
      ACCOUNT_ROW('acc-5', 'Bewirtung', { category: 'at:ea.hospitality', taxCodeKey: 'AT:vat.input.20', ...PROPOSAL('agent', 'sieht nach Essen aus') }, { state: 'proposal', groupable: false, computed: false }),
      ACCOUNT_ROW('acc-6', 'Telefon', { category: 'at:ea.office', taxCodeKey: 'AT:vat.input.20', ...PROPOSAL('agent', 'Telefonrechnung') }, { state: 'proposal', groupable: false, computed: false }),
    ];
    mockApi(routes({ 'POST /api/commands/import_draft.account_mapping': () => ok(ACCOUNT_READ(rows)) }));
    renderApp('/settings/import?step=accounts');
    await rowOf(/7700 Bewirtung/u);
    expect(screen.queryByTestId('import-proposal-group')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('import-proposal-singles')).getByRole('heading', { name: 'Vorschläge einzeln bestätigen (2)' })).toBeInTheDocument();
  });

  it('has a help page with the command for this installation and a copy button', async () => {
    mockApi(routes());
    const user = userEvent.setup();
    renderApp('/settings/import/agent');
    const command = `claude mcp add --transport http --client-id marie-local-agent --callback-port 43111 marie ${window.location.origin}/mcp`;
    expect(await screen.findByRole('heading', { name: 'Agent für die Zuordnungen' })).toBeInTheDocument();
    expect(screen.getByTestId('import-agent-command')).toHaveValue(command);
    expect((screen.getByTestId('import-agent-request') as HTMLTextAreaElement).value).toContain('„Import begleiten“');
    await user.click(screen.getAllByRole('button', { name: 'Kopieren' })[0] as HTMLElement);
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(command));
  });

  it('is complete in English', async () => {
    mockApi(routes());
    renderApp('/settings/import/agent', { locale: 'en' });
    expect(await screen.findByRole('heading', { name: 'Agent for the mappings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '3. What the agent may and may not do' })).toBeInTheDocument();
    expect((screen.getByTestId('import-agent-request') as HTMLTextAreaElement).value).toContain('"Import begleiten"');
  });
});

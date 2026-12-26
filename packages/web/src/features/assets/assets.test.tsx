import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const CLASSES = {
  lowValueLimit: 100_000,
  lowValueCitation: '§ 13 EStG',
  lowValueCategoryKey: 'AT:ea.low_value_assets', neverAssetCategoryKeys: [], mayDeductInputVat: true,
  halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30, citation: '§ 7 Abs 2 EStG' },
  classes: [
    { key: 'AT:asset.camera', labels: { 'de-AT': 'Kamera und Objektive', en: 'Camera and lenses' }, proposedLifeYears: 5, minLifeYears: null, citation: null },
    { key: 'AT:asset.passenger_car', labels: { 'de-AT': 'Pkw und Kombi', en: 'Passenger car' }, proposedLifeYears: 8, minLifeYears: 8, citation: '§ 8 Abs 6 Z 1 EStG' },
  ],
};

const ASSET = (extra: Record<string, unknown> = {}) => ({
  id: 'as-1', designation: 'Kamera Z8', assetClass: 'AT:asset.camera', supplierName: 'Foto Handel GmbH', supplierAddress: 'Hauptstraße 1, 1010 Wien',
  acquisitionDate: '2026-03-15', inServiceDate: '2026-03-20', cost: 300_000, usefulLifeYears: 5, method: 'straight_line', receiptId: 'r-1', receiptLine: 1, journalEntryId: 'e-1',
  state: 'active', disposal: null, carriedOver: null, depreciation: 60_000, posted: null, remainingValue: 240_000, ...extra,
});

const LIST = {
  year: 2026,
  assets: [
    ASSET(),
    ASSET({ id: 'as-2', designation: 'Objektiv', supplierName: null, supplierAddress: null, acquisitionDate: '2026-09-01', inServiceDate: '2026-09-02', cost: 150_000, depreciation: 15_000, remainingValue: 135_000, receiptId: null, state: 'draft' }),
  ],
  totals: { cost: 450_000, depreciation: 75_000, posted: 0, remainingValue: 375_000 },
};

function routes(overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'POST /api/commands/asset.classes': () => ok(CLASSES),
    'POST /api/commands/asset.list': () => ok(LIST),
    'POST /api/commands/asset.take_over_candidates': () => ok({ carryOverDate: null, candidates: [] }),
    ...overrides,
  });
}

describe('the export of the register', () => {
  it('has PDF and CSV buttons for the shown year, asks the server in the language of the screen and saves the file', async () => {
    const create = vi.fn((_blob: Blob) => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const api = mockApi(routes({ 'POST /api/commands/asset.register_export': () => ok({ fileName: 'anlageverzeichnis-2026.csv', mimeType: 'text/csv', sha256: 'x', size: 3, contentBase64: btoa('a;b') }) }));
    const user = userEvent.setup();
    renderApp('/assets?year=2026');
    const group = await screen.findByRole('group', { name: 'Anlageverzeichnis 2026 herunterladen' });
    expect(within(group).getByRole('button', { name: 'PDF' })).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'CSV' }));
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(api.callsTo('POST /api/commands/asset.register_export')[0]?.body).toEqual({ year: 2026, format: 'csv', locale: 'de' });
    expect(await (create.mock.calls[0]?.[0] as Blob).text()).toBe('a;b');
    click.mockRestore();
  });

  it('shows a refusal in plain words', async () => {
    mockApi(routes({ 'POST /api/commands/asset.register_export': () => fail(422, 'domain_error', 'no pdf', { code: 'pdf_not_available' }) }));
    const user = userEvent.setup();
    renderApp('/assets?year=2026');
    await user.click(await screen.findByTestId('export-pdf'));
    expect(await screen.findByText('Dieser Server kann das Verzeichnis nicht als PDF erstellen.')).toBeInTheDocument();
  });

  it('has no buttons while the year holds no booked asset', async () => {
    mockApi(routes({ 'POST /api/commands/asset.list': () => ok({ ...LIST, assets: [LIST.assets[1]] }) }));
    renderApp('/assets?year=2026');
    await screen.findAllByTestId('asset-row');
    expect(screen.queryByTestId('export-pdf')).not.toBeInTheDocument();
  });
});

describe('the asset register', () => {
  it('is in the main navigation, next to the journal, for people who may read the ledger', async () => {
    mockApi(routes());
    renderApp('/assets?year=2026');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    const names = within(nav).getAllByRole('link').map((link) => link.textContent);
    expect(names.indexOf('Anlagen')).toBe(names.indexOf('Journal') + 1);
    expect(await screen.findByRole('heading', { name: 'Anlageverzeichnis', level: 1 })).toBeInTheDocument();
  });

  it('is left out of the navigation without the scope', async () => {
    mockApi(routes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['receipts:read'] })) }));
    renderApp('/receipts');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    expect(within(nav).queryByRole('link', { name: 'Anlagen' })).not.toBeInTheDocument();
  });

  it('lists the assets of the year with the planned depreciation, the remaining value, the supplier and a link to the receipt, and a totals row', async () => {
    const api = mockApi(routes());
    renderApp('/assets?year=2026');
    const table = await screen.findByRole('table', { name: 'Anlagen im Jahr 2026' });
    expect(api.callsTo('POST /api/commands/asset.list')[0]?.body).toMatchObject({ year: 2026 });
    const rows = within(table).getAllByTestId('asset-row');
    expect(rows).toHaveLength(2);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByRole('link', { name: 'Kamera Z8' })).toHaveAttribute('href', '/assets/as-1');
    expect(first.getByText('Kamera und Objektive')).toBeInTheDocument();
    expect(first.getByText('15.03.2026')).toBeInTheDocument();
    expect(first.getByText('20.03.2026')).toBeInTheDocument();
    expect(first.getByText('Foto Handel GmbH')).toBeInTheDocument();
    expect(first.getByText('Hauptstraße 1, 1010 Wien')).toBeInTheDocument();
    expect(first.getByText(/^3\.000,00\s€/u)).toBeInTheDocument();
    expect(first.getByText('5 Jahre')).toBeInTheDocument();
    expect(first.getByText(/^600,00\s€/u)).toBeInTheDocument();
    expect(first.getByText('geplant')).toBeInTheDocument();
    expect(first.getByText(/^2\.400,00\s€/u)).toBeInTheDocument();
    expect(first.getByRole('link', { name: 'Beleg zu Kamera Z8 öffnen' })).toHaveAttribute('href', '/receipts/r-1');
    const second = within(rows[1] as HTMLElement);
    expect(second.getByText('Entwurf')).toBeInTheDocument();
    expect(second.queryByRole('link', { name: /Beleg zu/u })).not.toBeInTheDocument();
    const totals = within(screen.getByTestId('asset-totals'));
    expect(totals.getByText('Summe')).toBeInTheDocument();
    expect(totals.getByText(/^4\.500,00\s€/u)).toBeInTheDocument();
    expect(totals.getByText(/^750,00\s€/u)).toBeInTheDocument();
    expect(totals.getByText(/^3\.750,00\s€/u)).toBeInTheDocument();
    expect(screen.getByTestId('assets-planned-note')).toHaveTextContent(/Geplant heißt.*noch nicht gebucht.*ab dem 1\. Dezember/u);
  });

  it('shows posted depreciation as "gebucht" with a link to the entry, the planned one as "geplant", and the posted total', async () => {
    mockApi(routes({
      'POST /api/commands/asset.list': () => ok({ ...LIST, assets: [ASSET({ posted: { entryId: 'e-9', amount: 60_000 } }), LIST.assets[1]], totals: { ...LIST.totals, posted: 60_000 } }),
    }));
    renderApp('/assets?year=2026');
    const rows = await screen.findAllByTestId('asset-row');
    const first = within(rows[0] as HTMLElement);
    expect(first.getByText(/^600,00\s€/u)).toBeInTheDocument();
    expect(first.getByRole('link', { name: 'gebucht: Abschreibung von Kamera Z8 im Journal öffnen' })).toHaveAttribute('href', '/journal/e-9');
    expect(first.getByText('gebucht')).toBeInTheDocument();
    expect(first.queryByText('geplant')).not.toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('geplant')).toBeInTheDocument();
    expect(screen.getByTestId('asset-totals-posted')).toHaveTextContent(/davon gebucht: 600,00\s€/u);
  });

  it('asks for another year with the year selector and the arrows', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ 'POST /api/commands/asset.list': (call) => ok({ year: call.body.year, assets: [], totals: { cost: 0, depreciation: 0, posted: 0, remainingValue: 0 } }) }));
    renderApp('/assets?year=2026');
    expect(await screen.findByTestId('assets-empty')).toHaveTextContent('Für 2026 gibt es keine Anlagen.');
    await user.click(screen.getByRole('button', { name: 'Vorjahr' }));
    expect(await screen.findByText('Für 2025 gibt es keine Anlagen.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/asset.list').map((call) => call.body.year)).toEqual([2026, 2025]);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Jahr' }), '2024');
    expect(await screen.findByText('Für 2024 gibt es keine Anlagen.')).toBeInTheDocument();
  });

  it('says so when the country has no asset rules', async () => {
    mockApi(routes({ 'POST /api/commands/asset.list': () => fail(422, 'domain_error', 'The country module has no asset rules.', { code: 'assets_not_supported' }) }));
    renderApp('/assets?year=2026');
    expect(await screen.findByText(/keine Anlagenverwaltung hinterlegt/u)).toBeInTheDocument();
  });
});

describe('one asset', () => {
  const DETAIL = { ...ASSET(), plan: [
    { year: 2026, amount: 60_000, remainingValue: 240_000, posted: null },
    { year: 2027, amount: 60_000, remainingValue: 180_000, posted: null },
    { year: 2028, amount: 60_000, remainingValue: 120_000, posted: null },
    { year: 2029, amount: 60_000, remainingValue: 60_000, posted: null },
    { year: 2030, amount: 60_000, remainingValue: 0, posted: null },
  ] };

  it('shows its facts and the plan for every year, marked as planned, with a link to the receipt', async () => {
    mockApi(routes({ 'POST /api/commands/asset.get': () => ok(DETAIL) }));
    renderApp('/assets/as-1');
    expect(await screen.findByRole('heading', { name: 'Kamera Z8', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zum Anlageverzeichnis' })).toHaveAttribute('href', '/assets');
    expect(screen.getByRole('link', { name: 'Beleg, Zeile 1' })).toHaveAttribute('href', '/receipts/r-1');
    const plan = screen.getByTestId('asset-plan');
    const rows = within(plan).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(5);
    expect(within(rows[0] as HTMLElement).getByText('2026')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/^600,00\s€/u)).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('geplant')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/^2\.400,00\s€/u)).toBeInTheDocument();
    expect(within(rows[4] as HTMLElement).getByText(/^0,00\s€/u)).toBeInTheDocument();
  });
});

describe('posting the depreciation of a year', () => {
  const POSTED = { year: 2026, entryDate: '2026-12-31', planned: 1, posted: 1, skipped: 0, postedAmount: 60_000, entries: [{ assetId: 'as-1', designation: 'Kamera Z8', amount: 60_000, status: 'posted', entryId: 'e-9', sequenceNo: 41 }] };
  const at = (iso: string): void => void vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });
  afterEach(() => vi.useRealTimers());

  it('shows what would be posted, posts only after the confirmation, and shows the result and the changed register', async () => {
    at('2026-12-02T10:00:00');
    const user = userEvent.setup();
    let done = false;
    const api = mockApi(routes({
      'POST /api/commands/asset.list': () => ok(done ? { ...LIST, assets: [ASSET({ posted: { entryId: 'e-9', amount: 60_000 } }), LIST.assets[1]], totals: { ...LIST.totals, posted: 60_000 } } : LIST),
      'POST /api/commands/asset.post_depreciation': () => {
        done = true;
        return ok(POSTED);
      },
    }));
    renderApp('/assets?year=2026');
    await user.click(await screen.findByRole('button', { name: 'AfA 2026 buchen' }));
    const dialog = await screen.findByRole('dialog', { name: 'AfA 2026 buchen' });
    expect(within(dialog).getByText(/zum 31\.12\.2026/u)).toBeInTheDocument();
    const preview = within(within(dialog).getByTestId('post-depreciation-preview'));
    expect(preview.getByText('Kamera Z8')).toBeInTheDocument();
    expect(preview.queryByText('Objektiv')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('post-depreciation-total')).toHaveTextContent(/^600,00\s€/u);
    expect(api.callsTo('POST /api/commands/asset.post_depreciation')).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: 'Jetzt buchen' }));
    expect(api.callsTo('POST /api/commands/asset.post_depreciation')[0]?.body).toEqual({ year: 2026 });
    const result = await within(dialog).findByTestId('post-depreciation-result');
    expect(result).toHaveTextContent('1 Abschreibung gebucht, 0 schon vorher gebucht');
    expect(within(result).getByRole('link', { name: 'Buchung öffnen' })).toHaveAttribute('href', '/journal/e-9');
    await user.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    expect(await screen.findByRole('link', { name: 'gebucht: Abschreibung von Kamera Z8 im Journal öffnen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'AfA 2026 buchen' })).not.toBeInTheDocument();
    expect(screen.getByTestId('post-depreciation-done')).toHaveTextContent('Die AfA 2026 ist für alle Anlagen gebucht.');
  });

  it('says when posting becomes possible instead of offering it before 1 December', async () => {
    at('2026-06-10T10:00:00');
    mockApi(routes());
    renderApp('/assets?year=2026');
    expect(await screen.findByTestId('post-depreciation-later')).toHaveTextContent('Die AfA 2026 kann ab dem 1. Dezember 2026 gebucht werden.');
    expect(screen.queryByRole('button', { name: 'AfA 2026 buchen' })).not.toBeInTheDocument();
  });

  it('is not offered without the right to post', async () => {
    at('2026-12-02T10:00:00');
    mockApi(routes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })) }));
    renderApp('/assets?year=2026');
    await screen.findAllByTestId('asset-row');
    expect(screen.queryByRole('button', { name: 'AfA 2026 buchen' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('post-depreciation-later')).not.toBeInTheDocument();
  });

  it('shows a refusal of the server in German inside the dialog and posts nothing', async () => {
    at('2026-12-02T10:00:00');
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/asset.post_depreciation': () => fail(422, 'domain_error', 'No depreciation category.', { code: 'depreciation_account_missing' }) }));
    renderApp('/assets?year=2026');
    await user.click(await screen.findByRole('button', { name: 'AfA 2026 buchen' }));
    const dialog = await screen.findByRole('dialog', { name: 'AfA 2026 buchen' });
    await user.click(within(dialog).getByRole('button', { name: 'Jetzt buchen' }));
    expect(await within(dialog).findByText(/fehlt im Kontenplan/u)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Jetzt buchen' })).toBeEnabled();
  });

  it('shows the plan of one asset with the posted year linked to its entry', async () => {
    mockApi(routes({
      'POST /api/commands/asset.get': () => ok({ ...ASSET(), plan: [
        { year: 2026, amount: 60_000, remainingValue: 240_000, posted: { entryId: 'e-9', amount: 60_000 } },
        { year: 2027, amount: 60_000, remainingValue: 180_000, posted: null },
      ] }),
    }));
    renderApp('/assets/as-1');
    const rows = within(await screen.findByTestId('asset-plan')).getAllByRole('row').slice(1);
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'gebucht: Abschreibung 2026 im Journal öffnen' })).toHaveAttribute('href', '/journal/e-9');
    expect(within(rows[0] as HTMLElement).queryByText('geplant')).not.toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('geplant')).toBeInTheDocument();
  });
});

describe('disposing of an asset', () => {
  const PLAN = [
    { year: 2026, amount: 60_000, remainingValue: 240_000, posted: null },
    { year: 2027, amount: 60_000, remainingValue: 180_000, posted: null },
  ];
  const DETAIL = { ...ASSET(), plan: PLAN };
  const DISPOSAL = { date: '2026-06-30', kind: 'sold', proceeds: 200_000, bookValue: 270_000, depreciationEntryId: 'e-20', bookValueEntryId: 'e-21' };
  const CLASSES_WITH_RULE = { ...CLASSES, halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30, citation: '§ 7 Abs 2 EStG' } };
  const withRule = {
    'POST /api/commands/asset.classes': () => ok(CLASSES_WITH_RULE),
    'POST /api/commands/asset.dispose_preview': () => ok({ id: 'as-1', year: 2026, depreciation: 30_000, depreciationPosted: false, bookValue: 270_000 }),
  };

  it('offers "Ausscheiden" only with the right to post', async () => {
    mockApi(routes({ ...withRule, 'POST /api/commands/asset.get': () => ok(DETAIL), 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read'] })) }));
    renderApp('/assets/as-1');
    await screen.findByRole('heading', { name: 'Kamera Z8', level: 1 });
    expect(screen.queryByRole('button', { name: 'Ausscheiden' })).not.toBeInTheDocument();
  });

  it('shows the figures first, hides the proceeds for a scrapping, and posts only after the confirmation', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(DETAIL),
      'POST /api/commands/asset.dispose': () => ok({ id: 'as-1', date: '2026-06-30', kind: 'sold', proceeds: 200_000, depreciation: 30_000, depreciationEntryId: 'e-20', bookValue: 270_000, bookValueEntryId: 'e-21' }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog', { name: /Anlage ausscheiden: Kamera Z8/u });
    expect(within(dialog).getByText('Eine Entnahme ins Privatvermögen kann MARIE noch nicht buchen.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Erlöse aus Anlagenverkauf/u)).toBeInTheDocument();
    const date = within(dialog).getByLabelText(/Datum des Ausscheidens/u);
    await user.clear(date);
    await user.type(date, '30.6.2026');
    // in service 20 March: half of 600,00 is 300,00; 3 000 - 300 = 2 700
    expect(await within(dialog).findByTestId('dispose-preview-depreciation')).toHaveTextContent(/^300,00\s€/u);
    expect(within(dialog).getByTestId('dispose-preview-book-value')).toHaveTextContent(/^2\.700,00\s€/u);
    expect(api.callsTo('POST /api/commands/asset.dispose_preview').map((c) => c.body)).toContainEqual({ id: 'as-1', date: '2026-06-30', kind: 'sold' });
    expect(within(dialog).getByText(/Annahme/u)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Verkaufserlös, netto'), '2.000,00');
    await user.click(within(dialog).getByRole('radio', { name: /Verschrottet/u }));
    expect(within(dialog).queryByLabelText('Verkaufserlös, netto')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /Verkauft/u }));
    expect(api.callsTo('POST /api/commands/asset.dispose')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText('Verkaufserlös, netto'));
    await user.type(within(dialog).getByLabelText('Verkaufserlös, netto'), '2.000,00');

    await user.click(within(dialog).getByRole('button', { name: 'Ausscheiden buchen' }));
    expect(api.callsTo('POST /api/commands/asset.dispose')[0]?.body).toEqual({ id: 'as-1', date: '2026-06-30', kind: 'sold', proceeds: 200_000 });
    const result = await within(dialog).findByTestId('dispose-result');
    expect(result).toHaveTextContent('Die Anlage ist ausgeschieden (Verkauft, 30.06.2026).');
    const links = within(result).getAllByRole('link', { name: 'Buchung öffnen' });
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/journal/e-20', '/journal/e-21']);
  });

  it('sends no proceeds for a scrapping', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(DETAIL),
      'POST /api/commands/asset.dispose': () => ok({ id: 'as-1', date: '2026-06-30', kind: 'scrapped', proceeds: 0, depreciation: 30_000, depreciationEntryId: 'e-20', bookValue: 270_000, bookValueEntryId: null }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog');
    const date = within(dialog).getByLabelText(/Datum des Ausscheidens/u);
    await user.clear(date);
    await user.type(date, '30.6.2026');
    await user.click(within(dialog).getByRole('radio', { name: /Verschrottet/u }));
    await user.click(within(dialog).getByRole('button', { name: 'Ausscheiden buchen' }));
    expect(api.callsTo('POST /api/commands/asset.dispose')[0]?.body).toEqual({ id: 'as-1', date: '2026-06-30', kind: 'scrapped' });
    expect(await within(dialog).findByText('keine Buchung nötig')).toBeInTheDocument();
  });

  it('a return to the supplier: from the acquisition date on, with the refund, and says where the refund is booked', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(DETAIL),
      'POST /api/commands/asset.dispose': () => ok({ id: 'as-1', date: '2026-06-30', kind: 'returned', proceeds: 300_000, depreciation: 0, depreciationEntryId: null, bookValue: 300_000, bookValueEntryId: 'e-21' }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: /Zurückgegeben/u }));
    expect(within(dialog).getByText(/Die Erstattung selbst buchen Sie/u)).toBeInTheDocument();
    const date = within(dialog).getByLabelText(/Datum des Ausscheidens/u);
    await user.clear(date);
    await user.type(date, '30.6.2026');
    await user.type(within(dialog).getByLabelText('Erstattung, netto'), '3.000,00');
    await user.click(within(dialog).getByRole('button', { name: 'Ausscheiden buchen' }));
    expect(api.callsTo('POST /api/commands/asset.dispose')[0]?.body).toEqual({ id: 'as-1', date: '2026-06-30', kind: 'returned', proceeds: 300_000 });
    expect(await within(dialog).findByTestId('dispose-result')).toHaveTextContent('Zurückgegeben, 30.06.2026');
  });

  it('says in German what to do when depreciation stands after the disposal date', async () => {
    const user = userEvent.setup();
    mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(DETAIL),
      'POST /api/commands/asset.dispose': () => fail(422, 'domain_error', 'after', { code: 'depreciation_after_disposal' }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Ausscheiden buchen' }));
    expect(await within(dialog).findByText(/Abschreibung nach dem Ausscheidungsdatum gebucht/u)).toBeInTheDocument();
    expect(within(dialog).getByTestId('dispose-hint')).toHaveTextContent('Was tun: Stornieren Sie die Abschreibung nach dem Datum des Ausscheidens');
    expect(within(dialog).getByRole('link', { name: 'Anlage öffnen' })).toHaveAttribute('href', '/assets/as-1');
  });

  it('marks a date before the in-service date at the field, and shows the refusal of the server in German', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(DETAIL),
      'POST /api/commands/asset.dispose': () => fail(422, 'domain_error', 'early', { code: 'disposal_before_in_service' }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog');
    const date = within(dialog).getByLabelText(/Datum des Ausscheidens/u);
    await user.clear(date);
    await user.type(date, '1.3.2026');
    await user.click(within(dialog).getByRole('button', { name: 'Ausscheiden buchen' }));
    expect(await within(dialog).findByText('Das Datum liegt vor der Inbetriebnahme der Anlage.')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/asset.dispose')).toHaveLength(0);
    // a date the browser lets through but the server refuses (e.g. a taken-over asset before its carry-over date)
    await user.clear(date);
    await user.type(date, '30.6.2026');
    await user.click(within(dialog).getByRole('button', { name: 'Ausscheiden buchen' }));
    expect(await within(dialog).findByText('Das Ausscheiden darf nicht vor der Inbetriebnahme der Anlage liegen.')).toBeInTheDocument();
    expect(within(dialog).queryByText('Das Datum liegt vor der Inbetriebnahme der Anlage.')).not.toBeInTheDocument();
  });

  it('points to the register when an earlier year is not depreciated', async () => {
    const user = userEvent.setup();
    mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(DETAIL),
      'POST /api/commands/asset.dispose': () => fail(422, 'domain_error', 'missing', { code: 'depreciation_missing' }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Ausscheiden buchen' }));
    const hint = await within(dialog).findByTestId('dispose-hint');
    expect(hint).toHaveTextContent('Buchen Sie zuerst die Abschreibung der früheren Jahre');
    expect(within(hint).getByRole('link', { name: 'Anlageverzeichnis öffnen' })).toHaveAttribute('href', expect.stringContaining('/assets'));
  });

  it('uses server-side asset.dispose_preview values (e.g. for carried-over assets or already posted depreciation)', async () => {
    const user = userEvent.setup();
    mockApi(routes({
      'POST /api/commands/asset.get': () => ok({ ...DETAIL, carriedOver: { on: '2026-01-01', value: 150_000, computedValue: 150_000, remainingLifeYears: 2, remainingLifeTyped: true } }),
      'POST /api/commands/asset.dispose_preview': () => ok({ id: 'as-1', year: 2026, depreciation: 0, depreciationPosted: true, bookValue: 75_000 }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('dispose-preview-depreciation')).toHaveTextContent('–');
    expect(within(dialog).getByTestId('dispose-preview-book-value')).toHaveTextContent(/^750,00\s€/u);
  });

  it('shows asset.dispose_preview errors immediately before submit', async () => {
    const user = userEvent.setup();
    mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(DETAIL),
      'POST /api/commands/asset.dispose_preview': () => fail(422, 'domain_error', 'missing', { code: 'depreciation_missing' }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden' }));
    const dialog = await screen.findByRole('dialog');
    const hint = await within(dialog).findByTestId('dispose-hint');
    expect(hint).toHaveTextContent('Buchen Sie zuerst die Abschreibung der früheren Jahre');
    expect(within(dialog).queryByTestId('dispose-preview')).not.toBeInTheDocument();
  });

  it('shows a disposed asset with its block, links, the plan ending at the disposal year, and takes the disposal back after a confirmation', async () => {
    const user = userEvent.setup();
    let undone = false;
    const api = mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok(undone ? DETAIL : { ...DETAIL, disposal: DISPOSAL, plan: [{ year: 2026, amount: 30_000, remainingValue: 0, posted: null }] }),
      'POST /api/commands/asset.undo_disposal': () => {
        undone = true;
        return ok({ id: 'as-1', reversedEntryIds: ['x'] });
      },
    }));
    renderApp('/assets/as-1');
    const block = await screen.findByTestId('asset-disposal');
    expect(block).toHaveTextContent('30.06.2026');
    expect(block).toHaveTextContent('Verkauft');
    expect(block).toHaveTextContent(/2\.000,00\s€/u);
    expect(block).toHaveTextContent(/2\.700,00\s€/u);
    expect(within(block).getAllByRole('link', { name: 'Buchung öffnen' }).map((link) => link.getAttribute('href'))).toEqual(['/journal/e-20', '/journal/e-21']);
    expect(within(screen.getByTestId('asset-plan')).getAllByRole('row')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Ausscheiden' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ausscheiden rückgängig machen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ausscheiden rückgängig machen?' });
    expect(api.callsTo('POST /api/commands/asset.undo_disposal')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Rückgängig machen' }));
    expect(api.callsTo('POST /api/commands/asset.undo_disposal')[0]?.body).toEqual({ id: 'as-1' });
    expect(await screen.findByRole('button', { name: 'Ausscheiden' })).toBeInTheDocument();
    expect(screen.queryByTestId('asset-disposal')).not.toBeInTheDocument();
  });

  it('shows a refusal of the undoing inside its dialog', async () => {
    const user = userEvent.setup();
    mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.get': () => ok({ ...DETAIL, disposal: DISPOSAL }),
      'POST /api/commands/asset.undo_disposal': () => fail(422, 'domain_error', 'closed', { code: 'period_closed' }),
    }));
    renderApp('/assets/as-1');
    await user.click(await screen.findByRole('button', { name: 'Ausscheiden rückgängig machen' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Rückgängig machen' }));
    expect(await within(dialog).findByText('Dieser Zeitraum ist abgeschlossen.')).toBeInTheDocument();
  });

  it('marks a disposed asset in the register with its kind, date and book value', async () => {
    mockApi(routes({
      ...withRule,
      'POST /api/commands/asset.list': () => ok({ ...LIST, assets: [ASSET({ disposal: DISPOSAL, depreciation: 30_000, remainingValue: 0 }), ASSET({ id: 'as-3', designation: 'Laptop', disposal: { ...DISPOSAL, kind: 'scrapped', proceeds: 0 } })] }),
    }));
    renderApp('/assets?year=2026');
    const marks = await screen.findAllByTestId('asset-disposed');
    expect(marks[0]).toHaveTextContent('verkauft am 30.06.2026');
    expect(marks[0]).toHaveTextContent(/Buchwert beim Ausscheiden:\s2\.700,00\s€/u);
    expect(marks[1]).toHaveTextContent('verschrottet am 30.06.2026');
  });
});

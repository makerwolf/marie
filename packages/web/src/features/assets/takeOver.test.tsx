import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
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
  id: 'as-1', designation: 'Kamera Z8', assetClass: 'AT:asset.camera', supplierName: 'Foto Handel GmbH', supplierAddress: null,
  acquisitionDate: '2022-03-15', inServiceDate: '2022-03-20', cost: 300_000, usefulLifeYears: 5, method: 'straight_line', receiptId: null, receiptLine: null, journalEntryId: null,
  state: 'active', disposal: null, carriedOver: null, importCandidateKey: null, depreciation: 20_000, posted: null, remainingValue: 30_000, ...extra,
});

const LIST = { year: 2026, assets: [ASSET()], totals: { cost: 300_000, depreciation: 20_000, posted: 0, remainingValue: 30_000 } };

function routes(overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'POST /api/commands/asset.classes': () => ok(CLASSES),
    'POST /api/commands/asset.list': () => ok(LIST),
    'POST /api/commands/asset.take_over_candidates': () => ok({ carryOverDate: null, candidates: [] }),
    ...overrides,
  });
}

const CANDIDATE = (extra: Record<string, unknown> = {}) => ({
  key: 'sevdesk:77:1', receiptId: 'r-9', position: 1, description: 'Laptop', net: 120_000, currency: 'EUR', date: '2025-05-10', supplierName: 'Elektro GmbH',
  documentNumber: 'ER-1', status: 'open', assetId: null, ...extra,
});
const WITH_DATE = (candidates: unknown[] = []): Record<string, Handler> => ({ 'POST /api/commands/asset.take_over_candidates': () => ok({ carryOverDate: '2026-01-01', candidates }) });
const TAKEN = ASSET({ id: 'as-9', designation: 'Laptop', carriedOver: { on: '2026-01-01', value: 50_000, computedValue: 48_000, remainingLifeYears: 2.5, remainingLifeTyped: true }, journalEntryId: 'e-90' });
const DONE = { id: 'as-9', carryOverDate: '2026-01-01', remainingValue: 50_000, computedValue: 48_000, remainingLifeYears: 2.5, entryId: 'e-90', sequenceNo: 1, plan: [] };

describe('assets taken over from the old system', () => {
  it('offers no action without a carry-over date and says why', async () => {
    mockApi(routes());
    renderApp('/assets?year=2026');
    expect(await screen.findByTestId('take-over-unavailable')).toHaveTextContent('Import');
    expect(screen.queryByRole('button', { name: 'Anlage übernehmen' })).not.toBeInTheDocument();
  });

  it('takes an asset over from the form and sends the figures as typed', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ ...WITH_DATE(), 'POST /api/commands/asset.take_over': () => ok(DONE) }));
    renderApp('/assets?year=2026');
    await user.click(await screen.findByRole('button', { name: 'Anlage übernehmen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('take-over-date')).toHaveTextContent('01.01.2026');
    expect(within(dialog).getByText(/kein Aufwand/u)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Bezeichnung'), 'Kamera alt');
    await user.selectOptions(within(dialog).getByLabelText('Anlagenklasse'), 'AT:asset.camera');
    expect(within(dialog).getByLabelText(/Nutzungsdauer in Jahren/u)).toHaveValue('5');
    await user.type(within(dialog).getByLabelText(/Angeschafft/u), '15.03.2022');
    await user.type(within(dialog).getByLabelText(/In Betrieb genommen am/u), '20.03.2022');
    await user.type(within(dialog).getByLabelText('Anschaffungskosten, netto'), '3.000,00');
    await user.type(within(dialog).getByLabelText('Restwert am 01.01.2026'), '500,00');
    await user.type(within(dialog).getByLabelText(/Restnutzungsdauer in Jahren/u), '2,5');
    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }));
    expect(api.callsTo('POST /api/commands/asset.take_over')[0]?.body).toEqual({
      designation: 'Kamera alt', assetClass: 'AT:asset.camera', acquisitionDate: '2022-03-15', inServiceDate: '2022-03-20', cost: 300_000, usefulLifeYears: 5, remainingValue: 50_000, remainingLifeYears: 2.5,
    });
    expect(await within(dialog).findByTestId('take-over-result')).toHaveTextContent('Restnutzungsdauer 2,5 Jahre');
  });

  it('refuses a late date and a remaining value above the cost at the field, and shows a server refusal at its field', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ ...WITH_DATE(), 'POST /api/commands/asset.take_over': () => fail(422, 'domain_error', 'life', { code: 'remaining_life_missing' }) }));
    renderApp('/assets?year=2026');
    await user.click(await screen.findByRole('button', { name: 'Anlage übernehmen' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Bezeichnung'), 'Alt');
    await user.selectOptions(within(dialog).getByLabelText('Anlagenklasse'), 'AT:asset.camera');
    await user.type(within(dialog).getByLabelText(/Angeschafft/u), '15.03.2026');
    await user.type(within(dialog).getByLabelText(/In Betrieb genommen am/u), '20.03.2022');
    await user.type(within(dialog).getByLabelText('Anschaffungskosten, netto'), '100,00');
    await user.type(within(dialog).getByLabelText('Restwert am 01.01.2026'), '200,00');
    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }));
    expect((await within(dialog).findAllByText(/vor dem Übernahmedatum 01\.01\.2026 liegen/u)).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/nicht höher sein als die Anschaffungskosten/u)).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/asset.take_over')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText(/Angeschafft/u));
    await user.type(within(dialog).getByLabelText(/Angeschafft/u), '15.03.2022');
    await user.clear(within(dialog).getByLabelText('Restwert am 01.01.2026'));
    await user.type(within(dialog).getByLabelText('Restwert am 01.01.2026'), '0');
    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }));
    expect(await within(dialog).findByText(/Bitte geben Sie die Restnutzungsdauer in Jahren an/u)).toBeInTheDocument();
  });

  it('lists the proposals, fills the form from one with the key and the receipt, and links a taken-over one to its asset', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({
      ...WITH_DATE([CANDIDATE(), CANDIDATE({ key: 'sevdesk:78:1', description: 'Drucker', status: 'taken_over', assetId: 'as-5' })]),
      'POST /api/commands/asset.take_over': () => ok({ ...DONE, remainingValue: 0, entryId: null }),
    }));
    renderApp('/assets?year=2026');
    const section = await screen.findByTestId('asset-candidates');
    expect(within(section).getByRole('heading', { name: 'Vorschläge aus dem Import' })).toBeInTheDocument();
    expect(within(section).getAllByText('Elektro GmbH')[0]).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: 'Beleg zu „Laptop“ öffnen' })).toHaveAttribute('href', '/receipts/r-9');
    expect(within(section).getByText(/geringwertiges Wirtschaftsgut/u)).toBeInTheDocument();
    const rows = within(section).getAllByTestId('candidate-row');
    expect(within(rows[1] as HTMLElement).getByText('übernommen')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByRole('link', { name: 'Anlage öffnen' })).toHaveAttribute('href', '/assets/as-5');
    await user.click(within(section).getByRole('button', { name: '„Laptop“ als Anlage übernehmen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Laptop');
    expect(within(dialog).getByLabelText('Anschaffungskosten, netto')).toHaveValue('1200,00');
    await user.selectOptions(within(dialog).getByLabelText('Anlagenklasse'), 'AT:asset.camera');
    await user.type(within(dialog).getByLabelText('Restwert am 01.01.2026'), '0');
    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }));
    expect(api.callsTo('POST /api/commands/asset.take_over')[0]?.body).toMatchObject({
      designation: 'Laptop', supplierName: 'Elektro GmbH', acquisitionDate: '2025-05-10', receiptId: 'r-9', candidateKey: 'sevdesk:77:1', cost: 120_000, remainingValue: 0,
    });
  });

  it('fills the form from what the old system says, says where it comes from and warns for a sold asset', async () => {
    const user = userEvent.setup();
    const oldSystem = { designation: 'Kamera Zzyzx', assetNumber: 'A-7', acquisitionDate: '2024-03-05', cost: 300_000, usefulLifeYears: 7, saleDate: '2025-07-01', remainingValue: 72_000 };
    const api = mockApi(routes({ ...WITH_DATE([CANDIDATE({ oldSystem })]), 'POST /api/commands/asset.take_over': () => ok(DONE) }));
    renderApp('/assets?year=2026');
    await user.click(await screen.findByRole('button', { name: '„Laptop“ als Anlage übernehmen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('take-over-old-system')).toHaveTextContent('Steuererklärung');
    expect(within(dialog).getByText(/am 01\.07\.2025 verkauft/u)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Kamera Zzyzx');
    expect(within(dialog).getByLabelText('Anschaffungskosten, netto')).toHaveValue('3000,00');
    expect(within(dialog).getByLabelText('Restwert am 01.01.2026')).toHaveValue('720,00');
    // the class stays the person's choice and does not overwrite the life of the old system
    await user.selectOptions(within(dialog).getByLabelText('Anlagenklasse'), 'AT:asset.camera');
    expect(within(dialog).getByLabelText(/Nutzungsdauer in Jahren/u)).toHaveValue('7');
    await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }));
    expect(api.callsTo('POST /api/commands/asset.take_over')[0]?.body).toMatchObject({
      designation: 'Kamera Zzyzx', acquisitionDate: '2024-03-05', inServiceDate: '2024-03-05', cost: 300_000, usefulLifeYears: 7, remainingValue: 72_000, candidateKey: 'sevdesk:77:1',
    });
  });

  it('leaves the life empty for an asset written off at once', async () => {
    const user = userEvent.setup();
    const oldSystem = { designation: null, assetNumber: null, acquisitionDate: null, cost: null, usefulLifeYears: 0, saleDate: null, remainingValue: 0 };
    mockApi(routes(WITH_DATE([CANDIDATE({ oldSystem })])));
    renderApp('/assets?year=2026');
    await user.click(await screen.findByRole('button', { name: '„Laptop“ als Anlage übernehmen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Laptop');
    expect(within(dialog).getByLabelText(/Nutzungsdauer in Jahren/u, { selector: '[name="take-over-life"]' })).toHaveValue('');
    expect(within(dialog).getByLabelText('Restwert am 01.01.2026')).toHaveValue('0,00');
  });

  it('dismisses a proposal and takes the dismissal back from the collapsed list', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({
      ...WITH_DATE([CANDIDATE(), CANDIDATE({ key: 'sevdesk:79:1', description: 'Maus', status: 'dismissed' })]),
      'POST /api/commands/asset.dismiss_candidate': () => ok({ key: 'sevdesk:77:1', dismissed: true }),
      'POST /api/commands/asset.undo_dismiss_candidate': () => ok({ key: 'sevdesk:79:1', dismissed: false }),
    }));
    renderApp('/assets?year=2026');
    await user.click(await screen.findByRole('button', { name: '„Laptop“ verwerfen' }));
    expect(api.callsTo('POST /api/commands/asset.dismiss_candidate')[0]?.body).toEqual({ key: 'sevdesk:77:1' });
    const details = screen.getByTestId('candidates-dismissed');
    expect(details).toHaveTextContent('1 verworfener Vorschlag');
    await user.click(within(details).getByRole('button', { name: 'Verwerfen von „Maus“ rückgängig machen' }));
    expect(api.callsTo('POST /api/commands/asset.undo_dismiss_candidate')[0]?.body).toEqual({ key: 'sevdesk:79:1' });
  });

  it('marks a taken-over asset in the register', async () => {
    mockApi(routes({ ...WITH_DATE(), 'POST /api/commands/asset.list': () => ok({ ...LIST, assets: [TAKEN] }) }));
    renderApp('/assets?year=2026');
    expect(await screen.findByTestId('asset-taken-over')).toHaveTextContent('übernommen');
  });

  it('shows the block of a taken-over asset with both values and takes the taking over back after a confirmation', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({
      'POST /api/commands/asset.get': () => ok({ ...TAKEN, plan: [{ year: 2026, amount: 20_000, remainingValue: 30_000, posted: null }] }),
      'POST /api/commands/asset.remove_taken_over': () => ok({ id: 'as-9', reversedEntryId: 'e-91' }),
    }));
    renderApp('/assets/as-9');
    const block = await screen.findByTestId('asset-taken-over-block');
    expect(block).toHaveTextContent('01.01.2026');
    expect(within(block).getByTestId('taken-over-value')).toHaveTextContent(/500,00\s€/u);
    expect(within(block).getByTestId('taken-over-computed')).toHaveTextContent(/480,00\s€/u);
    expect(block).toHaveTextContent('2,5 Jahre (eingetragen)');
    expect(within(block).getByRole('link', { name: 'Buchung öffnen' })).toHaveAttribute('href', '/journal/e-90');
    expect(block).toHaveTextContent('Der eingetragene Restwert gilt');
    await user.click(screen.getByRole('button', { name: 'Übernahme zurücknehmen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Übernahme zurücknehmen?' });
    expect(api.callsTo('POST /api/commands/asset.remove_taken_over')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Zurücknehmen' }));
    expect(api.callsTo('POST /api/commands/asset.remove_taken_over')[0]?.body).toEqual({ id: 'as-9' });
  });

  it('shows a refusal of the taking back inside its dialog and no comparison when the values agree', async () => {
    const user = userEvent.setup();
    mockApi(routes({
      'POST /api/commands/asset.get': () => ok({ ...TAKEN, carriedOver: { on: '2026-01-01', value: 50_000, computedValue: 50_000, remainingLifeYears: 2.5, remainingLifeTyped: true }, plan: [] }),
      'POST /api/commands/asset.remove_taken_over': () => fail(422, 'domain_error', 'dep', { code: 'asset_has_depreciation' }),
    }));
    renderApp('/assets/as-9');
    const block = await screen.findByTestId('asset-taken-over-block');
    expect(within(block).queryByTestId('taken-over-computed')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Übernahme zurücknehmen' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Zurücknehmen' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
  });
});

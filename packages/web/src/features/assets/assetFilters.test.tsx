import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const ASSET = {
  id: 'as-1', designation: 'Kamera Z8', assetClass: 'AT:asset.camera', supplierName: null, supplierAddress: null, acquisitionDate: '2026-03-15', inServiceDate: '2026-03-20', cost: 300_000, usefulLifeYears: 5,
  method: 'straight_line', receiptId: null, receiptLine: null, journalEntryId: null, state: 'active', disposal: null, carriedOver: null, depreciation: 60_000, posted: null, remainingValue: 240_000,
};
const LIST = { year: 2026, assets: [ASSET], totals: { cost: 300_000, depreciation: 60_000, posted: 0, remainingValue: 240_000 } };

function routes(list: unknown = LIST, overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'POST /api/commands/asset.classes': () => ok({ lowValueLimit: 100_000, lowValueCitation: '', lowValueCategoryKey: '', neverAssetCategoryKeys: [], mayDeductInputVat: true, halfYear: { fullYearUpToMonth: 6, fullYearUpToDay: 30, citation: '' }, classes: [] }),
    'POST /api/commands/asset.list': () => ok(list),
    'POST /api/commands/asset.take_over_candidates': () => ok({ carryOverDate: null, candidates: [] }),
    ...overrides,
  });
}

describe('the amount filter of the asset register', () => {
  it('keeps the year, offers the amount only (no period) and sends it to the command', async () => {
    const api = mockApi(routes());
    renderApp('/assets?year=2026&min=100000');
    await screen.findByTestId('asset-row');
    expect(api.callsTo('POST /api/commands/asset.list')[0]?.body).toMatchObject({ year: 2026, amountFrom: 100_000 });
    expect(screen.queryByLabelText('Zeitraum')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Betrag von')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Filter entfernen: ab/u })).toBeInTheDocument();
  });

  it('marks the totals as filtered while an amount is set, and not otherwise', async () => {
    mockApi(routes());
    renderApp('/assets?year=2026&max=500000');
    expect(await screen.findByTestId('asset-totals-filtered')).toHaveTextContent('gefiltert');
  });

  it('has no mark without an amount', async () => {
    mockApi(routes());
    renderApp('/assets?year=2026');
    await screen.findByTestId('asset-totals');
    expect(screen.queryByTestId('asset-totals-filtered')).not.toBeInTheDocument();
  });

  it('keeps the filter when the year changes and the year when the chip is removed', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    const view = renderApp('/assets?year=2026&min=100000');
    await screen.findByTestId('asset-row');
    await user.click(screen.getByRole('button', { name: 'Vorjahr' }));
    await waitFor(() => expect(view.history.location.search).toContain('year=2025'));
    expect(view.history.location.search).toContain('min=100000');
    await user.click(screen.getByRole('button', { name: /Filter entfernen/u }));
    await waitFor(() => expect(view.history.location.search).not.toContain('min='));
    expect(view.history.location.search).toContain('year=2025');
  });

  it('says the filter left the register empty', async () => {
    mockApi(routes({ year: 2026, assets: [], totals: { cost: 0, depreciation: 0, posted: 0, remainingValue: 0 } }));
    renderApp('/assets?year=2026&min=100000');
    const empty = await screen.findByTestId('filtered-empty');
    expect(within(empty).getByRole('button', { name: 'Alle Filter entfernen' })).toBeInTheDocument();
    expect(screen.queryByTestId('assets-empty')).not.toBeInTheDocument();
  });
});

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes, type Call, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { changeOf, isLabelled, parseOverviewSearch, periodOfDays, scaleOf } from './moneyFlowModel';

afterEach(() => vi.unstubAllGlobals());

const BANK = '11111111-1111-4111-8111-111111111111';
const CASH = '22222222-2222-4222-8222-222222222222';
const bucket = (from: string, to: string, moneyIn = 0, moneyOut = 0) => ({ from, to, moneyIn, moneyOut });

const FLOW = {
  currency: 'EUR',
  from: '2025-01-01',
  to: '2025-03-31',
  interval: 'month',
  buckets: [bucket('2025-01-01', '2025-01-31', 100_000, 30_000), bucket('2025-02-01', '2025-02-28'), bucket('2025-03-01', '2025-03-31', 5_000, 60_000)],
  moneyIn: 105_000,
  moneyOut: 90_000,
  previous: { from: '2024-01-01', to: '2024-03-31', moneyIn: 84_000, moneyOut: 0 },
  receipts: { added: 14, fromOldSystem: 2 },
  accounts: [{ id: BANK, name: 'Girokonto' }, { id: CASH, name: 'Kassa' }],
};
const OVERVIEW = {
  on: '2026-05-20', year: 2026, currency: 'EUR',
  profit: { income: 0, expenses: 0, result: 0, from: '2026-01-01', to: '2026-05-20', plannedDepreciation: 0, resultAfterPlanned: 0, profitVatTreatment: 'net' },
  knowledge: { country: 'AT', until: '2027-12-31', endingSoon: false },
  vat: { position: 0, periods: [] },
  invoices: { openCount: 3, openAmount: 174_000, overdueCount: 2, overdueAmount: 150_000, otherCurrencies: 0 },
  todo: { receiptsToReview: 7, receiptsToBook: 1, bankOpen: 5, bankDrafted: 0, journalDrafts: 0, depreciationToPost: 0, yearToClose: null },
};
const api = (flow: Handler = () => ok(FLOW), overview: unknown = OVERVIEW) => mockApi(signedInRoutes({ 'POST /api/commands/overview.get': () => ok(overview), 'POST /api/commands/overview.money_flow': flow }));

describe('the arithmetic of the money chart', () => {
  it('puts both directions on one scale with clean steps and the zero line in it', () => {
    const scale = scaleOf([bucket('2025-01-01', '2025-01-31', 100_000, 30_000), bucket('2025-03-01', '2025-03-31', 5_000, 60_000)]);
    expect(scale.ticks).toEqual([100_000, 50_000, 0, -50_000, -100_000]);
    expect([scale.y(100_000), scale.y(0), scale.y(-100_000)]).toEqual([0, 50, 100]);
    expect(scaleOf([bucket('2025-01-01', '2025-01-31', 0, 40_000)]).ticks[0]).toBe(0);
    expect(scaleOf([bucket('2025-01-01', '2025-01-31')]).ticks).toContain(0);
  });

  it('names whole months and years, and keeps other spans as own days', () => {
    expect(periodOfDays('2026-02-01', '2026-02-28', '2026-05-20')).toEqual({ kind: 'month', year: 2026, month: 2 });
    expect(periodOfDays('2026-01-01', '2026-12-31', '2026-05-20')).toEqual({ kind: 'preset', preset: 'thisYear' });
    expect(periodOfDays('2025-01-01', '2025-12-31', '2026-05-20')).toEqual({ kind: 'preset', preset: 'lastYear' });
    expect(periodOfDays('2023-01-01', '2023-12-31', '2026-05-20')).toEqual({ kind: 'custom', from: '2023-01-01', to: '2023-12-31' });
    expect(periodOfDays('2026-03-02', '2026-03-08', '2026-05-20')).toEqual({ kind: 'custom', from: '2026-03-02', to: '2026-03-08' });
  });

  it('labels few enough columns, and says no percentage without a base', () => {
    const days = { interval: 'day' as const, buckets: Array.from({ length: 31 }, (_, index) => bucket(`2026-03-${String(index + 1).padStart(2, '0')}`, '')) };
    expect(days.buckets.filter((_, index) => isLabelled(days, index))).toHaveLength(7);
    expect(changeOf(150, 100)).toBe(0.5);
    expect(changeOf(150, 0)).toBeUndefined();
    expect(changeOf(5000, 100)).toBeUndefined();
  });

  it('reads the address and drops what it does not know', () => {
    expect(parseOverviewSearch({ period: '2025-03', account: BANK, private: 'no' })).toEqual({ period: '2025-03', account: BANK, private: 'no' });
    expect(parseOverviewSearch({ period: 'this-year', account: 'x', private: 'yes', tab: 'a' })).toEqual({});
  });
});

describe('the money chart on the overview', () => {
  it('shows what is open today and the figures of the period, with the year before', async () => {
    api();
    renderApp('/?period=custom&from=2025-01-01&to=2025-03-31');
    expect(await screen.findByTestId('tile-in')).toHaveTextContent(/Reingekommen1\.050,00\s€Vorjahr: 840,00\s€ \(\+25\s%\)/u);
    expect(screen.getByTestId('tile-out')).toHaveTextContent(/900,00\s€Vorjahr: 0,00\s€$/u);
    expect(screen.getByTestId('tile-net')).toHaveTextContent(/150,00\s€/u);
    expect(screen.getByTestId('tile-receipts')).toHaveTextContent('142 davon aus dem alten System');
    expect(screen.getByTestId('tile-review')).toHaveTextContent('71 weiterer bereit zum Buchen');
    expect(screen.getByTestId('tile-invoices')).toHaveTextContent(/1\.740,00\s€3 Rechnungen, 2 davon überfällig \(1\.500,00\s€\)/u);
    expect(screen.getByRole('link', { name: '5 Kontobewegungen sind noch nicht gebucht und fehlen hier' })).toHaveAttribute('href', '/bank');
  });

  it('holds every value in a table, and one tab stop in the chart; the arrows walk and show the values', async () => {
    api();
    const user = userEvent.setup();
    renderApp('/?period=custom&from=2025-01-01&to=2025-03-31');
    const columns = await screen.findByRole('group', { name: /Abschnitte des Zeitraums/u });
    const links = within(columns).getAllByRole('link');
    expect(links.map((link) => link.tabIndex)).toEqual([0, -1, -1]);
    links[0]?.focus();
    await user.keyboard('{End}');
    expect(links[2]).toHaveFocus();
    expect(screen.getByTestId('money-tip')).toHaveTextContent(/März 2025.*-550,00\s€/u);
    await user.keyboard('{ArrowRight}');
    expect(links[2]).toHaveFocus();
    const rows = within(screen.getByRole('table', { name: 'Geldeingang und Geldausgang im Zeitraum', hidden: true })).getAllByRole('row', { hidden: true });
    expect(rows).toHaveLength(4);
    expect(rows[1]).toHaveTextContent(/Jänner 20251\.000,00\s€300,00\s€700,00\s€/u);
  });

  it('a column leads into its month and keeps the other filters; the account and private money go into the request', async () => {
    const { callsTo } = api();
    const user = userEvent.setup();
    const { history } = renderApp('/?period=custom&from=2025-01-01&to=2025-03-31');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Konto' }), 'Girokonto');
    await user.click(screen.getByRole('checkbox', { name: 'Ohne Privates' }));
    await user.click(within(screen.getByRole('group', { name: /Abschnitte/u })).getByRole('link', { name: /^März 2025/u }));
    await waitFor(() => expect(history.location.search).toContain('period=2025-03'));
    const last = (): Call | undefined => callsTo('POST /api/commands/overview.money_flow').at(-1);
    await waitFor(() => expect(last()?.body).toEqual(expect.objectContaining({ from: '2025-03-01', to: '2025-03-31', accountId: BANK, withoutPrivate: true })));
    expect(screen.getByRole('link', { name: 'Ganzes Jahr 2025' })).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Hauptnavigation' })).getByRole('link', { name: 'Übersicht' })).toHaveAttribute('aria-current', 'page');
  });

  it('a single day leads to the journal of that day', async () => {
    api(() => ok({ ...FLOW, interval: 'day', buckets: [bucket('2025-03-04', '2025-03-04', 0, 500)] }));
    renderApp('/?period=2025-03');
    const link = await screen.findByRole('link', { name: /4\. März 2025.*Im Journal öffnen|04\.03\.2025.*Im Journal öffnen/u });
    expect(link).toHaveAttribute('href', expect.stringMatching(/^\/journal\?period=custom&from=.*2025-03-04.*&to=.*2025-03-04/u));
  });

  it('says so when nothing is booked, and an error leaves the filters and the rest of the page', async () => {
    api(() => ok({ ...FLOW, buckets: [bucket('2025-01-01', '2025-01-31')], moneyIn: 0, moneyOut: 0, previous: null, receipts: null }));
    const first = renderApp('/');
    expect(await screen.findByText('In diesem Zeitraum ist auf den Konten nichts gebucht.')).toBeInTheDocument();
    expect(screen.queryByTestId('tile-receipts')).not.toBeInTheDocument();
    first.unmount();
    api(() => fail(400, 'invalid_input', 'no'));
    renderApp('/');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Zeitraum' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Umsatzsteuer' })).toBeInTheDocument();
  });
});

import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { displayRows, shown } from './privateModel';

afterEach(() => vi.unstubAllGlobals());

const row = (extra: Record<string, unknown>) => ({
  entryId: 'e-1', entryDate: '2026-01-10', description: 'Entnahme', amount: 50_000, currency: 'EUR', kind: 'withdrawal', purpose: null, receiptId: null, documentId: null, ...extra,
});

const LIST = {
  year: 2026,
  rows: [
    row({}),
    row({ entryId: 'e-2', entryDate: '2026-02-01', description: 'Einlage', amount: -20_000, kind: 'deposit' }),
    row({ entryId: 'e-3', entryDate: '2026-03-15', description: 'Finanzamt', amount: 90_000, kind: 'income_tax', purpose: 'income_tax' }),
    row({ entryId: 'e-3', entryDate: '2026-03-15', description: 'Finanzamt', amount: 1_000, kind: 'income_tax', purpose: 'income_tax_charges' }),
    row({ entryId: 'e-4', entryDate: '2026-03-20', description: 'Erstattung', amount: -30_000, kind: 'income_tax', purpose: 'income_tax' }),
    row({ entryId: 'e-5', entryDate: '2026-03-25', description: 'Beleg privat bezahlt', amount: -12_000, kind: 'paid_receipt', receiptId: 'r-1' }),
    row({ entryId: 'e-6', entryDate: '2026-03-28', description: 'Telefon März', amount: 2_400, kind: 'private_share', receiptId: 'r-2' }),
  ],
  byKind: [],
  byMonth: [
    { month: 1, kind: 'withdrawal', currency: 'EUR', amount: 50_000 },
    { month: 2, kind: 'deposit', currency: 'EUR', amount: -20_000 },
    { month: 3, kind: 'income_tax', currency: 'EUR', amount: 61_000 },
    { month: 3, kind: 'paid_receipt', currency: 'EUR', amount: -12_000 },
    { month: 3, kind: 'private_share', currency: 'EUR', amount: 2_400 },
  ],
};

function routes(overrides: Record<string, Handler> = {}) {
  return signedInRoutes({ 'POST /api/commands/private.list': () => ok(LIST), ...overrides });
}

describe('the model', () => {
  it('shows deposits and receipts paid privately as positive amounts, income tax as booked', () => {
    expect(shown('deposit', -500)).toBe(500);
    expect(shown('paid_receipt', -500)).toBe(500);
    expect(shown('withdrawal', 500)).toBe(500);
    expect(shown('income_tax', -300)).toBe(-300);
  });

  it('makes one line of income tax and its charges in one entry', () => {
    const lines = displayRows(LIST.rows as Parameters<typeof displayRows>[0]);
    expect(lines).toHaveLength(6);
    expect(lines.find((line) => line.entryId === 'e-3')).toMatchObject({ amount: 91_000, charges: 1_000 });
  });
});

describe('the page Privat', () => {
  it('is in the navigation and asks for the year', async () => {
    const api = mockApi(routes());
    renderApp('/private?year=2026');
    const nav = await screen.findByRole('navigation', { name: 'Hauptnavigation' });
    expect(within(nav).getByRole('link', { name: 'Privat' })).toBeInTheDocument();
    await screen.findAllByTestId('private-row');
    expect(api.callsTo('POST /api/commands/private.list')[0]?.body).toEqual({ year: 2026 });
  });

  it('puts every movement into the column of its kind, a refund as a negative amount, and links a receipt paid privately', async () => {
    mockApi(routes());
    renderApp('/private?year=2026');
    const rows = await screen.findAllByTestId('private-row');
    expect(rows).toHaveLength(6);
    const cells = (index: number) => within(rows[index] as HTMLElement).getAllByRole('cell').map((cell) => cell.textContent?.replace(/\s/gu, ' ').trim());
    expect(cells(0)[1]).toMatch(/500,00/u);
    expect(cells(1)[2]).toMatch(/200,00/u);
    expect(cells(1)[2]).not.toMatch(/-/u);
    expect(cells(2)[3]).toMatch(/910,00/u);
    expect(cells(3)[3]).toMatch(/[-−]300,00/u);
    expect(cells(4)[4]).toMatch(/120,00/u);
    expect(within(rows[4] as HTMLElement).getByRole('link', { name: 'Beleg öffnen' })).toHaveAttribute('href', '/receipts/r-1');
  });

  it('puts the private share of an expense into its own column as money that went to the owner, with a link to the receipt', async () => {
    mockApi(routes());
    renderApp('/private?year=2026');
    const rows = await screen.findAllByTestId('private-row');
    const cells = within(rows[5] as HTMLElement).getAllByRole('cell').map((cell) => cell.textContent?.replace(/\s/gu, ' ').trim());
    expect(cells[5]).toMatch(/24,00/u);
    expect(cells[5]).not.toMatch(/-/u);
    expect(within(rows[5] as HTMLElement).getByRole('link', { name: 'Beleg öffnen' })).toHaveAttribute('href', '/receipts/r-2');
    const heads = within(screen.getByTestId('private-rows')).getAllByRole('columnheader').map((head) => head.textContent);
    expect(heads).toContain('Privatanteil einer Ausgabe');
    const total = within(screen.getByTestId('private-totals'));
    expect(total.getAllByRole('cell')[4]).toHaveTextContent(/24,00/u);
  });

  it('unfolds the ancillary charges of income tax in the row', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/private?year=2026');
    const rows = await screen.findAllByTestId('private-row');
    const summary = within(rows[2] as HTMLElement).getByText(/910,00/u);
    await user.click(summary);
    const parts = within(rows[2] as HTMLElement).getByTestId('income-tax-parts');
    expect(parts).toHaveTextContent(/Nebengebühren/u);
    expect(parts).toHaveTextContent(/10,00/u);
    expect(parts).toHaveTextContent(/900,00/u);
  });

  it('shows the totals per month and for the year', async () => {
    mockApi(routes());
    renderApp('/private?year=2026');
    const months = await screen.findAllByTestId('private-month');
    expect(months.map((month) => within(month).getByRole('rowheader').textContent)).toEqual(['Jänner', 'Februar', 'März']);
    expect(within(months[2] as HTMLElement).getAllByRole('cell')[2]).toHaveTextContent(/610,00/u);
    const total = within(screen.getByTestId('private-totals'));
    expect(total.getAllByRole('cell')[0]).toHaveTextContent(/500,00/u);
  });

  it('saves the rows as CSV', async () => {
    const create = vi.fn((_blob: Blob) => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/private?year=2026');
    await user.click(await screen.findByTestId('private-csv'));
    const text = await (create.mock.calls[0]?.[0] as Blob).text();
    const lines = text.replace('﻿', '').trim().split('\r\n');
    expect(lines[0]).toBe('Datum;Art;Teil;Buchungstext;Betrag;Währung');
    expect(lines).toContain('2026-03-15;Einkommensteuer;Nebengebühren;Finanzamt;10,00;EUR');
    expect(lines).toContain('2026-03-20;Einkommensteuer;Einkommensteuer;Erstattung;-300,00;EUR');
    expect(lines).toHaveLength(8);
    expect(lines).toContain('2026-03-28;Privatanteil einer Ausgabe;;Telefon März;24,00;EUR');
    click.mockRestore();
  });

  it('says so when the year holds nothing', async () => {
    mockApi(routes({ 'POST /api/commands/private.list': () => ok({ year: 2025, rows: [], byKind: [], byMonth: [] }) }));
    renderApp('/private?year=2025');
    expect(await screen.findByTestId('private-empty')).toHaveTextContent('2025');
    expect(screen.queryByTestId('private-csv')).not.toBeInTheDocument();
  });
});

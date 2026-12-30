import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { downloadHref, isOpen, monthChoices, monthPeriod, type AssignableAccount } from './bookingFileModel';

afterEach(() => vi.unstubAllGlobals());

const account = (extra: Partial<AssignableAccount>): AssignableAccount => ({ accountId: 'a1', name: 'Büromaterial', kind: 'expense', vat: false, lines: 3, number: null, lostNumber: null, proposal: null, taxCodes: [], ...extra });
const EMPTY = { programs: [{ key: 'rzl', name: 'RZL' }], chart: null, chartAccounts: [], accounts: [], runs: [] };
const FILLED = {
  ...EMPTY,
  chart: { program: 'rzl', fileName: 'Kontenplan.csv', uploadedAt: '2026-12-30T09:00:00.000Z', uploadedBy: 'Berta Beraterin', accountCount: 3 },
  chartAccounts: [{ number: 2800, name: 'Bank' }, { number: 4000, name: 'Erlöse 20 %' }, { number: 7600, name: 'Büromaterial' }],
  accounts: [
    account({ proposal: 7600 }),
    account({ accountId: 'a2', name: 'Honorare', kind: 'income', proposal: 4000, taxCodes: [{ taxCode: 'AT:vat.standard', label: 'Umsatzsteuer 20 %', lines: 3, number: null }] }),
    account({ accountId: 'a3', name: 'Bankkonto', kind: 'asset', number: 2800 }),
  ],
};
const PREVIEW = { written: 5, documents: { count: 2, bytes: 200_000 }, before: 0, assets: 0, skippedCount: 1, skipped: [{ number: 9, date: '2026-03-09', text: 'Dienst aus der EU', code: 'vat_id_missing' }], remarkCount: 0, remarks: [], openAssignments: [] };

const routes = (overrides: Record<string, Handler>, scopes = ['ledger:read', 'handover:export', 'booking_file:write']) => signedInRoutes({ 'GET /api/auth/session': () => ok(sessionView({ scopes })), ...overrides });

describe('the model of the booking file', () => {
  it('knows months, the address and what is open', () => {
    expect(monthPeriod('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthChoices('2026-01-15').slice(0, 3)).toEqual(['2026-01', '2025-12', '2025-11']);
    expect(downloadHref({ from: '2026-03-01', to: '2026-03-31' }, { onlyNew: true, withAssets: false })).toBe('/api/booking-file?from=2026-03-01&to=2026-03-31&onlyNew=true&withAssets=false');
    expect(isOpen(account({}))).toBe(true);
    expect(isOpen(account({ vat: true }))).toBe(false);
    // every line has a tax code with a number of its own: the account itself needs none
    expect(isOpen(account({ taxCodes: [{ taxCode: 'x', label: 'x', lines: 3, number: 4000 }] }))).toBe(false);
    expect(isOpen(account({ taxCodes: [{ taxCode: 'x', label: 'x', lines: 2, number: 4000 }] }))).toBe(true);
  });
});

describe('the page', () => {
  it('reads a pasted chart, shows what it found and stores it', async () => {
    const calls: unknown[] = [];
    mockApi(
      routes({
        'POST /api/commands/booking_file.get': () => ok(EMPTY),
        'POST /api/commands/booking_file.read_chart': () => ok({ columnCount: 2, columns: { number: 0, name: 1 }, sample: [['4000', 'Erlöse']], accountCount: 1, accounts: [{ number: 4000, name: 'Erlöse' }], duplicates: 0 }),
        'POST /api/commands/booking_file.set_chart': (request) => { calls.push(request.body); return ok({ accountCount: 1, lostAssignments: 0 }); },
      }),
    );
    const user = userEvent.setup();
    renderApp('/booking-file');
    await user.click(await screen.findByText('Oder die Liste als Text einfügen'));
    await user.type(screen.getByLabelText('Kontenplan als Text'), '4000 Erlöse');
    await user.click(screen.getByRole('button', { name: 'Text lesen' }));
    const found = await screen.findByTestId('chart-found');
    expect(found).toHaveTextContent('1 Konto gefunden.');
    await user.click(within(found).getByRole('button', { name: 'Kontenplan übernehmen' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ program: 'rzl', fileName: null, columns: { number: 0, name: 1 } });
  });

  it('assigns accounts, takes proposals over and shows what the file will hold', async () => {
    const calls: unknown[] = [];
    mockApi(
      routes({
        'POST /api/commands/booking_file.get': () => ok(FILLED),
        'POST /api/commands/booking_file.assign': (request) => { calls.push(request.body); return ok({ assigned: 1 }); },
        'POST /api/commands/booking_file.preview': () => ok(PREVIEW),
      }),
    );
    const user = userEvent.setup();
    renderApp('/booking-file');
    expect(await screen.findByTestId('assignments-open')).toHaveTextContent('2 Konten haben noch keine Nummer.');
    await user.click(screen.getByRole('button', { name: 'Alle 2 Vorschläge übernehmen' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ assignments: [{ accountId: 'a1', taxCode: null, number: 7600 }, { accountId: 'a2', taxCode: null, number: 4000 }] });
    await user.click(screen.getByRole('button', { name: 'Vorschau anzeigen' }));
    const preview = await screen.findByTestId('booking-file-preview');
    expect(preview).toHaveTextContent('5 Buchungen in der Datei');
    expect(preview).toHaveTextContent('Beim Kunden fehlt die UID-Nummer.');
    expect(within(preview).getByTestId('booking-file-download')).toHaveAttribute('href', expect.stringContaining('onlyNew=true&withAssets=true'));
    // another choice is another file
    await user.click(screen.getByLabelText('Nur Buchungen, die in keiner früheren Datei waren'));
    expect(screen.queryByTestId('booking-file-preview')).not.toBeInTheDocument();
  });

  it('offers no download while numbers are missing, and no changes without the right', async () => {
    mockApi(
      routes(
        {
          'POST /api/commands/booking_file.get': () => ok(FILLED),
          'POST /api/commands/booking_file.preview': () => ok({ ...PREVIEW, openAssignments: [{ accountId: 'a1', accountName: 'Büromaterial', taxCode: null, lines: 3 }] }),
        },
        ['ledger:read', 'handover:export'],
      ),
    );
    const user = userEvent.setup();
    renderApp('/booking-file');
    await user.click(await screen.findByRole('button', { name: 'Vorschau anzeigen' }));
    expect(await screen.findByText('Es fehlen noch Kontonummern')).toBeInTheDocument();
    expect(screen.queryByTestId('booking-file-download')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Anderen Kontenplan hochladen' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Nummer für Büromaterial' })).toBeDisabled();
  });
});

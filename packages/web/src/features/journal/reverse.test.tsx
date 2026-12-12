import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENTRY, fail, mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { reasonRoom, reversalDescription, vatPeriodsOf } from './reverseModel';

afterEach(() => vi.unstubAllGlobals());

const NO_BLOCKER = {
  code: 'not_posted', reversesEntryId: null, reversedByEntryId: null, year: null, imported: null, filingId: null, periodKind: null, periodFrom: null, periodTo: null, origin: null,
  submittedOn: null, assetId: null, designation: null, depreciationEntryIds: [] as string[], documentId: null,
};
const blocker = (code: string, extra: Record<string, unknown> = {}) => ({ ...NO_BLOCKER, code, ...extra });

const EMPTY_EFFECTS = { receipts: [], assets: [], payments: [], bankTransactions: [], depreciation: null };

function preview(overrides: Record<string, unknown> = {}) {
  return {
    entry: ENTRY,
    mirroredLines: ENTRY.lines.map((line) => ({ accountId: line.accountId, amount: -line.amount, currency: line.currency })),
    entryDate: ENTRY.entryDate,
    blockers: [],
    ownRoute: null,
    effects: EMPTY_EFFECTS,
    notes: [],
    ...overrides,
  };
}

const RECEIPT_AND_BANK = {
  ...EMPTY_EFFECTS,
  receipts: [{ id: 'r-1', label: 'Hofer · 42' }],
  bankTransactions: [{ id: 'bt-1', bankAccountId: 'ba-1', bookingDate: '2026-03-16', amount: -12_000, currency: 'EUR', linkedAmount: -12_000 }],
};

function routes(overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'POST /api/commands/vat_return.list': () => ok({ filings: [], nextAfterId: null }),
    'POST /api/commands/journal.reverse_preview': () => ok(preview()),
    ...overrides,
  });
}

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Stornieren' }));
  return screen.findByRole('dialog');
};

describe('the model', () => {
  it('builds the description: prefix, optional reason, cut to 500 characters', () => {
    expect(reversalDescription('Storno: Büromaterial', '')).toBe('Storno: Büromaterial');
    expect(reversalDescription('Storno: Büromaterial', ' falsch gebucht ')).toBe('Storno: Büromaterial – falsch gebucht');
    expect(reversalDescription('Storno: ' + 'x'.repeat(600), 'y')).toHaveLength(500);
    expect(reasonRoom('Storno: abc')).toBe(500 - 11 - 3);
    expect(reasonRoom('x'.repeat(600))).toBe(0);
  });

  it('names the periods of the tax lines by the filing frequency in force', () => {
    const entry = { entryDate: '2026-03-15', lines: [{ accountId: 'a', amount: 1, currency: 'EUR', tax: { code: 'c', rateBp: 2000, baseAmount: 1, amount: 1, pointDate: '2026-02-28' } }, { accountId: 'b', amount: -1, currency: 'EUR' }] };
    const monthly = { id: 'p', validFrom: '2026-01-01', validTo: null, vatScheme: 's', vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net', flatRateScheme: null } as const;
    expect(vatPeriodsOf(entry, [monthly]).map(({ kind, year, number }) => ({ kind, year, number }))).toEqual([{ kind: 'month', year: 2026, number: 2 }]);
    expect(vatPeriodsOf(entry, [{ ...monthly, vatFilingFrequency: 'quarterly' }])).toMatchObject([{ kind: 'quarter', number: 1, from: '2026-01-01' }]);
    expect(vatPeriodsOf({ entryDate: '2026-03-15', lines: [] }, [monthly])).toEqual([]);
  });

  it('takes the profile that starts on a day, not the one that ends on it (periods are half-open)', () => {
    const entry = { entryDate: '2026-04-01', lines: [{ accountId: 'a', amount: 1, currency: 'EUR', tax: { code: 'c', rateBp: 2000, baseAmount: 1, amount: 1, pointDate: '2026-04-01' } }] };
    const base = { vatScheme: 's', vatBasis: 'cash', profitMethod: 'cash_basis', profitVatTreatment: 'net', flatRateScheme: null } as const;
    const before = { ...base, id: 'p1', validFrom: '2026-01-01', validTo: '2026-04-01', vatFilingFrequency: 'monthly' } as const;
    const after = { ...base, id: 'p2', validFrom: '2026-04-01', validTo: null, vatFilingFrequency: 'quarterly' } as const;
    expect(vatPeriodsOf(entry, [before, after])).toMatchObject([{ kind: 'quarter', number: 2 }]);
  });
});

describe('the action on the entry page', () => {
  it('is offered for a posted entry that is no reversal and not reversed, to a person who may post', async () => {
    mockApi(routes());
    renderApp('/journal/e-1');
    expect(await screen.findByRole('button', { name: 'Stornieren' })).toBeInTheDocument();
  });

  it('is not offered without the scope ledger:post', async () => {
    mockApi(routes({ 'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'receipts:read'] })) }));
    renderApp('/journal/e-1');
    await screen.findByText('Büromaterial März');
    expect(screen.queryByRole('button', { name: 'Stornieren' })).not.toBeInTheDocument();
  });

  it('is not offered for a draft', async () => {
    mockApi(routes({ 'POST /api/commands/journal.get': () => ok({ ...ENTRY, status: 'draft', sequenceNo: null, postedAt: null }) }));
    renderApp('/journal/e-1');
    await screen.findByText('Büromaterial März');
    expect(screen.queryByRole('button', { name: 'Stornieren' })).not.toBeInTheDocument();
  });

  it('shows "Storniert" and the link to the reversal on a reversed original, and no action', async () => {
    mockApi(routes({ 'POST /api/commands/journal.get': () => ok({ ...ENTRY, reversedByEntryId: 'e-2' }) }));
    renderApp('/journal/e-1');
    const link = await screen.findByRole('link', { name: 'Stornobuchung ansehen' });
    expect(link).toHaveAttribute('href', '/journal/e-2');
    expect(screen.getByText('Storniert durch')).toBeInTheDocument();
    expect(screen.getAllByText('Storniert').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Stornieren' })).not.toBeInTheDocument();
  });

  it('is not offered on a reversal', async () => {
    mockApi(routes({ 'POST /api/commands/journal.get': () => ok({ ...ENTRY, reversesEntryId: 'e-0' }) }));
    renderApp('/journal/e-1');
    await screen.findByText('Ursprüngliche Buchung ansehen');
    expect(screen.queryByRole('button', { name: 'Stornieren' })).not.toBeInTheDocument();
  });
});

describe('the command palette', () => {
  it('offers "Diese Buchung stornieren" on an entry page and opens the dialog; not on a reversed entry', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/journal/e-1');
    await screen.findByRole('button', { name: 'Stornieren' });
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await screen.findByRole('combobox'), 'storno');
    await user.click(await screen.findByRole('option', { name: /Diese Buchung stornieren/u }));
    expect(await screen.findByRole('dialog', { name: 'Buchung stornieren?' })).toBeInTheDocument();
  });

  it('offers nothing for an entry that is reversed', async () => {
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/journal.get': () => ok({ ...ENTRY, reversedByEntryId: 'e-2' }) }));
    renderApp('/journal/e-1');
    await screen.findByText('Storniert durch');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await screen.findByRole('combobox'), 'storno');
    expect(screen.queryByRole('option', { name: /Diese Buchung stornieren/u })).not.toBeInTheDocument();
  });
});

describe('the dialog', () => {
  it('says what the counter-entry is and what follows for a receipt and a bank transaction', async () => {
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/journal.reverse_preview': () => ok(preview({ effects: RECEIPT_AND_BANK })) }));
    renderApp('/journal/e-1');
    const dialog = await open(user);
    const counter = await within(dialog).findByTestId('reverse-counter');
    expect(counter).toHaveTextContent('Sie bekommt das Datum der Buchung: 15. März 2026');
    expect(within(counter).getByRole('table')).toBeInTheDocument();
    expect(within(dialog).getByTestId('reverse-vat')).toHaveTextContent('zählt im Zeitraum der ursprünglichen Buchung, also in März 2026');
    const receipt = within(dialog).getByTestId('effect-receipt');
    expect(receipt).toHaveTextContent('Hofer · 42');
    expect(receipt).toHaveTextContent('wieder „bereit“');
    expect(within(receipt).getByRole('link', { name: 'Beleg öffnen' })).toHaveAttribute('href', '/receipts/r-1');
    const bank = within(dialog).getByTestId('effect-bank');
    expect(bank).toHaveTextContent('wieder offen');
    expect(within(bank).getByRole('link', { name: 'Bankbewegung ansehen' }).getAttribute('href')).toContain('/bank');
    expect(within(dialog).queryByText(/fasst mehrere Dinge zusammen/u)).not.toBeInTheDocument();
  });

  it('says that an entry without tax lines changes no VAT return, and names the invoice status after a payment', async () => {
    const user = userEvent.setup();
    const untaxed = { ...ENTRY, lines: ENTRY.lines.map(({ tax: _tax, ...line }) => line) };
    mockApi(
      routes({
        'POST /api/commands/journal.get': () => ok(untaxed),
        'POST /api/commands/journal.reverse_preview': () =>
          ok(preview({ entry: untaxed, effects: { ...EMPTY_EFFECTS, payments: [{ documentId: 'd-1', documentNumber: 'R-2026-1', amount: 5000, kind: 'payment', invoiceStatusAfter: 'partly_paid' }] } })),
      }),
    );
    renderApp('/journal/e-1');
    const dialog = await open(user);
    expect(await within(dialog).findByTestId('reverse-vat')).toHaveTextContent('ändert deshalb keine Umsatzsteuervoranmeldung');
    const payment = within(dialog).getByTestId('effect-payment');
    expect(payment).toHaveTextContent('Die Zahlung von 50,00 € auf Rechnung R-2026-1 wird zurückgenommen.');
    expect(payment).toHaveTextContent('„Teilweise bezahlt“');
    expect(payment).toHaveTextContent('keine Stornierung');
    expect(within(payment).getByRole('link', { name: 'Rechnung öffnen' })).toHaveAttribute('href', '/invoices/d-1');
  });

  it('says that a null list of effects is not visible to the person, and warns about a later depreciation', async () => {
    const user = userEvent.setup();
    mockApi(
      routes({
        'POST /api/commands/journal.reverse_preview': () =>
          ok(
            preview({
              effects: { ...EMPTY_EFFECTS, receipts: null, payments: null, bankTransactions: null, depreciation: { assetId: 'as-1', designation: 'Kamera', year: 2026, laterYearStands: true } },
              notes: ['untaxed_in_filed_period'],
            }),
          ),
      }),
    );
    renderApp('/journal/e-1');
    const dialog = await open(user);
    expect(await within(dialog).findByText(/Dafür fehlt Ihnen die Berechtigung/u)).toHaveTextContent('Belege, Rechnungszahlungen, Bankbewegungen');
    expect(within(dialog).getByTestId('effect-depreciation')).toHaveTextContent('wieder „geplant“');
    expect(within(dialog).getByText(/Für ein späteres Jahr dieser Anlage ist noch Abschreibung gebucht/u)).toBeInTheDocument();
    expect(within(dialog).getByText(/liegt aber in einem eingereichten Zeitraum/u)).toBeInTheDocument();
  });

  it('sends "Storno: <description>" and appends the reason, without a date, then shows the links to what can be continued', async () => {
    const user = userEvent.setup();
    const api = mockApi(
      routes({
        'POST /api/commands/journal.reverse_preview': () => ok(preview({ effects: RECEIPT_AND_BANK })),
        'POST /api/commands/journal.reverse': () => ok({ ...ENTRY, id: 'e-2', reversesEntryId: 'e-1', reversedByEntryId: null }),
      }),
    );
    renderApp('/journal/e-1');
    const dialog = await open(user);
    await user.type(await within(dialog).findByLabelText('Grund (freiwillig)'), 'falsch gebucht');
    await user.click(within(dialog).getByRole('button', { name: 'Buchung stornieren' }));
    expect(api.callsTo('POST /api/commands/journal.reverse')[0]?.body).toEqual({ id: 'e-1', description: 'Storno: Büromaterial März – falsch gebucht' });
    const result = await within(dialog).findByTestId('reverse-result');
    expect(within(result).getByRole('link', { name: 'Stornobuchung ansehen' })).toHaveAttribute('href', '/journal/e-2');
    expect(within(result).getByRole('link', { name: /Beleg öffnen/u })).toHaveAttribute('href', '/receipts/r-1');
    expect(within(result).getByRole('link', { name: 'Bankbewegung ansehen' })).toBeInTheDocument();
  });

  it('sends "Reversal: …" in English and nothing but the prefix without a reason', async () => {
    const user = userEvent.setup();
    const api = mockApi(routes({ 'POST /api/commands/journal.reverse': () => ok({ ...ENTRY, id: 'e-2', reversesEntryId: 'e-1' }) }));
    renderApp('/journal/e-1', { locale: 'en' });
    await user.click(await screen.findByRole('button', { name: 'Reverse' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Reverse entry' }));
    expect(api.callsTo('POST /api/commands/journal.reverse')[0]?.body).toEqual({ id: 'e-1', description: 'Reversal: Büromaterial März' });
  });

  it('shows the refusal of the server and asks the preview again', async () => {
    const user = userEvent.setup();
    let asked = 0;
    mockApi(
      routes({
        'POST /api/commands/journal.reverse_preview': () => {
          asked += 1;
          return ok(asked === 1 ? preview() : preview({ blockers: [blocker('already_reversed', { reversedByEntryId: 'e-9' })] }));
        },
        'POST /api/commands/journal.reverse': () => fail(422, 'domain_error', 'already', { code: 'already_reversed' }),
      }),
    );
    renderApp('/journal/e-1');
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Buchung stornieren' }));
    expect(await within(dialog).findByText('Diese Buchung ist bereits storniert.')).toBeInTheDocument();
    expect(await within(dialog).findByTestId('blocker-already_reversed')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Buchung stornieren' })).not.toBeInTheDocument();
  });

  it('closes with Cancel and offers the button again', async () => {
    const user = userEvent.setup();
    mockApi(routes());
    renderApp('/journal/e-1');
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Abbrechen' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stornieren' })).toBeInTheDocument();
  });
});

describe('what stops it', () => {
  const cases: { code: string; extra?: Record<string, unknown>; text: RegExp; link?: [string, string] }[] = [
    { code: 'not_posted', text: /Nur eine gebuchte Buchung kann storniert werden/u },
    { code: 'reversal_not_reversible', extra: { reversesEntryId: 'e-0' }, text: /selbst eine Stornobuchung/u, link: ['Ursprüngliche Buchung ansehen', '/journal/e-0'] },
    { code: 'already_reversed', extra: { reversedByEntryId: 'e-9' }, text: /schon storniert/u, link: ['Stornobuchung ansehen', '/journal/e-9'] },
    { code: 'period_closed', extra: { year: 2024, imported: false }, text: /Das Jahr 2024 ist abgeschlossen.*keinen weiteren Schritt/u },
    { code: 'period_closed', extra: { year: 2024, imported: true }, text: /aus dem alten System als fertig gebucht übernommen/u },
    {
      code: 'period_filed',
      extra: { filingId: 'f-3', periodKind: 'month', periodFrom: '2026-03-01', periodTo: '2026-03-31', origin: 'marie', submittedOn: '2026-04-12' },
      text: /Zeitraum März 2026.*Starten Sie zuerst unter Umsatzsteuer die Korrektur/u,
      link: ['Zum Zeitraum März 2026', '/vat/month/2026/3'],
    },
    {
      code: 'period_filed',
      extra: { filingId: 'f-3', periodKind: 'quarter', periodFrom: '2026-01-01', periodTo: '2026-03-31', origin: 'external', submittedOn: null },
      text: /in einem anderen System eingereicht.*Nehmen Sie den Eintrag beim Zeitraum zurück/u,
      link: ['Zum Zeitraum 1. Quartal 2026', '/vat/quarter/2026/1'],
    },
    { code: 'asset_disposed', extra: { assetId: 'as-1', designation: 'Kamera' }, text: /Kamera“ ist ausgeschieden/u, link: ['Zur Anlage', '/assets/as-1'] },
    { code: 'overrefund', extra: { documentId: 'd-1' }, text: /Stornieren Sie zuerst die Buchung der Rückzahlung/u, link: ['Rechnung öffnen', '/invoices/d-1'] },
    { code: 'settled_by_final_invoice', extra: { documentId: 'd-1' }, text: /Schlussrechnung abgerechnet/u, link: ['Rechnung öffnen', '/invoices/d-1'] },
    { code: 'refund_of_cancelled_invoice', extra: { documentId: 'd-1' }, text: /Rechnung ist schon storniert/u, link: ['Rechnung öffnen', '/invoices/d-1'] },
  ];

  it.each(cases)('$code: one clear message, its next step as a link, no confirm button', async ({ code, extra, text, link }) => {
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/journal.reverse_preview': () => ok(preview({ blockers: [blocker(code, extra)] })) }));
    renderApp('/journal/e-1');
    const dialog = await open(user);
    const box = await within(dialog).findByTestId(`blocker-${code}`);
    expect(box).toHaveTextContent(text);
    if (link !== undefined) expect(within(box).getByRole('link', { name: link[0] })).toHaveAttribute('href', link[1]);
    expect(within(dialog).queryByRole('button', { name: 'Buchung stornieren' })).not.toBeInTheDocument();
  });

  it('asset_has_depreciation: lists the standing depreciation entries as links', async () => {
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/journal.reverse_preview': () => ok(preview({ blockers: [blocker('asset_has_depreciation', { assetId: 'as-1', designation: 'Kamera', depreciationEntryIds: ['e-d1', 'e-d2'] })] })) }));
    renderApp('/journal/e-1');
    const dialog = await open(user);
    const box = await within(dialog).findByTestId('blocker-asset_has_depreciation');
    expect(box).toHaveTextContent('Stornieren Sie zuerst diese Buchungen');
    expect(within(box).getByRole('link', { name: 'Abschreibungsbuchung 1' })).toHaveAttribute('href', '/journal/e-d1');
    expect(within(box).getByRole('link', { name: 'Abschreibungsbuchung 2' })).toHaveAttribute('href', '/journal/e-d2');
    expect(within(dialog).queryByRole('button', { name: 'Buchung stornieren' })).not.toBeInTheDocument();
  });

  it.each([
    ['asset_undo_disposal', 'as-1', /Ausscheiden zurück.*Ausscheiden rückgängig machen/u, '/assets/as-1'],
    ['asset_remove_taken_over', 'as-2', /Übernahme zurück.*Übernahme zurücknehmen/u, '/assets/as-2'],
    ['opening', null, /Eröffnungssalden“ neu/u, '/settings/opening-balances'],
  ] as const)('own route %s: explains and links, no confirm button', async (route, assetId, text, href) => {
    const user = userEvent.setup();
    mockApi(routes({ 'POST /api/commands/journal.reverse_preview': () => ok(preview({ ownRoute: { route, assetId } })) }));
    renderApp('/journal/e-1');
    const dialog = await open(user);
    const box = await within(dialog).findByTestId('reverse-own-route');
    expect(box).toHaveTextContent(text);
    expect(within(box).getByRole('link')).toHaveAttribute('href', href);
    expect(within(dialog).queryByRole('button', { name: 'Buchung stornieren' })).not.toBeInTheDocument();
  });
});

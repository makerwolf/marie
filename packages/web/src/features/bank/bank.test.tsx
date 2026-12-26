import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { fitFormToPreview, mappingFormFrom, mappingProblems, toCsvMapping, type Preview } from './bankModel';
import { groupIban } from './BankAccountsPage';
import { reasonText } from './Matching';
import { taxOfficeReasonText } from './TaxOfficeParts';
import type { TaxOfficeReason } from './taxPartsModel';
import { createTranslator } from '../../i18n/translator';

afterEach(() => vi.unstubAllGlobals());

const BANK_SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];

const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1',
    bankAccountId: 'ba-1',
    statementId: 'st-1',
    state: 'open',
    matchedAmount: 0,
    openAmount: 12_000,
    links: [],
    bookingDate: '2026-03-05',
    valueDate: '2026-03-05',
    amount: 12_000,
    currency: 'EUR',
    counterpartyName: 'Erika Beispiel',
    counterpartyIban: 'AT483200000012345864',
    remittance: 'RE-2026-0001 Beratung',
    endToEndId: null,
    bankReference: 'REF-1',
    details: [],
    ignoredReason: null,
    ignoredAt: null,
    ignoredBy: null,
    createdAt: '2026-03-06T08:00:00.000Z',
    ...overrides,
  };
}

const SUMMARY = {
  bankAccountId: 'ba-1',
  openCredits: { count: 1, sum: 12_000 },
  openDebits: { count: 1, sum: -450 },
  draftedCredits: { count: 0, sum: 0 },
  draftedDebits: { count: 0, sum: 0 },
  firstBookingDate: '2026-03-01',
  lastBookingDate: '2026-03-31',
};

function statement(overrides: Record<string, unknown> = {}) {
  return {
    id: 'st-1',
    bankAccountId: 'ba-1',
    fileId: 'f-1',
    fileName: 'auszug-maerz.xml',
    format: 'camt.053.001.02',
    periodFrom: '2026-03-01',
    periodTo: '2026-03-31',
    openingBalance: 0,
    closingBalance: 11_550,
    entryCount: 2,
    addedCount: 2,
    duplicateCount: 0,
    skippedPending: 0,
    skippedBeforeSeam: 0,
    skippedAfterSeam: 0,
    sourceAccountRef: null,
    status: 'imported',
    warnings: [],
    createdAt: '2026-04-01T08:00:00.000Z',
    createdBy: { type: 'user', id: 'u-1' },
    ...overrides,
  };
}

function bankRoutes(overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes: BANK_SCOPES })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [statement()] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction(), transaction({ id: 'tx-2', amount: -450, openAmount: -450, counterpartyName: 'Muster Bank', remittance: 'Kontoführung' })], nextAfterId: null, accounts: [SUMMARY] }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.suggest_settlement': () => ok({ proposals: [], searchCut: false }),
    'POST /api/commands/bank_transaction.suggest_entries': () => ok({ remaining: 12_000, entries: [], cut: false }),
    ...overrides,
  });
}

describe('bank model', () => {
  it('reads a saved CSV mapping over the preview and writes it back', () => {
    const preview = {
      separator: ';',
      encoding: 'utf-8',
      rows: [['Datum', 'Betrag', 'Name', 'Text 1', 'Text 2'], ['05.03.2026', '1,50', 'A', 'x', 'y']],
      suggestedMapping: { headerRows: 1 },
      savedMapping: { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, counterpartyName: 2, remittance: [3, 4] } },
    } satisfies NonNullable<Preview['csv']>;
    const form = mappingFormFrom(preview);
    expect(form.roles).toEqual(['bookingDate', 'amount', 'counterpartyName', 'remittance', 'remittance']);
    expect(mappingProblems(form)).toEqual([]);
    expect(toCsvMapping(form).columns).toEqual({ bookingDate: 0, amount: 1, counterpartyName: 2, remittance: [3, 4] });
  });

  it('keeps header rows and roles when the preview is read again, and drops roles of columns that are gone', () => {
    const form = { roles: ['bookingDate', 'amount', 'counterpartyName', 'remittance'], separator: ',', encoding: 'windows-1252', headerRows: '2', dateFormat: 'YYYY-MM-DD', decimal: '.' } as const;
    const narrower = fitFormToPreview(form, { rows: [['a', 'b'], ['c', 'd']] });
    expect(narrower).toEqual({ ...form, roles: ['bookingDate', 'amount'] });
    const wider = fitFormToPreview(form, { rows: [['a', 'b', 'c', 'd', 'e']] });
    expect(wider.roles).toEqual(['bookingDate', 'amount', 'counterpartyName', 'remittance', 'ignore']);
    expect(wider.headerRows).toBe('2');
  });

  it('names what is missing in a mapping', () => {
    const empty = { roles: ['ignore', 'ignore'], separator: ';', encoding: 'utf-8', headerRows: '1', dateFormat: 'DD.MM.YYYY', decimal: ',' } as const;
    expect(mappingProblems(empty)).toEqual(['bookingDate', 'amount']);
    expect(mappingProblems({ ...empty, roles: ['bookingDate', 'amount', 'amount'] })).toEqual(['twice']);
    expect(mappingProblems({ ...empty, roles: ['bookingDate', 'amount', 'debit'] })).toEqual(['amountAndSplit']);
    expect(mappingProblems({ ...empty, roles: ['bookingDate', 'debit', 'credit'], headerRows: 'x' })).toEqual(['headerRows']);
    expect(mappingProblems({ ...empty, roles: ['bookingDate', 'debit'] })).toEqual(['oneOfDebitCredit']);
  });

  it('groups an IBAN by four', () => {
    expect(groupIban('AT611904300234573201')).toBe('AT61 1904 3002 3457 3201');
  });

  it('puts every reason into words in both languages', () => {
    const german = createTranslator('de-AT');
    const english = createTranslator('en');
    expect(reasonText(german, { code: 'number_in_remittance', number: 'RE-1' }, 'EUR')).toBe('Die Nummer RE-1 steht im Verwendungszweck.');
    expect(reasonText(english, { code: 'amount_equal', amount: 12_000 }, 'EUR')).toBe('The amount is the same (€120.00).');
    expect(reasonText(german, { code: 'date_distance', days: 3, basis: 'service' }, 'EUR')).toBe('3 Tage Abstand zum Leistungszeitraum des Belegs.');
    expect(reasonText(english, { code: 'date_distance', days: 0, basis: 'service' }, 'EUR')).toBe('Within the service period of the receipt.');
    expect(reasonText(german, { code: 'iban_known', iban: 'AT00', source: 'receipt_hint' }, 'EUR')).toContain('Beleg');
    expect(reasonText(german, { code: 'name_close', transactionName: 'E. Beispiel', candidateName: 'Erika Beispiel', how: 'overlap' }, 'EUR')).toContain('ähneln');
    expect(reasonText(german, { code: 'date_distance', days: -3 }, 'EUR')).toContain('3 Tage');
    expect(reasonText(german, { code: 'amount_equal_with_charges', amount: 13_800, charges: 230, remaining: -14_030 }, 'EUR')).toMatch(/138,00\s€ \+ 2,30\s€ = 140,30\s€/u);
    expect(reasonText(german, { code: 'amount_equal_with_charges', amount: 13_800, charges: 230, remaining: 13_570 }, 'EUR')).toMatch(/138,00\s€ − 2,30\s€ = 135,70\s€/u);
    const foreign = { code: 'foreign_amount_in_remittance', amount: 5_000, currency: 'USD' } as const;
    expect(reasonText(german, foreign, 'EUR')).toMatch(/^50,00\s\$ stehen im Buchungstext der Bank\.$/u);
    expect(reasonText(german, { ...foreign, rate: '1.25000', converted: 4_000 }, 'EUR')).toMatch(/Mit ihrem Kurs 1,25 sind das 40,00\s€\.$/u);
    expect(reasonText(english, { ...foreign, rate: '1.25000', converted: 4_000 }, 'EUR')).toMatch(/rate of 1\.25 this is €40\.00\.$/u);
  });

  it('puts the reason codes of a tax-office proposal into words from the message files, not from the API text', () => {
    const german = createTranslator('de-AT');
    const english = createTranslator('en');
    const text = 'API TEXT, NOT SHOWN';
    const reasons = [
      { code: 'tax_office_name', text },
      { code: 'tax_office_iban', iban: 'AT00', basis: 'iban_other_period', text },
      { code: 'remittance_code', settlementCode: 'E 1', period: '2026', text },
      { code: 'remittance_code', settlementCode: 'U 30', period: null, text },
      { code: 'charges_choose_tax', settlementCode: 'E 10', text },
      { code: 'unknown_code', settlementCode: 'X 9', text },
      { code: 'no_code', text },
      { code: 'several_parts', text },
      { code: 'vat_filing_payable_equal', filingId: 'f-1', from: '2026-01-01', to: '2026-03-31', amount: 100, text },
    ] as unknown as TaxOfficeReason[];
    for (const reason of reasons) {
      expect(taxOfficeReasonText(reason, german.t)).toBeTruthy();
      expect(taxOfficeReasonText(reason, german.t)).not.toContain('API TEXT');
      expect(taxOfficeReasonText(reason, english.t)).not.toContain('API TEXT');
      expect(taxOfficeReasonText(reason, english.t)).not.toBe(taxOfficeReasonText(reason, german.t));
    }
    expect(taxOfficeReasonText(reasons[0]!, german.t)).toContain('Finanzamt');
    expect(taxOfficeReasonText(reasons[2]!, german.t)).toBe('Der Verwendungszweck nennt die Abgabenart E 1 für 2026.');
    expect(taxOfficeReasonText(reasons[3]!, english.t)).toContain('U 30');
    expect(taxOfficeReasonText(reasons[8]!, german.t)).toContain('2026-01-01');
    // Shown elsewhere in the form, so it has no sentence of its own.
    expect(taxOfficeReasonText({ code: 'amount_to_choose', text } as unknown as TaxOfficeReason, german.t)).toBeUndefined();
  });
});

describe('bank accounts in the settings', () => {
  it('lists the accounts with the start date and whether a mapping is saved, and adds one', async () => {
    let accounts: Record<string, unknown>[] = [ACCOUNT, { ...ACCOUNT, id: 'ba-2', name: 'Kreditkarte', iban: null, csvMapping: { separator: ';' } }];
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_account.list': () => ok({ bankAccounts: accounts }),
        'POST /api/commands/bank_account.create': (call) => {
          accounts = [...accounts, { ...ACCOUNT, id: 'ba-3', name: call.body.name, iban: null }];
          return ok({ bankAccount: accounts[2] });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/bank-accounts');
    const rows = await screen.findAllByTestId('bank-account-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('AT61 1904 3002 3457 3201')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/Noch nicht gespeichert/u)).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText(/Gespeichert:/u)).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Keine IBAN')).toBeInTheDocument();

    await user.click(screen.getByTestId('new-bank-account'));
    const form = await screen.findByTestId('bank-account-form');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    expect(await within(form).findByText('Bitte füllen Sie dieses Feld aus.')).toBeInTheDocument();
    await user.type(within(form).getByLabelText(/^Name/u), 'Sparkonto');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_account.create')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_account.create')[0]?.body).toMatchObject({ name: 'Sparkonto', startDate: expect.stringMatching(/^\d{4}-01-01$/u) });
    expect(api.callsTo('POST /api/commands/bank_account.create')[0]?.body).not.toHaveProperty('iban');
  });

  it('says plainly when the IBAN is refused', async () => {
    mockApi(bankRoutes({ 'POST /api/commands/bank_account.create': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'duplicate_iban', message: 'Another bank account has this IBAN.' } } }) }));
    const user = userEvent.setup();
    renderApp('/settings/bank-accounts');
    await user.click(await screen.findByTestId('new-bank-account'));
    const form = await screen.findByTestId('bank-account-form');
    await user.type(within(form).getByLabelText(/^Name/u), 'Doppelt');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    expect(await within(form).findByText('Ein anderes Bankkonto hat diese IBAN schon.')).toBeInTheDocument();
  });
});

describe('the seam date', () => {
  it('shows it on the bank account, sets it with the account and changes it later', async () => {
    let accounts: Record<string, unknown>[] = [ACCOUNT, { ...ACCOUNT, id: 'ba-2', name: 'Altkonto', iban: null, seamDate: '2025-12-31' }];
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_account.list': () => ok({ bankAccounts: accounts }),
        'POST /api/commands/bank_account.update': (call) => {
          accounts = accounts.map((account) => (account['id'] === call.body.id ? { ...account, ...call.body } : account));
          return ok({ bankAccount: accounts.find((account) => account['id'] === call.body.id) });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/bank-accounts');
    const rows = await screen.findAllByTestId('bank-account-row');
    expect(within(rows[0] as HTMLElement).getByTestId('bank-account-seam')).toHaveTextContent('Keines');
    expect(within(rows[1] as HTMLElement).getByTestId('bank-account-seam')).toHaveTextContent('2025');

    await user.click(within(rows[0] as HTMLElement).getByRole('button', { name: 'Girokonto bearbeiten' }));
    const form = await screen.findByTestId('bank-account-form');
    expect(within(form).getByText(/Bis einschließlich diesem Tag stammen die Bewegungen aus Ihrem bisherigen System/u)).toBeInTheDocument();
    await user.type(within(form).getByLabelText(/^Nahtdatum/u), '31.12.2025');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_account.update')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_account.update')[0]?.body).toMatchObject({ id: 'ba-1', startDate: '2026-01-01', seamDate: '2025-12-31' });
  });

  it('says in words why a seam cannot move', async () => {
    mockApi(bankRoutes({ 'POST /api/commands/bank_account.update': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'seam_in_use', message: '3 transactions lie after it.' } } }) }));
    const user = userEvent.setup();
    renderApp('/settings/bank-accounts');
    await user.click(await screen.findByRole('button', { name: 'Girokonto bearbeiten' }));
    const form = await screen.findByTestId('bank-account-form');
    await user.type(within(form).getByLabelText(/^Nahtdatum/u), '1.1.2025');
    await user.click(within(form).getByRole('button', { name: 'Speichern' }));
    expect(await within(form).findByText(/Das Nahtdatum lässt sich so nicht ändern/u)).toBeInTheDocument();
  });

  it('labels the format of the old system and shows what the seam skipped', async () => {
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_statement.list': () =>
          ok({ statements: [statement({ id: 'st-old', fileName: 'transactions.json', format: 'sevdesk', sourceAccountRef: '77', periodFrom: null, periodTo: null, openingBalance: null, closingBalance: null, skippedAfterSeam: 4 })] }),
      }),
    );
    renderApp('/bank?view=statements');
    const row = await screen.findByTestId('statement-row');
    expect(within(row).getByText('Bisheriges System (sevdesk)')).toBeInTheDocument();
    expect(within(row).getByTestId('statement-seam')).toHaveTextContent('0 am oder vor dem Nahtdatum, 4 danach');
    expect(within(row).getByText('transactions.json')).toBeInTheDocument();
  });

  it('shows the seam counts in the preview and in the result of an import', async () => {
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_statement.list': () => ok({ statements: [statement({ id: 'st-up', status: 'uploaded', addedCount: null, entryCount: null, skippedPending: null, skippedBeforeSeam: null, skippedAfterSeam: null })] }),
        'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [{ ...ACCOUNT, seamDate: '2026-03-15' }] }),
        'POST /api/commands/bank_statement.preview': () =>
          ok({
            statement: statement({ id: 'st-up', status: 'uploaded' }),
            preview: { format: 'camt.053.001.02', csv: null, statements: [{ accountIban: 'AT611904300234573201', currency: 'EUR', periodFrom: '2026-03-01', periodTo: '2026-03-31', openingBalance: 0, closingBalance: 11_550, entryCount: 5, skippedPending: 0, skippedBeforeSeam: 2, skippedAfterSeam: 0, unreadable: {}, balanceCheck: 'ok', balanceDifference: null, ibanMatches: true }] },
          }),
        'POST /api/commands/bank_statement.import': () =>
          ok({ statement: statement({ id: 'st-up', skippedBeforeSeam: 2 }), counts: { added: 3, duplicates: 0, skippedPending: 0, skippedZero: 0, beforeStartDate: 0, skippedBeforeSeam: 2, skippedAfterSeam: 0, unreadable: {} }, csvMappingSaved: false }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?view=statements');
    await user.click(await screen.findByRole('button', { name: 'auszug-maerz.xml fortsetzen' }));
    const preview = await screen.findByTestId('camt-preview');
    expect(within(preview).getByTestId('preview-before-seam')).toHaveTextContent('2 Einträge werden übersprungen');
    expect(screen.getByText(/Nahtdatum 15\.03\.2026/u)).toBeInTheDocument();
    await user.click(screen.getByTestId('import-run'));
    const result = await screen.findByTestId('import-result');
    expect(within(result).getByTestId('count-seam')).toHaveTextContent('2');
    expect(result).toHaveTextContent('2 Einträge am oder vor dem Nahtdatum des Bankkontos wurden übersprungen.');
  });
});

describe('the Bank screen', () => {
  it('offers "Bank" in the navigation only with the scope', async () => {
    mockApi(signedInRoutes());
    renderApp('/journal');
    await screen.findByRole('heading', { level: 1, name: 'Journal' });
    expect(within(screen.getByRole('navigation', { name: 'Hauptnavigation' })).queryByRole('link', { name: 'Bank' })).not.toBeInTheDocument();
  });

  it('leads to creating a bank account when there is none', async () => {
    mockApi(bankRoutes({ 'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [] }) }));
    renderApp('/bank');
    const empty = await screen.findByTestId('bank-empty');
    expect(within(empty).getByRole('link', { name: 'Bankkonto anlegen' })).toHaveAttribute('href', '/settings/bank-accounts');
    expect(document.title).toBe('Bank – MARIE');
  });

  it('shows the head strip, asks for the open transactions first and tells credits from debits in words', async () => {
    const api = mockApi(bankRoutes({ 'POST /api/commands/bank_statement.list': () => ok({ statements: [statement({ warnings: [{ code: 'statement_gap', message: 'gap' }] })] }) }));
    renderApp('/bank');
    const strip = await screen.findByTestId('bank-strip');
    await waitFor(() => expect(within(strip).getByTestId('strip-open')).toHaveTextContent('1 Bewegung'));
    expect(within(strip).getByTestId('strip-covered')).toHaveTextContent('01.03.2026');
    expect(await within(strip).findByTestId('strip-warnings')).toHaveTextContent('fehlt ein Zeitraum');
    const list = await screen.findByTestId('bank-tx-list');
    const rows = within(list).getAllByRole('link');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Eingang');
    expect(rows[0]).toHaveTextContent('+120,00');
    expect(rows[1]).toHaveTextContent('Ausgang');
    const listCalls = api.callsTo('POST /api/commands/bank_transaction.list').filter((call) => call.body.limit === 25);
    expect(listCalls[0]?.body).toMatchObject({ bankAccountId: 'ba-1', state: 'open', order: 'newest' });
  });

  it('marks private proposals and confirms all of them with one button (ADR-0040)', async () => {
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.private_proposals': () => ok({ proposals: [{ transactionId: 'tx-2', bankAccountId: 'ba-1', bookingDate: '2026-03-05', direction: 'withdrawal', iban: 'AT483200000012345864', openAmount: -450, currency: 'EUR' }] }),
        'POST /api/commands/bank_transaction.book_private_proposals': () => ok({ booked: [{ transaction: transaction({ id: 'tx-2' }), entry: {} }] }),
      }),
    );
    renderApp('/bank');
    const list = await screen.findByTestId('bank-tx-list');
    expect(await within(list).findByTestId('bank-private-proposal')).toHaveTextContent('Vorschlag: Privatentnahme');
    await userEvent.click(await screen.findByRole('button', { name: 'Alle Privatvorschläge übernehmen (1)' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.book_private_proposals')[0]?.body).toEqual({ ids: ['tx-2'] }));
  });

  it('lists the proposals for receipts of recurring series and books the exact ones (ADR-0044)', async () => {
    const proposal = (overrides: Record<string, unknown>) => ({ transactionId: 'tx-2', bankAccountId: 'ba-1', bookingDate: '2026-03-05', counterpartyName: 'Hausverwaltung GmbH', openAmount: -12_000, currency: 'EUR', receiptId: 'r-1', seriesId: 's-1', seriesName: 'Büromiete', seriesKind: 'standing', period: '2026-03-01', state: 'exact', receiptGross: 12_000, difference: null, iban: 'AT611904300234573201', ...overrides });
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.series_proposals': () =>
          ok({
            proposals: [
              proposal({}),
              proposal({ transactionId: 'tx-3', receiptId: 'r-2', period: '2026-04-01', state: 'differs', openAmount: -12_500, difference: 500 }),
              proposal({ transactionId: 'tx-4', receiptId: 'r-3', period: '2026-05-01', state: 'waits_for_document', seriesKind: 'per_period' }),
            ],
          }),
        'POST /api/commands/bank_transaction.book_series_proposals': () =>
          ok({ results: [{ transactionId: 'tx-2', receiptId: 'r-1', status: 'booked', transaction: transaction({ id: 'tx-2' }), entry: {} }] }),
      }),
    );
    renderApp('/bank');
    const block = await screen.findByTestId('bank-series');
    expect(within(block).getByRole('heading', { name: 'Wiederkehrende Belege: 3 Vorschläge' })).toBeInTheDocument();
    const rows = within(block).getAllByTestId('bank-series-proposal');
    expect(rows.map((row) => row.dataset['state'])).toEqual(['exact', 'differs', 'waits_for_document']);
    expect(rows[0]).toHaveTextContent('Büromiete');
    expect(rows[0]).toHaveTextContent('Der Betrag passt.');
    expect(rows[1]).toHaveTextContent('Bezahlt: 5,00');
    expect(rows[1]).toHaveTextContent('mehr als auf dem Beleg');
    expect(rows[2]).toHaveTextContent('wartet noch auf seine Datei');
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'Beleg ansehen' })).toHaveAttribute('href', '/receipts/r-1');
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'Serie ansehen' })).toHaveAttribute('href', '/receipts/series/s-1');
    // only the exact one can be booked, in its row and with the button for all
    expect(within(block).getAllByTestId('bank-series-book')).toHaveLength(1);
    await userEvent.click(within(block).getByRole('button', { name: 'Alle passenden buchen (1)' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.book_series_proposals')[0]?.body).toEqual({ ids: ['tx-2'] }));
    expect(await within(block).findByTestId('bank-series-results')).toHaveTextContent('Hausverwaltung GmbH, 05.03.2026: als Entwurf gebucht.');
  });

  it('says in plain words why a proposal was not booked', async () => {
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.series_proposals': () =>
          ok({ proposals: [{ transactionId: 'tx-2', bankAccountId: 'ba-1', bookingDate: '2026-03-05', counterpartyName: 'Hausverwaltung GmbH', openAmount: -12_000, currency: 'EUR', receiptId: 'r-1', seriesId: 's-1', seriesName: 'Büromiete', seriesKind: 'standing', period: '2026-03-01', state: 'exact', receiptGross: 12_000, difference: null, iban: 'AT611904300234573201' }] }),
        'POST /api/commands/bank_transaction.book_series_proposals': () => ok({ results: [{ transactionId: 'tx-2', receiptId: 'r-1', status: 'refused', code: 'period_closed', message: 'closed' }] }),
      }),
    );
    renderApp('/bank');
    await userEvent.click(await screen.findByRole('button', { name: /Büromiete.*buchen/ }));
    expect(await screen.findByTestId('bank-series-results')).toHaveTextContent('nicht gebucht. Dieser Zeitraum ist abgeschlossen.');
  });

  it('shows the proposals without buttons to a person who may not book', async () => {
    mockApi(
      bankRoutes({
        'GET /api/auth/session': () => ok(sessionView({ scopes: ['bank:read', 'receipts:read'] })),
        'POST /api/commands/bank_transaction.series_proposals': () =>
          ok({ proposals: [{ transactionId: 'tx-2', bankAccountId: 'ba-1', bookingDate: '2026-03-05', counterpartyName: 'Hausverwaltung GmbH', openAmount: -12_000, currency: 'EUR', receiptId: 'r-1', seriesId: 's-1', seriesName: 'Büromiete', seriesKind: 'standing', period: '2026-03-01', state: 'exact', receiptGross: 12_000, difference: null, iban: 'AT611904300234573201' }] }),
      }),
    );
    renderApp('/bank');
    const block = await screen.findByTestId('bank-series');
    expect(within(block).getByTestId('bank-series-proposal')).toBeInTheDocument();
    expect(within(block).queryByRole('button')).toBeNull();
    expect(within(block).getByText('Zum Buchen fehlt Ihnen die Berechtigung.')).toBeInTheDocument();
  });

  it('shows the proposal on the transaction detail and books it from there', async () => {
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ id: 'tx-2', amount: -12_000, openAmount: -12_000, counterpartyName: 'Hausverwaltung GmbH' }) }),
        'POST /api/commands/bank_transaction.suggest': () =>
          ok({ remaining: -12_000, suggestions: [], seriesProposal: { receiptId: 'r-1', seriesId: 's-1', seriesName: 'Büromiete', seriesKind: 'standing', period: '2026-03-01', state: 'exact', receiptGross: 12_000, currency: 'EUR', difference: null, iban: 'AT611904300234573201' } }),
        'POST /api/commands/bank_transaction.book_series_proposals': () =>
          ok({ results: [{ transactionId: 'tx-2', receiptId: 'r-1', status: 'booked', transaction: transaction({ id: 'tx-2', state: 'drafted' }), entry: { id: 'e-1', lines: [], status: 'draft' } }] }),
      }),
    );
    renderApp('/bank?tx=tx-2');
    const detail = await screen.findByTestId('bank-series-detail');
    expect(detail).toHaveTextContent('Büromiete');
    await userEvent.click(within(detail).getByRole('button', { name: 'Buchen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.book_series_proposals')[0]?.body).toEqual({ ids: ['tx-2'] }));
  });

  it('shows text from the bank as text, never as markup or a link', async () => {
    const hostile = '<img src=x onerror=alert(1)> https://evil.example/pay <a href="https://evil.example">click</a>';
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction({ counterpartyName: '<b>Fett</b>', remittance: hostile })], nextAfterId: null, accounts: [SUMMARY] }),
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ counterpartyName: '<b>Fett</b>', remittance: hostile }) }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
      }),
    );
    renderApp('/bank?tx=tx-1');
    const detail = await screen.findByTestId('transaction-detail');
    await waitFor(() => expect(within(detail).getByTestId('tx-remittance')).toHaveTextContent('https://evil.example/pay'));
    expect(within(detail).getByTestId('tx-remittance').textContent).toContain('<img src=x onerror=alert(1)>');
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('a[href*="evil.example"]')).toBeNull();
    expect(document.querySelector('main b')).toBeNull();
  });

  describe('entered through a link that names a transaction', () => {
    const list = (rows: readonly unknown[], nextAfterId: string | null = null) => ok({ transactions: rows, nextAfterId, accounts: [SUMMARY] });
    const arrive = (state: string, handler: (body: Record<string, unknown>) => ReturnType<typeof ok>) =>
      mockApi(
        bankRoutes({
          'POST /api/commands/bank_transaction.list': (call: { body: unknown }) => handler(call.body as Record<string, unknown>),
          'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ id: 'tx-9', state }) }),
          'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [] }),
          'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
          'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        }),
      );
    const marked = () => waitFor(() => expect(document.querySelector('[data-bank-row][data-tx-id="tx-9"]')).toHaveAttribute('aria-current'));
    const listed = (api: ReturnType<typeof mockApi>) => api.callsTo('POST /api/commands/bank_transaction.list').map((call) => call.body as Record<string, unknown>);

    it('shows the state the transaction is in, and marks its row', async () => {
      const api = arrive('drafted', (body) => list(body['state'] === 'drafted' ? [transaction({ id: 'tx-9', state: 'drafted' })] : [transaction()]));
      renderApp('/bank?tx=tx-9');
      await marked();
      expect(screen.getByLabelText('Stand')).toHaveValue('drafted');
      // The list of the open ones was never asked for by the list itself.
      expect(listed(api).filter((body) => body['limit'] === 200).map((body) => body['state'])).toEqual(['drafted']);
    });

    it('reads on until the row is there', async () => {
      const api = arrive('open', (body) => (body['afterId'] === 'tx-1' ? list([transaction({ id: 'tx-9' })]) : list([transaction()], 'tx-1')));
      renderApp('/bank?tx=tx-9');
      await marked();
      expect(listed(api).some((body) => body['afterId'] === 'tx-1')).toBe(true);
    });

    it('keeps a state the address names', async () => {
      const api = arrive('drafted', () => list([transaction({ id: 'tx-9', state: 'drafted' })]));
      renderApp('/bank?tx=tx-9&state=all');
      await marked();
      expect(screen.getByLabelText('Stand')).toHaveValue('all');
      expect(listed(api).some((body) => body['state'] === 'drafted')).toBe(false);
    });
  });

  it('makes the transaction a page of its own on a narrow screen', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction() }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
      }),
    );
    renderApp('/bank?tx=tx-1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Bankbewegung' })).toBeInTheDocument();
    expect(await screen.findByTestId('transaction-detail')).toBeInTheDocument();
    expect(screen.getByTestId('tx-back')).toHaveAttribute('href', '/bank');
    expect(screen.queryByTestId('bank-strip')).not.toBeInTheDocument();
  });
});

describe('matching', () => {
  const SUGGESTION = {
    kind: 'invoice',
    id: 'inv-1',
    number: 'RE-2026-0001',
    name: 'Erika Beispiel',
    openAmount: 12_000,
    date: '2026-03-01',
    step: 1,
    strong: false,
    reasons: [
      { code: 'number_in_remittance', number: 'RE-2026-0001' },
      { code: 'amount_equal', amount: 12_000 },
      { code: 'date_distance', days: 4 },
    ],
  };
  const STRONG = { ...SUGGESTION, strong: true };
  const ENTRY = {
    id: 'e-draft',
    entryDate: '2026-03-05',
    description: 'Zahlung RE-2026-0001',
    sourceType: 'document',
    status: 'draft',
    sequenceNo: null,
    postedAt: null,
    reversesEntryId: null,
    lines: [
      { accountId: 'a-bank', amount: 12_000, currency: 'EUR' },
      { accountId: 'a-exp', amount: -12_000, currency: 'EUR' },
    ],
  };

  it('assigns a suggestion, shows the draft, posts it and shows the transaction matched', async () => {
    let state: 'open' | 'drafted' | 'matched' = 'open';
    const withLink = () =>
      transaction({ state, matchedAmount: state === 'open' ? 0 : 12_000, openAmount: state === 'open' ? 12_000 : 0, links: state === 'open' ? [] : [{ entryId: 'e-draft', entryStatus: state === 'drafted' ? 'draft' : 'posted', amount: 12_000, invoice: { id: 'inv-1', number: 'RE-2026-0001' }, receiptId: null, createdAt: '2026-03-06T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }] });
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: withLink() }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [SUGGESTION] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.match': () => {
          state = 'drafted';
          return ok({ transaction: withLink(), entry: ENTRY, warnings: [] });
        },
        'POST /api/commands/journal.get': () => ok(ENTRY),
        'POST /api/commands/journal.post': () => {
          state = 'matched';
          return ok({ ...ENTRY, status: 'posted', sequenceNo: 7 });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const suggestions = await screen.findByTestId('suggestions');
    expect(within(suggestions).getByText('Die Nummer RE-2026-0001 steht im Verwendungszweck.')).toBeInTheDocument();
    expect(within(suggestions).getByText(/Der Betrag stimmt überein/u)).toBeInTheDocument();
    await user.click(within(suggestions).getByRole('button', { name: 'Rechnung RE-2026-0001 zuordnen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { invoiceId: 'inv-1' } });

    const draft = await screen.findByTestId('draft-entry');
    expect(within(draft).getByText(/Zahlung RE-2026-0001/u)).toBeInTheDocument();
    const post = within(draft).getByTestId('post-entry');
    await waitFor(() => expect(post).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'matched'));
    expect(screen.queryByTestId('draft-entry')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('tx-links')).getByRole('link', { name: 'Rechnung RE-2026-0001' })).toHaveAttribute('href', '/invoices/inv-1');
  });

  it('shows a receipt in a foreign currency in its own currency and matches it whole', async () => {
    const FOREIGN = { kind: 'receipt', id: 'r-usd', number: 'INV-77', name: 'Acme Inc', openAmount: 10_850, currency: 'USD', date: '2026-03-01', step: 2, reasons: [{ code: 'number_in_remittance', number: 'INV-77' }] };
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ amount: -10_000, openAmount: -10_000 }) }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -10_000, suggestions: [FOREIGN] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.match': () => ok({ transaction: transaction({ state: 'drafted', matchedAmount: -10_000, openAmount: 0 }), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.get': () => ok(ENTRY),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const suggestions = await screen.findByTestId('suggestions');
    expect(within(suggestions).getByText(/Offen: .*108,50/u)).toHaveTextContent('$');
    expect(within(suggestions).getByTestId('suggestion-foreign')).toHaveTextContent('Beleg in USD');
    await user.click(within(suggestions).getByRole('button', { name: 'Beleg INV-77 zuordnen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { receiptId: 'r-usd' } });
  });

  it('offers no direct match for a receipt a few cents off, but the way to enter the difference on the receipt', async () => {
    const NEAR = { kind: 'receipt', id: 'r-near', number: 'ER-9', name: 'Acme GmbH', openAmount: 10_000, currency: 'EUR', date: '2026-03-01', step: 6, strong: false, reasons: [{ code: 'amount_near', open: 10_000, remaining: 10_002, difference: 2 }] };
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ amount: -10_002, openAmount: -10_002 }) }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -10_002, suggestions: [NEAR] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
      }),
    );
    renderApp('/bank?tx=tx-1');
    const suggestions = await screen.findByTestId('suggestions');
    expect(within(suggestions).getByText(/0,02\s€ mehr abgebucht, als der Beleg ausweist/u)).toBeInTheDocument();
    expect(within(suggestions).queryByRole('button')).toBeNull();
    expect(within(suggestions).getByRole('link', { name: 'Differenz am Beleg eintragen' })).toHaveAttribute('href', '/receipts/r-near?paid=10002');
  });

  it('sends a typed part amount with an invoice, refuses a wrong one, and sends nothing extra when the field is empty', async () => {
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction() }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [SUGGESTION] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.match': () => ok({ transaction: transaction({ state: 'drafted', matchedAmount: 5_000, openAmount: 7_000 }), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.get': () => ok(ENTRY),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const suggestions = await screen.findByTestId('suggestions');
    const assign = within(suggestions).getByRole('button', { name: 'Rechnung RE-2026-0001 zuordnen' });
    await user.click(screen.getByText('Nur einen Teil zuordnen'));
    const field = screen.getByLabelText('Teilzahlung (optional)');
    await user.type(field, '120,01');
    expect(await screen.findByText(/mehr als der Rest dieser Transaktion/u)).toBeInTheDocument();
    expect(assign).toBeDisabled();
    await user.clear(field);
    await user.type(field, '0');
    expect(await screen.findByText('Der Betrag muss größer als 0 sein.')).toBeInTheDocument();
    expect(assign).toBeDisabled();
    await user.clear(field);
    await user.type(field, '50,00');
    expect(assign).toBeEnabled();
    await user.click(assign);
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { invoiceId: 'inv-1', amount: 5_000 } });
  });

  describe('a very likely match (strong)', () => {
    const routes = (suggestions: unknown[], extra: Parameters<typeof mockApi>[0] = {}) => {
      let matched = false;
      const drafted = () => transaction({ state: 'drafted', matchedAmount: 12_000, openAmount: 0, links: [{ entryId: 'e-draft', entryStatus: 'draft', amount: 12_000, invoice: { id: 'inv-1', number: 'RE-2026-0001' }, receiptId: null, createdAt: '2026-03-06T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }] });
      return bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: matched ? drafted() : transaction() }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.match': () => {
          matched = true;
          return ok({ transaction: drafted(), entry: ENTRY, warnings: [] });
        },
        'POST /api/commands/journal.get': () => ok(ENTRY),
        ...extra,
      });
    };

    it('stands above the data section, with the reasons and a link, and is not repeated in the list', async () => {
      const api = mockApi(routes([STRONG]));
      renderApp('/bank?tx=tx-1');
      const card = await screen.findByTestId('strong-match');
      expect(within(card).getByRole('heading', { name: 'Passt sehr wahrscheinlich' })).toBeInTheDocument();
      expect(within(card).getByText('RE-2026-0001')).toBeInTheDocument();
      expect(within(card).getByText('Die Nummer RE-2026-0001 steht im Verwendungszweck.')).toBeInTheDocument();
      expect(within(card).getByRole('link', { name: 'Rechnung ansehen' })).toHaveAttribute('href', '/invoices/inv-1');
      expect(within(card).queryByTestId('strong-others')).toBeNull();
      const dataHeading = screen.getByRole('heading', { name: 'Angaben der Bank' });
      expect(card.compareDocumentPosition(dataHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // the list does not repeat it and says so
      await waitFor(() => expect(screen.getByTestId('no-suggestions')).toHaveTextContent('Keine weiteren Vorschläge.'));
      expect(screen.queryByTestId('suggestions')).toBeNull();
      // one request for card and list
      expect(api.callsTo('POST /api/commands/bank_transaction.suggest')).toHaveLength(1);
    });

    it('is the first thing to reach by keyboard after the close button and the quick buttons', async () => {
      mockApi(routes([STRONG]));
      renderApp('/bank?tx=tx-1');
      const card = await screen.findByTestId('strong-match');
      const detail = screen.getByTestId('transaction-detail');
      const quick = screen.getByTestId('quick-actions');
      const focusable = [...detail.querySelectorAll<HTMLElement>('button, a[href], input, summary, [tabindex="0"]')].filter((element) => !element.hasAttribute('disabled'));
      const close = screen.getByRole('button', { name: 'Schließen' });
      expect(focusable[0]).toBe(close);
      expect(quick.contains(focusable[1] ?? null)).toBe(true);
      const afterQuick = focusable.filter((element) => element !== close && !quick.contains(element));
      expect(card.contains(afterQuick[0] ?? null)).toBe(true);
    });

    it('matches through the card with no part amount, even when one was typed, and shows the draft', async () => {
      const api = mockApi(routes([STRONG]));
      const user = userEvent.setup();
      renderApp('/bank?tx=tx-1');
      const card = await screen.findByTestId('strong-match');
      await user.click(screen.getByText('Nur einen Teil zuordnen'));
      await user.type(screen.getByLabelText('Teilzahlung (optional)'), '50,00');
      expect(within(card).getByRole('button', { name: 'Rechnung RE-2026-0001 zuordnen' })).toBeEnabled();
      await user.click(within(card).getByRole('button', { name: 'Rechnung RE-2026-0001 zuordnen' }));
      await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
      expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { invoiceId: 'inv-1' } });
      expect(await screen.findByTestId('draft-entry')).toBeInTheDocument();
    });

    it('hints at other suggestions of the same amount, which stay in the list', async () => {
      const other = { ...SUGGESTION, id: 'inv-2', number: 'RE-2026-0002', step: 5, reasons: [{ code: 'amount_equal', amount: 12_000 }] };
      mockApi(routes([STRONG, other]));
      renderApp('/bank?tx=tx-1');
      const card = await screen.findByTestId('strong-match');
      expect(within(card).getByTestId('strong-others')).toHaveTextContent('Weitere Vorschläge mit gleichem Betrag stehen unten.');
      const list = await screen.findByTestId('suggestions');
      expect(within(list).getAllByTestId('suggestion')).toHaveLength(1);
      expect(within(list).getByText('RE-2026-0002')).toBeInTheDocument();
      // The accent colour belongs to the card while there is one.
      expect(within(card).getByTestId('strong-assign')).toHaveClass('btn-primary');
      expect(within(list).getByTestId('assign')).not.toHaveClass('btn-primary');
    });

    it('names the charges of the bank and books them with the document', async () => {
      const charged = { ...STRONG, charges: 230, reasons: [{ code: 'amount_equal_with_charges', amount: 11_770, charges: 230, remaining: 12_000 }] };
      const api = mockApi(routes([charged], { 'POST /api/commands/bank_transaction.match': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'x' } } }) }));
      const user = userEvent.setup();
      renderApp('/bank?tx=tx-1');
      const card = await screen.findByTestId('strong-match');
      expect(within(card).getByTestId('charges-line')).toHaveTextContent(/abzüglich 2,30\s€ Spesen der Bank/u);
      await user.click(within(card).getByTestId('strong-assign'));
      await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
      expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toMatchObject({ target: { charges: { amount: 230 } } });
    });

    it('is no card without a strong suggestion, while loading and on an error', async () => {
      mockApi(routes([{ ...SUGGESTION, step: 5 }]));
      renderApp('/bank?tx=tx-1');
      const list = await screen.findByTestId('suggestions');
      expect(screen.queryByTestId('strong-match')).toBeNull();
      expect(within(list).getByTestId('assign')).toHaveClass('btn-primary');
    });

    it('is disabled without the right to match an invoice', async () => {
      mockApi(routes([STRONG], { 'GET /api/auth/session': () => ok(sessionView({ scopes: ['bank:read', 'bank:write'] })) }));
      renderApp('/bank?tx=tx-1');
      const card = await screen.findByTestId('strong-match');
      expect(within(card).getByRole('button', { name: 'Rechnung RE-2026-0001 zuordnen' })).toBeDisabled();
    });

    it('keeps the part payment closed and clears what was typed when it is closed', async () => {
      mockApi(routes([SUGGESTION]));
      const user = userEvent.setup();
      renderApp('/bank?tx=tx-1');
      await screen.findByTestId('suggestions');
      const details = screen.getByTestId('bank-part-details') as HTMLDetailsElement;
      expect(details.open).toBe(false);
      await user.click(screen.getByText('Nur einen Teil zuordnen'));
      expect(details.open).toBe(true);
      const field = screen.getByLabelText('Teilzahlung (optional)');
      await user.type(field, '50,00');
      expect(within(screen.getByTestId('suggestions')).getByRole('button', { name: 'Rechnung RE-2026-0001 zuordnen' })).toBeEnabled();
      await user.click(screen.getByText('Nur einen Teil zuordnen'));
      await waitFor(() => expect(details.open).toBe(false));
      await user.click(screen.getByText('Nur einen Teil zuordnen'));
      expect(screen.getByLabelText('Teilzahlung (optional)')).toHaveValue('');
    });

    it('leaves the section of links out for an open transaction without links', async () => {
      mockApi(routes([]));
      renderApp('/bank?tx=tx-1');
      await screen.findByTestId('no-suggestions');
      expect(screen.queryByRole('heading', { name: 'Verknüpfte Buchungen' })).toBeNull();
    });
  });

  it('shows the actions of a prepared transaction again when it is opened later, and discards the draft', async () => {
    let discarded = false;
    const link = { entryId: 'e-draft', entryStatus: 'draft', amount: 12_000, invoice: null, receiptId: 'r-1', createdAt: '2026-03-06T08:00:00.000Z', createdBy: { type: 'agent', id: 'ag-1' } };
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: discarded ? transaction() : transaction({ state: 'drafted', matchedAmount: 12_000, openAmount: 0, links: [link] }) }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/journal.get': () => ok(ENTRY),
        'POST /api/commands/journal.draft.discard': () => {
          discarded = true;
          return ok({});
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const draft = await screen.findByTestId('draft-entry');
    expect(within(draft).getByTestId('post-entry')).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Beleg öffnen' })).toHaveAttribute('href', '/receipts/r-1');
    await user.click(within(draft).getByTestId('discard-entry'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.draft.discard')).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'open'));
  });

  it('explains what removing a link does and does not undo', async () => {
    const link = { entryId: 'e-1', entryStatus: 'posted', amount: 12_000, invoice: { id: 'inv-1', number: 'RE-1' }, receiptId: null, createdAt: '2026-03-06T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } };
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ state: 'matched', matchedAmount: 12_000, openAmount: 0, links: [link] }) }),
        'POST /api/commands/bank_transaction.unmatch': () => ok({ transaction: transaction() }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByTestId('unmatch'));
    const dialog = await screen.findByTestId('unmatch-dialog');
    expect(within(dialog).getByText(/löst nur die Verbindung/u)).toBeInTheDocument();
    expect(within(dialog).getByText(/Buchung selbst bleibt/u)).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('unmatch-confirm'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.unmatch')[0]?.body).toEqual({ id: 'tx-1', entryId: 'e-1' }));
  });

  it('marks a ready income receipt among the suggestions of a credit and matches it by its id (ADR-0045)', async () => {
    const INCOME = { kind: 'receipt', receiptDirection: 'income', id: 'r-in', number: 'GS-1', name: 'Plattform Ltd', openAmount: 12_000, currency: 'EUR', date: '2026-03-01', step: 1, reasons: [{ code: 'amount_equal', amount: 12_000 }] };
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction() }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [INCOME] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.match': () => ok({ transaction: transaction({ state: 'drafted', matchedAmount: 12_000, openAmount: 0 }), entry: ENTRY, warnings: [] }),
        'POST /api/commands/journal.get': () => ok(ENTRY),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const suggestions = await screen.findByTestId('suggestions');
    expect(within(suggestions).getByTestId('income-mark')).toHaveTextContent('Einnahme');
    await user.click(within(suggestions).getByRole('button', { name: 'Beleg GS-1 zuordnen' }));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { receiptId: 'r-in' } });
  });

  it('offers income receipts in the search for a credit and expense receipts for a debit, never the other way', async () => {
    const receipts = [
      { id: 'r-in', kind: 'self_billing', direction: 'income', documentNumber: 'GS-1', supplierName: 'Plattform Ltd', issueDate: '2026-03-01', grossTotal: 12_000, currency: 'EUR' },
      { id: 'r-ex', kind: 'invoice', direction: 'expense', documentNumber: 'ER-9', supplierName: 'Lieferant GmbH', issueDate: '2026-03-01', grossTotal: 12_000, currency: 'EUR' },
    ];
    let debit = false;
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: debit ? transaction({ amount: -12_000, openAmount: -12_000 }) : transaction() }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts, nextAfterId: null }),
      }),
    );
    const first = renderApp('/bank?tx=tx-1');
    const credit = await screen.findByTestId('find-results');
    expect(within(credit).getByText('GS-1')).toBeInTheDocument();
    expect(within(credit).getByTestId('income-mark')).toBeInTheDocument();
    expect(within(credit).queryByText('ER-9')).not.toBeInTheDocument();
    first.unmount();

    debit = true;
    renderApp('/bank?tx=tx-1');
    const out = await screen.findByTestId('find-results');
    expect(within(out).getByText('ER-9')).toBeInTheDocument();
    expect(within(out).queryByText('GS-1')).not.toBeInTheDocument();
    expect(within(out).queryByTestId('income-mark')).not.toBeInTheDocument();
  });

  it('sets a transaction aside with a reason and takes it back', async () => {
    let ignored = false;
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: ignored ? transaction({ state: 'ignored', ignoredReason: 'Privat, schon erledigt', ignoredAt: '2026-03-07T08:00:00.000Z' }) : transaction() }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.ignore': () => {
          ignored = true;
          return ok({ transaction: transaction({ state: 'ignored' }) });
        },
        'POST /api/commands/bank_transaction.unignore': () => {
          ignored = false;
          return ok({ transaction: transaction() });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByTestId('ignore'));
    const dialog = await screen.findByTestId('ignore-dialog');
    await user.click(within(dialog).getByTestId('ignore-confirm'));
    expect(await within(dialog).findByText('Bitte füllen Sie dieses Feld aus.')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Begründung'), 'Privat, schon erledigt');
    await user.click(within(dialog).getByTestId('ignore-confirm'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.ignore')[0]?.body).toEqual({ id: 'tx-1', reason: 'Privat, schon erledigt' }));
    expect(await screen.findByTestId('ignored-reason')).toHaveTextContent('Privat, schon erledigt');
    await user.click(screen.getByTestId('unignore'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.unignore')).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId('transaction-detail')).toHaveAttribute('data-state', 'open'));
  });
});

describe('booking a payment to the tax office', () => {
  const entry = { id: 'e-tax', entryDate: '2026-03-05', description: 'Muster Bank', sourceType: 'manual', status: 'draft', sequenceNo: null, postedAt: null, reversesEntryId: null, lines: [{ accountId: 'a-bank', amount: -450, currency: 'EUR' }, { accountId: 'a-vat', amount: 450, currency: 'EUR' }] };
  const OPTIONS = (chargesVat: boolean) => ({ country: 'AT', knowledgeFrom: '2024-01-01', knowledgeUntil: '2027-12-31', schemes: [{ key: 'AT:standard', chargesVat, mayDeductInputVat: chargesVat, forcedProfitVatTreatment: null, defaults: { vatBasis: 'cash', vatFilingFrequency: 'monthly', profitMethod: 'cash_basis', profitVatTreatment: 'net' } }] });
  const proposal = (parts: Array<{ part: string | null; amount: number | null; code: string | null }>, reasons: unknown[] = [{ code: 'tax_office_name', text: 'name' }]) => ({ basis: 'name', parts, reasons });
  const setup = (tx: Record<string, unknown>, taxOffice: unknown, extra: Record<string, Handler> = {}) =>
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction({ id: 'tx-2', counterpartyName: 'Finanzamt', remittance: 'Zahlung', ...tx }) }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: tx['openAmount'], suggestions: [], taxOffice }),
        'POST /api/commands/tax_profile.options': () => ok(OPTIONS(true)),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.book': () => ok({ transaction: transaction({ id: 'tx-2', state: 'drafted', amount: -45_000, matchedAmount: -45_000, openAmount: 0 }), entry, otherTransaction: null, warnings: [] }),
        'POST /api/commands/journal.get': () => ok(entry),
        ...extra,
      }),
    );
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    renderApp('/bank?tx=tx-2');
    await user.click(await screen.findByTestId('book-without-toggle'));
    await user.click(screen.getByRole('radio', { name: /Finanzamt/u }));
  };

  it('without a proposal: the whole amount as VAT, the other parts empty, and books exactly the parts shown', async () => {
    const api = setup({ amount: -45_000, openAmount: -45_000 }, null);
    const user = userEvent.setup();
    await open(user);
    const vat = screen.getByLabelText('Umsatzsteuer');
    expect(vat).toHaveValue('450,00');
    expect(screen.getByLabelText('Einkommensteuer (auch Vorauszahlung)')).toHaveValue('');
    expect(screen.getByTestId('tax-office-rest')).toHaveTextContent('Alles ist verteilt.');

    await user.clear(vat);
    await user.type(vat, '600,00');
    expect(screen.getByTestId('tax-office-rest')).toHaveTextContent('mehr als der offene Betrag');
    expect(screen.getByTestId('book-submit')).toBeDisabled();

    await user.clear(vat);
    await user.type(vat, '120,50');
    expect(screen.getByTestId('tax-office-rest')).toHaveTextContent('Noch nicht verteilt: 329,50 € von 450,00 €');
    expect(screen.getByTestId('book-submit')).toBeDisabled();
    await user.type(screen.getByLabelText('Einkommensteuer (auch Vorauszahlung)'), '329,50');
    expect(screen.getByTestId('book-submit')).toBeEnabled();
    await user.click(screen.getByTestId('book-submit'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.book')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.book')[0]?.body).toEqual({
      id: 'tx-2',
      booking: { kind: 'tax_office', parts: [{ part: 'vat', amount: 120_50 }, { part: 'income_tax', amount: 329_50 }] },
    });
  });

  it('is prefilled from the proposal: the part and the amount, with the reasons in words', async () => {
    const api = setup(
      { amount: -45_000, openAmount: -45_000 },
      proposal([{ part: 'income_tax', amount: 45_000, code: 'E' }], [{ code: 'tax_office_name', text: 'x' }, { code: 'remittance_code', settlementCode: 'E', period: '2026', text: 'x' }]),
    );
    const user = userEvent.setup();
    await open(user);
    await waitFor(() => expect(screen.getByLabelText('Einkommensteuer (auch Vorauszahlung)')).toHaveValue('450,00'));
    expect(screen.getByLabelText('Umsatzsteuer')).toHaveValue('');
    expect(screen.getByTestId('tax-office-reasons')).toHaveTextContent('Der Verwendungszweck nennt die Abgabenart E für 2026.');
    await user.click(screen.getByTestId('book-submit'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.book')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.book')[0]?.body).toEqual({ id: 'tx-2', booking: { kind: 'tax_office', parts: [{ part: 'income_tax', amount: 45_000 }] } });
  });

  it('leaves the amounts empty for several parts, and asks for the tax of a surcharge', async () => {
    setup({ amount: -45_000, openAmount: -45_000 }, proposal([{ part: 'vat', amount: null, code: 'U' }, { part: null, amount: null, code: 'SZA' }]));
    const user = userEvent.setup();
    await open(user);
    expect(await screen.findByTestId('tax-office-choose-tax')).toBeInTheDocument();
    expect(screen.getByLabelText('Umsatzsteuer')).toHaveValue('');
    expect(screen.getByTestId('book-submit')).toBeDisabled();
    expect(screen.getByTestId('tax-office-rest')).toHaveTextContent('Noch nicht verteilt: 450,00 € von 450,00 €');
  });

  it('prefills no VAT for a refund when the organization is a small business', async () => {
    setup({ amount: 45_000, openAmount: 45_000 }, null, { 'POST /api/commands/tax_profile.options': () => ok(OPTIONS(false)) });
    const user = userEvent.setup();
    await open(user);
    await waitFor(() => expect(screen.getByTestId('tax-office-rest')).toHaveTextContent('Noch nicht verteilt'));
    expect(screen.getByLabelText('Umsatzsteuer')).toHaveValue('');
    // the part is still there to be filled in
    expect(screen.getByLabelText('Umsatzsteuer')).toBeEnabled();
  });
});

describe('a set-off on the tax account', () => {
  it('makes the entry and posts it', async () => {
    const entry = { id: 'e-set', entryDate: '2026-03-05', description: 'Umbuchung', sourceType: 'manual', status: 'draft', sequenceNo: null, postedAt: null, reversesEntryId: null, lines: [] };
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/tax_account.transfer': () => ok({ entry }),
        'POST /api/commands/journal.post': () => ok({ ...entry, status: 'posted', sequenceNo: 7 }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByTestId('tax-transfer-open-dialog'));
    const dialog = await screen.findByTestId('tax-transfer-form');
    await user.click(within(dialog).getByTestId('tax-transfer-submit'));
    expect(api.callsTo('POST /api/commands/tax_account.transfer')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Betrag'), '250,00');
    await user.selectOptions(within(dialog).getByLabelText('Von (dieses Guthaben wird verwendet)'), 'vat');
    await user.selectOptions(within(dialog).getByLabelText('Auf (dieser Teil wird bezahlt)'), 'income_tax');
    const date = within(dialog).getByLabelText(/Datum/u);
    await user.clear(date);
    await user.type(date, '05.03.2026');
    await user.click(within(dialog).getByTestId('tax-transfer-submit'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/journal.post')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/tax_account.transfer')[0]?.body).toEqual({ date: '2026-03-05', amount: 250_00, from: 'vat', to: 'income_tax' });
    expect(api.callsTo('POST /api/commands/journal.post')[0]?.body).toEqual({ id: 'e-set' });
    expect(await screen.findByTestId('tax-transfer-done')).toBeInTheDocument();
  });

  it('refuses the same part on both sides', async () => {
    mockApi(bankRoutes());
    const user = userEvent.setup();
    renderApp('/bank');
    await user.click(await screen.findByTestId('tax-transfer-open-dialog'));
    const dialog = await screen.findByTestId('tax-transfer-form');
    await user.selectOptions(within(dialog).getByLabelText('Auf (dieser Teil wird bezahlt)'), 'vat');
    expect(within(dialog).getByText('Von und auf müssen verschieden sein.')).toBeInTheDocument();
  });
});

describe('booking a transfer to a transaction on a second bank account', () => {
  const SECOND = { ...ACCOUNT, id: 'ba-2', name: 'Sparkonto', iban: 'AT483200000012345864', ledgerAccountId: 'a-savings' };
  const entry = { id: 'e-transfer', entryDate: '2026-03-05', description: 'Umbuchung', sourceType: 'manual', status: 'draft', sequenceNo: null, postedAt: null, reversesEntryId: null, lines: [{ accountId: 'a-bank', amount: -450, currency: 'EUR' }, { accountId: 'a-savings', amount: 450, currency: 'EUR' }] };
  const debit = transaction({ id: 'tx-2', amount: -450, openAmount: -450, counterpartyName: 'Sparkonto', remittance: 'Umbuchung' });
  const counterpart = (overrides: Record<string, unknown> = {}) => transaction({ id: 'tx-3', bankAccountId: 'ba-2', amount: 450, openAmount: 450, counterpartyName: 'Girokonto', remittance: 'Eingang', ...overrides });

  it('offers only the open opposite movement of the other account and books the transfer against it', async () => {
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT, SECOND] }),
        'POST /api/commands/bank_transaction.list': () =>
          ok({
            transactions: [
              debit,
              counterpart(),
              counterpart({ id: 'tx-4', amount: 450, openAmount: 100, remittance: 'schon teilweise zugeordnet' }),
              counterpart({ id: 'tx-5', amount: 460, openAmount: 460, remittance: 'anderer Betrag' }),
              transaction({ id: 'tx-6', amount: 450, openAmount: 450, remittance: 'gleiches Konto' }),
            ],
            nextAfterId: null,
            accounts: [SUMMARY],
          }),
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: debit }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -450, suggestions: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/bank_transaction.book': () => ok({ transaction: transaction({ id: 'tx-2', state: 'drafted', amount: -450, matchedAmount: -450, openAmount: 0 }), entry, otherTransaction: transaction({ id: 'tx-3', bankAccountId: 'ba-2', state: 'drafted', amount: 450, matchedAmount: 450, openAmount: 0 }), warnings: [] }),
        'POST /api/commands/journal.get': () => ok(entry),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-2');
    await user.click(await screen.findByTestId('book-without-toggle'));
    await user.click(screen.getByRole('radio', { name: /Umbuchung/u }));
    const candidates = await screen.findByRole('list', { name: 'Passende Bewegungen auf anderen Bankkonten' });
    expect(within(candidates).getAllByRole('radio')).toHaveLength(1);
    expect(within(candidates).getByText('Sparkonto')).toBeInTheDocument();
    expect(screen.getByTestId('book-submit')).toBeDisabled();

    await user.click(within(candidates).getByRole('radio'));
    await user.click(screen.getByTestId('book-submit'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.book')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.book')[0]?.body).toEqual({ id: 'tx-2', booking: { kind: 'transfer', to: { transactionId: 'tx-3' } } });
  });
});

describe('booking money that comes back without a document', () => {
  it('a credit as an expense that comes back: expense categories, input-side codes, a positive entry and negative lines', async () => {
    const credit = transaction({ id: 'tx-9', counterpartyName: 'Musterbehörde', remittance: 'Rueckzahlung' });
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: credit }),
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: 12_000, suggestions: [] }),
        'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/account.list': () => ok({ accounts: [{ id: 'a-levy', key: 'levy', templateKey: null, name: 'Beiträge', kind: 'expense', defaultTaxCode: 'in-20' }, { id: 'a-inc', key: 'income', templateKey: null, name: 'Erlöse', kind: 'income', defaultTaxCode: null }] }),
        'POST /api/commands/tax_code.list': () => ok({ codes: [{ key: 'in-20', rateBp: 2000, category: 'taxable', direction: 'input', labels: { 'de-AT': 'Vorsteuer 20 %', en: 'Input 20%' } }, { key: 'out-20', rateBp: 2000, category: 'taxable', direction: 'output', labels: { 'de-AT': 'Umsatzsteuer 20 %', en: 'Output 20%' } }] }),
        'POST /api/commands/receipt.derive_amounts': () =>
          ok({
            lines: [{ blank: false, complete: true, errors: {}, rateBp: 2000, net: 10_000, tax: 2_000, gross: 12_000, snappedFromBp: null, derived: [], codeRateBp: 2000 }],
            sums: { net: 10_000, tax: 2_000, gross: 12_000 }, totals: { net: 10_000, tax: 2_000, gross: 12_000 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true,
          }),
        'POST /api/commands/bank_transaction.book': () => ok({ transaction: { ...credit, state: 'drafted', matchedAmount: 12_000, openAmount: 0 }, entry: { id: 'e-9', entryDate: '2026-03-05', description: 'x', sourceType: 'manual', status: 'draft', sequenceNo: null, postedAt: null, reversesEntryId: null, lines: [] }, otherTransaction: null, warnings: [] }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-9');
    await user.click(await screen.findByTestId('book-without-toggle'));
    const form = screen.getByTestId('book-without-form');
    expect(within(form).getByRole('radio', { name: 'Eine Einnahme' })).toBeChecked();
    await user.click(within(form).getByRole('radio', { name: /Eine Ausgabe kommt zurück/u }));
    await user.click(within(form).getByRole('combobox', { name: 'Kategorie' }));
    expect(await screen.findByRole('option', { name: /Beiträge/u })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Erlöse/u })).toBeNull();
    await user.click(screen.getByRole('option', { name: /Beiträge/u }));
    await waitFor(() => expect(screen.getByTestId('book-submit')).toBeEnabled());
    await user.click(screen.getByTestId('book-submit'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.book')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.book')[0]?.body).toEqual({ id: 'tx-9', booking: { kind: 'category', lines: [{ accountId: 'a-levy', taxCodeKey: 'in-20', net: -10_000, tax: -2_000 }] } });
  });
});

describe('importing a statement', () => {
  const CSV_PREVIEW = {
    format: 'csv',
    statements: [],
    csv: {
      separator: ';',
      encoding: 'utf-8',
      rows: [['Datum', 'Betrag', 'Name', 'Text'], ['05.03.2026', '120,00', 'Erika Beispiel', 'RE-1'], ['06.03.2026', '-4,50', 'Muster Bank', 'Spesen']],
      suggestedMapping: { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, counterpartyName: 2, remittance: [3] } },
      savedMapping: null,
    },
  };

  it('continues an uploaded CSV file: the suggested mapping is prefilled, a broken choice is named, and the mapping goes to the import', async () => {
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_statement.list': () => ok({ statements: [statement({ id: 'st-up', fileName: 'umsaetze.csv', format: 'csv', status: 'uploaded', addedCount: null, entryCount: null })] }),
        'POST /api/commands/bank_statement.preview': () => ok({ statement: statement({ id: 'st-up', fileName: 'umsaetze.csv', format: 'csv', status: 'uploaded' }), preview: CSV_PREVIEW }),
        'POST /api/commands/bank_statement.import': () =>
          ok({ statement: statement({ id: 'st-up', format: 'csv', warnings: [{ code: 'statement_gap', message: 'gap' }] }), counts: { added: 2, duplicates: 1, skippedPending: 0, skippedZero: 0, beforeStartDate: 0, skippedBeforeSeam: 0, skippedAfterSeam: 0, unreadable: {} }, csvMappingSaved: true, autoBooked: 0, autoRefused: 0, autoTransfers: 1 }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?view=statements');
    await user.click(await screen.findByRole('button', { name: 'umsaetze.csv fortsetzen' }));
    const csv = await screen.findByTestId('csv-preview');
    expect(within(csv).getByTestId('csv-role-0')).toHaveValue('bookingDate');
    expect(within(csv).getByTestId('csv-role-1')).toHaveValue('amount');
    expect(within(csv).getByTestId('csv-role-3')).toHaveValue('remittance');
    expect(within(csv).getByText('Erika Beispiel')).toBeInTheDocument();

    await user.selectOptions(within(csv).getByTestId('csv-role-1'), 'ignore');
    expect(within(csv).getByTestId('csv-problems')).toHaveTextContent('Es fehlt der Betrag');
    expect(screen.getByTestId('import-run')).toBeDisabled();
    await user.selectOptions(within(csv).getByTestId('csv-role-1'), 'amount');
    expect(screen.queryByTestId('csv-problems')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('import-run'));
    const result = await screen.findByTestId('import-result');
    expect(within(result).getByTestId('count-added')).toHaveTextContent('2');
    expect(within(result).getByTestId('count-duplicates')).toHaveTextContent('1');
    expect(within(result).getByTestId('mapping-saved')).toHaveTextContent('Girokonto');
    expect(within(result).getByTestId('count-auto-transfers')).toHaveTextContent('1 Umbuchung automatisch gebucht');
    expect(within(result).getByTestId('import-warnings')).toHaveTextContent('fehlt ein Zeitraum');
    expect(api.callsTo('POST /api/commands/bank_statement.import')[0]?.body).toEqual({
      id: 'st-up',
      csvMapping: { separator: ';', encoding: 'utf-8', headerRows: 1, dateFormat: 'DD.MM.YYYY', decimal: ',', columns: { bookingDate: 0, amount: 1, counterpartyName: 2, remittance: [3] } },
    });
  });

  it('reads the preview rows again with the chosen separator and encoding', async () => {
    const SEMICOLON_AS_COMMA = { ...CSV_PREVIEW, csv: { ...CSV_PREVIEW.csv, separator: ',', rows: [['Datum;Betrag;Name;Text'], ['05.03.2026;120', '00;Erika Beispiel;RE-1']] } };
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_statement.list': () => ok({ statements: [statement({ id: 'st-up', fileName: 'umsaetze.csv', format: 'csv', status: 'uploaded', addedCount: null, entryCount: null })] }),
        'POST /api/commands/bank_statement.preview': (call) =>
          ok({ statement: statement({ id: 'st-up', fileName: 'umsaetze.csv', format: 'csv', status: 'uploaded' }), preview: (call.body as { separator?: string }).separator === ',' ? SEMICOLON_AS_COMMA : CSV_PREVIEW }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?view=statements');
    await user.click(await screen.findByRole('button', { name: 'umsaetze.csv fortsetzen' }));
    const csv = await screen.findByTestId('csv-preview');
    expect(within(csv).getByText('Erika Beispiel')).toBeInTheDocument();
    await user.selectOptions(within(csv).getByLabelText('Trennzeichen'), ',');
    await waitFor(() => expect(within(screen.getByTestId('csv-preview')).queryByTestId('csv-role-3')).not.toBeInTheDocument());
    expect(within(screen.getByTestId('csv-preview')).getByText('Datum;Betrag;Name;Text')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/bank_statement.preview').at(-1)?.body).toEqual({ id: 'st-up', separator: ',', encoding: 'utf-8' });
  });

  it('shows the camt preview and says in plain words why the server refused', async () => {
    mockApi(
      bankRoutes({
        'POST /api/commands/bank_statement.list': () => ok({ statements: [statement({ id: 'st-up', status: 'uploaded' })] }),
        'POST /api/commands/bank_statement.preview': () =>
          ok({
            statement: statement({ id: 'st-up', status: 'uploaded' }),
            preview: { format: 'camt.053.001.02', csv: null, statements: [{ accountIban: 'AT611904300234573201', currency: 'EUR', periodFrom: '2026-03-01', periodTo: '2026-03-31', openingBalance: 0, closingBalance: 11_550, entryCount: 2, skippedPending: 1, skippedBeforeSeam: 0, skippedAfterSeam: 0, unreadable: {}, balanceCheck: 'ok', balanceDifference: null, ibanMatches: true }] },
          }),
        'POST /api/commands/bank_statement.import': () => ({ status: 422, body: { error: { reason: 'domain_error', code: 'balance_mismatch', message: 'does not add up' } } }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?view=statements');
    await user.click(await screen.findByRole('button', { name: 'auszug-maerz.xml fortsetzen' }));
    const preview = await screen.findByTestId('camt-preview');
    expect(within(preview).getByText('AT611904300234573201')).toBeInTheDocument();
    expect(preview).toHaveTextContent('Anfangssaldo plus Buchungen ergibt den Schlusssaldo');
    expect(preview).toHaveTextContent('1 Eintrag wird übersprungen');
    await user.click(screen.getByTestId('import-run'));
    expect(await within(await screen.findByTestId('import-error')).findByText(/geht nicht auf/u)).toBeInTheDocument();
  });

  it('discards a statement after a confirmation and says how many transactions went', async () => {
    const api = mockApi(
      bankRoutes({
        'POST /api/commands/bank_statement.discard': () => ok({ statement: statement({ status: 'discarded' }), deletedTransactions: 2 }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?view=statements');
    await user.click(await screen.findByRole('button', { name: 'auszug-maerz.xml verwerfen' }));
    const dialog = await screen.findByTestId('discard-dialog');
    expect(api.callsTo('POST /api/commands/bank_statement.discard')).toHaveLength(0);
    await user.click(within(dialog).getByTestId('discard-confirm'));
    expect(await within(dialog).findByTestId('discard-done')).toHaveTextContent('2 Bewegungen wurden entfernt');
    expect(api.callsTo('POST /api/commands/bank_statement.discard')[0]?.body).toEqual({ id: 'st-1' });
  });
});

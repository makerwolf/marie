import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { strongView } from './strongView';

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'ledger:write', 'ledger:post', 'receipts:read', 'receipts:write', 'invoices:read', 'invoices:write', 'contacts:read', 'bank:read', 'bank:write'];
const ACCOUNT = { id: 'ba-1', name: 'Girokonto', iban: 'AT611904300234573201', currency: 'EUR', ledgerAccountId: 'a-bank', startDate: '2026-01-01', seamDate: null, csvMapping: null, active: true, createdAt: '2026-01-02T08:00:00.000Z' };

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1', bankAccountId: 'ba-1', statementId: 'st-1', state: 'open', matchedAmount: 0, openAmount: -12_000, links: [],
    bookingDate: '2026-03-13', valueDate: '2026-03-13', amount: -12_000, currency: 'EUR', counterpartyName: 'Papier Müller GmbH', counterpartyIban: null, remittance: 'Zahlung ER-77',
    endToEndId: null, bankReference: null, details: [], ignoredReason: null, ignoredAt: null, ignoredBy: null, createdAt: '2026-03-14T08:00:00.000Z', ...overrides,
  };
}

const ENTRY = (overrides: Record<string, unknown> = {}) => ({
  entryId: 'e-1',
  sequenceNo: 12,
  entryDate: '2026-03-12',
  status: 'posted',
  description: 'Papier Müller GmbH ER-77',
  sourceType: 'receipt',
  documents: [{ kind: 'receipt', id: 'r-1', number: 'ER-77', name: 'Papier Müller GmbH' }],
  moved: -12_000,
  free: -12_000,
  linkAmount: -12_000,
  step: 1,
  reasons: [{ code: 'number_in_remittance', number: 'ER-77' }, { code: 'amount_equal', amount: 12_000 }, { code: 'date_distance', days: 1 }],
  strong: true,
  ...overrides,
});

const JOURNAL_ENTRY = { id: 'e-1', entryDate: '2026-03-12', description: 'Papier Müller GmbH ER-77', sourceType: 'receipt', status: 'draft', sequenceNo: null, postedAt: null, reversesEntryId: null, lines: [{ accountId: 'a-bank', amount: -12_000, currency: 'EUR' }, { accountId: 'a-exp', amount: 12_000, currency: 'EUR' }] };
const SUGGESTION = { kind: 'receipt', id: 'r-9', number: 'ER-9', name: 'Anderer', openAmount: 12_000, currency: 'EUR', date: '2026-03-01', step: 5, strong: false, reasons: [{ code: 'amount_equal', amount: 12_000 }] };
const STRONG_SUGGESTION = { ...SUGGESTION, id: 'r-8', number: 'ER-8', step: 1, strong: true };
const STRONG_GROUP = { rule: 'numbers', documents: [{ kind: 'receipt', id: 'r-5', number: 'A', name: null, openAmount: 6_000, date: null }, { kind: 'receipt', id: 'r-6', number: 'B', name: null, openAmount: 6_000, date: null }], sum: 12_000, difference: 0, ambiguous: false, strong: true, reasons: [] };

function routes(extra: Record<string, Handler> = {}, entries: unknown[] = [ENTRY()], scopes = SCOPES): Record<string, Handler> {
  return signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [ACCOUNT] }),
    'POST /api/commands/bank_statement.list': () => ok({ statements: [] }),
    'POST /api/commands/bank_transaction.list': () => ok({ transactions: [transaction()], nextAfterId: null, accounts: [] }),
    'POST /api/commands/bank_transaction.get': () => ok({ transaction: transaction() }),
    'POST /api/commands/bank_transaction.series_proposals': () => ok({ proposals: [] }),
    'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -12_000, suggestions: [] }),
    'POST /api/commands/bank_transaction.suggest_settlement': () => ok({ proposals: [], searchCut: false }),
    'POST /api/commands/bank_transaction.suggest_entries': () => ok({ remaining: -12_000, entries, cut: false }),
    'POST /api/commands/invoice.list': () => ok({ documents: [], nextAfterId: null }),
    'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
    'POST /api/commands/journal.get': () => ok(JOURNAL_ENTRY),
    ...extra,
  });
}

const linked = (status: 'posted' | 'draft') =>
  transaction({ state: status === 'posted' ? 'matched' : 'drafted', matchedAmount: -12_000, openAmount: 0, links: [{ entryId: 'e-1', entryStatus: status, amount: -12_000, invoice: null, receiptId: 'r-1', documents: [{ kind: 'receipt', id: 'r-1', documentNumber: 'ER-77', supplierName: 'Papier Müller GmbH' }], createdAt: '2026-03-14T08:00:00.000Z', createdBy: { type: 'user', id: 'u-1' } }] });

describe('strongView with entries', () => {
  const suggestion = (id: string, strong = false) => ({ ...SUGGESTION, id, strong }) as never;
  it('an entry card beats the group card and the single card, and their documents stay in the lists', () => {
    const view = strongView([suggestion('a', true), suggestion('b')], [STRONG_GROUP as never], true, true, { list: [ENTRY() as never], asked: true, done: true });
    expect(view.entry?.entryId).toBe('e-1');
    expect(view.group).toBeUndefined();
    expect(view.single).toBeUndefined();
    expect(view.suggestions.map((item) => item.id)).toEqual(['a', 'b']);
    expect(view.proposals).toHaveLength(1);
    expect(view.hasStrong).toBe(true);
  });

  it('the further list holds equal-amount entries only (not step 2, not a search hit), without the card', () => {
    const view = strongView([], [], false, true, { list: [ENTRY() as never, ENTRY({ entryId: 'e-2', strong: false, step: 5 }) as never, ENTRY({ entryId: 'e-3', strong: false, step: 2 }) as never, ENTRY({ entryId: 'e-4', strong: false, step: null }) as never], asked: true, done: true });
    expect(view.entries.map((entry) => entry.entryId)).toEqual(['e-2']);
  });

  it('is not ready while the question for entries is on its way, and is ready when it was not asked', () => {
    expect(strongView([], [], false, true, { list: undefined, asked: true, done: false }).ready).toBe(false);
    expect(strongView([], [], false, true, { list: undefined, asked: true, done: true }).ready).toBe(true);
    expect(strongView([], [], false, true, { list: undefined, asked: false, done: false }).ready).toBe(true);
  });
});

describe('an entry that is booked already', () => {
  it('shows the card on top with number, date, description, documents with links, amount and reasons, and no new booking is announced', async () => {
    mockApi(routes());
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('strong-entry');
    expect(within(card).getByRole('heading', { name: 'Schon gebucht: passt sehr wahrscheinlich' })).toBeInTheDocument();
    expect(within(card).getByTestId('entry-label')).toHaveTextContent('Buchung 12');
    expect(within(card).getByText('Papier Müller GmbH ER-77')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Beleg ER-77' })).toHaveAttribute('href', '/receipts/r-1');
    expect(within(card).getByText('Die Nummer ER-77 steht im Verwendungszweck.')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Buchung ansehen' })).toHaveAttribute('href', '/journal/e-1');
    expect(card).toHaveTextContent('Es wird keine neue Buchung gemacht');
    expect(within(card).getByRole('button', { name: 'Mit Buchung Buchung 12 verknüpfen' })).toBeEnabled();
    const dataHeading = screen.getByRole('heading', { name: 'Angaben der Bank' });
    expect(card.compareDocumentPosition(dataHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // no section of further entries without further entries
    expect(screen.queryByTestId('existing-entries')).toBeNull();
  });

  it('beats the group card and the single card: neither shows, their documents are in the lists, the list buttons step back', async () => {
    mockApi(
      routes({
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -12_000, suggestions: [STRONG_SUGGESTION, SUGGESTION] }),
        'POST /api/commands/bank_transaction.suggest_settlement': () => ok({ proposals: [STRONG_GROUP], searchCut: false }),
      }),
    );
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('strong-entry');
    expect(screen.queryByTestId('strong-match')).toBeNull();
    expect(screen.queryByTestId('strong-settlement')).toBeNull();
    const list = await screen.findByTestId('suggestions');
    expect(within(list).getAllByTestId('suggestion')).toHaveLength(2);
    for (const button of within(list).getAllByTestId('assign')) expect(button).not.toHaveClass('btn-primary');
  });

  it('places nothing before the answer is there (the other cards wait), and an error counts as an answer', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const pending = new Promise((resolve) => (answer = resolve));
    mockApi(
      routes({
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -12_000, suggestions: [STRONG_SUGGESTION] }),
        'POST /api/commands/bank_transaction.suggest_settlement': () =>
          ok({
            proposals: [
              STRONG_GROUP,
              {
                rule: 'customer',
                documents: [
                  { kind: 'receipt', id: 'r-10', number: 'ER-10', name: 'Papier Müller GmbH', openAmount: 6_000, date: '2026-03-01', receiptDirection: 'expense' },
                  { kind: 'receipt', id: 'r-11', number: 'ER-11', name: 'Papier Müller GmbH', openAmount: 6_000, date: '2026-03-02', receiptDirection: 'expense' },
                ],
                sum: 12_000,
                difference: 0,
                ambiguous: false,
                strong: false,
                reasons: [],
              },
            ],
            searchCut: false,
          }),
        'POST /api/commands/bank_transaction.suggest_entries': async () => {
          await pending;
          return ok({ remaining: -12_000, entries: [ENTRY()], cut: false });
        },
      }),
    );
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('transaction-detail');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('strong-match')).toBeNull();
    expect(screen.queryByTestId('strong-settlement')).toBeNull();
    expect(screen.queryByTestId('settle-proposals')).toBeNull();
    expect(screen.queryByTestId('strong-entry')).toBeNull();
    answer(undefined);
    expect(await screen.findByTestId('strong-entry')).toBeInTheDocument();
    expect(screen.queryByTestId('strong-match')).toBeNull();
    expect(screen.queryByTestId('strong-settlement')).toBeNull();
  });

  it('shows the single card when the entry query fails', async () => {
    mockApi(
      routes({
        'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -12_000, suggestions: [STRONG_SUGGESTION] }),
        'POST /api/commands/bank_transaction.suggest_entries': () => ({ status: 500, body: { error: { reason: 'internal', message: 'x' } } }),
      }),
    );
    renderApp('/bank?tx=tx-1');
    expect(await screen.findByTestId('strong-match', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByTestId('strong-entry')).toBeNull();
  });

  it('links a posted entry: says "Verknüpft" with the number, not "Entwurf angelegt", and moves the keyboard to the linked bookings', async () => {
    let done = false;
    const api = mockApi(
      routes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: done ? linked('posted') : transaction() }),
        'POST /api/commands/bank_transaction.match': () => {
          done = true;
          return ok({ transaction: linked('posted'), entry: { ...JOURNAL_ENTRY, status: 'posted', sequenceNo: 12 }, warnings: [] });
        },
        'POST /api/commands/bank_transaction.suggest_entries': () => ok({ remaining: done ? 0 : -12_000, entries: done ? [] : [ENTRY()], cut: false }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByTestId('strong-entry-link'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
    expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { entryId: 'e-1' } });
    expect(await screen.findByTestId('linked-message')).toHaveTextContent('Die Bewegung ist mit Buchung 12 verknüpft. Es wurde nichts neu gebucht.');
    expect(screen.getByText('Verknüpft')).toBeInTheDocument();
    expect(screen.queryByText('Entwurf angelegt')).toBeNull();
    expect(screen.queryByTestId('draft-entry')).toBeNull();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Verknüpfte Buchungen' })).toHaveFocus());
    expect(screen.queryByTestId('strong-entry')).toBeNull();
  });

  it('links a draft entry: the usual draft block with "Buchen" follows, and the message does not say a draft was created', async () => {
    let done = false;
    mockApi(
      routes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: done ? linked('draft') : transaction() }),
        'POST /api/commands/bank_transaction.match': () => {
          done = true;
          return ok({ transaction: linked('draft'), entry: JOURNAL_ENTRY, warnings: [] });
        },
      }, [ENTRY({ status: 'draft', sequenceNo: null })]),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    expect(await screen.findByTestId('entry-label')).toHaveTextContent('Entwurf');
    await user.click(await screen.findByTestId('strong-entry-link'));
    expect(await screen.findByTestId('draft-entry')).toBeInTheDocument();
    expect(screen.getByTestId('linked-message')).toHaveTextContent('Entwurf verknüpft');
    expect(screen.queryByText('Entwurf angelegt')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('post-entry')).toHaveFocus());
  });

  it('lists the further entries of the same amount before the suggestions, with a lead and a button each', async () => {
    const api = mockApi(
      routes(
        { 'POST /api/commands/bank_transaction.suggest': () => ok({ remaining: -12_000, suggestions: [SUGGESTION] }), 'POST /api/commands/bank_transaction.match': () => ok({ transaction: linked('posted'), entry: { ...JOURNAL_ENTRY, status: 'posted', sequenceNo: 7 }, warnings: [] }) },
        [ENTRY(), ENTRY({ entryId: 'e-2', sequenceNo: 7, strong: false, step: 5, description: 'Anderer Abfluss', documents: [], reasons: [{ code: 'amount_equal', amount: 12_000 }] }), ENTRY({ entryId: 'e-3', sequenceNo: 8, strong: false, step: 2, description: 'Teilzahlung', reasons: [] })],
      ),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const section = await screen.findByTestId('existing-entries');
    expect(within(section).getByRole('heading', { name: 'Schon vorhandene Buchungen' })).toBeInTheDocument();
    expect(section).toHaveTextContent('dann buchen Sie nicht doppelt');
    const rows = within(section).getAllByTestId('entry-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Anderer Abfluss');
    const suggestions = await screen.findByRole('heading', { name: 'Vorschläge' });
    expect(section.compareDocumentPosition(suggestions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // the card of the strong entry is above, and the row button steps back
    expect(within(rows[0] as HTMLElement).getByTestId('entry-link')).not.toHaveClass('btn-primary');
    await user.click(within(rows[0] as HTMLElement).getByTestId('entry-link'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { entryId: 'e-2' } }));
  });

  it('disables sibling Verknüpfen buttons while a link mutation is in flight (H-10)', async () => {
    let resolveMatch: (() => void) | undefined;
    const held = new Promise<void>((resolve) => (resolveMatch = resolve));
    const api = mockApi(
      routes(
        {
          'POST /api/commands/bank_transaction.match': async () => {
            await held;
            return ok({ transaction: linked('posted'), entry: { ...JOURNAL_ENTRY, status: 'posted', sequenceNo: 7 }, warnings: [] });
          },
        },
        [
          ENTRY({ entryId: 'e-1', sequenceNo: 7, strong: false, step: 5, description: 'Buchung A', documents: [], reasons: [] }),
          ENTRY({ entryId: 'e-2', sequenceNo: 8, strong: false, step: 5, description: 'Buchung B', documents: [], reasons: [] }),
        ],
      ),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const section = await screen.findByTestId('existing-entries');
    const buttons = within(section).getAllByTestId('entry-link');
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]!);
    await waitFor(() => expect(buttons[0]).toBeDisabled());
    expect(buttons[0]).toHaveTextContent('Wird geladen');
    expect(buttons[1]).toBeDisabled();
    expect(buttons[1]).toHaveTextContent('Verknüpfen');
    await user.click(buttons[1]!);
    expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1);
    resolveMatch?.();
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(1));
  });

  it('has no section when the only other entries differ in amount, and none without entries', async () => {
    mockApi(routes({}, [ENTRY({ strong: false, step: 2 })]));
    renderApp('/bank?tx=tx-1');
    await screen.findByTestId('transaction-detail');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Vorschläge' })).toBeInTheDocument());
    expect(screen.queryByTestId('existing-entries')).toBeNull();
    expect(screen.queryByTestId('strong-entry')).toBeNull();
  });

  it('says what is linked when the entry is smaller than the movement, and what stays free when it is larger', async () => {
    mockApi(routes({}, [ENTRY({ free: -5_000, moved: -5_000, linkAmount: -5_000, step: 5, strong: false, reasons: [] }), ENTRY({ entryId: 'e-2', free: -30_000, moved: -30_000, linkAmount: -12_000, step: 5, strong: false, reasons: [] })]));
    renderApp('/bank?tx=tx-1');
    const section = await screen.findByTestId('existing-entries');
    const notes = within(section).getAllByTestId('entry-link-note');
    expect(notes[0]).toHaveTextContent('Verknüpft werden 50,00');
    expect(notes[0]).toHaveTextContent('70,00');
    expect(notes[0]).toHaveTextContent('bleiben offen');
    expect(notes[1]).toHaveTextContent('Verknüpft werden 120,00');
    expect(notes[1]).toHaveTextContent('180,00');
    expect(notes[1]).toHaveTextContent('der Buchung bleiben für weitere Bewegungen frei');
  });

  it('is disabled without the rights to link, and nothing is asked without the right to read the books', async () => {
    mockApi(routes({}, [ENTRY()], ['bank:read', 'bank:write', 'ledger:read']));
    renderApp('/bank?tx=tx-1');
    const card = await screen.findByTestId('strong-entry');
    expect(within(card).getByTestId('strong-entry-link')).toBeDisabled();
    expect(within(card).getByText('Für das Zuordnen fehlt Ihnen die Berechtigung.')).toBeInTheDocument();
  });

  it('asks nothing and shows nothing without the ledger read right', async () => {
    const api = mockApi(routes({}, [ENTRY()], ['bank:read', 'bank:write', 'receipts:read', 'invoices:read']));
    renderApp('/bank?tx=tx-1');
    await screen.findByRole('heading', { name: 'Vorschläge' });
    expect(api.callsTo('POST /api/commands/bank_transaction.suggest_entries')).toHaveLength(0);
    expect(screen.queryByTestId('strong-entry')).toBeNull();
    expect(screen.queryByTestId('find-entry-details')).toBeNull();
  });

  it('asks nothing for a transaction that is not open', async () => {
    const api = mockApi(
      routes({
        'POST /api/commands/bank_transaction.get': () => ok({ transaction: linked('posted') }),
        'POST /api/commands/bank_transaction.list': () => ok({ transactions: [linked('posted')], nextAfterId: null, accounts: [] }),
      }),
    );
    renderApp('/bank?tx=tx-1');
    await screen.findByRole('heading', { name: 'Verknüpfte Buchungen' });
    expect(api.callsTo('POST /api/commands/bank_transaction.suggest_entries')).toHaveLength(0);
  });
});

describe('the search for an existing booking', () => {
  it('is closed and asks nothing until it is opened and something is typed; Enter sends nothing; a hit links', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const api = mockApi(
      routes(
        {
          'POST /api/commands/bank_transaction.suggest_entries': (call) => {
            calls.push(call.body);
            return ok({ remaining: -12_000, entries: call.body.text === undefined ? [] : [ENTRY({ entryId: 'e-5', sequenceNo: null, status: 'draft', step: null, strong: false, description: 'Sonderspesen', documents: [], reasons: [], free: -77_00, moved: -77_00, linkAmount: -77_00 })], cut: false });
          },
          'POST /api/commands/bank_transaction.match': () => ok({ transaction: linked('draft'), entry: JOURNAL_ENTRY, warnings: [] }),
        },
        [],
      ),
    );
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    const details = (await screen.findByTestId('find-entry-details')) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).not.toHaveProperty('text');
    await user.click(screen.getByText('Mit vorhandener Buchung verknüpfen'));
    expect(screen.getByTestId('find-entry-prompt')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    const field = screen.getByLabelText('Suche in vorhandenen Buchungen');
    await user.type(field, 'sonder{Enter}');
    const results = await screen.findByTestId('find-entry-results');
    // typing is debounced: a request for the whole word, none for each letter
    expect(calls.filter((body) => body['text'] !== undefined).map((body) => body['text'])).toEqual(['sonder']);
    expect(api.callsTo('POST /api/commands/bank_transaction.match')).toHaveLength(0);
    const row = within(results).getByTestId('entry-row');
    expect(row).toHaveTextContent('Entwurf');
    expect(row).toHaveTextContent('Sonderspesen');
    await user.click(within(row).getByTestId('entry-link'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/bank_transaction.match')[0]?.body).toEqual({ id: 'tx-1', target: { entryId: 'e-5' } }));
    // the movement is 120,00, the entry 77,00: the row said so
    expect(row).toHaveTextContent('Verknüpft werden 77,00');
  });

  it('says so when nothing is found', async () => {
    mockApi(routes({ 'POST /api/commands/bank_transaction.suggest_entries': (call) => ok({ remaining: -12_000, entries: [], cut: call.body.text === undefined }) }, []));
    const user = userEvent.setup();
    renderApp('/bank?tx=tx-1');
    await user.click(await screen.findByText('Mit vorhandener Buchung verknüpfen'));
    await user.type(screen.getByLabelText('Suche in vorhandenen Buchungen'), 'nichts');
    expect(await screen.findByTestId('find-entry-none')).toHaveTextContent('Keine passende Buchung gefunden.');
  });
});

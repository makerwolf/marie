import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes, type Call, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

// The viewer draws PDFs with pdf.js, which jsdom cannot do: the test only needs to know what it was given.
vi.mock('../receipts/viewer/DocumentViewer', () => ({
  DocumentViewer: ({ mimeType, bytes }: { mimeType: string; bytes?: ArrayBuffer }) => <div data-testid="viewer-stub">{`${mimeType}:${bytes?.byteLength ?? -1}`}</div>,
}));

afterEach(() => vi.unstubAllGlobals());

const SCOPES = ['ledger:read', 'import:read', 'import:write'];
const COMMANDS = 'POST /api/commands/';

interface Doc {
  sourceKind: 'voucher' | 'invoice';
  sourceId: string;
  reason: string;
  year: number | null;
  date: string | null;
  number: string | null;
  contactName: string | null;
  gross: number | null;
  currency: string | null;
  direction: 'expense' | 'income' | null;
  hasFile: boolean;
  template: { voucherId: string; name: string; intervalMonths: number | null; hasFile: boolean } | null;
  choices: ('leave_out' | 'as_receipt_for_review')[];
  decision: 'leave_out' | 'as_receipt_for_review' | null;
}

const doc = (sourceId: string, reason: string, extra: Partial<Doc> = {}): Doc => ({
  sourceKind: 'voucher',
  sourceId,
  reason,
  year: 2026,
  date: '2026-03-04',
  number: `T-${sourceId}`,
  contactName: `Testfirma ${sourceId}`,
  gross: -12345,
  currency: 'EUR',
  direction: 'expense',
  hasFile: true,
  template: null,
  choices: ['leave_out'],
  decision: null,
  ...extra,
});

const READY_DRAFT = (overrides: Record<string, unknown> = {}) => ({
  configured: true,
  draft: { id: 'd-1', version: 3, updatedAt: '2026-12-01T08:00:00.000Z' },
  source: { exportName: 'export-1', manifestSha256: 'a'.repeat(64), seal: 'ok', sealProblems: [] },
  scope: { cutoverDate: '2026-11-30', closedThroughYear: 2025, closedThroughChosen: true, assumeBaseCurrency: false },
  plan: { state: 'ready', code: null },
  mappings: {
    bank: { state: 'ok', problems: [], rows: 1 },
    account: { state: 'ok', problems: [], rows: 1 },
    invoice: { state: 'ok', problems: [], rows: 0 },
  },
  undecided: 0,
  decisions: { stored: 0, stale: 0, unknown: 0 },
  ...overrides,
});

/** An in-memory list that answers `list_exceptions`, `decide` and `undecide` the way the server does (the parts the screen uses). */
function server(initial: Doc[], scopes = SCOPES, draft: Record<string, unknown> = {}) {
  const docs = initial.map((entry) => ({ ...entry }));
  const reasons = [...new Set(docs.map((entry) => entry.reason))];
  const offersReview = (entry: Doc) => entry.choices.includes('as_receipt_for_review');
  const groups = () =>
    reasons.map((reason) => {
      const own = docs.filter((entry) => entry.reason === reason);
      const choices = (['leave_out', 'as_receipt_for_review'] as const).filter((choice) => own.some((entry) => entry.choices.includes(choice)));
      const alt = own.filter(offersReview);
      return {
        reason,
        total: own.length,
        undecided: own.filter((entry) => entry.decision === null).length,
        choices,
        withAlternative: { total: alt.length, undecided: alt.filter((entry) => entry.decision === null).length },
        reviewBlocked: own.filter((entry) => entry.sourceKind === 'voucher' && !offersReview(entry) && entry.reason.startsWith('open_receipt_')).length,
      };
    });
  const list: Handler = (call: Call) => {
    const input = call.body as { reason?: string; decided?: boolean; alternative?: boolean; sourceKind?: string; after?: string; limit?: number };
    let rows = docs.filter(
      (entry) =>
        (input.reason === undefined || entry.reason === input.reason) &&
        (input.decided === undefined || (entry.decision !== null) === input.decided) &&
        (input.alternative === undefined || offersReview(entry) === input.alternative) &&
        (input.sourceKind === undefined || entry.sourceKind === input.sourceKind),
    );
    const total = rows.length;
    if (input.after !== undefined) {
      const index = docs.findIndex((entry) => `${entry.sourceKind}:${entry.sourceId}` === input.after);
      const after = docs[index];
      rows = rows.filter((entry) => docs.indexOf(entry) > index && after !== undefined);
    }
    const limit = input.limit ?? 100;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return ok({ total, items: page.map((entry) => ({ ...entry })), next: rows.length > limit && last !== undefined ? `${last.sourceKind}:${last.sourceId}` : null, groups: groups() });
  };
  const undecided = () => docs.filter((entry) => entry.decision === null).length;
  const routes = signedInRoutes({
    'GET /api/auth/session': () => ok(sessionView({ scopes })),
    [`${COMMANDS}import_draft.get`]: () => ok(READY_DRAFT({ undecided: undecided(), ...draft })),
    [`${COMMANDS}import_draft.run_status`]: () => ok({ state: 'idle', origin: 'none', startedAt: null, finishedAt: null, progress: [], report: null, failure: null, run: null }),
    [`${COMMANDS}import_draft.list_exceptions`]: list,
    [`${COMMANDS}import_draft.decide`]: (call) => {
      const body = call.body as { decisions?: { sourceKind: string; sourceId: string; choice: Doc['decision'] }[]; reason?: string; alternative?: boolean; choice?: NonNullable<Doc['decision']> };
      for (const entry of docs) {
        const single = body.decisions?.find((decision) => decision.sourceKind === entry.sourceKind && decision.sourceId === entry.sourceId);
        if (single !== undefined) entry.decision = single.choice;
        else if (body.decisions === undefined && entry.decision === null && (body.reason === undefined || entry.reason === body.reason) && (body.alternative === undefined || offersReview(entry) === body.alternative) && body.choice !== undefined && entry.choices.includes(body.choice)) {
          entry.decision = body.choice;
        }
      }
      return ok({ decided: [], undecided: undecided() });
    },
    [`${COMMANDS}import_draft.undecide`]: (call) => {
      const body = call.body as { keys?: { sourceKind: string; sourceId: string }[]; alternative?: false };
      for (const entry of docs) {
        if (body.keys?.some((key) => key.sourceKind === entry.sourceKind && key.sourceId === entry.sourceId) === true || (body.alternative === false && !offersReview(entry))) entry.decision = null;
      }
      return ok({ removed: body.keys ?? [] });
    },
  });
  return { docs, routes };
}

const BOTH: Doc['choices'] = ['leave_out', 'as_receipt_for_review'];

/** Opens the list of a block (the button of the block; a short list of section A is open already). */
const open = async (testId: string) => {
  const user = userEvent.setup();
  const group = await screen.findByTestId(testId);
  const toggle = within(group).queryByRole('button', { name: 'Belege zeigen' });
  if (toggle !== null) await user.click(toggle);
  return { user, group };
};

describe('import: documents that fall out', () => {
  it('splits into the choice and what stays: sentences without codes, counts, the two ways once per block, an instead sentence per reason', async () => {
    const { routes } = server([
      doc('1', 'currency_foreign'),
      doc('2', 'currency_foreign', { decision: 'leave_out' }),
      doc('3', 'open_receipt_part_payments', { choices: BOTH }),
      doc('4', 'open_receipt_part_payments', { choices: BOTH, decision: 'leave_out' }),
      doc('5', 'a_brand_new_reason'),
    ]);
    mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const choice = await screen.findByTestId('import-exceptions-choice');
    expect(within(choice).getByRole('heading', { level: 3, name: 'Hier haben Sie die Wahl' })).toBeInTheDocument();
    const part = within(choice).getByTestId('import-exception-group-open_receipt_part_payments');
    expect(within(part).getByText(/mehrere oder Teilzahlungen/u)).toBeInTheDocument();
    expect(within(part).queryByText('open_receipt_part_payments')).not.toBeInTheDocument();
    expect(within(part).getByText('2 Belege')).toBeInTheDocument();
    expect(within(part).getByTestId('import-exception-group-undecided')).toHaveTextContent('1 offen');
    // both ways, once, with their consequence
    expect(within(part).getByTestId('import-exception-way-leave_out')).toHaveTextContent('Er bleibt im versiegelten Export');
    expect(within(part).getByTestId('import-exception-way-as_receipt_for_review')).toHaveTextContent('Es kommt keine Zahlung aus dem alten System mit');
    expect(within(part).getByRole('button', { name: 'Den offenen Beleg zur Prüfung übernehmen' })).toBeInTheDocument();
    expect(within(part).getByRole('button', { name: 'Den offenen Beleg auslassen' })).toBeInTheDocument();
    // what stays: one block per reason, an instead sentence (own or the general one), a code without a sentence shows as it is
    const stay = screen.getByTestId('import-exceptions-stay');
    expect(within(stay).getByRole('heading', { level: 3, name: 'Das bleibt im alten System' })).toBeInTheDocument();
    const foreign = within(stay).getByTestId('import-exception-stay-currency_foreign');
    expect(within(foreign).getByText(/^Das Dokument ist nicht in Euro und kommt nicht mit/u)).toBeInTheDocument();
    expect(within(foreign).getByText(/Einnahmen und Rechnungen bucht MARIE nur in Euro/u)).toBeInTheDocument();
    expect(within(foreign).queryByText('currency_foreign')).not.toBeInTheDocument();
    expect(within(stay).getByTestId('import-exception-stay-a_brand_new_reason')).toHaveTextContent('Wenn Sie den Beleg brauchen, erfassen Sie ihn in MARIE unter „Belege“ neu');
    expect(within(within(stay).getByTestId('import-exception-stay-a_brand_new_reason')).getByRole('heading', { level: 4 })).toHaveTextContent('a_brand_new_reason');
    // the summary
    const summary = screen.getByTestId('import-exceptions-summary');
    expect(summary).toHaveTextContent('5 Belege kommen nicht automatisch mit.');
    expect(summary).toHaveTextContent('Bei 2 Belegen haben Sie die Wahl, 1 davon ist noch offen.');
    expect(summary).toHaveTextContent('3 Belege bleiben im alten System; das ist noch nicht bestätigt.');
    expect(summary).toHaveTextContent('Ein echter Import startet erst, wenn nichts mehr offen ist.');
    expect(within(summary).queryByRole('link')).not.toBeInTheDocument();
    // no filters at the top, no names before a list is opened
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText(/Testfirma 5/u)).not.toBeInTheDocument();
  });

  it('shows the documents of a short choice block at once, with date, number, contact, signed amount, direction, kind and decision, and offers the choices of the document', async () => {
    const { routes } = server([doc('1', 'open_receipt_part_payments', { choices: BOTH }), doc('2', 'open_receipt_part_payments', { choices: BOTH, gross: null, date: null, number: null, contactName: null, direction: null, hasFile: false })]);
    const api = mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const group = await screen.findByTestId('import-exception-group-open_receipt_part_payments');
    expect(group).toHaveAttribute('data-open', 'true');
    const first = await within(group).findByTestId('import-exception-voucher-1');
    expect(first).toHaveTextContent('T-1');
    expect(first).toHaveTextContent('04.03.2026');
    expect(first).toHaveTextContent('Testfirma 1');
    expect(first).toHaveTextContent('-123,45');
    expect(first).toHaveTextContent('Ausgabe');
    expect(first).toHaveTextContent('Eingangsbeleg');
    expect(first).toHaveTextContent('Offen');
    expect(within(first).getByRole('button', { name: 'Auslassen' })).toBeInTheDocument();
    expect(within(first).getByRole('button', { name: 'Zur Prüfung übernehmen' })).toBeInTheDocument();
    expect(within(first).getByRole('button', { name: 'Original zeigen' })).toBeInTheDocument();
    const second = within(group).getByTestId('import-exception-voucher-2');
    expect(within(second).queryByRole('button', { name: 'Original zeigen' })).not.toBeInTheDocument();
    expect(second).toHaveTextContent('Der Export hat keine Datei zu diesem Beleg.');
    expect(second).toHaveTextContent('Ohne Nummer');
    expect(window.location.href).not.toMatch(/Testfirma|12345/u);
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.reason === 'open_receipt_part_payments' && call.body.alternative === true)).toBe(true);
    // the list can be closed
    const user = userEvent.setup();
    await user.click(within(group).getByRole('button', { name: 'Belege ausblenden' }));
    expect(group).toHaveAttribute('data-open', 'false');
  });

  it('a long choice block is closed at first; a long list gets filters, a short one none', async () => {
    const many = Array.from({ length: 11 }, (_, index) => doc(String(index + 1).padStart(2, '0'), 'open_receipt_part_payments', { choices: BOTH, ...(index === 0 && { decision: 'leave_out' as const }), ...(index === 1 && { sourceKind: 'invoice' as const }) }));
    const api = mockApi(server([...many, doc('s1', 'currency_foreign')]).routes);
    renderApp('/settings/import?step=exceptions');
    const group = await screen.findByTestId('import-exception-group-open_receipt_part_payments');
    expect(group).toHaveAttribute('data-open', 'false');
    expect(screen.queryByTestId('import-exception-voucher-03')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(within(group).getByRole('button', { name: 'Belege zeigen' }));
    await within(group).findByTestId('import-exception-voucher-03');
    await user.selectOptions(within(group).getByRole('combobox', { name: 'Anzeigen' }), 'undecided');
    await waitFor(() => expect(within(group).queryByTestId('import-exception-voucher-01')).not.toBeInTheDocument());
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.decided === false && call.body.reason === 'open_receipt_part_payments')).toBe(true);
    await user.selectOptions(within(group).getByRole('combobox', { name: 'Anzeigen' }), 'all');
    await user.selectOptions(within(group).getByRole('combobox', { name: 'Art' }), 'invoice');
    await waitFor(() => expect(within(group).queryByTestId('import-exception-voucher-03')).not.toBeInTheDocument());
    expect(within(group).getByTestId('import-exception-invoice-02')).toHaveTextContent('Ausgangsrechnung');
    await user.selectOptions(within(group).getByRole('combobox', { name: 'Anzeigen' }), 'decided');
    expect(await within(group).findByText('Kein Beleg passt zu dieser Auswahl.')).toBeInTheDocument();
    // the block of what stays has a short list: no filters there
    const stay = screen.getByTestId('import-exception-stay-currency_foreign');
    await user.click(within(stay).getByRole('button', { name: 'Belege zeigen' }));
    await within(stay).findByTestId('import-exception-voucher-s1');
    expect(within(stay).queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('a single decision sends the document with its reason and choice, and a take back sends its key; the block stays open', async () => {
    const { routes } = server([doc('1', 'open_receipt_part_payments', { choices: BOTH }), doc('2', 'open_receipt_part_payments', { choices: BOTH })]);
    const api = mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const { user, group } = await open('import-exception-group-open_receipt_part_payments');
    const first = await within(group).findByTestId('import-exception-voucher-1');
    await user.click(within(first).getByRole('button', { name: 'Zur Prüfung übernehmen' }));
    await waitFor(() => expect(within(screen.getByTestId('import-exception-voucher-1')).getByTestId('import-exception-decision')).toHaveTextContent('Kommt zur Prüfung'));
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)[0]?.body).toEqual({ decisions: [{ sourceKind: 'voucher', sourceId: '1', reason: 'open_receipt_part_payments', choice: 'as_receipt_for_review' }] });
    expect(screen.getByTestId('import-exception-voucher-2')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('import-exception-group-undecided')).toHaveTextContent('1 offen'));
    await user.click(within(screen.getByTestId('import-exception-voucher-1')).getByRole('button', { name: 'Auslassen' }));
    await waitFor(() => expect(within(screen.getByTestId('import-exception-voucher-1')).getByTestId('import-exception-decision')).toHaveTextContent('Wird ausgelassen'));
    await user.click(within(screen.getByTestId('import-exception-voucher-1')).getByRole('button', { name: 'Zurücknehmen' }));
    await waitFor(() => expect(within(screen.getByTestId('import-exception-voucher-1')).getByTestId('import-exception-decision')).toHaveTextContent('Offen'));
    expect(api.callsTo(`${COMMANDS}import_draft.undecide`)[0]?.body).toEqual({ keys: [{ sourceKind: 'voucher', sourceId: '1' }] });
    expect(screen.getByTestId('import-exception-group-open_receipt_part_payments')).toHaveAttribute('data-open', 'true');
  });

  it('decides the open documents of a block with the group form, without a question', async () => {
    const { routes } = server([doc('1', 'open_receipt_part_payments', { choices: BOTH }), doc('2', 'open_receipt_part_payments', { choices: BOTH }), doc('3', 'open_receipt_part_payments', { choices: BOTH, decision: 'leave_out' })]);
    const api = mockApi(routes);
    const user = userEvent.setup();
    renderApp('/settings/import?step=exceptions');
    const group = await screen.findByTestId('import-exception-group-open_receipt_part_payments');
    await user.click(within(group).getByRole('button', { name: 'Alle 2 offenen zur Prüfung übernehmen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}import_draft.decide`)).toHaveLength(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)[0]?.body).toEqual({ reason: 'open_receipt_part_payments', alternative: true, choice: 'as_receipt_for_review' });
    // nothing is open any more: the buttons are gone, the way to the run is there
    await waitFor(() => expect(within(screen.getByTestId('import-exceptions-summary')).getByRole('link', { name: 'Weiter zum Start des Imports' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /offenen zur Prüfung übernehmen/u })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /offenen auslassen/u })).not.toBeInTheDocument();
  });

  it('leaves out the open documents of a block by the group form too', async () => {
    const { routes } = server([doc('1', 'open_receipt_part_payments', { choices: BOTH }), doc('2', 'open_receipt_part_payments', { choices: BOTH })]);
    const api = mockApi(routes);
    const user = userEvent.setup();
    renderApp('/settings/import?step=exceptions');
    const group = await screen.findByTestId('import-exception-group-open_receipt_part_payments');
    await user.click(within(group).getByRole('button', { name: 'Alle 2 offenen auslassen' }));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}import_draft.decide`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)[0]?.body).toEqual({ reason: 'open_receipt_part_payments', alternative: true, choice: 'leave_out' });
  });

  it('confirms what stays in one step, shows it as confirmed, and takes the confirmation back', async () => {
    const { routes } = server([doc('1', 'currency_foreign'), doc('2', 'currency_foreign'), doc('3', 'date_missing')]);
    const api = mockApi(routes);
    const user = userEvent.setup();
    renderApp('/settings/import?step=exceptions');
    const stay = await screen.findByTestId('import-exceptions-stay');
    // read-only documents behind the button: no choice, no take back
    const foreign = within(stay).getByTestId('import-exception-stay-currency_foreign');
    await user.click(within(foreign).getByRole('button', { name: 'Belege zeigen' }));
    const row = await within(foreign).findByTestId('import-exception-voucher-1');
    expect(row).toHaveTextContent('Noch nicht bestätigt');
    expect(within(row).queryByRole('button', { name: 'Auslassen' })).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Original zeigen' })).toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.alternative === false && call.body.reason === 'currency_foreign')).toBe(true);
    expect(within(stay).queryByTestId('import-exceptions-stay-confirmed')).not.toBeInTheDocument();
    await user.click(within(stay).getByRole('button', { name: '3 Belege bleiben im alten System: bestätigen' }));
    await waitFor(() => expect(within(stay).getByTestId('import-exceptions-stay-confirmed')).toHaveTextContent('Bestätigt: 3 Belege bleiben im alten System.'));
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)[0]?.body).toEqual({ choice: 'leave_out', alternative: false });
    expect(within(screen.getByTestId('import-exception-voucher-1')).getByTestId('import-exception-decision')).toHaveTextContent('Bleibt im alten System');
    await waitFor(() => expect(within(screen.getByTestId('import-exceptions-summary')).getByRole('link', { name: 'Weiter zum Start des Imports' })).toBeInTheDocument());
    await user.click(within(stay).getByRole('button', { name: 'Bestätigung zurücknehmen' }));
    await waitFor(() => expect(within(stay).getByRole('button', { name: '3 Belege bleiben im alten System: bestätigen' })).toBeInTheDocument());
    expect(api.callsTo(`${COMMANDS}import_draft.undecide`)[0]?.body).toEqual({ alternative: false });
  });

  it('says why a voucher has no choice: a link to the accounts before the mapping is applied, the reason after it', async () => {
    const docs = [doc('1', 'open_receipt_part_payments'), doc('2', 'open_receipt_part_payments')];
    const pending = server(docs, SCOPES, { mappings: { bank: { state: 'ok', problems: [], rows: 1 }, account: { state: 'missing', problems: [], rows: 0 }, invoice: { state: 'ok', problems: [], rows: 0 } } });
    mockApi(pending.routes);
    const view = renderApp('/settings/import?step=exceptions');
    const hint = await screen.findByTestId('import-exceptions-blocked');
    expect(hint).toHaveTextContent('Nach der Zuordnung der Buchungskonten können Sie 2 dieser Belege auch zur Prüfung übernehmen.');
    expect(within(hint).getByRole('link', { name: 'Zu den Buchungskonten' })).toHaveAttribute('href', expect.stringContaining('step=accounts'));
    view.unmount();
    mockApi(server(docs).routes);
    renderApp('/settings/import?step=exceptions');
    expect(await screen.findByTestId('import-exceptions-blocked')).toHaveTextContent('Bei 2 Belegen hat eine Position kein Ziel in der Zuordnung der Buchungskonten; deshalb gibt es hier keine Wahl.');
  });

  it('shows the currency of each document; without a name in the export a foreign document gets no euro sign', async () => {
    const { routes } = server([doc('1', 'currency_foreign', { currency: 'USD' }), doc('2', 'currency_missing', { currency: null }), doc('3', 'open_receipt_part_payments', { currency: 'EUR', choices: BOTH })]);
    mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const { group } = await open('import-exception-stay-currency_foreign');
    expect(await within(group).findByTestId('import-exception-voucher-1')).toHaveTextContent('-123,45 USD');
    const missing = await open('import-exception-stay-currency_missing');
    expect(await within(missing.group).findByTestId('import-exception-voucher-2')).toHaveTextContent('nicht Euro');
    expect(await screen.findByTestId('import-exception-voucher-3')).toHaveTextContent('-123,45');
  });

  it('loads more with the cursor of the page before', async () => {
    const many = Array.from({ length: 60 }, (_, index) => doc(String(index + 1).padStart(3, '0'), 'currency_foreign'));
    const api = mockApi(server(many).routes);
    renderApp('/settings/import?step=exceptions');
    const { user, group } = await open('import-exception-stay-currency_foreign');
    await within(group).findByTestId('import-exception-voucher-001');
    expect(within(group).getAllByRole('listitem').filter((item) => item.dataset['testid']?.startsWith('import-exception-voucher'))).toHaveLength(50);
    expect(within(group).getByText('50 von 60 angezeigt.')).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'Weitere laden' }));
    expect(await within(group).findByTestId('import-exception-voucher-060')).toBeInTheDocument();
    expect(within(group).getByText('60 von 60 angezeigt.')).toBeInTheDocument();
    expect(within(group).queryByRole('button', { name: 'Weitere laden' })).not.toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.after === 'voucher:050')).toBe(true);
  });

  it('offers the document of the template of recurring vouchers where the voucher has no file of its own', async () => {
    const template = { voucherId: 't9', name: 'Zzyzx Papier – Miete', intervalMonths: 1, hasFile: true };
    const { routes } = server([doc('v1', 'currency_foreign', { hasFile: false, template })]);
    const api = mockApi({ ...routes, 'GET /api/import/sevdesk/files/voucher/t9': () => ({ body: {}, headers: { 'Content-Type': 'application/pdf' } }) });
    renderApp('/settings/import?step=exceptions');
    const { user, group } = await open('import-exception-stay-currency_foreign');
    const row = await within(group).findByTestId('import-exception-voucher-v1');
    expect(within(row).getByTestId('import-exception-template')).toHaveTextContent('Gehört zum wiederkehrenden Beleg „Zzyzx Papier – Miete“.');
    await user.click(within(row).getByRole('button', { name: 'Wiederkehrender Beleg: Dokument der Vorlage ansehen' }));
    expect(await within(row).findByTestId('viewer-stub')).toHaveTextContent('application/pdf:');
    expect(api.callsTo('GET /api/import/sevdesk/files/voucher/t9')[0]).toBeDefined();
    expect(api.callsTo('GET /api/import/sevdesk/files/voucher/v1')).toHaveLength(0);
  });

  it('shows the original file beside its row from the route of the export, and hides it again', async () => {
    const { routes } = server([doc('v1', 'currency_foreign')]);
    const api = mockApi({ ...routes, 'GET /api/import/sevdesk/files/voucher/v1': () => ({ body: {}, headers: { 'Content-Type': 'application/pdf' } }) });
    renderApp('/settings/import?step=exceptions');
    const { user, group } = await open('import-exception-stay-currency_foreign');
    const row = await within(group).findByTestId('import-exception-voucher-v1');
    await user.click(within(row).getByRole('button', { name: 'Original zeigen' }));
    expect(await within(row).findByTestId('viewer-stub')).toHaveTextContent('application/pdf:');
    expect(api.callsTo('GET /api/import/sevdesk/files/voucher/v1')[0]).toBeDefined();
    await user.click(within(row).getByRole('button', { name: 'Original ausblenden' }));
    expect(within(row).queryByTestId('viewer-stub')).not.toBeInTheDocument();
  });

  it('is read-only without import:write: no choice, no take back, no group or confirm button, but the originals can be looked at', async () => {
    const { routes } = server([doc('1', 'open_receipt_part_payments', { choices: BOTH, decision: 'leave_out' }), doc('2', 'open_receipt_part_payments', { choices: BOTH }), doc('3', 'currency_foreign', { decision: 'leave_out' })], ['ledger:read', 'import:read']);
    mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const { group } = await open('import-exception-group-open_receipt_part_payments');
    const row = await within(group).findByTestId('import-exception-voucher-1');
    expect(within(row).queryByRole('button', { name: 'Auslassen' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Zurücknehmen' })).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Original zeigen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /offenen auslassen|offenen zur Prüfung/u })).not.toBeInTheDocument();
    expect(await screen.findByTestId('import-exceptions-stay-confirmed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bestätigung zurücknehmen' })).not.toBeInTheDocument();
  });

  it('says which step comes first when there is no plan yet, and asks for no list', async () => {
    const { routes } = server([], SCOPES, { plan: { state: 'scope_missing', code: null }, undecided: null });
    const api = mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    expect(await screen.findByText(/Zuerst/u)).toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`)).toHaveLength(0);
  });
});

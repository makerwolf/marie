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
  const groups = () =>
    reasons.map((reason) => {
      const own = docs.filter((entry) => entry.reason === reason);
      const choices = (['leave_out', 'as_receipt_for_review'] as const).filter((choice) => own.some((entry) => entry.choices.includes(choice)));
      return { reason, total: own.length, undecided: own.filter((entry) => entry.decision === null).length, choices };
    });
  const list: Handler = (call: Call) => {
    const input = call.body as { reason?: string; decided?: boolean; sourceKind?: string; after?: string; limit?: number };
    let rows = docs.filter(
      (entry) => (input.reason === undefined || entry.reason === input.reason) && (input.decided === undefined || (entry.decision !== null) === input.decided) && (input.sourceKind === undefined || entry.sourceKind === input.sourceKind),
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
      const body = call.body as { decisions?: { sourceKind: string; sourceId: string; choice: Doc['decision'] }[]; reason?: string; choice?: Doc['decision'] };
      for (const entry of docs) {
        const single = body.decisions?.find((decision) => decision.sourceKind === entry.sourceKind && decision.sourceId === entry.sourceId);
        if (single !== undefined) entry.decision = single.choice;
        else if (body.reason !== undefined && entry.reason === body.reason && entry.decision === null) entry.decision = body.choice ?? null;
      }
      return ok({ decided: [], undecided: undecided() });
    },
    [`${COMMANDS}import_draft.undecide`]: (call) => {
      const body = call.body as { keys: { sourceKind: string; sourceId: string }[] };
      for (const entry of docs) if (body.keys.some((key) => key.sourceKind === entry.sourceKind && key.sourceId === entry.sourceId)) entry.decision = null;
      return ok({ removed: body.keys });
    },
  });
  return { docs, routes };
}

const open = async (reason: string) => {
  const user = userEvent.setup();
  const group = await screen.findByTestId(`import-exception-group-${reason}`);
  await user.click(within(group).getByRole('button', { name: 'Belege zeigen' }));
  return { user, group };
};

describe('import: documents that fall out', () => {
  it('groups by reason with the sentence and the raw code, counts, and the choices as the group offers them', async () => {
    const { routes } = server([
      doc('1', 'currency_foreign'),
      doc('2', 'currency_foreign', { decision: 'leave_out' }),
      doc('3', 'open_receipt_part_payments', { choices: ['leave_out', 'as_receipt_for_review'] }),
      doc('4', 'a_brand_new_reason'),
    ]);
    mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const foreign = await screen.findByTestId('import-exception-group-currency_foreign');
    expect(within(foreign).getByText(/Fremdwährung wird nicht übernommen/u)).toBeInTheDocument();
    expect(within(foreign).getByText('currency_foreign')).toBeInTheDocument();
    expect(within(foreign).getByText('2 Belege')).toBeInTheDocument();
    expect(within(foreign).getByTestId('import-exception-group-undecided')).toHaveTextContent('1 offen');
    // only what the group offers
    expect(within(foreign).getByText(/Der Beleg wird nicht übernommen\. Er bleibt im versiegelten Export/u)).toBeInTheDocument();
    expect(within(foreign).queryByText(/Es kommt keine Zahlung aus dem alten System mit/u)).not.toBeInTheDocument();
    expect(within(foreign).getByText('Für diesen Grund hat MARIE keinen anderen Weg.')).toBeInTheDocument();
    const part = screen.getByTestId('import-exception-group-open_receipt_part_payments');
    expect(within(part).getByText(/Es kommt keine Zahlung aus dem alten System mit/u)).toBeInTheDocument();
    // a code without a sentence shows as it is
    expect(within(screen.getByTestId('import-exception-group-a_brand_new_reason')).getByRole('heading', { level: 3 })).toHaveTextContent('a_brand_new_reason');
    const summary = screen.getByTestId('import-exceptions-summary');
    expect(summary).toHaveTextContent('4 Belege werden nicht übernommen, davon 3 ohne Entscheidung');
    expect(summary).toHaveTextContent('Ein echter Import startet erst, wenn jeder dieser Belege entschieden ist.');
    expect(within(summary).queryByRole('link')).not.toBeInTheDocument();
    // no name or amount before a group is opened, none in the address
    expect(screen.queryByText(/Testfirma/u)).not.toBeInTheDocument();
  });

  it('shows the documents of an opened group with date, number, contact, signed amount, direction, kind and decision, and offers only the choices of the document', async () => {
    const { routes } = server([
      doc('1', 'open_receipt_part_payments', { choices: ['leave_out', 'as_receipt_for_review'] }),
      doc('2', 'open_receipt_part_payments', { choices: ['leave_out'], gross: null, date: null, number: null, contactName: null, direction: null, hasFile: false }),
    ]);
    const api = mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const { group } = await open('open_receipt_part_payments');
    const first = await within(group).findByTestId('import-exception-voucher-1');
    expect(first).toHaveTextContent('T-1');
    expect(first).toHaveTextContent('04.03.2026');
    expect(first).toHaveTextContent('Testfirma 1');
    expect(first).toHaveTextContent('-123,45');
    expect(first).toHaveTextContent('Ausgabe');
    expect(first).toHaveTextContent('Eingangsbeleg');
    expect(first).toHaveTextContent('Offen');
    expect(within(first).getByRole('button', { name: 'Auslassen' })).toBeInTheDocument();
    expect(within(first).getByRole('button', { name: 'Als Beleg zur Prüfung' })).toBeInTheDocument();
    expect(within(first).getByRole('button', { name: 'Original zeigen' })).toBeInTheDocument();
    const second = within(group).getByTestId('import-exception-voucher-2');
    expect(within(second).getByRole('button', { name: 'Auslassen' })).toBeInTheDocument();
    expect(within(second).queryByRole('button', { name: 'Als Beleg zur Prüfung' })).not.toBeInTheDocument();
    expect(within(second).queryByRole('button', { name: 'Original zeigen' })).not.toBeInTheDocument();
    expect(second).toHaveTextContent('Der Export hat keine Datei zu diesem Beleg.');
    expect(second).toHaveTextContent('Ohne Nummer');
    // the address holds no name or amount
    expect(window.location.href).not.toMatch(/Testfirma|12345/u);
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.reason === 'open_receipt_part_payments')).toBe(true);
  });

  it('a single decision sends the document with its reason and choice, and a take back sends its key; the group stays open', async () => {
    const { routes } = server([doc('1', 'open_receipt_part_payments', { choices: ['leave_out', 'as_receipt_for_review'] }), doc('2', 'open_receipt_part_payments')]);
    const api = mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const { user, group } = await open('open_receipt_part_payments');
    const first = await within(group).findByTestId('import-exception-voucher-1');
    await user.click(within(first).getByRole('button', { name: 'Als Beleg zur Prüfung' }));
    await waitFor(() => expect(within(screen.getByTestId('import-exception-voucher-1')).getByTestId('import-exception-decision')).toHaveTextContent('Kommt als Beleg zur Prüfung'));
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)[0]?.body).toEqual({ decisions: [{ sourceKind: 'voucher', sourceId: '1', reason: 'open_receipt_part_payments', choice: 'as_receipt_for_review' }] });
    // the list is still there, and the summary and the group follow
    expect(screen.getByTestId('import-exception-voucher-2')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('import-exception-group-undecided')).toHaveTextContent('1 offen'));
    // changing the decision is a decision again
    await user.click(within(screen.getByTestId('import-exception-voucher-1')).getByRole('button', { name: 'Auslassen' }));
    await waitFor(() => expect(within(screen.getByTestId('import-exception-voucher-1')).getByTestId('import-exception-decision')).toHaveTextContent('Wird ausgelassen'));
    await user.click(within(screen.getByTestId('import-exception-voucher-1')).getByRole('button', { name: 'Zurücknehmen' }));
    await waitFor(() => expect(within(screen.getByTestId('import-exception-voucher-1')).getByTestId('import-exception-decision')).toHaveTextContent('Offen'));
    expect(api.callsTo(`${COMMANDS}import_draft.undecide`)[0]?.body).toEqual({ keys: [{ sourceKind: 'voucher', sourceId: '1' }] });
    expect(screen.getByTestId('import-exception-group-open_receipt_part_payments')).toHaveAttribute('data-open', 'true');
  });

  it('leaving out a whole group asks first, names the reason and the number, and sends {reason, choice}', async () => {
    const { routes } = server([doc('1', 'currency_foreign'), doc('2', 'currency_foreign'), doc('3', 'currency_foreign', { decision: 'leave_out' })]);
    const api = mockApi(routes);
    const user = userEvent.setup();
    renderApp('/settings/import?step=exceptions');
    const group = await screen.findByTestId('import-exception-group-currency_foreign');
    await user.click(within(group).getByRole('button', { name: 'Alle 2 offenen Belege auslassen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Alle 2 offenen Belege mit dem Grund .*currency_foreign.* werden nicht übernommen/u)).toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)).toHaveLength(0);
    // cancel changes nothing
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)).toHaveLength(0);
    await user.click(within(group).getByRole('button', { name: 'Alle 2 offenen Belege auslassen' }));
    await user.click(await screen.findByTestId('import-exceptions-leave-confirm'));
    await waitFor(() => expect(api.callsTo(`${COMMANDS}import_draft.decide`)).toHaveLength(1));
    expect(api.callsTo(`${COMMANDS}import_draft.decide`)[0]?.body).toEqual({ reason: 'currency_foreign', choice: 'leave_out' });
    // nothing undecided is left: no button for the group, and the way to the run
    await waitFor(() => expect(within(screen.getByTestId('import-exceptions-summary')).getByRole('link', { name: 'Weiter zum Start des Imports' })).toBeInTheDocument());
    expect(screen.queryByTestId('import-exceptions-leave-all')).not.toBeInTheDocument();
  });

  it('has no button to leave a group out when the group does not offer it or nothing is undecided', async () => {
    const { routes } = server([doc('1', 'currency_foreign', { decision: 'leave_out' }), doc('2', 'other', { choices: [] })]);
    mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    await screen.findByTestId('import-exception-group-currency_foreign');
    expect(screen.queryByTestId('import-exceptions-leave-all')).not.toBeInTheDocument();
  });

  it('shows the currency of each document; without a name in the export a foreign document gets no euro sign', async () => {
    const { routes } = server([
      doc('1', 'currency_foreign', { currency: 'USD' }),
      doc('2', 'currency_missing', { currency: null }),
      doc('3', 'open_receipt_part_payments', { currency: 'EUR' }),
    ]);
    mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const { group } = await open('currency_foreign');
    expect(await within(group).findByTestId('import-exception-voucher-1')).toHaveTextContent('-123,45 USD');
    const missing = await open('currency_missing');
    expect(await within(missing.group).findByTestId('import-exception-voucher-2')).toHaveTextContent('nicht Euro');
    const euro = await open('open_receipt_part_payments');
    expect(await within(euro.group).findByTestId('import-exception-voucher-3')).toHaveTextContent('-123,45');
  });

  it('filters by decision and by kind, and sends the filter to the server', async () => {
    const { routes } = server([doc('1', 'currency_foreign', { decision: 'leave_out' }), doc('2', 'currency_foreign'), doc('3', 'currency_foreign', { sourceKind: 'invoice', direction: 'income', gross: 5000 })]);
    const api = mockApi(routes);
    const user = userEvent.setup();
    renderApp('/settings/import?step=exceptions');
    const { group } = await open('currency_foreign');
    await within(group).findByTestId('import-exception-voucher-1');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Entscheidung' }), 'undecided');
    await waitFor(() => expect(within(group).queryByTestId('import-exception-voucher-1')).not.toBeInTheDocument());
    expect(within(group).getByTestId('import-exception-voucher-2')).toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.decided === false && call.body.reason === 'currency_foreign')).toBe(true);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Entscheidung' }), 'all');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Art des Belegs' }), 'invoice');
    await waitFor(() => expect(within(group).queryByTestId('import-exception-voucher-2')).not.toBeInTheDocument());
    expect(within(group).getByTestId('import-exception-invoice-3')).toHaveTextContent('Ausgangsrechnung');
    expect(within(group).getByTestId('import-exception-invoice-3')).toHaveTextContent('Einnahme');
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.sourceKind === 'invoice')).toBe(true);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Entscheidung' }), 'decided');
    expect(await within(group).findByText('Kein Beleg passt zu diesem Filter.')).toBeInTheDocument();
  });

  it('loads more with the cursor of the page before', async () => {
    const many = Array.from({ length: 60 }, (_, index) => doc(String(index + 1).padStart(3, '0'), 'currency_foreign'));
    const api = mockApi(server(many).routes);
    renderApp('/settings/import?step=exceptions');
    const { user, group } = await open('currency_foreign');
    await within(group).findByTestId('import-exception-voucher-001');
    expect(within(group).getAllByRole('listitem').filter((item) => item.dataset['testid']?.startsWith('import-exception-voucher'))).toHaveLength(50);
    expect(within(group).getByText('50 von 60 angezeigt.')).toBeInTheDocument();
    await user.click(within(group).getByRole('button', { name: 'Weitere laden' }));
    expect(await within(group).findByTestId('import-exception-voucher-060')).toBeInTheDocument();
    expect(within(group).getByText('60 von 60 angezeigt.')).toBeInTheDocument();
    expect(within(group).queryByRole('button', { name: 'Weitere laden' })).not.toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`).some((call) => call.body.after === 'voucher:050')).toBe(true);
  });

  it('shows the original file beside its row from the route of the export, and hides it again', async () => {
    const { routes } = server([doc('v1', 'currency_foreign')]);
    const api = mockApi({
      ...routes,
      'GET /api/import/sevdesk/files/voucher/v1': () => ({ body: {}, headers: { 'Content-Type': 'application/pdf' } }),
    });
    renderApp('/settings/import?step=exceptions');
    const { user, group } = await open('currency_foreign');
    const row = await within(group).findByTestId('import-exception-voucher-v1');
    await user.click(within(row).getByRole('button', { name: 'Original zeigen' }));
    expect(await within(row).findByTestId('viewer-stub')).toHaveTextContent('application/pdf:');
    const call = api.callsTo('GET /api/import/sevdesk/files/voucher/v1')[0];
    expect(call).toBeDefined();
    await user.click(within(row).getByRole('button', { name: 'Original ausblenden' }));
    expect(within(row).queryByTestId('viewer-stub')).not.toBeInTheDocument();
  });

  it('is read-only without import:write: no choice, no take back, no group button, but the originals can be looked at', async () => {
    const { routes } = server([doc('1', 'currency_foreign', { decision: 'leave_out' }), doc('2', 'currency_foreign')], ['ledger:read', 'import:read']);
    mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    const { group } = await open('currency_foreign');
    const row = await within(group).findByTestId('import-exception-voucher-1');
    expect(within(row).queryByRole('button', { name: 'Auslassen' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Zurücknehmen' })).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Original zeigen' })).toBeInTheDocument();
    expect(screen.queryByTestId('import-exceptions-leave-all')).not.toBeInTheDocument();
  });

  it('says which step comes first when there is no plan yet, and asks for no list', async () => {
    const { routes } = server([], SCOPES, { plan: { state: 'scope_missing', code: null }, undecided: null });
    const api = mockApi(routes);
    renderApp('/settings/import?step=exceptions');
    expect(await screen.findByText(/Zuerst/u)).toBeInTheDocument();
    expect(api.callsTo(`${COMMANDS}import_draft.list_exceptions`)).toHaveLength(0);
  });
});

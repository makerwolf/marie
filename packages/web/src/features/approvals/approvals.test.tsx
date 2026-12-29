import { focusManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, mockApi, ok, signedInRoutes, ENTRY, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { commandTitle } from './model';
import { createTranslator } from '../../i18n/translator';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const GRANT_ID = '0194f2a0-0000-7000-8000-000000000001';
const GRANTS = {
  grants: [
    {
      id: GRANT_ID, clientId: 'marie-local-agent', clientName: 'Claude Code', scopes: ['ledger:read', 'ledger:post'], grantedByUserId: 'u-1', grantedByName: 'Maria Muster',
      createdAt: '2026-11-20T08:00:00.000Z', lastUsedAt: '2026-11-26T08:30:00.000Z', expiresAt: '2027-02-18T08:00:00.000Z', revokedAt: null, autoApprove: [],
    },
  ],
};

const DRAFT_ENTRY = { ...ENTRY, id: 'e-9', status: 'draft', sequenceNo: null, postedAt: null, sourceType: 'manual', description: 'Büromaterial Dezember' };

function pending(id: string, command: string, input: unknown, preview: unknown, extra: Record<string, unknown> = {}) {
  return {
    id, command, input, preview, status: 'pending', requestedAt: '2026-11-26T08:00:00.000Z', decidedAt: null, decidedByUserId: null, channel: 'mcp', reason: null, declineNote: null,
    requestedBy: { type: 'agent', id: 'agent-1', grantId: GRANT_ID, program: null, model: null }, origin: 'request', discardsDraft: false, ...extra,
  };
}

const POST_ACTION = pending('p-1', 'journal.post', { id: 'e-9' }, { wouldPost: DRAFT_ENTRY });

function routes(list: () => unknown[], overrides: Record<string, Handler> = {}) {
  return signedInRoutes({
    'GET /api/pending-actions': () => ok({ pendingActions: list(), nextBefore: null }),
    'POST /api/commands/agent.list_grants': () => ok(GRANTS),
    ...overrides,
  });
}

describe('the approvals screen', () => {
  it('shows who asked, on whose behalf, when, the command in words, the rendered preview and the raw input on demand', async () => {
    mockApi(routes(() => [POST_ACTION]));
    const user = userEvent.setup();
    renderApp('/approvals');
    const card = (await screen.findByRole('heading', { level: 2, name: 'Buchung festschreiben' })).closest('li') as HTMLElement;
    expect(await within(card).findByText('Claude Code')).toBeInTheDocument();
    expect(within(card).getByText('im Auftrag von Maria Muster')).toBeInTheDocument();
    expect(within(card).getByText(/Angefragt .*2026/)).toBeInTheDocument();
    // The preview is rendered, not dumped: the lines of the entry as a table with account names.
    const preview = within(card).getByRole('region', { name: 'Was geschehen würde' });
    expect(within(preview).getByText('Diese Buchung würde festgeschrieben und bekäme ihre Nummer. Danach lässt sie sich nicht mehr ändern, nur noch stornieren.')).toBeInTheDocument();
    expect(await within(preview).findByText('Werbung und Marketing')).toBeInTheDocument();
    expect(within(preview).getByText('Büromaterial Dezember')).toBeInTheDocument();
    // The input as the agent sent it, closed until asked for.
    const disclosure = within(card).getByText('Was der Agent genau gesendet hat (technisch)');
    expect(within(card).queryByText(/"id": "e-9"/)).not.toBeVisible();
    await user.click(disclosure);
    expect(within(card).getByText(/"id": "e-9"/)).toBeVisible();
  });

  it('names the program and the model of the request itself, and says when no model was named', async () => {
    mockApi(
      routes(() => [
        { ...POST_ACTION, requestedBy: { ...POST_ACTION.requestedBy, program: 'OpenCode', model: 'Claude Sonnet 5.6' } },
        pending('p-2', 'journal.post', { id: 'e-9' }, { wouldPost: DRAFT_ENTRY }),
      ]),
    );
    renderApp('/approvals');
    const [first, second] = (await screen.findAllByRole('heading', { level: 2, name: 'Buchung festschreiben' })).map((heading) => heading.closest('li') as HTMLElement);
    expect(within(first as HTMLElement).getByText('OpenCode')).toBeInTheDocument();
    expect(within(first as HTMLElement).getByText('Claude Sonnet 5.6')).toBeInTheDocument();
    expect(await within(second as HTMLElement).findByText('Claude Code')).toBeInTheDocument();
    expect(within(second as HTMLElement).getByText('Modell laut Agent: nicht genannt')).toBeInTheDocument();
  });

  it('renders the previews of reversing, setting up a chart and the two VAT commands', async () => {
    const filing = { id: 'f-1', formKey: 'AT:U30', formVersion: '2026', period: { kind: 'month', from: '2026-07-01', to: '2026-07-31' }, status: 'prepared' };
    mockApi(
      routes(() => [
        pending('p-2', 'journal.reverse', { id: 'e-1' }, { wouldReverse: ENTRY, mirroredLines: [{ accountId: 'a-exp', amount: -12_000, currency: 'EUR' }, { accountId: 'a-bank', amount: 12_000, currency: 'EUR' }] }),
        pending('p-3', 'chart.install_country_template', { vatScheme: 'AT:standard' }, { wouldCreate: [{ key: 'at:a', name: 'Kasse', kind: 'asset' }, { key: 'at:b', name: 'Bank', kind: 'asset' }], existing: 3 }),
        pending('p-4', 'vat_return.mark_submitted', { filingId: 'f-1' }, { wouldSubmit: filing, submittedOn: '2026-08-12', locksPeriod: { from: '2026-07-01', to: '2026-07-31' }, summary: [{ key: 'payable', amount: 14_000 }], lines: [] }),
        pending('p-5', 'vat_return.start_correction', { filingId: 'f-1' }, { wouldSupersede: filing, unlocksPeriod: { from: '2026-07-01', to: '2026-07-31' } }),
        pending('p-7', 'vat_return.record_external', { period: { kind: 'month', year: 2026, month: 7 }, submittedOn: '2026-08-12' }, { wouldRecord: { formKey: 'AT:U30', formVersion: '2027', formStatus: 'assumed', assumedFrom: '2026', period: { kind: 'month', from: '2026-07-01', to: '2026-07-31' } }, submittedOn: '2026-08-12', locksPeriod: { from: '2026-07-01', to: '2026-07-31' } }),
        pending('p-8', 'vat_return.withdraw_external', { filingId: 'f-x', reason: 'Wrong month' }, { wouldWithdraw: { ...filing, origin: 'external', status: 'submitted' }, reason: 'Wrong month', unlocksPeriod: { from: '2026-07-01', to: '2026-07-31' } }),
        pending('p-6', 'tax_profile.set', { vatScheme: 'AT:small_business', validFrom: '2027-01-01' }, null),
      ]),
    );
    renderApp('/approvals');
    const cardOf = async (title: string): Promise<HTMLElement> => (await screen.findByRole('heading', { level: 2, name: title })).closest('li') as HTMLElement;

    const reverse = await cardOf('Buchung stornieren');
    expect(within(reverse).getByText(/Gegenbuchung, die alle Beträge spiegelt|Es entsteht eine Gegenbuchung/)).toBeInTheDocument();
    expect(within(reverse).getByRole('heading', { name: 'Gegenbuchung' })).toBeInTheDocument();
    expect(within(reverse).getByRole('link', { name: 'Ursprüngliche Buchung ansehen' })).toHaveAttribute('href', '/journal/e-1');

    const chart = await cardOf('Kontenplan des Landes einrichten');
    expect(within(chart).getByText('Es würden 2 Konten angelegt; 3 Konten gibt es schon.')).toBeInTheDocument();
    expect(within(chart).getByText('Kasse')).toBeInTheDocument();

    const submit = await cardOf('Voranmeldung als eingereicht markieren');
    expect(within(submit).getByText(/MARIE reicht nichts bei einer Behörde ein/)).toBeInTheDocument();
    expect(within(submit).getByText(/140,00/)).toBeInTheDocument();
    expect(within(submit).getByText(/Gesperrt wären Buchungen und Stornos mit Umsatzsteuer vom/)).toBeInTheDocument();

    const correction = await cardOf('Korrektur einer Voranmeldung beginnen');
    expect(within(correction).getByText(/Entsperrt:/)).toBeInTheDocument();

    const recorded = await cardOf('Voranmeldung als in anderem System eingereicht erfassen');
    expect(within(recorded).getByText('Das Formular 2027 ist noch nicht veröffentlicht. Die Kennzahlen von 2026 wurden übernommen.')).toBeInTheDocument();
    expect(within(recorded).getByText(/MARIE kennt den Betrag nicht, kann das nicht prüfen und berechnet dafür nichts/)).toBeInTheDocument();
    expect(within(recorded).getByText(/Gesperrt wären Buchungen und Stornos mit Umsatzsteuer vom .* bis die Erfassung zurückgenommen wird/)).toBeInTheDocument();

    const withdrawn = await cardOf('Erfassung einer in anderem System eingereichten Voranmeldung zurücknehmen');
    expect(within(withdrawn).getByText('Wrong month')).toBeInTheDocument();
    expect(within(withdrawn).getByText(/Entsperrt:/)).toBeInTheDocument();

    // A command without a preview shows what it was asked with, in a readable list, and says that there is no preview.
    const generic = await cardOf('Steuereinstellungen ändern');
    expect(within(generic).getByText(/keine Vorschau/)).toBeInTheDocument();
    expect(within(generic).getByText('AT:small_business')).toBeInTheDocument();
  });

  it('shows the words of the agent on why it asks above the preview, and says when there are none', async () => {
    const reverse = { wouldReverse: ENTRY, mirroredLines: [{ accountId: 'a-exp', amount: -12_000, currency: 'EUR' }, { accountId: 'a-bank', amount: 12_000, currency: 'EUR' }] };
    mockApi(
      routes(() => [
        pending('p-1', 'journal.reverse', { id: 'e-1', description: 'Storno: Beleg doppelt gebucht' }, reverse),
        pending('p-2', 'journal.reverse', { id: 'e-1' }, reverse),
        pending('p-3', 'invoice.cancel', { id: 'inv-1', reason: 'Falscher Kunde' }, { wouldCancel: { originalNumber: '2026-0001', numberToBe: 'S-1' } }),
        POST_ACTION,
      ]),
    );
    renderApp('/approvals');
    await screen.findAllByRole('heading', { level: 2, name: 'Buchung stornieren' });
    const regions = screen.getAllByRole('region', { name: 'Begründung des Agenten' });
    expect(regions).toHaveLength(4);
    const [first, second, third, fourth] = regions as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(within(first).getByText('Storno: Beleg doppelt gebucht')).toBeVisible();
    expect(within(first).getByText('Dieser Text wird zum Buchungstext der Gegenbuchung.')).toBeInTheDocument();
    const preview = within(first.closest('li') as HTMLElement).getByRole('region', { name: 'Was geschehen würde' });
    expect(first.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(second).getByText('Der Agent hat keine Begründung mitgeschickt.')).toBeInTheDocument();
    expect(within(third).getByText('Falscher Kunde')).toBeInTheDocument();
    expect(within(third).getByText(/auch der Kunde kann ihn lesen/)).toBeInTheDocument();
    expect(within(fourth).getByText('Der Agent hat keine Begründung mitgeschickt.')).toBeInTheDocument();
  });

  it('shows the reason sent beside a request without a field for one, and keeps to the field where the command has one', async () => {
    mockApi(
      routes(() => [
        pending('p-1', 'journal.post', { id: 'e-9' }, { wouldPost: DRAFT_ENTRY }, { reason: 'Spesen laut Kontoauszug' }),
        pending('p-3', 'invoice.cancel', { id: 'inv-1', reason: 'Falscher Kunde' }, null, { reason: 'Nebenbei bemerkt' }),
      ]),
    );
    renderApp('/approvals');
    await screen.findByRole('heading', { level: 2, name: 'Buchung festschreiben' });
    const [first, second] = screen.getAllByRole('region', { name: 'Begründung des Agenten' }) as [HTMLElement, HTMLElement];
    expect(within(first).getByText('Spesen laut Kontoauszug')).toBeVisible();
    expect(within(first).getByText('Dieser Text wird nirgends gebucht, und MARIE prüft ihn nicht.')).toBeInTheDocument();
    expect(within(second).getByText('Falscher Kunde')).toBeInTheDocument();
    expect(screen.queryByText('Nebenbei bemerkt')).not.toBeInTheDocument();
  });

  it('shows the warnings the agent acknowledged when issuing an invoice, in words where the check gave them, else by code', async () => {
    const would = {
      documentId: 'inv-1', numberToBe: '2026-0001', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26', dueDate: null, language: 'de-AT', canIssue: true, requiredNotes: [],
      recipient: { name: 'Muster GmbH', addressLines: [], vatId: null }, totals: { gross: 12_000 },
      issues: [{ id: 'no_vat_id@contact', severity: 'warning', message: { 'de-AT': 'Der Kunde hat keine UID-Nummer.', en: 'The customer has no VAT ID.' } }],
    };
    mockApi(
      routes(() => [
        pending('p-7', 'invoice.issue', { id: 'inv-1', acknowledgedWarnings: ['no_vat_id@contact', 'unknown_code@lines'] }, { wouldIssue: would }),
        pending('p-8', 'invoice.issue', { id: 'inv-2' }, { wouldIssue: { ...would, issues: [] } }),
      ]),
    );
    renderApp('/approvals');
    const sections = await screen.findAllByTestId('acknowledged-warnings');
    expect(within(sections[0] as HTMLElement).getByText('Vom Agenten als gelesen bestätigte Warnungen')).toBeInTheDocument();
    expect(within(sections[0] as HTMLElement).getByText(/Der Kunde hat keine UID-Nummer\./)).toBeInTheDocument();
    expect(within(sections[0] as HTMLElement).getByText('(unknown_code@lines)')).toBeInTheDocument();
    expect(within(sections[1] as HTMLElement).getByText('Der Agent hat keine Warnung bestätigt.')).toBeInTheDocument();
  });

  it('shows the kind of an invoice waiting for approval and, for a final invoice, the advance invoices it deducts', async () => {
    const would = {
      documentId: 'inv-9', numberToBe: '2026-0009', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26', dueDate: null, language: 'de-AT', canIssue: true, requiredNotes: [], issues: [],
      recipient: { name: 'Muster GmbH', addressLines: [], vatId: null }, totals: { gross: 24_000 },
    };
    const plan = {
      advances: [{ id: 'adv-1', number: '2026-0003' }],
      deductions: [{ advanceInvoiceId: 'adv-1', rateBp: 2000, net: 10_000, tax: 2000, gross: 12_000 }],
      deductedAmount: 12_000,
      amountDue: 12_000,
      problems: [],
    };
    mockApi(
      routes(() => [
        pending('p-9', 'invoice.issue', { id: 'inv-9' }, { wouldIssue: { ...would, kind: 'final', advancePlan: plan } }),
        pending('p-10', 'invoice.issue', { id: 'inv-10' }, { wouldIssue: { ...would, kind: 'advance' } }),
        pending('p-11', 'invoice.issue', { id: 'inv-11' }, { wouldIssue: { ...would, currency: 'USD' } }),
      ]),
    );
    renderApp('/approvals');
    const previews = await screen.findAllByTestId('invoice-issue-preview');
    expect(within(previews[0] as HTMLElement).getByText('Schlussrechnung')).toBeInTheDocument();
    const deductions = within(previews[0] as HTMLElement).getByTestId('invoice-issue-deductions');
    expect(deductions).toHaveTextContent('Anzahlungsrechnung 2026-0003: 120,00');
    expect(deductions).toHaveTextContent('Noch zu zahlen');
    expect(within(previews[1] as HTMLElement).getByText('Anzahlungsrechnung')).toBeInTheDocument();
    expect(within(previews[1] as HTMLElement).queryByTestId('invoice-issue-deductions')).toBeNull();
    // The currency of the document: an older preview without it shows Euro, a new one its own.
    expect(previews[1]).toHaveTextContent(/240,00\s€/);
    expect(previews[2]).toHaveTextContent(/240,00\s(US)?\$/);
  });

  it('names a command it has no title for by its name instead of hiding it', () => {
    const { t, has } = createTranslator('de-AT');
    expect(commandTitle({ t, has }, 'journal.post')).toBe('Buchung festschreiben');
    expect(commandTitle({ t, has }, 'future.thing')).toBe('Vorhaben: future.thing');
  });

  it('approves: runs the command, shows the result with a link, and the card leaves the list', async () => {
    let items = [POST_ACTION];
    const api = mockApi(
      routes(() => items, {
        'POST /api/pending-actions/p-1/approve': () => {
          items = [];
          return ok({ ...DRAFT_ENTRY, status: 'posted', sequenceNo: 7 });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: 'Freigeben: Buchung festschreiben' }));
    expect(await screen.findByText('Freigegeben und ausgeführt: Buchung festschreiben.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zur Buchung' })).toHaveAttribute('href', '/journal/e-9');
    expect(await screen.findByText('Keine offenen Freigaben')).toBeInTheDocument();
    expect(api.callsTo('POST /api/pending-actions/p-1/approve')).toHaveLength(1);
    expect(api.callsTo('POST /api/pending-actions/p-1/approve')[0]?.headers.get('X-Marie-Request')).toBe('1');
  });

  /** One posting that waits; declining it empties the list unless `answer` says otherwise. */
  function declinable(answer?: Handler) {
    let items = [POST_ACTION];
    const api = mockApi(
      routes(() => items, {
        'POST /api/pending-actions/p-1/decline':
          answer ??
          (() => {
            items = [];
            return ok({ status: 'declined', pendingActionId: 'p-1' });
          }),
      }),
    );
    return { api, declines: () => api.callsTo('POST /api/pending-actions/p-1/decline'), approvals: () => api.callsTo('POST /api/pending-actions/p-1/approve') };
  }
  const NOTE = 'Was soll der Agent anders machen? (freiwillig)';
  const DECLINE = 'Ablehnen: Buchung festschreiben';
  const card = async (): Promise<HTMLElement> => (await screen.findByRole('heading', { level: 2, name: 'Buchung festschreiben' })).closest('li') as HTMLElement;

  it('asks what to do differently before declining, and sends the note', async () => {
    const { declines, approvals } = declinable();
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: DECLINE }));
    const note = screen.getByRole('textbox', { name: NOTE });
    expect(note).toHaveFocus();
    expect(note).toHaveAttribute('maxlength', '500');
    expect(note).toHaveAccessibleDescription('Der Agent kann diesen Text lesen.');
    expect(screen.queryByRole('button', { name: 'Freigeben: Buchung festschreiben' })).not.toBeInTheDocument();
    expect(declines()).toHaveLength(0);
    await user.type(note, '  Bitte mit Beleg buchen  ');
    await user.click(screen.getByRole('button', { name: DECLINE }));
    expect(await screen.findByText('Abgelehnt: Buchung festschreiben. Es wurde nichts verändert.')).toBeInTheDocument();
    expect(declines().map((call) => call.body)).toEqual([{ note: 'Bitte mit Beleg buchen' }]);
    expect(approvals()).toHaveLength(0);
  });

  it('declines without a note when the field is left empty', async () => {
    const { declines } = declinable();
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: DECLINE }));
    await user.type(screen.getByRole('textbox', { name: NOTE }), '   ');
    await user.click(screen.getByRole('button', { name: DECLINE }));
    expect(await screen.findByText('Keine offenen Freigaben')).toBeInTheDocument();
    expect(declines().map((call) => call.body)).toEqual([{}]);
  });

  it('opens the form with D, decides nothing by letters typed there, and Escape or Abbrechen leads back to the card', async () => {
    const { declines, approvals } = declinable();
    const user = userEvent.setup();
    renderApp('/approvals');
    const item = await card();
    item.focus();
    await user.keyboard('d');
    const note = screen.getByRole('textbox', { name: NOTE });
    expect(note).toHaveFocus();
    expect(note).toHaveValue('');
    await user.keyboard('ad');
    expect(note).toHaveValue('ad');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: NOTE })).not.toBeInTheDocument();
    expect(item).toHaveFocus();

    await user.keyboard('d');
    // With the form open, a letter on the card approves nothing.
    item.focus();
    await user.keyboard('a');
    await user.keyboard('d');
    expect(screen.getByRole('textbox', { name: NOTE })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(screen.getByRole('button', { name: DECLINE })).toBeInTheDocument();
    expect(item).toHaveFocus();
    expect(declines()).toHaveLength(0);
    expect(approvals()).toHaveLength(0);
  });

  it('declines with Ctrl or Cmd and Enter', async () => {
    const { declines } = declinable();
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: DECLINE }));
    await user.keyboard('Falsches Konto{Control>}{Enter}{/Control}');
    expect(await screen.findByText('Keine offenen Freigaben')).toBeInTheDocument();
    expect(declines().map((call) => call.body)).toEqual([{ note: 'Falsches Konto' }]);
  });

  it('keeps the form and the text when declining fails', async () => {
    const { declines } = declinable(() => fail(500, 'internal', 'Boom.'));
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: DECLINE }));
    await user.type(screen.getByRole('textbox', { name: NOTE }), 'Bitte anders');
    await user.click(screen.getByRole('button', { name: DECLINE }));
    expect(await screen.findByTestId('approval-error')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: NOTE })).toHaveValue('Bitte anders');
    expect(screen.getByRole('button', { name: DECLINE })).toBeEnabled();
    expect(declines()).toHaveLength(1);
  });

  it('keeps the typed text and the focus when the list is read again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let items = [POST_ACTION];
    const api = mockApi(routes(() => items));
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTimeAsync(ms) });
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: DECLINE }));
    const note = screen.getByRole('textbox', { name: NOTE });
    await user.type(note, 'Halb geschrieben');
    const before = api.callsTo('GET /api/pending-actions').length;
    items = [pending('p-9', 'tax_profile.set', {}, null), POST_ACTION];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await screen.findByRole('heading', { level: 2, name: 'Steuereinstellungen ändern' });
    expect(api.callsTo('GET /api/pending-actions').length).toBeGreaterThan(before);
    expect(screen.getByRole('textbox', { name: NOTE })).toBe(note);
    expect(note).toHaveValue('Halb geschrieben');
    expect(note).toHaveFocus();
  });

  it('shows the note of a declined action in the history, beside the reason of the agent', async () => {
    const decided = (id: string, by: string, note: string) =>
      pending(id, 'journal.post', { id: 'e-1' }, null, { status: 'rejected', decidedAt: '2026-11-26T09:00:00.000Z', decidedByUserId: by, reason: 'Spesen', declineNote: note });
    mockApi(routes(() => [], { 'GET /api/pending-actions': () => ok({ pendingActions: [decided('h-1', 'u-1', 'Bitte mit Beleg'), decided('h-2', 'u-2', 'Falsches Konto')], nextBefore: null }) }));
    const user = userEvent.setup();
    renderApp('/approvals?tab=history');
    const table = await screen.findByRole('table', { name: 'Entschiedene Freigaben' });
    for (const summary of within(table).getAllByLabelText('Einzelheiten zu: Buchung festschreiben')) await user.click(summary);
    expect(within(within(table).getByRole('region', { name: 'Ihre Begründung' })).getByText('Bitte mit Beleg')).toBeVisible();
    expect(within(within(table).getByRole('region', { name: 'Begründung beim Ablehnen' })).getByText('Falsches Konto')).toBeVisible();
    expect(within(table).getAllByText('Spesen')).toHaveLength(2);
  });

  it('keeps an approval pending when a business rule refuses it, and says why', async () => {
    const api = mockApi(
      routes(() => [POST_ACTION], {
        'POST /api/pending-actions/p-1/approve': () => fail(422, 'domain_error', 'The tax period was filed.', { code: 'period_filed' }),
      }),
    );
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: 'Freigeben: Buchung festschreiben' }));
    const error = await screen.findByTestId('approval-error');
    expect(within(error).getByText(/Dieser Zeitraum ist als eingereicht markiert/)).toBeInTheDocument();
    expect(within(error).getByText(/bleibt offen/)).toBeInTheDocument();
    // Still there, still decidable.
    expect(screen.getByRole('heading', { level: 2, name: 'Buchung festschreiben' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Freigeben: Buchung festschreiben' })).toBeEnabled();
    expect(screen.queryByText(/Freigegeben und ausgeführt/)).not.toBeInTheDocument();
    expect(api.callsTo('POST /api/pending-actions/p-1/approve')).toHaveLength(1);
  });

  it('says so and refreshes when somebody else decided the action first', async () => {
    let items = [POST_ACTION];
    mockApi(
      routes(() => items, {
        'POST /api/pending-actions/p-1/approve': () => {
          items = [];
          return fail(409, 'not_pending', 'Not pending.');
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/approvals');
    await user.click(await screen.findByRole('button', { name: 'Freigeben: Buchung festschreiben' }));
    expect(await screen.findByText('Diese Freigabe ist inzwischen entschieden. Die Liste wurde aktualisiert.')).toBeInTheDocument();
    expect(await screen.findByText('Keine offenen Freigaben')).toBeInTheDocument();
  });

  it('works from the keyboard: a approves and d opens declining for the card that has the focus, and the focus moves on', async () => {
    let items = [POST_ACTION, pending('p-7', 'tax_profile.set', { vatScheme: 'AT:standard' }, null)];
    const api = mockApi(
      routes(() => items, {
        'POST /api/pending-actions/p-1/approve': () => {
          items = items.filter((item) => item.id !== 'p-1');
          return ok(DRAFT_ENTRY);
        },
        'POST /api/pending-actions/p-7/decline': () => {
          items = items.filter((item) => item.id !== 'p-7');
          return ok({ status: 'declined', pendingActionId: 'p-7' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/approvals');
    const first = (await screen.findByRole('heading', { level: 2, name: 'Buchung festschreiben' })).closest('li') as HTMLElement;
    first.focus();
    await user.keyboard('a');
    await waitFor(() => expect(api.callsTo('POST /api/pending-actions/p-1/approve')).toHaveLength(1));
    // The next card has the focus now.
    const second = (await screen.findByRole('heading', { level: 2, name: 'Steuereinstellungen ändern' })).closest('li') as HTMLElement;
    await waitFor(() => expect(second).toHaveFocus());
    await user.keyboard('d');
    expect(api.callsTo('POST /api/pending-actions/p-7/decline')).toHaveLength(0);
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(api.callsTo('POST /api/pending-actions/p-7/decline')).toHaveLength(1));
    expect(await screen.findByText('Keine offenen Freigaben')).toBeInTheDocument();
    // Each key decided its own card only.
    expect(api.callsTo('POST /api/pending-actions/p-1/decline')).toHaveLength(0);
  });

  it('shows the number of open approvals on the navigation and asks again by interval and when the window gets focus', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let items = [POST_ACTION];
    const api = mockApi(routes(() => items));
    renderApp('/journal');
    const badge = await screen.findByTestId('approvals-badge');
    expect(badge).toHaveTextContent('1');
    expect(within(badge).getByText('1 offene Freigabe')).toBeInTheDocument();
    const before = api.callsTo('GET /api/pending-actions').length;
    items = [POST_ACTION, pending('p-8', 'journal.reverse', { id: 'e-1' }, null)];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await waitFor(() => expect(screen.getByTestId('approvals-badge')).toHaveTextContent('2'));
    expect(api.callsTo('GET /api/pending-actions').length).toBeGreaterThan(before);
    expect(screen.getByText('2 offene Freigaben')).toBeInTheDocument();

    // Focus: after the data went stale, getting the window back asks once more.
    items = [];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(screen.queryByTestId('approvals-badge')).not.toBeInTheDocument());
  });

  it('lists decided actions newest first with who decided and when, and pages older ones', async () => {
    const decided = (id: string, command: string, status: 'approved' | 'rejected', at: string, by: string) =>
      pending(id, command, { id: 'e-1' }, null, { status, decidedAt: at, decidedByUserId: by });
    const api = mockApi(
      routes(() => [], {
        'GET /api/pending-actions': (call) => {
          if (call.query.get('status') !== 'decided') return ok({ pendingActions: [], nextBefore: null });
          return call.query.get('before') === null
            ? ok({ pendingActions: [decided('h-1', 'journal.post', 'approved', '2026-11-26T09:00:00.000Z', 'u-1'), decided('h-2', 'journal.reverse', 'rejected', '2026-11-25T09:00:00.000Z', 'u-2')], nextBefore: '2026-11-25T09:00:00.000Z|h-2' })
            : ok({ pendingActions: [decided('h-3', 'tax_profile.set', 'approved', '2026-11-24T09:00:00.000Z', 'u-1')], nextBefore: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/approvals?tab=history');
    const table = await screen.findByRole('table', { name: 'Entschiedene Freigaben' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText('Freigegeben')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('Ihnen')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Abgelehnt')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Einer anderen Person')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('Claude Code')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ältere laden' }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Entschiedene Freigaben' })).getAllByRole('row')).toHaveLength(4));
    expect(screen.queryByRole('button', { name: 'Ältere laden' })).not.toBeInTheDocument();
    expect(api.callsTo('GET /api/pending-actions').some((call) => call.query.get('before') === '2026-11-25T09:00:00.000Z|h-2')).toBe(true);
  });

  it('searches the open approvals on the server, keeps the text in the address and on the other tab, and says when nothing fits', async () => {
    const other = pending('p-2', 'tax_profile.set', { vatScheme: 'AT:small_business' }, null);
    const api = mockApi(
      routes(() => [POST_ACTION, other], {
        'POST /api/pending-actions/search': (call) => ok({ pendingActions: call.body.status === 'pending' && call.body.text === 'büro' ? [POST_ACTION] : [], nextBefore: null }),
      }),
    );
    const user = userEvent.setup();
    const { history } = renderApp('/approvals');
    await screen.findByRole('heading', { level: 2, name: 'Steuereinstellungen ändern' });
    const field = screen.getByRole('searchbox', { name: 'Freigaben suchen' });
    // Letters typed there decide nothing.
    await user.type(field, 'büro');
    await waitFor(() => expect(screen.queryByRole('heading', { level: 2, name: 'Steuereinstellungen ändern' })).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 2, name: 'Buchung festschreiben' })).toBeInTheDocument();
    expect(decodeURIComponent(history.location.search)).toBe('?q=büro');
    const [call] = api.callsTo('POST /api/pending-actions/search');
    expect(call?.body).toMatchObject({ status: 'pending', text: 'büro', titles: { draft: 'Vorbereitete Buchung festschreiben', 'journal.post': 'Buchung festschreiben' } });
    expect(call?.body.titles).not.toHaveProperty('unknown');
    // The number on the tab stays that of all open ones.
    expect(screen.getByRole('tab', { name: 'Offen (2)' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Entschieden' }));
    expect(await screen.findByText('Keine entschiedene Freigabe passt zur Suche.')).toBeInTheDocument();
    expect(decodeURIComponent(history.location.search)).toBe('?tab=history&q=büro');
    expect(api.callsTo('POST /api/pending-actions/search').at(-1)?.body).toMatchObject({ status: 'decided', text: 'büro', limit: 25 });

    await user.click(within(screen.getByTestId('filtered-empty')).getByRole('button', { name: 'Suche löschen' }));
    expect(await screen.findByText('Noch nichts entschieden.')).toBeInTheDocument();
    expect(history.location.search).toBe('?tab=history');
    expect(screen.getByRole('searchbox', { name: 'Freigaben suchen' })).toHaveFocus();
  });

  it('decides a found approval and reads the search again', async () => {
    let open = [POST_ACTION];
    mockApi(
      routes(() => open, {
        'POST /api/pending-actions/search': () => ok({ pendingActions: open, nextBefore: null }),
        'POST /api/pending-actions/p-1/approve': () => {
          open = [];
          return ok({ id: 'e-9' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/approvals?q=dezember');
    expect(await screen.findByRole('searchbox', { name: 'Freigaben suchen' })).toHaveValue('dezember');
    await user.click(await screen.findByRole('button', { name: 'Freigeben: Buchung festschreiben' }));
    expect(await screen.findByText('Freigegeben und ausgeführt: Buchung festschreiben.')).toBeInTheDocument();
    expect(await screen.findByText('Keine offene Freigabe passt zur Suche.')).toBeInTheDocument();
  });

  it('shows a change of the company data as field, old and new value, and private IBANs only as a count', async () => {
    const would = {
      first: false,
      changes: [{ field: 'iban', from: 'AT611904300234573201', to: 'AT483200000012345864' }, { field: 'email', from: 'a@x.example', to: null }, { field: 'scanToPay', from: false, to: true }],
      privateIbans: { added: 1, removed: 0 },
    };
    mockApi(routes(() => [pending('p-20', 'organization_profile.set', { iban: 'AT483200000012345864', privateIbans: ['AT611904300234573201'] }, { wouldChange: would })]));
    renderApp('/approvals');
    const view = await screen.findByTestId('profile-change-preview');
    expect(within(view).getByText('AT611904300234573201 → AT483200000012345864')).toBeInTheDocument();
    expect(within(view).getByText('a@x.example → (leer)')).toBeInTheDocument();
    expect(within(view).getByText('nein → ja')).toBeInTheDocument();
    expect(within(view).getByText('1 hinzugefügt')).toBeInTheDocument();
    expect(within(view).queryByText(/privateIbans/u)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Firmendaten ändern' })).toBeInTheDocument();
  });

  it('says so when a change of the company data changes nothing', async () => {
    mockApi(routes(() => [pending('p-21', 'organization_profile.set', {}, { wouldChange: { first: false, changes: [], privateIbans: { added: 0, removed: 0 } } })]));
    renderApp('/approvals');
    expect(await screen.findByText('An den Angaben ändert sich nichts.')).toBeInTheDocument();
  });

  it('names the new state, the host, the model and the reasoning effort when an agent moves the reading to an external service', async () => {
    const would = {
      from: { state: 'ollama', url: 'http://127.0.0.1:11434', model: 'qwen-vision:7b', trustedNetwork: false, reasoningEffort: null },
      to: { state: 'openai_compatible', url: 'https://inference.hetzner.com/v1', model: 'zai-org/GLM-5.3-Flash', trustedNetwork: false, reasoningEffort: 'low' },
    };
    mockApi(routes(() => [pending('p-22', 'extraction_settings.set', { state: 'openai_compatible' }, { wouldChange: would })]));
    renderApp('/approvals');
    const view = await screen.findByTestId('extraction-change-preview');
    expect(within(view).getByText('Lokales Modell (Ollama) → Externer Dienst')).toBeInTheDocument();
    expect(within(view).getByText('127.0.0.1:11434 → inference.hetzner.com')).toBeInTheDocument();
    expect(within(view).getByText('qwen-vision:7b → zai-org/GLM-5.3-Flash')).toBeInTheDocument();
    expect(within(view).getByText('(leer) → low')).toBeInTheDocument();
    expect(view).toHaveTextContent('ein Agent kann sie nicht geben');
  });

  it('is in English when the language is English', async () => {
    mockApi(routes(() => [POST_ACTION]));
    renderApp('/approvals', { locale: 'en' });
    expect(await screen.findByRole('heading', { level: 2, name: 'Post an entry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve: Post an entry' })).toBeInTheDocument();
    expect(screen.getByText('on behalf of Maria Muster')).toBeInTheDocument();
  });
});

describe('a draft the agent did not ask to post (ADR-0074)', () => {
  const DRAFT_CARD = pending('e-9', 'journal.post', { id: 'e-9' }, { wouldPost: DRAFT_ENTRY }, { origin: 'draft', discardsDraft: true });

  it('says so instead of a reason, warns before declining and decides by the draft route', async () => {
    let items: unknown[] = [DRAFT_CARD];
    const sent: unknown[] = [];
    mockApi(
      routes(() => items, {
        'POST /api/agent-drafts/e-9/decline': ({ body }) => {
          sent.push(body);
          items = [];
          return ok({ status: 'declined', pendingActionId: 'p-9' });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/approvals');
    const card = (await screen.findByRole('heading', { level: 2, name: 'Vorbereitete Buchung festschreiben' })).closest('li') as HTMLElement;
    expect(within(card).getByText(/nicht darum gebeten, sie festzuschreiben/)).toBeInTheDocument();
    expect(within(card).getByText(/Vorbereitet .*2026/)).toBeInTheDocument();
    expect(within(card).queryByText('Was der Agent genau gesendet hat (technisch)')).not.toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Ablehnen: Vorbereitete Buchung festschreiben' }));
    expect(within(card).getByText(/wird der Entwurf der Buchung verworfen/)).toBeInTheDocument();
    await user.type(within(card).getByRole('textbox'), 'Falsche Kategorie');
    await user.click(within(card).getByRole('button', { name: 'Ablehnen: Vorbereitete Buchung festschreiben' }));
    expect(await screen.findByText(/Der Entwurf der Buchung ist verworfen/)).toBeInTheDocument();
    expect(sent).toEqual([{ note: 'Falsche Kategorie' }]);
  });
});

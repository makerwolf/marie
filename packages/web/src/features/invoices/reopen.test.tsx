import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const DOC = (overrides: Record<string, unknown> = {}) => ({
  id: 'inv-1', type: 'invoice', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 0, status: 'issued', overdue: false, number: '2026-0001', revision: 1, reopened: false, contactId: 'c-1', contactName: 'Muster GmbH', issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26',
  dueDate: '2026-12-26', currency: 'EUR', language: 'de-AT', priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null,
  totals: { discountNet: 0, net: 10_000, tax: 2000, gross: 12_000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 10_000, tax: 2000 }] }, paidAmount: 0, openAmount: 12_000, lines: [], organizationSnapshot: null,
  contactSnapshot: null, taxProfileSnapshot: null, legalNotes: [], acknowledgedWarnings: [], pdfFileId: 'file-1', contentHash: 'abc', embeddedXml: true, xmlSkippedReason: null, issuedAt: '2026-11-26T10:00:00.000Z', payments: [], links: [], createdAt: '', ...overrides,
});

const REVISION = (overrides: Record<string, unknown> = {}) => ({
  revision: 1, isCurrent: true, number: '2026-0001', issueDate: '2026-11-26', grossTotal: 12_000, issuedAt: '2026-11-26T10:00:00.000Z', issuedBy: { type: 'user', id: 'u-1' }, supersededAt: null, supersededBy: null, supersededByRevision: null,
  reason: null, policy: null, leftMarie: { left: false, at: null, kind: null }, pdfFileId: 'file-1', structuredFileId: null, contentHash: 'abc', ...overrides,
});

const DETAIL = (overrides: Record<string, unknown> = {}) => ({
  document: DOC(), issues: [], numberToBe: null, policy: 'until_released', revisions: [REVISION()],
  reopen: { allowed: true, reasonCode: 'ok', requiresReason: false, warning: null }, reopenEpisode: null, ...overrides,
});

const routes = (detail: Record<string, unknown>, extra: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/invoice.get': () => ok(detail),
    'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
    'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
    'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Muster GmbH' }, inUse: true }),
    'GET /api/files/file-1': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
    ...extra,
  });

describe('reopening an issued invoice', () => {
  it('offers "Wieder öffnen" when the server allows it, with the sentence about downloading beside the download button', async () => {
    mockApi(routes(DETAIL()));
    renderApp('/invoices/inv-1');
    expect(await screen.findByTestId('reopen-invoice')).toBeEnabled();
    expect(screen.getByTestId('download-hint')).toHaveTextContent('Nach dem Herunterladen gilt die Rechnung als herausgegeben und lässt sich nicht mehr öffnen.');
    expect(screen.queryByTestId('reopen-why')).not.toBeInTheDocument();
  });

  it('shows the button disabled with the reason in plain words for each reason the server gives', async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [DETAIL({ policy: 'strict', reopen: { allowed: false, reasonCode: 'policy_strict', requiresReason: false, warning: null } }), /„Streng“ erlaubt es nicht/],
      [DETAIL({ revisions: [REVISION({ leftMarie: { left: true, at: '2026-11-26T11:00:00.000Z', kind: 'download' } })], reopen: { allowed: false, reasonCode: 'left_marie', requiresReason: false, warning: null } }), /hat MARIE verlassen.*heruntergeladen/],
      [DETAIL({ reopen: { allowed: false, reasonCode: 'has_payments', requiresReason: false, warning: null } }), /Zahlungen/],
    ];
    for (const [detail, text] of cases) {
      const { unmount } = (() => {
        mockApi(routes(detail));
        return renderApp('/invoices/inv-1');
      })();
      expect(await screen.findByTestId('reopen-invoice')).toBeDisabled();
      expect(await screen.findByTestId('reopen-why')).toHaveTextContent(text);
      // No hint about a download where reopening is not on offer.
      expect(screen.queryByTestId('download-hint')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('the dialog says what happens and which policy is in force, and reopens without a reason where none is required', async () => {
    const reopened: unknown[] = [];
    mockApi(routes(DETAIL(), { 'POST /api/commands/invoice.reopen': (call) => (reopened.push(call.body), ok({ document: DOC({ reopened: true }), episode: {} })) }));
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    await user.click(await screen.findByTestId('reopen-invoice'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Rechnung 2026-0001 wieder öffnen');
    expect(dialog).toHaveTextContent('Die Rechnung behält ihre Nummer 2026-0001.');
    expect(dialog).toHaveTextContent('Fassung 1 bleibt gespeichert');
    expect(within(dialog).getByTestId('reopen-policy')).toHaveTextContent('Bis zur Herausgabe');
    expect(within(dialog).queryByTestId('reopen-warning')).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Begründung (freiwillig)')).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('confirm-reopen'));
    await waitFor(() => expect(reopened).toEqual([{ id: 'inv-1' }]));
  });

  it('under the warning policy a released invoice shows the server\'s warning prominently and cannot be reopened without a reason', async () => {
    const reopened: unknown[] = [];
    const detail = DETAIL({
      policy: 'with_warning',
      revisions: [REVISION({ leftMarie: { left: true, at: '2026-11-26T11:00:00.000Z', kind: 'download' } })],
      reopen: { allowed: true, reasonCode: 'ok', requiresReason: true, warning: { 'de-AT': 'Der Empfänger hat diese Rechnung möglicherweise schon.', en: 'The recipient may already have this invoice.' } },
    });
    mockApi(routes(detail, { 'POST /api/commands/invoice.reopen': (call) => (reopened.push(call.body), ok({ document: DOC({ reopened: true }), episode: {} })) }));
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    // Where a download would only add a warning, the hint says so (the invoice has left already: no hint).
    expect(screen.queryByTestId('download-hint')).not.toBeInTheDocument();
    await user.click(await screen.findByTestId('reopen-invoice'));
    const dialog = await screen.findByRole('dialog');
    const warning = within(dialog).getByTestId('reopen-warning');
    expect(warning).toHaveTextContent('Der Empfänger hat diese Rechnung möglicherweise schon.');
    expect(warning).toHaveTextContent('heruntergeladen');
    const confirm = within(dialog).getByTestId('confirm-reopen');
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Begründung (Pflicht)'), 'Falsche Menge');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(reopened).toEqual([{ id: 'inv-1', reason: 'Falsche Menge' }]));
  });

  it('a reopened invoice opens in the editor with the banner, without discard, and issuing says which revision it will be', async () => {
    const episode = { id: 'e-1', revision: 1, reopenedAt: '2026-11-26T12:00:00.000Z', reopenedBy: { type: 'user', id: 'u-1' }, reason: null, policy: 'until_released', leftMarie: { left: false, at: null, kind: null }, state: 'open', closedAt: null, closedBy: null };
    mockApi(
      routes(DETAIL({ document: DOC({ reopened: true }), reopen: { allowed: false, reasonCode: 'already_reopened', requiresReason: false, warning: null }, reopenEpisode: episode }), {
        'POST /api/commands/invoice.tax_suggestion': () => ok({ suggestions: [], noSuggestionReason: null, allowedCodes: [] }),
        'POST /api/commands/invoice.validate': () => ok({ issues: [], canIssue: true, requiredNotes: [], simplified: false, numberToBe: '2026-0001', embeddedXml: true, xmlSkippedReason: null }),
      }),
    );
    renderApp('/invoices/inv-1');
    expect(await screen.findByText('Wieder geöffnet – Fassung 1 wird ersetzt. Nummer bleibt 2026-0001.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Änderungen verwerfen und Fassung 1 wiederherstellen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Entwurf verwerfen' })).not.toBeInTheDocument();
    expect(screen.getByTestId('open-issue')).toHaveTextContent('Als Fassung 2 ausstellen');
    expect(screen.getByTestId('number-to-be')).toHaveValue('2026-0001');
  });

  it('lists every revision with who, when, why and the policy, and marks the current one', async () => {
    const revisions = [
      REVISION({ revision: 1, isCurrent: false, supersededAt: '2026-11-26T12:00:00.000Z', supersededBy: { type: 'user', id: 'u-1' }, supersededByRevision: 2, reason: 'Tippfehler', policy: 'until_released' }),
      REVISION({ revision: 2, isCurrent: true, pdfFileId: 'file-2' }),
    ];
    mockApi(routes(DETAIL({ document: DOC({ revision: 2 }), revisions })));
    renderApp('/invoices/inv-1');
    const table = await screen.findByTestId('revisions');
    const first = within(table).getByText('1', { selector: 'th' }).closest('tr') as HTMLElement;
    expect(first).toHaveTextContent('durch Fassung 2');
    expect(first).toHaveTextContent('Grund: Tippfehler');
    expect(first).toHaveTextContent('Bis zur Herausgabe');
    expect(within(table).getByTestId('revision-current')).toHaveTextContent('aktuell');
    expect(within(table).getByRole('button', { name: 'Fassung 2 ansehen' })).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Fassung 1 herunterladen' })).toBeInTheDocument();
  });
});

describe('the revision list, who', () => {
  it('names another person by the name the server gives, and says "eine andere Person" only without one', async () => {
    const revisions = [
      REVISION({ revision: 1, isCurrent: false, issuedBy: { type: 'user', id: 'u-2', name: 'Berta Beispiel' }, supersededAt: '2026-11-26T12:00:00.000Z', supersededBy: { type: 'user', id: 'u-3' }, supersededByRevision: 2 }),
      REVISION({ revision: 2, isCurrent: true, pdfFileId: 'file-2' }),
    ];
    mockApi(routes(DETAIL({ document: DOC({ revision: 2 }), revisions })));
    renderApp('/invoices/inv-1');
    const table = await screen.findByTestId('revisions');
    const first = within(table).getByText('1', { selector: 'th' }).closest('tr') as HTMLElement;
    expect(first).toHaveTextContent('Berta Beispiel');
    expect(first).toHaveTextContent('eine andere Person');
  });
});

describe('the revision list, an agent', () => {
  it('shows the client name of an agent, and "ein Agent" only without one', async () => {
    const revisions = [
      REVISION({ revision: 1, isCurrent: false, issuedBy: { type: 'agent', id: 'client-1', name: 'Claude Code' }, supersededAt: '2026-11-26T12:00:00.000Z', supersededBy: { type: 'agent', id: 'client-2' }, supersededByRevision: 2 }),
      REVISION({ revision: 2, isCurrent: true, pdfFileId: 'file-2' }),
    ];
    mockApi(routes(DETAIL({ document: DOC({ revision: 2 }), revisions })));
    renderApp('/invoices/inv-1');
    const table = await screen.findByTestId('revisions');
    const first = within(table).getByText('1', { selector: 'th' }).closest('tr') as HTMLElement;
    expect(first).toHaveTextContent('Agent Claude Code');
    expect(first).toHaveTextContent('ein Agent');
  });
});

describe('the policy setting', () => {
  const policyRoutes = (current: string, history: unknown[] = []) =>
    signedInRoutes({
      'POST /api/commands/organization_profile.get': () => ok({ current: null, history: [] }),
      'POST /api/commands/number_sequence.list': () => ok({ sequences: [], defaults: { invoice: { pattern: '{YYYY}-{seq:4}', reset: 'yearly' }, cancellation: { pattern: 'ST-{YYYY}-{seq:4}', reset: 'yearly' } } }),
      'POST /api/commands/invoice_policy.get': () => ok({ policy: current, isDefault: history.length === 0, history }),
    });

  it('shows the three policies with what each allows, marks the default and the one in force, and what is always logged', async () => {
    mockApi(policyRoutes('until_released'));
    renderApp('/settings/company');
    const section = await screen.findByTestId('invoice-policy');
    expect(await within(section).findAllByRole('radio')).toHaveLength(3);
    expect(within(section).getByTestId('policy-until_released')).toHaveTextContent('Standard');
    expect(within(section).getByTestId('policy-until_released')).toHaveTextContent('Gilt jetzt');
    expect(within(section).getByTestId('policy-strict')).toHaveTextContent('Stornorechnung');
    expect(within(section).getByTestId('policy-with_warning')).toHaveTextContent('Begründung');
    expect(within(section).getByTestId('policy-always-logged')).toHaveTextContent('Unabhängig von der Stufe protokolliert MARIE jede Änderung und jeden Download.');
    expect(within(section).getByTestId('policy-advice')).toHaveTextContent('keine Steuerberatung');
    expect(within(section).getByText('Noch nie geändert: es gilt die Standardeinstellung.')).toBeInTheDocument();
    expect(within(section).getByTestId('policy-save')).toBeDisabled();
  });

  it('changing it asks for confirmation first and sends the new policy only after it', async () => {
    const set: unknown[] = [];
    mockApi({
      ...policyRoutes('until_released'),
      'POST /api/commands/invoice_policy.set': (call) => (set.push(call.body), ok({ policy: 'strict', previousPolicy: 'until_released', changedAt: '2026-11-26T12:00:00.000Z', changedBy: { type: 'user', id: 'u-1' } })),
    });
    const user = userEvent.setup();
    renderApp('/settings/company');
    const section = await screen.findByTestId('invoice-policy');
    await within(section).findAllByRole('radio');
    await user.click(within(section).getByTestId('policy-strict').querySelector('input') as HTMLElement);
    await user.click(within(section).getByTestId('policy-save'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Die neue Stufe „Streng“ ersetzt „Bis zur Herausgabe“');
    expect(set).toEqual([]);
    await user.click(within(dialog).getByTestId('policy-confirm'));
    await waitFor(() => expect(set).toEqual([{ policy: 'strict' }]));
  });

  it('lists the history of changes with who, when, and from and to', async () => {
    mockApi(policyRoutes('strict', [{ policy: 'strict', previousPolicy: 'until_released', changedAt: '2026-11-26T12:00:00.000Z', changedBy: { type: 'user', id: 'u-1' } }]));
    renderApp('/settings/company');
    const history = await screen.findByTestId('policy-history');
    expect(history).toHaveTextContent('von „Bis zur Herausgabe“ zu „Streng“');
  });
});

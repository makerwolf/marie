import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import { describeError } from '../../i18n/errors';
import { createTranslator } from '../../i18n/translator';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { issueTarget } from './model';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const LINE = (overrides: Record<string, unknown> = {}) => ({
  position: 1, name: 'Beratung', description: null, quantity: '1', quantityMilli: 1000, unit: 'piece', unitPrice: 16_200, discountBp: null, discountAmount: null, accountId: 'a-inc', taxCodeKey: 'AT:vat.standard', rateBp: 2000,
  unitPriceNet: 16_200, discountNet: 0, net: 16_200, tax: 3240, gross: 19_440, ...overrides,
});
const TOTALS = { discountNet: 0, net: 16_200, tax: 3240, gross: 19_440, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 16_200, tax: 3240 }] };

const DOC = (overrides: Record<string, unknown> = {}) => ({
  id: 'inv-1', type: 'invoice', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 0, status: 'draft', reopened: false, overdue: false, expired: false, origin: 'marie',
  number: null, revision: 1, contactId: 'c-1', contactName: 'Muster GmbH', buyerAddress: null, issueDate: '2026-11-26', serviceFrom: '2026-11-26', serviceTo: '2026-11-26', dueDate: '2026-12-26', validUntil: null, currency: 'EUR',
  language: 'de-AT', priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null, totals: { discountNet: 0, net: 0, tax: 0, gross: 0, byRate: [] }, paidAmount: 0, openAmount: 0, lines: [], organizationSnapshot: null, contactSnapshot: null,
  taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: null, contentHash: null, embeddedXml: null, xmlSkippedReason: null, issuedAt: null, payments: [], links: [], createdAt: '', ...overrides,
});

const SUGGESTION = {
  suggestions: [{ taxCodeKey: 'AT:vat.standard', reason: { 'de-AT': 'Inlandsumsatz: 20 %.', en: 'Domestic supply: 20 %.' }, noteKeys: [], isDefault: true, source: { citation: 'UStG § 10', url: 'https://example.test', checkedOn: '2026-11-26', reviewedByTaxAdvisor: false } }],
  noSuggestionReason: null,
  allowedCodes: [{ key: 'AT:vat.standard', rateBp: 2000, category: 'taxable', labels: { 'de-AT': '20 % Normalsteuersatz', en: '20% standard rate' } }],
};
const VALIDATION = (issues: unknown[] = [], canIssue = true) => ({ issues, canIssue, requiredNotes: [], simplified: false, numberToBe: '2026-0002', embeddedXml: true, xmlSkippedReason: null });

const PLAN = (overrides: Record<string, unknown> = {}) => ({
  advances: [{ id: 'adv-1', number: '2026-0001', issueDate: '2026-10-01', status: 'paid', grossTotal: 12_000, receivedNet: 10_000, receivedTax: 2000, receivedGross: 12_000, hasDraftPayment: false }],
  deductions: [{ advanceInvoiceId: 'adv-1', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 10_000, tax: 2000, gross: 12_000 }],
  deductedAmount: 12_000, amountDue: 7440, problems: [], ...overrides,
});

const CANDIDATE = (overrides: Record<string, unknown> = {}) => ({
  id: 'adv-1', number: '2026-0001', origin: 'marie', issueDate: '2026-10-01', status: 'paid', currency: 'EUR', grossTotal: 12_000, receivedNet: 10_000, receivedTax: 2000, receivedGross: 12_000,
  receivedByRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 10_000, tax: 2000 }], hasDraftPayment: false, namedByThisFinal: true, ...overrides,
});

const editorRoutes = (draft: Record<string, unknown>, extra: Record<string, Handler> = {}, plan: unknown = null) =>
  signedInRoutes({
    'POST /api/commands/invoice.get': () => ok({ document: draft, issues: [], numberToBe: '2026-0002', advancePlan: plan }),
    'POST /api/commands/invoice.tax_suggestion': () => ok(SUGGESTION),
    'POST /api/commands/invoice.validate': () => ok(VALIDATION()),
    'POST /api/commands/contact.list': () => ok({ contacts: [], next: null }),
    'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', kind: 'company', isBusiness: true, name: 'Muster GmbH', addressLine1: 'Hauptstraße 1', addressLine2: null, postalCode: '1010', city: 'Wien', country: 'AT', vatId: null }, inUse: false }),
    'GET /api/invoices/inv-1/preview.pdf': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
    ...extra,
  });

describe('the kind in the draft editor', () => {
  it('offers the three kinds, and an advance invoice states its expected time of supply instead of a date of supply', async () => {
    const saved: Array<Record<string, unknown>> = [];
    mockApi(
      editorRoutes(DOC(), {
        'POST /api/commands/invoice.draft.update': (call) => {
          const body = call.body as Record<string, unknown>;
          saved.push(body);
          return ok(DOC({ kind: body['kind'], expectedSupply: body['noSupplyTimeAgreed'] === true ? 'none_agreed' : typeof body['serviceFrom'] === 'string' ? 'dated' : null, serviceFrom: body['serviceFrom'] ?? '2026-11-26', serviceTo: body['serviceTo'] ?? '2026-11-26' }));
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    const group = await screen.findByRole('group', { name: 'Art des Dokuments' });
    expect(within(group).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).labels?.[0]?.textContent)).toEqual(['Rechnung', 'Anzahlungsrechnung', 'Schlussrechnung']);
    expect(within(group).getByRole('radio', { name: 'Rechnung' })).toBeChecked();
    expect(screen.getByLabelText(/^Leistungsdatum/)).toBeInTheDocument();

    await user.click(within(group).getByRole('radio', { name: 'Anzahlungsrechnung' }));
    // The expected time of supply is a decision: the date field starts empty, nothing is defaulted.
    const supply = await screen.findByTestId('advance-supply');
    expect(within(supply).getByText('Voraussichtlicher Leistungszeitraum')).toBeInTheDocument();
    expect(within(supply).getByLabelText(/^Voraussichtlicher Leistungszeitpunkt/)).toHaveValue('');
    expect(screen.getByTestId('kind-hint')).toHaveTextContent('Sie fordern Geld an, bevor Sie leisten.');
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(saved.at(-1)).toMatchObject({ kind: 'advance', noSupplyTimeAgreed: false });
    expect(saved.at(-1)).not.toHaveProperty('serviceFrom');

    // "No time of supply agreed" is sent as the statement, with no dates (the server refuses both together).
    await user.click(within(supply).getByRole('checkbox', { name: 'Kein Leistungszeitpunkt vereinbart' }));
    expect(within(supply).queryByLabelText(/^Voraussichtlicher Leistungszeitpunkt/)).not.toBeInTheDocument();
    await waitFor(() => expect(saved.at(-1)).toMatchObject({ kind: 'advance', noSupplyTimeAgreed: true }), { timeout: 4000 });
    expect(saved.at(-1)).not.toHaveProperty('serviceFrom');
    expect(saved.at(-1)).not.toHaveProperty('serviceTo');

    // An expected date is sent as the service dates.
    await user.click(within(supply).getByRole('checkbox', { name: 'Kein Leistungszeitpunkt vereinbart' }));
    await user.type(within(supply).getByLabelText(/^Voraussichtlicher Leistungszeitpunkt/), '15.01.2027');
    await waitFor(() => expect(saved.at(-1)).toMatchObject({ kind: 'advance', serviceFrom: '2027-01-15', serviceTo: '2027-01-15', noSupplyTimeAgreed: false }), { timeout: 4000 });
  }, 20_000);

  it('cannot be changed once the invoice has a number (reopened), and says why', async () => {
    mockApi(
      editorRoutes(DOC({ status: 'issued', reopened: true, number: '2026-0001', kind: 'advance', expectedSupply: 'dated' }), {
        'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
      }),
    );
    renderApp('/invoices/inv-1');
    const group = await screen.findByRole('group', { name: 'Art des Dokuments' });
    for (const radio of within(group).getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(within(group).getByRole('radio', { name: 'Anzahlungsrechnung' })).toBeChecked();
    expect(screen.getByTestId('kind-hint')).toHaveTextContent('Die Art steht fest');
  });

  it('maps the new validation paths to the place they belong to', () => {
    expect(issueTarget('expectedSupply')).toEqual({ kind: 'field', id: 'invoice-serviceFrom' });
    expect(issueTarget('advance:2026-0001')).toEqual({ kind: 'field', id: 'invoice-advance' });
  });
});

describe('the final invoice in the draft editor', () => {
  const FINAL = (overrides: Record<string, unknown> = {}) => DOC({ kind: 'final', advanceInvoiceIds: ['adv-1'], lines: [LINE()], totals: TOTALS, ...overrides });

  it('lists the advance invoices of the customer with what was received and a hint where nothing was, and shows the deductions and the amount due as the server reports them', async () => {
    mockApi(
      editorRoutes(
        FINAL(),
        {
          'POST /api/commands/invoice.advance_candidates': () =>
            ok({
              candidates: [
                CANDIDATE(),
                CANDIDATE({ id: 'adv-2', number: '2026-0004', issueDate: '2026-10-15', receivedNet: 0, receivedTax: 0, receivedGross: 0, receivedByRate: [], namedByThisFinal: false, status: 'issued' }),
                CANDIDATE({ id: 'adv-3', number: '2026-0005', issueDate: '2026-10-20', hasDraftPayment: true, namedByThisFinal: false, status: 'partly_paid', receivedGross: 6000 }),
              ],
            }),
        },
        PLAN(),
      ),
    );
    renderApp('/invoices/inv-1');
    const section = await screen.findByTestId('advance-section');
    const items = await within(section).findAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(section).getByRole('checkbox', { name: /Anzahlungsrechnung 2026-0001 abrechnen/ })).toBeChecked();
    expect(within(section).getByRole('checkbox', { name: /Anzahlungsrechnung 2026-0004 abrechnen/ })).not.toBeChecked();
    expect(items[0]).toHaveTextContent('Betrag 120,00 € · eingegangen 120,00 €');
    expect(within(items[1] as HTMLElement).getByTestId('advance-hint-none')).toHaveTextContent('Darauf ist nichts eingegangen');
    expect(within(items[2] as HTMLElement).getByTestId('advance-hint-draft')).toHaveTextContent('Eine Zahlung dazu ist noch ein Entwurf');
    // The deductions and the amount due: the server's numbers, as text.
    const plan = await within(section).findByTestId('deduction-plan');
    await waitFor(() => expect(within(plan).queryByTestId('deduction-pending')).not.toBeInTheDocument());
    expect(within(plan).getByTestId('deduction-row')).toHaveTextContent('Anzahlungsrechnung 2026-0001, 20 %');
    expect(within(plan).getByTestId('deduction-row')).toHaveTextContent('Netto 100,00 €, Steuer 20,00 €');
    expect(within(plan).getByTestId('deducted-amount')).toHaveTextContent('120,00');
    expect(within(plan).getByTestId('amount-due')).toHaveTextContent('74,40');
  }, 15_000);

  it('saves the choice as the list of advance invoices of the final invoice', async () => {
    const saved: Array<Record<string, unknown>> = [];
    mockApi(
      editorRoutes(
        FINAL(),
        {
          'POST /api/commands/invoice.advance_candidates': () => ok({ candidates: [CANDIDATE(), CANDIDATE({ id: 'adv-2', number: '2026-0004', namedByThisFinal: false })] }),
          'POST /api/commands/invoice.draft.update': (call) => {
            saved.push(call.body as Record<string, unknown>);
            return ok(FINAL({ advanceInvoiceIds: (call.body as { advanceInvoiceIds: string[] }).advanceInvoiceIds }));
          },
        },
        PLAN(),
      ),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    await user.click(await screen.findByRole('checkbox', { name: /Anzahlungsrechnung 2026-0004 abrechnen/ }));
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(saved.at(-1)).toMatchObject({ kind: 'final', advanceInvoiceIds: ['adv-1', 'adv-2'] });
    expect(saved.at(-1)).not.toHaveProperty('noSupplyTimeAgreed');
  }, 15_000);

  it('says in plain words why the plan cannot be issued, with the server message as detail', async () => {
    mockApi(
      editorRoutes(
        FINAL(),
        { 'POST /api/commands/invoice.advance_candidates': () => ok({ candidates: [CANDIDATE()] }) },
        PLAN({ deductions: [], deductedAmount: 0, amountDue: 19_440, problems: [{ code: 'deduction_rate_not_in_lines', message: 'Advance invoice 2026-0001: taxed at 10 %, no line has that rate.', params: { advanceNumber: '2026-0001', rateBp: 1000 } }, { code: 'future_code', message: 'A problem this screen does not know.', params: {} }] }),
      ),
    );
    renderApp('/invoices/inv-1');
    const problems = await screen.findByTestId('plan-problems');
    expect(problems).toHaveTextContent('Auf der Anzahlungsrechnung 2026-0001 wurde mit 10 % Steuer abgerechnet');
    expect(problems).toHaveTextContent('Eine Änderung des Steuersatzes zwischen Anzahlung und Leistung kann MARIE nicht abrechnen.');
    expect(problems).toHaveTextContent('A problem this screen does not know.');
    expect(problems).toHaveTextContent('Meldung des Servers (englisch): Advance invoice 2026-0001: taxed at 10 %');
  });

  it('asks for a customer first, and says when the customer has no advance invoice', async () => {
    mockApi(editorRoutes(FINAL({ advanceInvoiceIds: [] }), { 'POST /api/commands/invoice.advance_candidates': () => ok({ candidates: [] }) }, PLAN({ advances: [], deductions: [], deductedAmount: 0, amountDue: 19_440, problems: [{ code: 'final_needs_advance_invoice', message: 'x', params: {} }] })));
    renderApp('/invoices/inv-1');
    expect(await screen.findByTestId('advance-none')).toHaveTextContent('Dieser Kunde hat keine Anzahlungsrechnung');
    expect(screen.getByText('Wählen Sie mindestens eine Anzahlungsrechnung.')).toBeInTheDocument();
  });

  it('shows the deductions and the new warning in the issue dialog, and sends the acknowledged warning with the issue', async () => {
    const issued: unknown[] = [];
    const warning = { id: 'AT:invoice.advance_not_paid@advance:2026-0004', severity: 'warning', path: 'advance:2026-0004', messageKey: 'AT:invoice.advance_not_paid', message: { 'de-AT': 'Auf die Anzahlungsrechnung 2026-0004 ist nichts eingegangen; sie wird mit der Schlussrechnung abgeschlossen, ohne dass etwas abgezogen wird.', en: 'Nothing was received on advance invoice 2026-0004; the final invoice settles it and takes nothing off.' }, source: null };
    mockApi(
      editorRoutes(
        FINAL({ advanceInvoiceIds: ['adv-1', 'adv-2'] }),
        {
          'POST /api/commands/invoice.advance_candidates': () => ok({ candidates: [CANDIDATE(), CANDIDATE({ id: 'adv-2', number: '2026-0004' })] }),
          'POST /api/commands/invoice.validate': () => ok(VALIDATION([warning])),
          'POST /api/commands/invoice.issue': (call) => {
            issued.push(call.body);
            return ok(FINAL({ status: 'partly_paid', number: '2026-0002' }));
          },
        },
        PLAN(),
      ),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    const open = await screen.findByTestId('open-issue');
    await waitFor(() => expect(open).toBeDisabled());
    await waitFor(() => expect(screen.getByTestId('issue-reason')).toHaveTextContent(/Hinweis wartet/));
    // The warning is acknowledged like any other, and its place is the list of advance invoices.
    const panel = document.getElementById('invoice-validation') as HTMLElement;
    expect(within(panel).getByText(/Auf die Anzahlungsrechnung 2026-0004 ist nichts eingegangen/)).toBeInTheDocument();
    await user.click(within(panel).getByRole('checkbox', { name: 'Zur Kenntnis genommen' }));
    await waitFor(() => expect(screen.getByTestId('open-issue')).toBeEnabled());
    await user.click(screen.getByTestId('open-issue'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('issue-kind')).toHaveTextContent('Schlussrechnung');
    const deductions = within(dialog).getByTestId('issue-deductions');
    await waitFor(() => expect(within(deductions).queryByTestId('deduction-pending')).not.toBeInTheDocument());
    expect(within(deductions).getByTestId('amount-due')).toHaveTextContent('74,40');
    expect(within(dialog).getByTestId('issue-acknowledged')).toHaveTextContent('Auf die Anzahlungsrechnung 2026-0004 ist nichts eingegangen');
    await user.click(within(dialog).getByRole('button', { name: 'Ausstellen als 2026-0002' }));
    await waitFor(() => expect(issued).toEqual([{ id: 'inv-1', acknowledgedWarnings: [warning.id] }]));
  }, 20_000);
});

describe('the issued advance invoice and final invoice', () => {
  const ISSUED = (overrides: Record<string, unknown> = {}) =>
    DOC({ status: 'issued', number: '2026-0001', issuedAt: '2026-11-30T10:00:00.000Z', pdfFileId: 'file-1', contentHash: 'abc', lines: [LINE()], totals: TOTALS, paidAmount: 0, openAmount: 19_440, amountDue: 19_440, ...overrides });
  const REVISION = {
    revision: 1, isCurrent: true, number: '2026-0001', issueDate: '2026-11-26', grossTotal: 19_440, issuedAt: '2026-11-30T10:00:00.000Z', issuedBy: { type: 'user', id: 'u-1' }, supersededAt: null, supersededBy: null,
    supersededByRevision: null, reason: null, policy: null, leftMarie: { left: false, at: null, kind: null }, pdfFileId: 'file-1', structuredFileId: null, contentHash: 'abc',
  };
  const detail = (document: Record<string, unknown>, reopen: Record<string, unknown> = { allowed: true, reasonCode: 'ok', requiresReason: false, warning: null }) => ({
    document, issues: [], numberToBe: null, policy: 'until_released', revisions: [REVISION], reopen, reopenEpisode: null, deliveries: [], advancePlan: null,
  });
  const routes = (body: Record<string, unknown>, extra: Record<string, Handler> = {}) =>
    signedInRoutes({
      'POST /api/commands/invoice.get': () => ok(body),
      'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
      'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
      'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Muster GmbH' }, inUse: true }),
      'GET /api/files/file-1': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
      ...extra,
    });

  it('an advance invoice shows its kind and expected time of supply, and can be paid like any invoice', async () => {
    mockApi(routes(detail(ISSUED({ kind: 'advance', expectedSupply: 'dated', serviceFrom: '2027-01-10', serviceTo: '2027-02-10' }))));
    renderApp('/invoices/inv-1');
    expect(await screen.findByTestId('advance-tag')).toHaveTextContent('Anzahlungsrechnung');
    expect(screen.getByTestId('expected-supply')).toHaveTextContent('Voraussichtliche Leistung');
    expect(screen.getByTestId('expected-supply')).toHaveTextContent('10.01.2027 – 10.02.2027');
    expect(screen.getByTestId('record-payment')).toBeInTheDocument();
    expect(screen.queryByTestId('settled-note')).not.toBeInTheDocument();
  });

  it('an advance invoice with no time of supply agreed says so', async () => {
    mockApi(routes(detail(ISSUED({ kind: 'advance', expectedSupply: 'none_agreed' }))));
    renderApp('/invoices/inv-1');
    expect(await screen.findByTestId('expected-supply')).toHaveTextContent('Kein Leistungszeitpunkt vereinbart');
  });

  it('a settled advance invoice links to its final invoice, offers no action the server refuses, and says why in one sentence', async () => {
    mockApi(routes(detail(ISSUED({ kind: 'advance', expectedSupply: 'dated', status: 'settled', paidAmount: 19_440, openAmount: 0, settledBy: { id: 'fin-1', number: '2026-0003' } }), { allowed: false, reasonCode: 'settled', requiresReason: false, warning: null })));
    renderApp('/invoices/inv-1');
    const note = await screen.findByTestId('settled-note');
    expect(note).toHaveTextContent('Diese Anzahlungsrechnung wurde mit der Schlussrechnung 2026-0003 abgerechnet.');
    expect(within(note).getByRole('link', { name: 'Schlussrechnung 2026-0003 öffnen' })).toHaveAttribute('href', '/invoices/fin-1');
    expect(screen.getByText('Abgerechnet', { selector: '.status' })).toBeInTheDocument();
    for (const id of ['record-payment', 'record-refund', 'cancel-invoice', 'reopen-invoice', 'reopen-why']) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    // What is still allowed: copying, sending, downloading.
    expect(screen.getByTestId('copy-invoice')).toBeInTheDocument();
    expect(screen.getByTestId('download-pdf')).toBeInTheDocument();
  });

  it('a final invoice shows the deduction block with links to the advance invoices, the total deducted and the amount due, and is paid against the amount due', async () => {
    mockApi(
      routes(
        detail(
          ISSUED({
            kind: 'final', status: 'issued', openAmount: 7440, amountDue: 7440, deductedAmount: 12_000,
            deductions: [{ advanceInvoiceId: 'adv-1', advanceNumber: '2026-0001', advanceIssueDate: '2026-10-01', rateBp: 2000, net: 10_000, tax: 2000, gross: 12_000 }],
          }),
        ),
        { 'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [] }) },
      ),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    expect(await screen.findByTestId('final-tag')).toHaveTextContent('Schlussrechnung');
    const block = screen.getByTestId('deductions');
    const row = within(block).getByTestId('deduction-row');
    expect(within(row).getByRole('link', { name: '2026-0001' })).toHaveAttribute('href', '/invoices/adv-1');
    expect(row).toHaveTextContent('Anzahlungsrechnung 2026-0001 vom 01.10.2026, 20 %');
    expect(row).toHaveTextContent('Netto 100,00 €, Steuer 20,00 €');
    expect(screen.getByTestId('issued-deducted')).toHaveTextContent('120,00');
    expect(screen.getByTestId('issued-amount-due')).toHaveTextContent('74,40');
    expect(screen.getByTestId('issued-open')).toHaveTextContent('74,40');
    // The payment is for what is due after the deduction.
    await user.click(screen.getByTestId('record-payment'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Betrag')).toHaveValue('74,40');
  });

  it('a final invoice covered by its advance payments is paid with no payment of its own, and says so', async () => {
    mockApi(
      routes(
        detail(
          ISSUED({
            kind: 'final', status: 'paid', openAmount: 0, amountDue: 0, deductedAmount: 19_440, payments: [],
            deductions: [{ advanceInvoiceId: 'adv-1', advanceNumber: '2026-0001', advanceIssueDate: '2026-10-01', rateBp: 2000, net: 16_200, tax: 3240, gross: 19_440 }],
          }),
        ),
      ),
    );
    renderApp('/invoices/inv-1');
    expect(await screen.findByText('Die Anzahlungen decken den ganzen Betrag; es war nichts mehr zu zahlen.')).toBeInTheDocument();
    expect(screen.queryByTestId('record-payment')).not.toBeInTheDocument();
  });
});

describe('the invoice list and the kinds', () => {
  const ROW = (overrides: Record<string, unknown> = {}) => ({ ...DOC({ status: 'issued', number: '2026-0001', openAmount: 19_440, lines: [LINE()], totals: TOTALS }), ...overrides });

  it('shows the kind of an advance or final invoice quietly in the row, and nothing for an ordinary invoice', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/invoice.list': () => ok({ documents: [ROW({ id: 'a', number: '2026-0001', kind: 'advance' }), ROW({ id: 'b', number: '2026-0002', kind: 'final' }), ROW({ id: 'c', number: '2026-0003' })], nextAfterId: null }),
      }),
    );
    renderApp('/invoices');
    const rows = await screen.findAllByRole('row');
    const find = (number: string) => rows.find((row) => row.textContent?.includes(number)) as HTMLElement;
    expect(within(find('2026-0001')).getByTestId('kind-marker')).toHaveTextContent('Anzahlungsrechnung');
    expect(within(find('2026-0002')).getByTestId('kind-marker')).toHaveTextContent('Schlussrechnung');
    expect(within(find('2026-0003')).queryByTestId('kind-marker')).not.toBeInTheDocument();
  });

  it('filters by kind and has a tab for settled advance invoices', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    mockApi(
      signedInRoutes({
        'POST /api/commands/invoice.list': (call) => {
          bodies.push(call.body as Record<string, unknown>);
          return ok({ documents: [], nextAfterId: null });
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/invoices');
    await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    expect(bodies[0]).not.toHaveProperty('kind');
    await user.click(await screen.findByRole('button', { name: /^Filter/u }));
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Art' }), 'Schlussrechnung');
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ kind: 'final', status: 'issued' }));
    const tab = screen.getByRole('tab', { name: 'Abgerechnet' });
    await user.click(tab);
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ kind: 'final', status: 'settled' }));
    expect(await screen.findByText('Keine abgerechneten Anzahlungsrechnungen')).toBeInTheDocument();
  });
});

describe('the new server error codes', () => {
  const de = createTranslator('de-AT');
  const en = createTranslator('en');
  const codes = ['advance_invoice_invalid', 'advance_taken', 'settled_by_final_invoice', 'deduction_rate_not_in_lines', 'deduction_exceeds_lines', 'advance_has_draft_payment', 'final_needs_advance_invoice', 'deduction_amount_too_large', 'advance_nothing_left', 'advance_deducted', 'advance_credit_held'];

  it('have a sentence in German and in English, and keep the server text as detail', () => {
    for (const code of codes) {
      const error = new ApiError(422, { reason: 'domain_error', message: `Server says ${code}.`, code } as never);
      const german = describeError(error, de);
      const english = describeError(error, en);
      expect(german.message, `de ${code}`).not.toContain('Server says');
      expect(english.message, `en ${code}`).not.toContain('Server says');
      expect(german.message).not.toBe(english.message);
      expect(german.detail).toContain(code);
    }
  });
});

const PART_CANDIDATE = (overrides: Record<string, unknown> = {}) =>
  CANDIDATE({ namedByThisFinal: false, leftNet: 8000, leftTax: 1600, leftGross: 9600, leftByRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 8000, tax: 1600 }], ...overrides });

describe('an ordinary invoice deducts advance invoices in parts (ADR-0047)', () => {
  const REGULAR = (overrides: Record<string, unknown> = {}) => DOC({ lines: [LINE()], totals: TOTALS, ...overrides });
  const PART_PLAN = () => PLAN({ deductions: [{ advanceInvoiceId: 'adv-1', taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 5000, tax: 1000, gross: 6000 }], deductedAmount: 6000, amountDue: 13_440 });

  it('offers what is left of each advance invoice, asks for an amount once one is chosen, and saves the choice with the amount (empty: all that is left)', async () => {
    const saved: Array<Record<string, unknown>> = [];
    mockApi(
      editorRoutes(
        REGULAR(),
        {
          'POST /api/commands/invoice.advance_candidates': (call) => {
            expect(call.body).toMatchObject({ contactId: 'c-1', finalId: 'inv-1', for: 'regular' });
            return ok({ candidates: [PART_CANDIDATE(), PART_CANDIDATE({ id: 'adv-2', number: '2026-0004', issueDate: '2026-10-15', leftGross: 3000, receivedGross: 3000 })] });
          },
          'POST /api/commands/invoice.draft.update': (call) => {
            saved.push(call.body as Record<string, unknown>);
            return ok(REGULAR({ advanceDeductions: (call.body as { advanceDeductions: unknown[] }).advanceDeductions.map((entry) => ({ amount: null, ...(entry as object) })) }));
          },
        },
        PART_PLAN(),
      ),
    );
    const user = userEvent.setup();
    renderApp('/invoices/inv-1');
    const section = await screen.findByTestId('part-deduction-section');
    expect(within(section).getByRole('heading', { name: 'Anzahlung abziehen' })).toBeInTheDocument();
    await waitFor(() => expect(within(section).getAllByTestId('part-left')).toHaveLength(2));
    expect(within(section).getAllByTestId('part-left')[0]).toHaveTextContent('Noch übrig 96,00 € · eingegangen 120,00 €');
    expect(within(section).queryByLabelText(/Abzuziehender Betrag/)).not.toBeInTheDocument();
    await user.click(within(section).getByRole('checkbox', { name: /Anzahlungsrechnung 2026-0001 abziehen/ }));
    const amount = await within(section).findByLabelText(/Abzuziehender Betrag aus Anzahlungsrechnung 2026-0001/);
    expect(amount).toHaveAccessibleDescription('Leer lassen: Es wird alles abgezogen, was von dieser Anzahlungsrechnung noch übrig ist.');
    await user.type(amount, '60');
    await waitFor(() => expect(saved.at(-1)?.['advanceDeductions']).toEqual([{ advanceInvoiceId: 'adv-1', amount: 6000 }]), { timeout: 4000 });
    expect(saved.at(-1)).toMatchObject({ kind: 'regular' });
    expect(saved.at(-1)).not.toHaveProperty('advanceInvoiceIds');
    await user.clear(amount);
    await waitFor(() => expect(saved.at(-1)?.['advanceDeductions']).toEqual([{ advanceInvoiceId: 'adv-1' }]), { timeout: 4000 });
    // The plan is the server's: the deductions and what is still due.
    const plan = await within(section).findByTestId('deduction-plan');
    await waitFor(() => expect(within(plan).queryByTestId('deduction-pending')).not.toBeInTheDocument());
    expect(within(plan).getByTestId('deducted-amount')).toHaveTextContent('60,00');
    expect(within(plan).getByTestId('amount-due')).toHaveTextContent('134,40');
  }, 20_000);

  it('is not shown when the customer has no advance invoice with something left', async () => {
    mockApi(editorRoutes(REGULAR(), { 'POST /api/commands/invoice.advance_candidates': () => ok({ candidates: [] }) }));
    renderApp('/invoices/inv-1');
    await screen.findByRole('group', { name: 'Art des Dokuments' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByTestId('part-deduction-section')).not.toBeInTheDocument();
  });

  it('hides the choice and says why while a discount on the whole document is set', async () => {
    mockApi(editorRoutes(REGULAR({ discount: { percentBp: 1000 } }), { 'POST /api/commands/invoice.advance_candidates': () => ok({ candidates: [PART_CANDIDATE()] }) }));
    renderApp('/invoices/inv-1');
    expect(await screen.findByTestId('part-deduction-discount-note')).toHaveTextContent('Zusammen mit einem Rabatt auf das ganze Dokument lässt sich keine Anzahlung abziehen');
    expect(screen.queryByTestId('part-candidates')).not.toBeInTheDocument();
  });

  it('says in plain words that the amount is more than is left, and that nothing is left', async () => {
    mockApi(
      editorRoutes(
        REGULAR({ advanceDeductions: [{ advanceInvoiceId: 'adv-1', amount: 20_000 }] }),
        { 'POST /api/commands/invoice.advance_candidates': () => ok({ candidates: [PART_CANDIDATE()] }) },
        PLAN({
          deductions: [], deductedAmount: 0, amountDue: 19_440,
          problems: [
            { code: 'deduction_amount_too_large', message: 'Advance invoice 2026-0001: too much.', params: { advanceNumber: '2026-0001' } },
            { code: 'advance_nothing_left', message: 'Advance invoice 2026-0004: nothing left.', params: { advanceNumber: '2026-0004' } },
          ],
        }),
      ),
    );
    renderApp('/invoices/inv-1');
    const problems = await screen.findByTestId('plan-problems');
    expect(problems).toHaveTextContent('Von der Anzahlungsrechnung 2026-0001 ist weniger übrig, als Sie abziehen möchten');
    expect(problems).toHaveTextContent('Von der Anzahlungsrechnung 2026-0004 ist nichts mehr übrig');
  });
});

describe('the issued ordinary invoice with deductions and the advance invoice it deducts from', () => {
  const ISSUED = (overrides: Record<string, unknown> = {}) =>
    DOC({ status: 'issued', number: '2026-0010', issuedAt: '2026-11-30T10:00:00.000Z', pdfFileId: 'file-1', contentHash: 'abc', lines: [LINE()], totals: TOTALS, paidAmount: 0, openAmount: 19_440, amountDue: 19_440, ...overrides });
  const REVISION = {
    revision: 1, isCurrent: true, number: '2026-0010', issueDate: '2026-11-26', grossTotal: 19_440, issuedAt: '2026-11-30T10:00:00.000Z', issuedBy: { type: 'user', id: 'u-1' }, supersededAt: null, supersededBy: null,
    supersededByRevision: null, reason: null, policy: null, leftMarie: { left: false, at: null, kind: null }, pdfFileId: 'file-1', structuredFileId: null, contentHash: 'abc',
  };
  const detail = (document: Record<string, unknown>) => ({ document, issues: [], numberToBe: null, policy: 'until_released', revisions: [REVISION], reopen: { allowed: true, reasonCode: 'ok', requiresReason: false, warning: null }, reopenEpisode: null, deliveries: [], advancePlan: null });
  const routes = (body: Record<string, unknown>) =>
    signedInRoutes({
      'POST /api/commands/invoice.get': () => ok(body),
      'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
      'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
      'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Muster GmbH' }, inUse: true }),
      'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [] }),
      'GET /api/files/file-1': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
    });

  it('shows the block of deductions and what is still due, as a final invoice does, under the title of an ordinary invoice', async () => {
    mockApi(
      routes(
        detail(
          ISSUED({
            advanceDeductions: [{ advanceInvoiceId: 'adv-1', amount: 6000 }], deductedAmount: 6000, amountDue: 13_440, openAmount: 13_440,
            deductions: [{ advanceInvoiceId: 'adv-1', advanceNumber: '2026-0001', advanceIssueDate: '2026-10-01', rateBp: 2000, net: 5000, tax: 1000, gross: 6000 }],
          }),
        ),
      ),
    );
    renderApp('/invoices/inv-1');
    const block = await screen.findByTestId('deductions');
    expect(within(block).getByTestId('deduction-row')).toHaveTextContent('Anzahlungsrechnung 2026-0001 vom 01.10.2026, 20 %');
    expect(screen.getByTestId('issued-deducted')).toHaveTextContent('60,00');
    expect(screen.getByTestId('issued-amount-due')).toHaveTextContent('134,40');
    expect(screen.queryByTestId('final-tag')).not.toBeInTheDocument();
  });

  it('an ordinary invoice without deductions shows no block', async () => {
    mockApi(routes(detail(ISSUED())));
    renderApp('/invoices/inv-1');
    await screen.findByTestId('issued-gross');
    expect(screen.queryByTestId('deductions')).not.toBeInTheDocument();
    expect(screen.queryByTestId('issued-amount-due')).not.toBeInTheDocument();
  });

  it('an advance invoice lists the invoices that deducted from it, linked, and what is left', async () => {
    mockApi(
      routes(
        detail(
          ISSUED({
            kind: 'advance', expectedSupply: 'none_agreed', status: 'paid', paidAmount: 12_000, openAmount: 0,
            creditLeft: { net: 2500, tax: 500, gross: 3000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 2500, tax: 500 }] },
            deductedBy: [{ documentId: 'inv-7', number: '2026-0007', gross: 6000 }, { documentId: 'inv-8', number: '2026-0008', gross: 3000 }],
          }),
        ),
      ),
    );
    renderApp('/invoices/inv-1');
    const block = await screen.findByTestId('deducted-by');
    const rows = within(block).getAllByTestId('deducted-by-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'Rechnung 2026-0007' })).toHaveAttribute('href', '/invoices/inv-7');
    expect(rows[0]).toHaveTextContent('60,00');
    expect(within(block).getByTestId('credit-left')).toHaveTextContent('30,00');
    expect(within(block).getByRole('heading', { name: 'Davon abgezogen' })).toBeInTheDocument();
  });
});

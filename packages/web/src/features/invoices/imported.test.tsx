import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { de } from '../../i18n/messages-de';
import { en } from '../../i18n/messages-en';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

/** An invoice that another system issued: origin import, no snapshot, the address as printed, the original PDF. */
const DOC = (overrides: Record<string, unknown> = {}) => ({
  id: 'inv-9', type: 'invoice', status: 'issued', origin: 'import', kind: 'regular', expectedSupply: null, advanceInvoiceIds: [], advanceDeductions: [], creditLeft: null, deductedBy: [], settledBy: null, deductions: [], deductedAmount: 0, amountDue: 12_000, reopened: false, overdue: false, expired: false, number: 'RE-2026-0042', revision: 1, contactId: 'c-1', contactName: 'Muster GmbH',
  buyerAddress: 'Muster Handels GmbH\nBeispielgasse 3\n1010 Wien', issueDate: '2026-03-02', serviceFrom: '2026-03-01', serviceTo: '2026-03-01', dueDate: '2026-03-16', validUntil: null, currency: 'EUR', language: 'de-AT',
  priceMode: 'net', headerText: null, footerText: null, paymentTerms: null, discount: null,
  totals: { discountNet: 0, net: 10_000, tax: 2000, gross: 12_000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: 10_000, tax: 2000 }] }, paidAmount: 0, openAmount: 12_000,
  lines: [{ position: 1, name: 'Fotoshooting', description: null, quantity: '1', quantityMilli: 1000, unit: 'piece', unitPrice: 10_000, discountBp: null, discountAmount: null, accountId: 'a-1', taxCodeKey: 'AT:vat.standard', rateBp: 2000, unitPriceNet: 10_000, discountNet: 0, net: 10_000, tax: 2000, gross: 12_000 }],
  organizationSnapshot: null, contactSnapshot: null, taxProfileSnapshot: null, legalNotes: null, acknowledgedWarnings: null, pdfFileId: 'file-9', contentHash: 'abc', embeddedXml: null, xmlSkippedReason: null,
  issuedAt: '2026-11-30T10:00:00.000Z', payments: [], links: [], createdAt: '', ...overrides,
});

const REVISION = {
  revision: 1, isCurrent: true, number: 'RE-2026-0042', issueDate: '2026-03-02', grossTotal: 12_000, issuedAt: '2026-11-30T10:00:00.000Z', issuedBy: { type: 'user', id: 'u-1' }, supersededAt: null, supersededBy: null,
  supersededByRevision: null, reason: null, policy: null, leftMarie: { left: false, at: null, kind: null }, pdfFileId: 'file-9', structuredFileId: null, contentHash: 'abc',
};

const DETAIL = (document: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
  document, issues: [], numberToBe: null, policy: 'until_released', revisions: [REVISION],
  reopen: { allowed: false, reasonCode: 'imported', requiresReason: false, warning: null }, reopenEpisode: null, deliveries: [], ...overrides,
});

const routes = (detail: Record<string, unknown>, extra: Record<string, Handler> = {}) =>
  signedInRoutes({
    'POST /api/commands/invoice.get': () => ok(detail),
    'POST /api/commands/invoice.history': () => ok({ events: [], nextBeforeSeq: null }),
    'POST /api/commands/file_access.list': () => ok({ entries: [], nextBeforeId: null }),
    'POST /api/commands/contact.get': () => ok({ contact: { id: 'c-1', name: 'Muster GmbH' }, inUse: true }),
    'GET /api/files/file-9': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no pdf in tests' } } }),
    ...extra,
  });

describe('an invoice that another system issued', () => {
  it('says that it was issued elsewhere and that the PDF is the original, and does not offer to reopen it', async () => {
    mockApi(routes(DETAIL(DOC())));
    renderApp('/invoices/inv-9');
    const note = await screen.findByTestId('imported-note');
    expect(note).toHaveTextContent('Diese Rechnung wurde in einem anderen System ausgestellt. Das PDF ist das Original');
    expect(note).toHaveTextContent('Eine neue Fassung druckt MARIE nicht.');
    expect(screen.queryByTestId('reopen-invoice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reopen-why')).not.toBeInTheDocument();
    // what is allowed is offered: payment, cancelling, copying; the original can be downloaded; the revision list of MARIE's own versions is not shown
    expect(screen.getByTestId('record-payment')).toBeInTheDocument();
    expect(screen.getByTestId('cancel-invoice')).toBeInTheDocument();
    expect(screen.getByTestId('copy-invoice')).toBeInTheDocument();
    expect(screen.getByTestId('download-pdf')).toBeInTheDocument();
    expect(screen.queryByTestId('revisions')).not.toBeInTheDocument();
    expect(screen.getByText('Original des anderen Systems, ohne E-Rechnungs-Daten von MARIE.')).toBeInTheDocument();
    expect(screen.queryByTestId('download-hint')).not.toBeInTheDocument();
  });

  it('shows the address the way it was printed, next to the contact it is linked to', async () => {
    mockApi(routes(DETAIL(DOC())));
    renderApp('/invoices/inv-9');
    const address = await screen.findByTestId('buyer-address');
    expect(address).toHaveTextContent('Anschrift, wie auf der Rechnung gedruckt:');
    expect(address.textContent).toContain('Muster Handels GmbH');
    expect(address.textContent).toContain('Beispielgasse 3');
    expect(screen.getByRole('link', { name: 'Muster GmbH' })).toHaveAttribute('href', '/contacts/c-1');
  });

  it('without a contact it shows the printed address and says why a cancellation document is not possible; nothing that needs a contact is offered', async () => {
    mockApi(routes(DETAIL(DOC({ contactId: null, contactName: 'Muster Handels GmbH' }))));
    renderApp('/invoices/inv-9');
    expect(await screen.findByTestId('imported-no-contact')).toHaveTextContent('Es ist kein Kontakt verknüpft. Deshalb kann MARIE dazu keinen Stornobeleg ausstellen.');
    expect(screen.getByTestId('buyer-address').textContent).toContain('Beispielgasse 3');
    expect(screen.queryByRole('link', { name: 'Muster Handels GmbH' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('cancel-invoice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('copy-invoice')).not.toBeInTheDocument();
    expect(screen.getByTestId('record-payment')).toBeInTheDocument();
  });

  it('without its PDF it says so; there is nothing to send or download', async () => {
    mockApi(routes(DETAIL(DOC({ pdfFileId: null, contentHash: null }), { revisions: [] })));
    renderApp('/invoices/inv-9');
    expect(await screen.findByTestId('imported-note')).toHaveTextContent('Das Original-PDF liegt nicht in MARIE');
    expect(screen.queryByTestId('download-pdf')).not.toBeInTheDocument();
    expect(screen.getByText('Zu dieser Rechnung gibt es kein gespeichertes PDF.')).toBeInTheDocument();
  });

  it('is paid like any invoice: the record-payment dialog is offered, with the open amount of the invoice', async () => {
    mockApi(routes(DETAIL(DOC({ paidAmount: 4000, openAmount: 8000, status: 'partly_paid' })), { 'POST /api/commands/bank_account.list': () => ok({ bankAccounts: [] }) }));
    const user = userEvent.setup();
    renderApp('/invoices/inv-9');
    await user.click(await screen.findByTestId('record-payment'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Weiter zur Vorschau' })).toBeInTheDocument();
  });

  it('is marked in the list, which keeps working', async () => {
    mockApi(
      signedInRoutes({
        'POST /api/commands/invoice.list': () => ok({ documents: [DOC(), DOC({ id: 'inv-1', origin: 'marie', number: '2026-0001' })], nextAfterId: null }),
      }),
    );
    renderApp('/invoices');
    const rows = await screen.findAllByRole('row');
    const imported = rows.find((row) => row.textContent?.includes('RE-2026-0042')) as HTMLElement;
    expect(within(imported).getByTestId('imported-marker')).toHaveTextContent('übernommen');
    const own = rows.find((row) => row.textContent?.includes('2026-0001') && !row.textContent.includes('RE-2026')) as HTMLElement;
    expect(within(own).queryByTestId('imported-marker')).not.toBeInTheDocument();
  });

  it('says that it was an advance invoice in the other system', async () => {
    mockApi(routes(DETAIL(DOC({ kind: 'advance' }))));
    renderApp('/invoices/inv-9');
    expect(await screen.findByTestId('advance-tag')).toHaveTextContent('Anzahlungsrechnung');
    expect(screen.getByTestId('imported-advance')).toHaveTextContent('Im anderen System war das eine Anzahlungsrechnung.');
    // payment and cancelling work as for any invoice
    expect(screen.getByTestId('record-payment')).toBeInTheDocument();
    expect(screen.getByTestId('cancel-invoice')).toBeInTheDocument();
  });

  it('shows no advance-invoice marker on an ordinary imported invoice', async () => {
    mockApi(routes(DETAIL(DOC())));
    renderApp('/invoices/inv-9');
    await screen.findByTestId('imported-note');
    expect(screen.queryByTestId('advance-tag')).not.toBeInTheDocument();
    expect(screen.queryByTestId('imported-advance')).not.toBeInTheDocument();
  });

  it('shows an imported cancellation document as issued elsewhere, with the original PDF and nothing that is refused: no payment, no cancelling, no copy, no reopening', async () => {
    const cancellation = DOC({
      id: 'st-9', type: 'cancellation', number: 'GS-2026-0007', status: 'issued', dueDate: null, paidAmount: 0, openAmount: 0, pdfFileId: 'file-9',
      totals: { discountNet: 0, net: -10_000, tax: -2000, gross: -12_000, byRate: [{ taxCodeKey: 'AT:vat.standard', rateBp: 2000, net: -10_000, tax: -2000 }] },
      links: [{ fromDocumentId: 'st-9', toDocumentId: 'inv-9', relation: 'cancels', fromNumber: 'GS-2026-0007', toNumber: 'RE-2026-0042' }],
    });
    mockApi(routes(DETAIL(cancellation)));
    renderApp('/invoices/st-9');
    const note = await screen.findByTestId('imported-note');
    expect(note).toHaveTextContent('Dieser Stornobeleg wurde in einem anderen System ausgestellt. Das PDF ist das Original');
    expect(screen.getByText('Das ist ein Stornobeleg')).toBeInTheDocument();
    expect(screen.getByText(/Beträge und Nummer sind die des anderen Systems/)).toBeInTheDocument();
    expect(screen.queryByTestId('imported-no-contact')).not.toBeInTheDocument();
    for (const id of ['record-payment', 'record-refund', 'cancel-invoice', 'copy-invoice', 'reopen-invoice']) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    expect(screen.getByTestId('download-pdf')).toBeInTheDocument();
  });

  it('shows an imported invoice that was cancelled there as cancelled, with no payment and no second cancellation offered', async () => {
    const cancelled = DOC({ status: 'cancelled', openAmount: 0, kind: 'advance', links: [{ fromDocumentId: 'st-9', toDocumentId: 'inv-9', relation: 'cancels', fromNumber: 'GS-2026-0007', toNumber: 'RE-2026-0042' }] });
    mockApi(routes(DETAIL(cancelled)));
    renderApp('/invoices/inv-9');
    expect(await screen.findByTestId('imported-note')).toHaveTextContent('in einem anderen System ausgestellt und dort storniert');
    expect(screen.getByText('Diese Rechnung ist storniert')).toBeInTheDocument();
    for (const id of ['record-payment', 'cancel-invoice', 'reopen-invoice']) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    expect(screen.getByTestId('advance-tag')).toBeInTheDocument();
  });

  it('has its words in both languages', () => {
    for (const key of ['invoice.imported.advance', 'invoice.imported.advanceTag', 'invoice.imported.bodyCancelled', 'invoice.imported.bodyCancellation', 'invoice.imported.bodyCancellationNoPdf', 'invoice.imported.cancellationLinks', 'invoice.imported.title', 'invoice.imported.body', 'invoice.imported.bodyNoPdf', 'invoice.imported.noContact', 'invoice.imported.address', 'invoice.imported.noXml', 'invoices.imported.short', 'reopen.no.imported'] as const) {
      expect(de[key], key).toBeTruthy();
      expect(en[key], key).toBeTruthy();
    }
    expect(en['invoice.imported.body']).toContain('issued in another system');
    expect(en['reopen.no.imported']).toContain('cannot print a new version');
  });
});

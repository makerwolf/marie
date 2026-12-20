/** One file with several documents on the review page (ADR-0066): the notice of the first reading, the dialog "Beleg teilen", the pages of a range. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { holdersOf } from './useUploadQueue';

vi.mock('./viewer/pdf', () => ({ openPdf: vi.fn() }));
import { openPdf } from './viewer/pdf';

const PAGES = { value: 3 };
beforeEach(() => {
  PAGES.value = 3;
  const page = { rotate: 0, getViewport: () => ({ width: 100, height: 140 }), render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }) };
  vi.mocked(openPdf).mockImplementation(async () => ({ doc: { numPages: PAGES.value, getPage: vi.fn().mockResolvedValue(page) }, destroy: vi.fn().mockResolvedValue(undefined) }) as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const file = (extra: Record<string, unknown> = {}) => ({
  id: 'f-1', sha256: 'f-1', size: 3, mimeType: 'application/pdf', originalName: 'bestellung.pdf', source: 'upload', retainUntil: '2034-01-01', createdAt: '2026-11-01T10:00:00.000Z', role: 'page', addedLate: false, addedAt: null, pageFrom: null, pageTo: null, ...extra,
});
const DERIVED = {
  lines: [], sums: { net: 0, tax: 0, gross: 0 }, totals: { net: 0, tax: 0, gross: 0 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true,
};
const run = (documentRanges?: { pageFrom: number; pageTo: number }[]) => ({
  method: 'rules', outcome: 'applied', provider: null, model: null, modelDigest: null, providerHost: null, tokens: null, pipelineVersion: 'p', durationMs: 1, problems: [], fields: [], fileIds: ['f-1'], createdAt: '2026-11-02T10:00:00Z',
  ...(documentRanges !== undefined && { documentRanges }),
});
const RECEIPT = {
  id: 'r-7', origin: 'capture', kind: 'invoice', direction: 'expense', status: 'inbox', supplierName: null, supplierVatId: null, documentNumber: null, issueDate: null, serviceDateFrom: null, serviceDateTo: null, dueDate: null,
  currency: null, netTotal: null, taxTotal: null, grossTotal: null, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '2026-11-02T10:00:00Z', createdBy: { type: 'user', id: 'u-1' },
  journalEntryId: null, fx: null, files: [file()], mergedInto: null, unreadPages: 0, entries: [], checks: [], series: null, lines: [], extraction: run([{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }]),
  extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
};
const PROPOSED = [{ pageFrom: 1, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }];
const SPLIT = { receipt: { ...RECEIPT, extraction: null }, newReceipts: [{ id: 'r-8', pageFrom: 3, pageTo: 3 }] };

const routes = (receipt: unknown = RECEIPT, extra: Record<string, unknown> = {}) =>
  signedInRoutes({
    'POST /api/commands/receipt.get': () => ok(receipt),
    'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
    'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
    'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
    'POST /api/commands/overview.get': () => ok({}),
    'GET /api/files/f-1': () => ok({}),
    'GET /api/auth/session': () => ok(sessionView({ scopes: [...sessionView().scopes, 'files:read'] })),
    ...(extra as Record<string, never>),
  });

describe('the notice of a file with several documents', () => {
  it('names the count and the pages, and splits as proposed with the proposed ranges', async () => {
    const user = userEvent.setup();
    const mock = mockApi(routes(RECEIPT, { 'POST /api/commands/receipt.split': () => ok(SPLIT) }));
    renderApp('/receipts/r-7');
    const notice = await screen.findByTestId('several-documents');
    expect(screen.getByText('Diese Datei enthält vermutlich 2 Rechnungen')).toBeInTheDocument();
    expect(notice).toHaveTextContent('Seiten 1–2, Seite 3');
    await user.click(within(notice).getByTestId('split-accept'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.split')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt.split')[0]?.body).toEqual({ receiptId: 'r-7', fileId: 'f-1', ranges: PROPOSED });
  });

  it('reads the file as one document on request', async () => {
    const user = userEvent.setup();
    const mock = mockApi(routes(RECEIPT, { 'POST /api/commands/receipt.extract': () => ok({ ...RECEIPT, extraction: run() }) }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('split-as-one'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.extract')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt.extract')[0]?.body).toEqual({ id: 'r-7', asOneDocument: true });
  });

  it('is not there without a proposal', async () => {
    mockApi(routes({ ...RECEIPT, extraction: run() }));
    renderApp('/receipts/r-7');
    await screen.findByTestId('split-receipt');
    expect(screen.queryByTestId('several-documents')).not.toBeInTheDocument();
  });
});

describe('the dialog "Beleg teilen"', () => {
  it('starts from the proposal, lets a cut be set and taken away and sends the ranges', async () => {
    const user = userEvent.setup();
    const mock = mockApi(routes(RECEIPT, { 'POST /api/commands/receipt.split': () => ok(SPLIT) }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('split-look'));
    const dialog = await screen.findByTestId('split-dialog');
    expect(await within(dialog).findAllByTestId('split-page')).toHaveLength(3);
    const between = (a: number) => within(dialog).getByRole('button', { name: `Zwischen Seite ${a} und Seite ${a + 1} trennen` });
    expect(between(2)).toHaveAttribute('aria-pressed', 'true');
    expect(between(1)).toHaveAttribute('aria-pressed', 'false');
    expect(within(dialog).getByTestId('split-summary')).toHaveTextContent('Es entstehen 2 Belege: Seiten 1–2, Seite 3.');
    expect(within(dialog).getByTestId('split-summary')).toHaveTextContent('Was Sie bei diesem Beleg schon eingetragen haben, wird dabei ersetzt.');
    // The cut taken away: nothing to split.
    await user.click(between(2));
    expect(screen.getByTestId('split-submit')).toBeDisabled();
    expect(within(dialog).getByTestId('split-summary')).toHaveTextContent('kein neuer Beleg');
    // Two cuts: three receipts.
    await user.click(between(1));
    await user.click(between(2));
    expect(within(dialog).getByTestId('split-summary')).toHaveTextContent('Es entstehen 3 Belege: Seite 1, Seite 2, Seite 3.');
    await user.click(screen.getByTestId('split-submit'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.split')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt.split')[0]?.body).toEqual({ receiptId: 'r-7', fileId: 'f-1', ranges: [{ pageFrom: 1, pageTo: 1 }, { pageFrom: 2, pageTo: 2 }, { pageFrom: 3, pageTo: 3 }] });
    // Afterwards the new receipt is named and linked.
    const link = await within(dialog).findByRole('link', { name: 'Beleg mit Seite 3 öffnen' });
    expect(link).toHaveAttribute('href', '/receipts/r-8');
    expect(await screen.findByTestId('split-continue')).toBeInTheDocument();
  });

  it('leaves a page out: the rest is one smaller range', async () => {
    const user = userEvent.setup();
    const mock = mockApi(routes(RECEIPT, { 'POST /api/commands/receipt.split': () => ok({ receipt: RECEIPT, newReceipts: [] }) }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('split-look'));
    const dialog = await screen.findByTestId('split-dialog');
    await within(dialog).findAllByTestId('split-page');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Seite 3 gehört zu keinem Beleg' }));
    expect(within(dialog).getAllByTestId('split-belongs').map((node) => node.textContent)).toEqual(['Beleg 1', 'Beleg 1', 'Kein Beleg']);
    await user.click(screen.getByTestId('split-submit'));
    await waitFor(() => expect(mock.callsTo('POST /api/commands/receipt.split')).toHaveLength(1));
    expect(mock.callsTo('POST /api/commands/receipt.split')[0]?.body.ranges).toEqual([{ pageFrom: 1, pageTo: 2 }]);
  });

  it('is reachable for a PDF without a proposal, with every page one document', async () => {
    const user = userEvent.setup();
    mockApi(routes({ ...RECEIPT, extraction: run() }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('split-receipt'));
    const dialog = await screen.findByTestId('split-dialog');
    expect(await within(dialog).findAllByTestId('split-page')).toHaveLength(3);
    expect(screen.getByTestId('split-submit')).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Zwischen Seite 1 und Seite 2 trennen' }));
    expect(screen.getByTestId('split-submit')).toBeEnabled();
  });

  it('says so when the file has only one page', async () => {
    PAGES.value = 1;
    const user = userEvent.setup();
    mockApi(routes({ ...RECEIPT, extraction: run() }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('split-receipt'));
    expect(await screen.findByText('Die Datei hat nur eine Seite. Es gibt nichts zu teilen.')).toBeInTheDocument();
  });

  it('shows the sentence of a refusal', async () => {
    const user = userEvent.setup();
    mockApi(routes(RECEIPT, { 'POST /api/commands/receipt.split': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'taken', code: 'file_pages_taken' } } }) }));
    renderApp('/receipts/r-7');
    await user.click(await screen.findByTestId('split-accept'));
    expect(await screen.findByText('Ein anderer Beleg hat einen Teil dieser Seiten schon. Vergeben Sie jede Seite nur einmal.')).toBeInTheDocument();
  });
});

describe('the pages of a range', () => {
  it('shows only the pages of the range, says "Seiten 3–4 von 7" and calls the download the whole file', async () => {
    PAGES.value = 7;
    mockApi(routes({ ...RECEIPT, extraction: run(), files: [file({ pageFrom: 3, pageTo: 4 })] }));
    renderApp('/receipts/r-7');
    const note = await screen.findByTestId('range-note');
    await waitFor(() => expect(note).toHaveTextContent('Seiten 3–4 von 7'));
    expect(note).toHaveTextContent('Herunterladen gibt die ganze Datei.');
    expect(await screen.findByText('Seite 1 von 2')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Ganze Datei herunterladen' }).length).toBeGreaterThan(0);
  });
});

describe('the upload list', () => {
  it('names every receipt that holds a stored file', () => {
    expect(holdersOf({ duplicateOfAll: ['r-1', 'r-2'] } as never)).toEqual({ receiptIds: ['r-1', 'r-2'] });
    expect(holdersOf({ duplicateOfAll: ['r-1'] } as never)).toEqual({});
    expect(holdersOf({} as never)).toEqual({});
  });
});

import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const receipt = (status: string, entries: unknown[]) => ({
  id: 'r-1', origin: 'capture', kind: 'invoice', direction: 'expense', status, supplierName: 'Zwirbel GmbH', supplierVatId: null, documentNumber: null, issueDate: null, serviceDateFrom: null, serviceDateTo: null,
  dueDate: null, currency: null, netTotal: null, taxTotal: null, grossTotal: null, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '2026-12-02T10:00:00Z',
  createdBy: { type: 'user', id: 'u-1' }, journalEntryId: null, fx: null, files: [], entries, checks: [], lines: [], extraction: null,
  extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
});

const routesFor = (detail: unknown) =>
  signedInRoutes({
    'POST /api/commands/receipt.get': () => ok(detail),
    'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
    'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
    'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
  });

describe('review page of a receipt whose booking was reversed', () => {
  it('says when the booking was reversed and links the reversal', async () => {
    mockApi(
      routesFor(
        receipt('ready', [
          { id: 'e-1', entryDate: '2026-11-03', status: 'posted', sequenceNo: 4, reversesEntryId: null },
          { id: 'e-2', entryDate: '2026-11-03', status: 'posted', sequenceNo: 5, reversesEntryId: 'e-1' },
        ]),
      ),
    );
    renderApp('/receipts/r-1');
    const note = await screen.findByTestId('receipt-reversed');
    expect(note).toHaveTextContent('Die Buchung dieses Belegs wurde am 03.11.2026 storniert.');
    expect(screen.getByRole('link', { name: 'Storno ansehen' })).toHaveAttribute('href', '/journal/e-2');
    // The list marks the original, not the reversal.
    const marks = screen.getAllByTestId('entry-reversed');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent('storniert am 03.11.2026');
    expect(marks[0]?.closest('li')).toHaveTextContent('Buchung 4');
  });

  it('shows no such note for a receipt that was never booked', async () => {
    mockApi(routesFor(receipt('ready', [])));
    renderApp('/receipts/r-1');
    await screen.findByDisplayValue('Zwirbel GmbH');
    expect(screen.queryByTestId('receipt-reversed')).toBeNull();
  });
});

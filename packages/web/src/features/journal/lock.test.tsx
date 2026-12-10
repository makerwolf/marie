import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes, type Handler } from '../../test/mockApi';
import { renderApp } from '../../test/render';
import { locksOf, periodRefOf } from './lock';

afterEach(() => vi.unstubAllGlobals());

const filing = (id: string, kind: 'month' | 'quarter', from: string, to: string, status: 'submitted' | 'prepared' | 'superseded' = 'submitted', origin: 'marie' | 'external' = 'marie') => ({
  id, formKey: 'AT:U30', formVersion: '2026', period: { kind, from, to }, status, origin, note: null, withdrawnReason: null, preparedAt: '2026-04-02T08:00:00Z', preparedBy: { type: 'user', id: 'u' },
  submittedOn: '2026-04-12', markedSubmittedAt: null, markedSubmittedBy: null, submissionReference: null, supersededAt: null, discardedAt: null, correctsFilingId: null, parameters: {},
});
const MARCH = filing('f-3', 'month', '2026-03-01', '2026-03-31');

function routes(filings: unknown[], overrides: Record<string, Handler> = {}) {
  return signedInRoutes({ 'POST /api/commands/vat_return.list': () => ok({ filings, nextAfterId: null }), ...overrides });
}

describe('which entries a submitted return locks', () => {
  it('compares the tax point of the lines (the entry date without one) with the period of each submitted return', () => {
    const entry = { entryDate: '2026-04-02', lines: [{ accountId: 'a', amount: 100, currency: 'EUR', tax: { code: 'AT:vat.standard', rateBp: 2000, baseAmount: 100, amount: 20, pointDate: '2026-03-30' } }] };
    expect(locksOf(entry, [MARCH]).map((lock) => lock.filingId)).toEqual(['f-3']);
    expect(locksOf(entry, [filing('f-x', 'month', '2026-03-01', '2026-03-31', 'submitted', 'external')]).map((lock) => lock.origin)).toEqual(['external']);
    // The entry date alone does not decide: this line's tax point is in March.
    expect(locksOf(entry, [filing('f-4', 'month', '2026-04-01', '2026-04-30')])).toEqual([]);
    const withoutPoint = { entryDate: '2026-03-15', lines: [{ accountId: 'a', amount: 100, currency: 'EUR', tax: { code: 'AT:vat.standard', rateBp: 2000, baseAmount: 100, amount: 20 } }] };
    expect(locksOf(withoutPoint, [MARCH])).toHaveLength(1);
    // No tax line, no lock. A return that is only prepared, or was superseded, locks nothing.
    expect(locksOf({ entryDate: '2026-03-15', lines: [{ accountId: 'a', amount: 100, currency: 'EUR' }] }, [MARCH])).toEqual([]);
    expect(locksOf(withoutPoint, [filing('f-5', 'month', '2026-03-01', '2026-03-31', 'superseded'), filing('f-6', 'month', '2026-03-01', '2026-03-31', 'prepared')])).toEqual([]);
  });

  it('names the period as the VAT screens do: a month, or a quarter by its number', () => {
    expect(periodRefOf(MARCH)).toEqual({ kind: 'month', year: 2026, number: 3 });
    expect(periodRefOf(filing('f-q', 'quarter', '2026-07-01', '2026-09-30'))).toEqual({ kind: 'quarter', year: 2026, number: 3 });
  });
});

describe('the lock on the entry page and on the receipt page', () => {
  it('tells on the entry page why it cannot change, and links to the period', async () => {
    mockApi(routes([MARCH]));
    renderApp('/journal/e-1');
    const notice = await screen.findByTestId('entry-lock');
    expect(within(notice).getByText(/Dieser Zeitraum ist seit .* als eingereicht markiert/)).toBeInTheDocument();
    expect(within(notice).getByText(/kann nicht storniert werden/)).toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: /Zum Zeitraum/ })).toHaveAttribute('href', '/vat/month/2026/3');
    expect(screen.getByText('Gesperrt durch eine eingereichte Umsatzsteuervoranmeldung')).toBeInTheDocument();
  });

  it('says that a period filed in another system locks the entry, without a correction to start', async () => {
    mockApi(routes([filing('f-x', 'month', '2026-03-01', '2026-03-31', 'submitted', 'external')]));
    renderApp('/journal/e-1');
    const notice = await screen.findByTestId('entry-lock');
    expect(within(notice).getByText(/in einem anderen System eingereicht/)).toBeInTheDocument();
    expect(notice).not.toHaveTextContent('Korrektur');
    expect(screen.getByText('Gesperrt: in einem anderen System eingereicht')).toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: /Zum Zeitraum/ })).toHaveAttribute('href', '/vat/month/2026/3');
  });

  it('says nothing for an entry no submitted return locks, and works in English', async () => {
    mockApi(routes([]));
    renderApp('/journal/e-1');
    await screen.findByText('Büromaterial März');
    expect(screen.queryByTestId('entry-lock')).not.toBeInTheDocument();
  });

  it('says it in English', async () => {
    mockApi(routes([MARCH]));
    renderApp('/journal/e-1', { locale: 'en' });
    const notice = await screen.findByTestId('entry-lock');
    expect(notice).toHaveTextContent('cannot be reversed');
    expect(within(notice).getByRole('link')).toHaveTextContent('Go to the period');
  });

  it('adds one line to each entry of a booked receipt', async () => {
    const receipt = {
      id: 'r-1', status: 'booked', origin: 'capture', kind: 'invoice', direction: 'expense', supplierName: 'Hofer', supplierVatId: null, documentNumber: '42', issueDate: '2026-03-15', serviceDateFrom: null, serviceDateTo: null, dueDate: null,
      currency: 'EUR', netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000, paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '', createdBy: { type: 'user', id: 'u' }, journalEntryId: 'e-1', fx: null, lines: [], extraction: null, checks: [], warnings: [],
      files: [{ id: 'f-1', originalName: 'rechnung.pdf', mimeType: 'application/pdf', size: 100, source: 'upload', receivedAt: '2026-03-15T08:00:00Z' }],
      entries: [{ id: 'e-1', entryDate: '2026-03-15', description: 'Büromaterial März', status: 'posted', sequenceNo: 1, reversesEntryId: null }],
    };
    mockApi(
      routes([MARCH], {
        'POST /api/commands/receipt.get': () => ok(receipt),
        'POST /api/commands/receipt.list': () => ok({ receipts: [], nextAfterId: null }),
        'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: { net: 0, tax: 0, gross: 0 }, totals: { net: 0, tax: 0, gross: 0 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
      }),
    );
    renderApp('/receipts/r-1');
    const list = await screen.findByTestId('receipt-entries');
    const note = await within(list).findByTestId('entry-lock-note');
    expect(note).toHaveTextContent('gesperrt (Zeitraum');
    expect(within(note).getByRole('link')).toHaveAttribute('href', '/vat/month/2026/3');
  });
});

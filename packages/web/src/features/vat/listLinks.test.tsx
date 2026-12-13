import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PERIOD, mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

const COMPUTED = {
  formKey: 'AT:U30', formVersion: '2026-07', period: { from: '2026-03-01', to: '2026-03-31' }, lines: [], summary: [], problems: [], warnings: [],
  filing: { active: null, differsFromActive: null, differingKeys: [], overlapping: [] },
};

function open(path: string, periods: unknown[]) {
  mockApi(
    signedInRoutes({
      'GET /api/auth/session': () => ok(sessionView({ scopes: ['ledger:read', 'receipts:read', 'invoices:read', 'filings:write'] })),
      'POST /api/commands/tax_profile.list': () => ok({ periods }),
      'POST /api/commands/vat_return.compute': () => ok({ ...COMPUTED, period: path.includes('/quarter/') ? { from: '2026-01-01', to: '2026-03-31' } : COMPUTED.period }),
    }),
  );
  renderApp(path);
}

describe('the lists behind a VAT period (ADR-0053)', () => {
  it('links to the booked receipts and the invoices of the month by their payment date under cash-basis VAT', async () => {
    open('/vat/month/2026/3', [PERIOD]);
    const receipts = await screen.findByRole('link', { name: 'Belege dieses Zeitraums' });
    expect(receipts.getAttribute('href')).toBe('/receipts?status=booked&period=2026-03&date=payment');
    expect(screen.getByRole('link', { name: 'Rechnungen dieses Zeitraums' }).getAttribute('href')).toBe('/invoices?tab=all&period=2026-03&date=payment');
  });

  it('uses the supply date under accrual-basis VAT and a named quarter', async () => {
    open('/vat/quarter/2026/1', [{ ...PERIOD, vatBasis: 'accrual' }]);
    const receipts = await screen.findByRole('link', { name: 'Belege dieses Zeitraums' });
    expect(receipts.getAttribute('href')).toBe('/receipts?status=booked&period=2026-Q1&date=supply');
    expect(screen.getByRole('link', { name: 'Rechnungen dieses Zeitraums' }).getAttribute('href')).toBe('/invoices?tab=all&period=2026-Q1&date=supply');
  });

  it('leaves the second date out when the profile changes inside the period', async () => {
    open('/vat/month/2026/3', [{ ...PERIOD, validTo: '2026-03-16' }, { ...PERIOD, id: 'p-2', validFrom: '2026-03-16', vatBasis: 'accrual' }]);
    const receipts = await screen.findByRole('link', { name: 'Belege dieses Zeitraums' });
    expect(receipts.getAttribute('href')).toBe('/receipts?status=booked&period=2026-03');
    expect(screen.getByRole('link', { name: 'Rechnungen dieses Zeitraums' }).getAttribute('href')).toBe('/invoices?tab=all&period=2026-03');
  });
});

import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, ok, signedInRoutes } from '../../test/mockApi';
import { renderApp } from '../../test/render';

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
});

const state = (jobRunning: boolean) => ({ providerOn: true, provider: 'ollama', model: 'qwen-vision:7b', setting: 'ollama' as const, jobRunning });

const base = {
  id: 'r-1',
  origin: 'capture',
  kind: 'invoice',
  direction: 'expense',
  supplierName: null,
  supplierVatId: null,
  documentNumber: null,
  issueDate: null,
  serviceDateFrom: null,
  serviceDateTo: null,
  dueDate: null,
  currency: null,
  netTotal: null,
  taxTotal: null,
  grossTotal: null,
  paymentHints: {},
  rejectedReason: null,
  reviewedAt: null,
  reviewedBy: null,
  createdAt: '2026-12-02T10:00:00Z',
  createdBy: { type: 'user', id: 'u-1' },
  journalEntryId: null,
  fx: null,
  files: [],
  entries: [],
  checks: [],
};

describe('review page while a model reads the document', () => {
  it('says so, asks again by itself, and fills the form with the proposal when the job is over', async () => {
    let asked = 0;
    const running = { ...base, status: 'inbox', lines: [], extraction: null, extractionState: state(true) };
    const done = {
      ...base,
      status: 'needs_review',
      supplierName: 'Zwirbel GmbH',
      lines: [],
      extraction: { method: 'model', outcome: 'applied', provider: 'ollama', model: 'qwen-vision:7b', modelDigest: null, pipelineVersion: 'p', durationMs: 1, problems: [], fields: [{ name: 'supplierName', confidence: 0.95, level: 'supported', reasons: [], unchanged: true }], createdAt: '2026-12-02T10:01:00Z' },
      extractionState: state(false),
    };
    mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => ok((asked += 1) < 2 ? running : done),
        'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
        'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
        'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      }),
    );
    renderApp('/receipts/r-1');
    expect(await screen.findByText('Das Dokument wird gelesen')).toBeInTheDocument();
    expect(screen.getAllByRole('status').some((node) => node.textContent?.includes('Das Dokument wird gelesen'))).toBe(true);
    await waitFor(() => expect(screen.getByText('Von einem lokalen Modell gelesen')).toBeInTheDocument(), { timeout: 8000 });
    expect(screen.queryByText('Das Dokument wird gelesen')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Lieferant', { exact: true })).toHaveValue('Zwirbel GmbH');
    expect(screen.getByText('Im Dokument gefunden')).toBeInTheDocument();
  }, 15_000);
});

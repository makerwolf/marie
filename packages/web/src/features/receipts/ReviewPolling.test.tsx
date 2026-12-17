import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

  it('keeps the form when the run was not applied because the person had filled in the receipt meanwhile', async () => {
    let asked = 0;
    const running = { ...base, status: 'needs_review', supplierName: 'Von Hand GmbH', lines: [], extraction: null, extractionState: state(true) };
    const done = {
      ...running,
      extraction: { method: 'rules', outcome: 'not_applied', pipelineVersion: 'text-rules-2', durationMs: 1, problems: [], fields: [], createdAt: '2026-12-02T10:01:00Z' },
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
    const field = await screen.findByLabelText('Lieferant', { exact: true });
    field.focus();
    await waitFor(() => expect(screen.getByText('Aus dem Text des PDFs gelesen')).toBeInTheDocument(), { timeout: 8000 });
    // the very same input, not one of a form made again: what was said and where the person was stay
    expect(screen.getByLabelText('Lieferant', { exact: true })).toBe(field);
    expect(field).toHaveFocus();
  }, 15_000);

  it('reads again after a confirmation: not while the form holds unsaved input, then it shows the running state and the new values', async () => {
    const file = { id: 'f-1', sha256: 'x', size: 3, mimeType: 'application/pdf', originalName: 'beleg.pdf', source: 'upload', retainUntil: '2034-01-01', createdAt: '2026-12-02T10:00:00Z' };
    const run = (createdAt: string) => ({ method: 'model', outcome: 'applied', provider: 'ollama', model: 'qwen-vision:7b', modelDigest: null, pipelineVersion: 'p', durationMs: 1, problems: [], fields: [{ name: 'supplierName', confidence: 0.95, level: 'supported', reasons: [], unchanged: true }], createdAt });
    const first = { ...base, status: 'needs_review', supplierName: 'Alt GmbH', files: [file], lines: [], extraction: run('2026-12-02T10:01:00Z'), extractionState: state(false) };
    const running = { ...first, extractionState: state(true) };
    const second = { ...first, supplierName: 'Neu GmbH', extraction: run('2026-12-02T10:09:00Z') };
    let current: unknown = first;
    let polls = 0;
    const api = mockApi(
      signedInRoutes({
        'POST /api/commands/receipt.get': () => {
          if (current === running && (polls += 1) >= 2) current = second;
          return ok(current);
        },
        'POST /api/commands/receipt.extract': () => ok((current = running)),
        'POST /api/commands/receipt.list': () => ok({ receipts: [] }),
        'POST /api/commands/receipt.derive_amounts': () => ok({ lines: [], sums: null, totals: null, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true }),
        'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      }),
    );
    renderApp('/receipts/r-1');
    const field = await screen.findByLabelText('Lieferant', { exact: true });
    expect(screen.getByRole('button', { name: 'Noch einmal lesen lassen' })).toBeEnabled();
    await userEvent.type(field, 'x');
    expect(screen.getByRole('button', { name: 'Noch einmal lesen lassen' })).toBeDisabled();
    expect(screen.getByText('Speichern oder verwerfen Sie zuerst Ihre Änderungen.')).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.type(field, 'Alt GmbH');
    // the input equals the stored value again: nothing is unsaved
    await waitFor(() => expect(screen.getByRole('button', { name: 'Noch einmal lesen lassen' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Noch einmal lesen lassen' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Lesen lassen' }));
    expect(await screen.findByText('Das Dokument wird gelesen')).toBeInTheDocument();
    expect(api.callsTo('POST /api/commands/receipt.extract')[0]?.body).toEqual({ id: 'r-1', replace: true });
    await waitFor(() => expect(screen.getByLabelText('Lieferant', { exact: true })).toHaveValue('Neu GmbH'), { timeout: 8000 });
    expect(screen.queryByText('Das Dokument wird gelesen')).not.toBeInTheDocument();
  }, 15_000);
});

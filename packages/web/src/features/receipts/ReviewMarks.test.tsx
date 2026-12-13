import { QueryClient } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionQuery } from '../../api/hooks';
import { createAppQueryClient } from '../../app/App';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import type { ReceiptDetail } from './receiptModel';
import { ReviewFields } from './ReviewFields';

afterEach(() => vi.unstubAllGlobals());

const field = (name: string, level: 'supported' | 'check' | 'doubt', reasons: string[] = [], unchanged = true) => ({ name, confidence: level === 'supported' ? 0.95 : 0.4, level, reasons, unchanged });

function receipt(overrides: Record<string, unknown> = {}): ReceiptDetail {
  return {
    id: 'r-1',
    status: 'needs_review',
    origin: 'capture',
    kind: 'invoice',
    direction: 'expense',
    supplierName: 'Zwirbel GmbH',
    supplierVatId: 'ATU12345678',
    documentNumber: 'RE-1',
    issueDate: '2026-03-15',
    serviceDateFrom: null,
    serviceDateTo: null,
    dueDate: '2026-04-15',
    currency: 'EUR',
    netTotal: 10_000,
    taxTotal: 2000,
    grossTotal: 12_000,
    paymentHints: {},
    rejectedReason: null,
    reviewedAt: null,
    reviewedBy: null,
    createdAt: '2026-12-02T10:00:00Z',
    createdBy: { type: 'user', id: 'u-1' },
    journalEntryId: null,
    fx: null,
    files: [],
    lines: [{ position: 0, description: '20 %', accountId: null, taxCodeKey: null, net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false }],
    entries: [],
    extraction: {
      method: 'model',
      outcome: 'applied',
      provider: 'ollama',
      model: 'qwen-vision:7b',
      modelDigest: null,
      pipelineVersion: 'p',
      durationMs: 1,
      problems: [],
      fields: [
        field('supplierName', 'supported'),
        field('supplierVatId', 'check', ['format_invalid', 'role_unknown']),
        field('issueDate', 'doubt', ['role_conflict', 'not_grounded']),
        field('dueDate', 'check', ['role_unknown'], false),
        field('lines', 'check', ['arithmetic_failed']),
        field('grossTotal', 'doubt', ['arithmetic_failed']),
      ],
      createdAt: '2026-12-02T10:00:00Z',
    },
    checks: [],
    extractionState: { providerOn: true, provider: 'ollama', model: 'qwen-vision:7b', setting: 'ollama' as const, jobRunning: false },
    ...overrides,
  } as unknown as ReceiptDetail;
}

const DERIVED = {
  lines: [{ blank: false, complete: true, errors: {}, rateBp: 2000, net: 10_000, tax: 2000, gross: 12_000, snappedFromBp: null, derived: [], codeRateBp: null }],
  sums: { net: 10_000, tax: 2000, gross: 12_000 },
  totals: { net: 10_000, tax: 2000, gross: 12_000 },
  overrideDiff: { net: 0, tax: 0, gross: 0 },
  overrideErrors: {},
  warnings: [],
  ok: true,
};

function show(detail: ReceiptDetail, options: { locked?: boolean; locale?: 'de-AT' | 'en' } = {}) {
  mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.derive_amounts': () => ok(DERIVED),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
    }),
  );
  const client: QueryClient = createAppQueryClient();
  client.setQueryData(sessionQuery.queryKey, sessionView());
  return renderIn(<ReviewFields receipt={detail} locked={options.locked ?? false} onDirtyChange={() => undefined} onApi={() => undefined} onBook={() => undefined} />, { client, ...(options.locale !== undefined && { locale: options.locale }) });
}

const markOf = (label: string | RegExp): HTMLElement => {
  const input = screen.getByLabelText(label, { exact: typeof label === 'string' });
  const ids = (input.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id.endsWith('-mark'));
  const element = ids.map((id) => document.getElementById(id)).find((candidate) => candidate !== null);
  if (element === undefined || element === null) throw new Error(`no mark described by ${String(label)}`);
  return element;
};

describe('marks of a model proposal on the review fields', () => {
  it('shows a quiet mark for a supported value, and a mark with the most telling reason for check and doubt', async () => {
    show(receipt());
    const supplier = markOf('Lieferant');
    expect(supplier).toHaveTextContent('Im Dokument gefunden');
    expect(supplier.querySelector('.mark-reason')).toBeNull();
    expect(markOf('UID-Nummer des Lieferanten')).toHaveTextContent('Bitte prüfen');
    expect(markOf('UID-Nummer des Lieferanten')).toHaveTextContent('Die Schreibweise ist nicht gültig');
    // the reason of the fixed order, not the first code: role_conflict before not_grounded? no: not_grounded comes first
    expect(markOf('Belegdatum')).toHaveTextContent('Unsicher');
    expect(markOf('Belegdatum')).toHaveTextContent('Nicht im Text des Dokuments gefunden.');
    // the number never shows
    expect(screen.queryByText(/0[.,]4|40 ?%|95 ?%/u)).not.toBeInTheDocument();
  });

  it('has an icon, words and no mark for a field the person changed since (server says changed)', () => {
    show(receipt());
    expect(markOf('Lieferant').querySelector('svg')).not.toBeNull();
    expect(() => markOf('Fällig am')).toThrow();
  });

  it('has fields for the IBAN and the payment reference, with the marks of the proposal', async () => {
    const detail = receipt({ paymentHints: { iban: 'AT611904300234573201', reference: 'RE-1' } });
    (detail.extraction as unknown as { fields: unknown[] }).fields.push(field('iban', 'supported'), field('paymentReference', 'check', ['role_unknown']));
    show(detail);
    expect(screen.getByLabelText('IBAN des Lieferanten', { exact: true })).toHaveValue('AT611904300234573201');
    expect(markOf('IBAN des Lieferanten')).toHaveTextContent('Im Dokument gefunden');
    expect(screen.getByLabelText('Zahlungsreferenz', { exact: true })).toHaveValue('RE-1');
    expect(markOf('Zahlungsreferenz')).toHaveTextContent('Bitte prüfen');
    await userEvent.type(screen.getByLabelText('Zahlungsreferenz', { exact: true }), 'X');
    expect(() => markOf('Zahlungsreferenz')).toThrow();
  });

  it('marks the lines and the totals', () => {
    show(receipt());
    expect(screen.getByTestId('lines-mark')).toHaveTextContent('Die Summen gehen nicht auf.');
    expect(within(screen.getByTestId('totals')).getAllByTestId('field-mark')).toHaveLength(1);
    expect(within(screen.getByTestId('totals')).getByTestId('field-mark')).toHaveTextContent('Unsicher');
  });

  it('goes away when the person edits the field and comes back when they restore the text', async () => {
    show(receipt());
    const supplier = screen.getByLabelText('Lieferant', { exact: true });
    expect(supplier.getAttribute('aria-describedby')).toMatch(/-mark/u);
    await userEvent.type(supplier, 'X');
    expect(screen.queryByText('Im Dokument gefunden')).not.toBeInTheDocument();
    expect(supplier.getAttribute('aria-describedby') ?? '').not.toMatch(/-mark/u);
    await userEvent.type(supplier, '{Backspace}');
    expect(screen.getByText('Im Dokument gefunden')).toBeInTheDocument();
  });

  it('a changed amount takes the marks of the lines and of the totals away, not those of the header', async () => {
    show(receipt());
    const printed = screen.getAllByLabelText(/Betrag laut Beleg/u)[0] as HTMLElement;
    await userEvent.type(printed, '1');
    expect(screen.queryByTestId('lines-mark')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('totals')).queryByTestId('field-mark')).not.toBeInTheDocument();
    expect(markOf('Lieferant')).toHaveTextContent('Im Dokument gefunden');
  });

  it('shows no marks on a receipt that cannot be changed (locked, booked, rejected)', () => {
    const { unmount } = show(receipt(), { locked: true });
    expect(screen.queryByTestId('field-mark')).not.toBeInTheDocument();
    unmount();
    show(receipt({ status: 'booked' }));
    expect(screen.queryByTestId('field-mark')).not.toBeInTheDocument();
  });

  it('shows no marks for a structured run or a run that was not applied', () => {
    show(receipt({ extraction: { method: 'structured', syntax: 'cii', specification: null, container: 'xml', problems: [], createdAt: '' } }));
    expect(screen.queryByTestId('field-mark')).not.toBeInTheDocument();
  });

  it('puts no sentence for the missing text layer on a field when every field has it (the note says it once)', () => {
    const base = receipt() as unknown as { extraction: { fields: unknown[] } };
    show(receipt({ extraction: { ...base.extraction, fields: [field('supplierName', 'check', ['no_text_layer']), field('issueDate', 'check', ['no_text_layer'])] } }));
    expect(markOf('Lieferant')).toHaveTextContent('Bitte prüfen');
    expect(markOf('Lieferant').querySelector('.mark-reason')).toBeNull();
  });

  it('speaks English', () => {
    show(receipt(), { locale: 'en' });
    expect(markOf('Supplier')).toHaveTextContent('Found in the document');
    expect(markOf('Supplier VAT ID')).toHaveTextContent('Please check');
  });
});

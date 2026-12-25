import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionQuery } from '../../api/hooks';
import { createAppQueryClient } from '../../app/App';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import type { ReceiptDetail } from './receiptModel';
import { ReviewFields } from './ReviewFields';

afterEach(() => vi.unstubAllGlobals());

const base = { accountId: 'a-office', description: '', rateBpSnapshot: null, asset: null, importedAsset: false };
const line = (position: number, net: number, tax: number, taxCodeKey: string | null = 'AT:vat.standard') => ({ ...base, position, net, tax, taxCodeKey });

/** A receipt read by the rules: net 100, tax 20, gross 120, unless a test says otherwise. */
function receipt(overrides: Record<string, unknown> = {}, level: 'supported' | 'check' = 'supported'): ReceiptDetail {
  return {
    id: 'r-1', status: 'needs_review', origin: 'capture', kind: 'invoice', direction: 'expense', supplierName: 'Zwirbel GmbH', supplierVatId: null, documentNumber: 'RE-1',
    issueDate: '2026-03-15', serviceDateFrom: null, serviceDateTo: null, dueDate: null, currency: 'EUR', netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000,
    paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '2026-12-02T10:00:00Z', createdBy: { type: 'user', id: 'u-1' },
    journalEntryId: null, fx: null, files: [], lines: [line(0, 10_000, 2000)], entries: [], checks: [],
    extraction: {
      method: 'rules', outcome: 'applied', provider: null, model: null, modelDigest: null, pipelineVersion: 'p', durationMs: 1, problems: [], createdAt: '2026-12-02T10:00:00Z',
      fields: ['netTotal', 'taxTotal', 'grossTotal'].map((name) => ({ name, confidence: 0.9, level: name === 'grossTotal' ? level : 'supported', reasons: name === 'grossTotal' && level === 'check' ? ['arithmetic_failed'] : [], unchanged: true })),
    },
    extractionState: { providerOn: false, provider: null, model: null, setting: 'off', jobRunning: false },
    ...overrides,
  } as unknown as ReceiptDetail;
}

const code = (key: string, category: string, rateBp: number) => ({ key, direction: 'input', category, rateBp, labels: { 'de-AT': key, en: key }, inputDeductible: rateBp > 0 });

/** The server's part, for lines given as gross amounts or as net amounts: enough arithmetic to follow what is typed. */
function derive(input: { lines: { mode: 'gross' | 'net'; amount: string; rate?: string; tax?: string }[] }) {
  const minor = (text: string) => Math.round(Number(text.replace(/\./g, '').replace(',', '.')) * 100);
  const lines = input.lines.map((given) => {
    if (given.amount.trim() === '') return { blank: true, complete: false, errors: {}, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null };
    const amount = minor(given.amount);
    const rate = given.rate === undefined || given.rate === '' ? null : Number(given.rate.replace(',', '.')) / 100;
    const tax = given.tax !== undefined && given.tax !== '' ? minor(given.tax) : rate === null ? null : given.mode === 'gross' ? amount - Math.round(amount / (1 + rate)) : Math.round(amount * rate);
    if (tax === null) return { blank: false, complete: false, errors: { rate: 'rateOrTax' }, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null };
    const net = given.mode === 'gross' ? amount - tax : amount;
    return { blank: false, complete: true, errors: {}, rateBp: Math.round((tax / net) * 10_000), net, tax, gross: net + tax, snappedFromBp: null, derived: [], codeRateBp: null };
  });
  const done = lines.filter((one) => one.complete);
  const sum = (key: 'net' | 'tax' | 'gross') => done.reduce((total, one) => total + (one[key] ?? 0), 0);
  const sums = done.length === 0 ? null : { net: sum('net'), tax: sum('tax'), gross: sum('gross') };
  return { lines, sums, totals: sums, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: done.length === lines.length };
}

function show(detail: ReceiptDetail, options: { locked?: boolean } = {}) {
  const api = mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.derive_amounts': (call) => ok(derive(call.body as Parameters<typeof derive>[0])),
      'POST /api/commands/tax_code.list': () => ok({ codes: [code('AT:vat.standard', 'taxable', 2000), code('AT:vat.input.none', 'outside_scope', 0)] }),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/receipt.update': () => ok(detail),
    }),
  );
  const client = createAppQueryClient();
  client.setQueryData(sessionQuery.queryKey, sessionView());
  renderIn(<ReviewFields receipt={detail} locked={options.locked ?? false} onDirtyChange={() => undefined} onApi={() => undefined} onBook={() => undefined} />, { client });
  const saved = async () => {
    await userEvent.click(screen.getByTestId('save'));
    await waitFor(() => expect(api.callsTo('POST /api/commands/receipt.update')).toHaveLength(1));
    return api.callsTo('POST /api/commands/receipt.update')[0]?.body as { netTotal: number | null; taxTotal: number | null; grossTotal: number | null; lines: unknown[] };
  };
  return { api, saved };
}

const amount = (index = 0) => screen.getAllByLabelText('Betrag laut Beleg')[index] as HTMLElement;
const text = (id: string) => screen.getByTestId(id).textContent?.replace(/\s/gu, ' ');

describe('the totals area of a receipt', () => {
  it('shows the sums of the lines once, and that they agree with the document', async () => {
    show(receipt());
    expect(await screen.findByTestId('totals-match')).toHaveTextContent('Stimmt mit dem Beleg überein');
    expect([text('total-net'), text('total-tax'), text('total-gross')]).toEqual(['100,00 €', '20,00 €', '120,00 €']);
    expect(screen.queryByTestId('totals-differ')).not.toBeInTheDocument();
  });

  it('says nothing about the document for a receipt typed by hand', async () => {
    show(receipt({ extraction: null }));
    await waitFor(() => expect(text('total-gross')).toBe('120,00 €'));
    expect(screen.queryByTestId('totals-match')).not.toBeInTheDocument();
  });

  it('never calls an uncertain reading a match', async () => {
    show(receipt({}, 'check'));
    expect(await screen.findByTestId('totals-unsure')).toHaveTextContent('Bitte prüfen');
    expect(screen.queryByTestId('totals-match')).not.toBeInTheDocument();
  });

  it('puts the two figures side by side when an amount is missing, and adds the line for it', async () => {
    const user = userEvent.setup();
    const { saved } = show(receipt({ netTotal: 15_000, taxTotal: 3000, grossTotal: 18_000 }));
    const box = await screen.findByTestId('totals-differ');
    expect(box.textContent?.replace(/\s/gu, ' ')).toContain('Es fehlen 60,00 €');
    expect(box.textContent?.replace(/\s/gu, ' ')).toContain('Auf dem Beleg stehen 180,00 €, erfasst sind 120,00 €.');
    expect([text('document-gross'), text('total-gross')]).toEqual(['180,00 €', '120,00 €']);
    await user.click(screen.getByRole('button', { name: /Zeile über 60,00\s€ ergänzen/u }));
    expect(screen.getAllByTestId('amount-line')).toHaveLength(2);
    expect(amount(1)).toHaveValue('60,00');
    await waitFor(() => expect(screen.getAllByRole('combobox', { name: 'Kategorie' })[1]).toHaveFocus());
    expect(await screen.findByTestId('totals-match')).toBeInTheDocument();
    expect(await saved()).toMatchObject({ netTotal: 15_000, taxTotal: 3000, grossTotal: 18_000 });
  });

  it('keeps the document’s totals when a line changes, and saves them', async () => {
    const user = userEvent.setup();
    const { saved } = show(receipt());
    await screen.findByTestId('totals-match');
    await user.clear(amount());
    await user.type(amount(), '96,00');
    expect(await screen.findByTestId('totals-differ')).toBeInTheDocument();
    expect(await saved()).toMatchObject({ netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000 });
  });

  it('lets the totals follow the lines after "Falsch gelesen"', async () => {
    const user = userEvent.setup();
    const { saved } = show(receipt({ grossTotal: 18_000, netTotal: 15_000, taxTotal: 3000 }));
    await user.click(await screen.findByRole('button', { name: /Falsch gelesen: 120,00\s€ stimmt/u }));
    expect(screen.queryByTestId('totals-differ')).not.toBeInTheDocument();
    expect(screen.queryByTestId('totals-match')).not.toBeInTheDocument();
    expect(screen.getByTestId('totals')).toHaveFocus();
    expect(await saved()).toMatchObject({ netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000 });
  });

  it('names the amount of a document without lines, and fills the line for it', async () => {
    const user = userEvent.setup();
    show(receipt({ lines: [] }));
    expect(await screen.findByTestId('totals-empty')).toHaveTextContent(/Auf dem Beleg stehen 120,00\s€\./u);
    await user.click(screen.getByRole('button', { name: /Zeile über 120,00\s€ anlegen/u }));
    expect(screen.getAllByTestId('amount-line')).toHaveLength(1);
    expect(amount()).toHaveValue('120,00');
    expect(await screen.findByTestId('totals-match')).toBeInTheDocument();
  });

  it('keeps the amount of the document when it is saved without any line', async () => {
    const { saved } = show(receipt({ lines: [] }));
    await screen.findByTestId('totals-empty');
    await userEvent.type(screen.getByLabelText('Belegnummer'), '7');
    expect(await saved()).toMatchObject({ netTotal: 10_000, taxTotal: 2000, grossTotal: 12_000, lines: [] });
  });

  it('shows VAT that is not deducted as part of the expense, not as a difference', async () => {
    show(receipt({ lines: [line(0, 12_000, 0, 'AT:vat.input.none')] }));
    expect(await screen.findByText('Die Umsatzsteuer dieses Belegs wird nicht abgezogen.')).toBeInTheDocument();
    expect([text('document-gross'), text('total-tax'), text('total-gross')]).toEqual(['120,00 €', '0,00 €', '120,00 €']);
    expect(text('totals')).toContain('darin 20,00 € Umsatzsteuer');
    expect(screen.getByTestId('totals-match')).toBeInTheDocument();
    expect(screen.queryByTestId('totals-differ')).not.toBeInTheDocument();
  });

  it('names the rest when only a part of the VAT is deducted', async () => {
    show(receipt({ netTotal: 15_000, taxTotal: 3000, grossTotal: 18_000, lines: [line(0, 10_000, 2000), line(1, 6000, 0, 'AT:vat.input.none')] }));
    expect(await screen.findByTestId('totals-rest')).toHaveTextContent(/Auf dem Beleg stehen 30,00\s€ Umsatzsteuer, erfasst sind 20,00\s€\./u);
  });

  it('offers no button when read only', async () => {
    show(receipt({ grossTotal: 18_000 }), { locked: true });
    expect(await screen.findByTestId('totals-differ')).toBeInTheDocument();
    expect(screen.queryByTestId('totals-add-line')).not.toBeInTheDocument();
    expect(screen.queryByTestId('totals-drop')).not.toBeInTheDocument();
  });

  it('does not say that an uncertain reading matches on a read-only receipt either', async () => {
    show(receipt({}, 'check'), { locked: true });
    await waitFor(() => expect(text('total-gross')).toBe('120,00 €'));
    expect(screen.queryByTestId('totals-match')).not.toBeInTheDocument();
    expect(screen.queryByTestId('totals-unsure')).not.toBeInTheDocument();
  });

  it('does not call the credit note of a supplier an expense', async () => {
    show(receipt({ kind: 'credit_note', lines: [line(0, 12_000, 0, 'AT:vat.input.none')] }));
    expect(await screen.findByText('Gebucht wird')).toBeInTheDocument();
    expect(screen.queryByText('Ihre Ausgabe')).not.toBeInTheDocument();
  });
});

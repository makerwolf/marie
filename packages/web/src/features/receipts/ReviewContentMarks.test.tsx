import { QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionQuery } from '../../api/hooks';
import { createAppQueryClient } from '../../app/App';
import { ACCOUNTS, mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import { ExtractionNote } from './ExtractionNote';
import type { ReceiptDetail } from './receiptModel';
import { NoteWithHistory } from './ReviewPage';
import { ReviewFields } from './ReviewFields';

afterEach(() => vi.unstubAllGlobals());

const VEHICLE = '00000000-0000-7000-8000-0000000000a1';
const OFFICE = '00000000-0000-7000-8000-0000000000a2';
const account = (id: string, key: string, name: string, defaultTaxCode: string | null) => ({ ...ACCOUNTS[0]!, id, key, name, defaultTaxCode, defaultPrivateShareBp: null, defaultPrivateShareNote: null });
const CAR = '00000000-0000-7000-8000-0000000000a3';
const CHART = [account(CAR, 'at:ea.car', 'Kfz-Kosten (mit CO2)', 'AT:vat.input.non_deductible'), account(VEHICLE, 'at:ea.vehicle', 'Kfz-Kosten', 'AT:vat.standard'), account(OFFICE, 'at:ea.office', 'Büromaterial', 'AT:vat.standard')];

const CONTENT = 'Aus dem Inhalt des Belegs vorgeschlagen.';
const CATEGORY = 'Aus der Kategorie vorgeschlagen.';
const HISTORY = 'Wie bei früheren Belegen dieses Lieferanten';
const DOCUMENT = 'Auf dem Dokument steht „innergemeinschaftliche Lieferung“.';
const ACQUISITION = 'AT:vat.intra_community_acquisition';

const line = (position: number, description: string, accountId: string | null, taxCodeKey: string | null) => ({ position, description, accountId, taxCodeKey, net: 10_000, tax: 2000, rateBpSnapshot: null, asset: null, importedAsset: false, privateShareBp: 0, privateShareNote: null });
const field = (name: string, extra: Record<string, unknown> = {}) => ({ name, confidence: null, level: 'check', reasons: [], unchanged: true, ...extra });

function receipt(overrides: Record<string, unknown> = {}, lines = [line(1, 'Diesel', VEHICLE, 'AT:vat.standard')]): ReceiptDetail {
  const held = lines.map((entry) => ({ position: entry.position, reason: 'assigned_from_subject' }));
  return {
    id: 'r-1', status: 'needs_review', origin: 'capture', kind: 'invoice', direction: 'expense', supplierName: 'Tankstelle Muster GmbH', supplierVatId: null, documentNumber: null,
    issueDate: '2026-03-15', serviceDateFrom: null, serviceDateTo: null, dueDate: null, currency: 'EUR', netTotal: lines.length * 10_000, taxTotal: lines.length * 2000, grossTotal: lines.length * 12_000,
    paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '2026-12-02T10:00:00Z', createdBy: { type: 'user', id: 'u-1' }, journalEntryId: null, fx: null, series: null, files: [],
    lines, entries: [],
    extraction: {
      method: 'model', outcome: 'applied', provider: 'ollama', model: 'm', modelDigest: null, pipelineVersion: 'p', durationMs: 1, problems: [], createdAt: '2026-12-02T10:00:00Z',
      fields: [field('lineCategories', { held }), field('lineTaxCodes', { held: lines.map((entry) => ({ position: entry.position, reason: 'category_default' })) })],
    },
    checks: [], extractionState: { providerOn: true, provider: 'ollama', model: 'm', setting: 'ollama' as const, jobRunning: false },
    ...overrides,
  } as unknown as ReceiptDetail;
}

const derivedFor = (count: number) => ({
  lines: Array.from({ length: count }, () => ({ blank: false, complete: true, errors: {}, rateBp: 2000, net: 10_000, tax: 2000, gross: 12_000, snappedFromBp: null, derived: [], codeRateBp: null })),
  sums: { net: count * 10_000, tax: count * 2000, gross: count * 12_000 }, totals: { net: count * 10_000, tax: count * 2000, gross: count * 12_000 },
  overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true,
});
const NO_HISTORY = { source: null, supplierReceipts: 0, mixed: false, lines: [] };
const sameCategory = (position: number, accountId: string) => ({ source: 'history', supplierReceipts: 3, mixed: false, lines: [{ position, accountId, taxCodeKey: 'AT:vat.standard' }] });

function show(detail: ReceiptDetail, proposals: unknown = NO_HISTORY, extraRoutes: NonNullable<Parameters<typeof signedInRoutes>[0]> = {}) {
  const api = mockApi(
    signedInRoutes({
      'POST /api/commands/receipt.derive_amounts': () => ok(derivedFor(detail.lines.length)),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/account.list': () => ok({ accounts: CHART }),
      'POST /api/commands/receipt.line_proposals': () => ok(proposals),
      ...extraRoutes,
    }),
  );
  const client: QueryClient = createAppQueryClient();
  client.setQueryData(sessionQuery.queryKey, sessionView());
  const view = renderIn(
    <>
      <NoteWithHistory receipt={detail} state={detail.extractionState} status={detail.status} canWrite />
      <ReviewFields receipt={detail} locked={false} onDirtyChange={() => undefined} onApi={() => undefined} onBook={() => undefined} />
    </>,
    { client, router: true },
  );
  return { api, unmount: view.unmount };
}
const drawn = () => screen.queryAllByTestId('field-mark').length;
/** The row of the label with the mark and the sentence behind its "i". */
const rowOf = (mark: HTMLElement): HTMLElement => mark.closest('.field-head') as HTMLElement;
const counted = () => Number(screen.getByTestId('extraction-look').getAttribute('data-count'));

describe('what the content of the document proposed, on the review fields (ADR-0057 sections 3 and 6)', () => {
  it('marks the category and the tax code of a line, in words, and the note counts exactly these marks', async () => {
    show(receipt());
    await waitFor(() => expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Kfz-Kosten'));
    const marks = screen.getAllByTestId('field-mark');
    expect(marks.map((mark) => rowOf(mark).textContent)).toEqual([expect.stringContaining(CONTENT), expect.stringContaining(CATEGORY)]);
    expect(marks.every((mark) => mark.getAttribute('data-level') === 'check' && mark.querySelector('svg') !== null)).toBe(true);
    // described by the field, so a screen reader hears it with the field
        expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveAccessibleDescription(expect.stringMatching(new RegExp(`Bitte prüfen.*${CONTENT}`, 'u')));
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveAccessibleDescription(expect.stringMatching(new RegExp(`Bitte prüfen.*${CATEGORY}`, 'u')));
    expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument();
    expect(counted()).toBe(2);
    expect(drawn()).toBe(counted());
  });

  it('draws one mark per line and counts each', async () => {
    show(receipt({}, [line(1, 'Diesel', VEHICLE, 'AT:vat.standard'), line(2, 'Papier', OFFICE, 'AT:vat.standard')]));
    await waitFor(() => expect(screen.getAllByLabelText('Kategorie', { exact: true })).toHaveLength(2));
    expect(drawn()).toBe(4);
    expect(counted()).toBe(4);
  });

  it('lets the quiet history mark stand instead when the history proposes the same category, and the note does not count it', async () => {
    show(receipt(), sameCategory(1, VEHICLE));
    await waitFor(() => expect(rowOf(screen.getByTestId('history-mark') as HTMLElement)).toHaveTextContent(HISTORY));
    // the category carries the history mark; the code still comes from the category's default
    const marks = screen.getAllByTestId('field-mark');
    expect(marks.map((mark) => rowOf(mark).textContent)).toEqual([expect.stringContaining(CATEGORY)]);
    expect(screen.getAllByTestId('history-mark')).toHaveLength(1);
    await waitFor(() => expect(counted()).toBe(1));
    expect(drawn()).toBe(counted());
  });

  it('keeps the content mark when the history proposes another category', async () => {
    show(receipt(), sameCategory(1, OFFICE));
    await waitFor(() => expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Kfz-Kosten'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('history-mark')).not.toBeInTheDocument();
    expect(rowOf(screen.getAllByTestId('field-mark')[0] as HTMLElement)).toHaveTextContent(CONTENT);
    expect(counted()).toBe(2);
  });

  it('takes the mark away when the person changes the category, with the mark of its code', async () => {
    show(receipt());
    await waitFor(() => expect(drawn()).toBe(2));
    await userEvent.click(screen.getByLabelText('Kategorie', { exact: true }));
    await userEvent.keyboard('Büro');
    await userEvent.click(await screen.findByRole('option', { name: /Büromaterial/u }));
    await waitFor(() => expect(drawn()).toBe(0));
    expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Büromaterial');
  });

  it('takes only the mark of the code away when the person changes the code', async () => {
    show(receipt());
    await waitFor(() => expect(drawn()).toBe(2));
    await userEvent.selectOptions(screen.getByLabelText('Steuercode', { exact: true }), '');
    await waitFor(() => expect(drawn()).toBe(1));
    expect(rowOf(screen.getByTestId('field-mark') as HTMLElement)).toHaveTextContent(CONTENT);
  });

  it('shows no mark on a receipt that cannot be changed, and none for a run that was not applied', async () => {
    const base = receipt() as unknown as { extraction: object };
    const { unmount } = show(receipt({ status: 'booked' }));
    await screen.findAllByTestId('amount-line');
    expect(screen.queryByTestId('field-mark')).not.toBeInTheDocument();
    unmount();
    show(receipt({ extraction: { ...base.extraction, outcome: 'not_applied' } }));
    await screen.findAllByTestId('amount-line');
    expect(screen.queryByTestId('field-mark')).not.toBeInTheDocument();
  });

  it('says in the note when the categories could not be proposed', async () => {
    const base = receipt() as unknown as { extraction: object };
    show(receipt({ extraction: { ...base.extraction, fields: [], problems: [{ code: 'categories_not_assigned', message: 'x' }] } }, [line(1, 'Diesel', null, null)]));
    expect(within(await screen.findByTestId('extraction-problems')).getByText(/Die Kategorien konnten nicht aus dem Inhalt des Belegs vorgeschlagen werden/u)).toBeInTheDocument();
  });

  it('speaks English', async () => {
    const detail = receipt();
    mockApi(signedInRoutes({
      'POST /api/commands/receipt.derive_amounts': () => ok(derivedFor(1)),
      'POST /api/commands/asset.classes': () => ({ status: 422, body: { error: { reason: 'domain_error', message: 'no assets' } } }),
      'POST /api/commands/account.list': () => ok({ accounts: CHART }),
      'POST /api/commands/receipt.line_proposals': () => ok(NO_HISTORY),
    }));
    const client = createAppQueryClient();
    client.setQueryData(sessionQuery.queryKey, sessionView());
    renderIn(<ReviewFields receipt={detail} locked={false} onDirtyChange={() => undefined} onApi={() => undefined} onBook={() => undefined} />, { client, router: true, locale: 'en' });
    await waitFor(() => expect(drawn()).toBe(2));
    expect(rowOf(screen.getAllByTestId('field-mark')[0] as HTMLElement)).toHaveTextContent('Proposed from what the document says was bought.');
    expect(rowOf(screen.getAllByTestId('field-mark')[1] as HTMLElement)).toHaveTextContent('Proposed from the category.');
  });
});

describe('the tax code follows the category while nobody chose it (ADR-0057 "history before content")', () => {
  const code = (key: string, label: string) => ({ key, direction: 'both', category: 'taxable', rateBp: 2000, inputDeductible: true, validFrom: '2026-01-01', validUntil: null, labels: { 'de-AT': label, en: label } });
  const codes = { 'POST /api/commands/tax_code.list': () => ok({ codes: [code('AT:vat.standard', '20 % Normalsteuersatz'), code('AT:vat.input.non_deductible', '20 % ohne Vorsteuerabzug')] }) };
  const choose = async (name: RegExp, typed: string) => {
    await userEvent.click(screen.getByLabelText('Kategorie', { exact: true }));
    await userEvent.keyboard(typed);
    await userEvent.click(await screen.findByRole('option', { name }));
  };

  it('replaces the proposed default of the old category by the default of the new one', async () => {
    show(receipt(), NO_HISTORY, codes);
    await waitFor(() => expect(drawn()).toBe(2));
    await choose(/Kfz-Kosten \(mit CO2\)/u, 'CO2');
    await waitFor(() => expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('AT:vat.input.non_deductible'));
  });

  it('clears the proposed code when the new category has no default that fits, and never touches a code the person chose', async () => {
    show(receipt(), NO_HISTORY, codes);
    await waitFor(() => expect(drawn()).toBe(2));
    await choose(/Büromaterial/u, 'Büro');
    // the default of the office category is the standard code: replaced by itself
    await waitFor(() => expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('AT:vat.standard'));
    // the person chooses a code, then another category: the chosen code stays
    await userEvent.selectOptions(screen.getByLabelText('Steuercode', { exact: true }), 'AT:vat.input.non_deductible');
    await choose(/^Kfz-Kosten$/u, 'Kfz-Kosten');
    await waitFor(() => expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Kfz-Kosten'));
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue('AT:vat.input.non_deductible');
  });
});

describe('a code from a note on the document (ADR-0057 "A tax note on the document")', () => {
  /** A line without tax and without category, as the run leaves it, with the code the note gave. */
  const noted = (extra: Record<string, unknown> = {}) => {
    const base = receipt({}, [{ ...line(1, 'Kabelset', null, ACQUISITION), tax: 0 }]) as unknown as { extraction: { fields: unknown[] } };
    return receipt({ taxTotal: 0, grossTotal: 10_000, ...extra, extraction: { ...base.extraction, fields: [field('lineTaxCodes', { reasons: ['from_document_note'], held: [{ position: 1, reason: 'from_document_note' }] })] } }, [{ ...line(1, 'Kabelset', null, ACQUISITION), tax: 0 }]);
  };

  it('marks the code without any category, in words, and the note counts it', async () => {
    show(noted());
    await waitFor(() => expect(drawn()).toBe(1));
    expect(rowOf(screen.getByTestId('field-mark') as HTMLElement)).toHaveTextContent(DOCUMENT);
    expect(screen.getByTestId('field-mark').getAttribute('data-source')).toBe('document');
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveAccessibleDescription(expect.stringContaining(DOCUMENT));
    expect(counted()).toBe(1);
  });

  it('keeps the code and its mark when the person chooses a category, and drops the mark when the code changes', async () => {
    show(noted());
    await waitFor(() => expect(drawn()).toBe(1));
    await userEvent.click(screen.getByLabelText('Kategorie', { exact: true }));
    await userEvent.keyboard('Büro');
    await userEvent.click(await screen.findByRole('option', { name: /Büromaterial/u }));
    await waitFor(() => expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Büromaterial'));
    // the category's default (20 %) does not replace the code that stands
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue(ACQUISITION);
    expect(drawn()).toBe(1);
    await userEvent.selectOptions(screen.getByLabelText('Steuercode', { exact: true }), 'AT:vat.standard');
    await waitFor(() => expect(drawn()).toBe(0));
  });

  it('does not let the supplier history replace the code', async () => {
    show(noted(), sameCategory(1, VEHICLE));
    await waitFor(() => expect(drawn()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByLabelText('Steuercode', { exact: true })).toHaveValue(ACQUISITION);
    // the history fills the empty category only; the code that stands is not replaced, and its mark stays
    expect(screen.getByLabelText('Kategorie', { exact: true })).toHaveValue('Kfz-Kosten');
    expect(screen.getAllByTestId('field-mark').map((mark) => rowOf(mark).textContent)).toEqual([expect.stringContaining(DOCUMENT)]);
  });
});

// keeps the import used: the note alone, without history, counts per line too
describe('the note on its own', () => {
  it('counts the marks of a run for a receipt nobody has edited', () => {
    const detail = receipt({}, [line(1, 'Diesel', VEHICLE, 'AT:vat.standard'), line(2, 'Papier', OFFICE, 'AT:vat.standard')]);
    renderIn(<ExtractionNote extraction={detail.extraction} state={detail.extractionState} receiptId={detail.id} status={detail.status} />, { client: createAppQueryClient() });
    expect(counted()).toBe(4);
  });
});

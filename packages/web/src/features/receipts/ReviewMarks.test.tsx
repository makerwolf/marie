import { QueryClient } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionQuery } from '../../api/hooks';
import { createAppQueryClient } from '../../app/App';
import { mockApi, ok, sessionView, signedInRoutes } from '../../test/mockApi';
import { renderIn } from '../../test/render';
import type { ReceiptDetail } from './receiptModel';
import { fieldsToLookAt, type ModelRun } from './extractionModel';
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

/** The explanation behind the "i" of a field: part of the description of the control whether it is open or not. */
const infoOf = (label: string | RegExp): HTMLElement | null => {
  const input = screen.getByLabelText(label, { exact: typeof label === 'string' });
  const id = (input.getAttribute('aria-describedby') ?? '').split(' ').find((entry) => entry.endsWith('-info'));
  return id === undefined ? null : document.getElementById(id);
};

describe('marks of a model proposal on the review fields', () => {
  it('shows a quiet mark for a supported value, and a mark with the most telling reason for check and doubt', async () => {
    show(receipt());
    const supplier = markOf('Lieferant');
    expect(supplier).toHaveTextContent('Im Dokument gefunden');
    expect(infoOf('Lieferant')).toBeNull();
    expect(markOf('UID-Nummer des Lieferanten')).toHaveTextContent('Bitte prüfen');
    expect(infoOf('UID-Nummer des Lieferanten')).toHaveTextContent('Die Schreibweise ist nicht gültig');
    // the reason of the fixed order, not the first code: role_conflict before not_grounded? no: not_grounded comes first
    expect(markOf('Belegdatum')).toHaveTextContent('Unsicher');
    expect(infoOf('Belegdatum')).toHaveTextContent('Nicht im Text des Dokuments gefunden.');
    // the number never shows
    expect(screen.queryByText(/0[.,]4|40 ?%|95 ?%/u)).not.toBeInTheDocument();
  });

  it('keeps the reason and the help of a field behind an "i": opened by a click or a key, closed by Escape, named in the description all the time', async () => {
    const detail = receipt();
    (detail.extraction as unknown as { fields: unknown[] }).fields.push(field('currency', 'check', ['role_unknown']));
    show(detail);
    const currency = screen.getByLabelText('Währung', { exact: true });
    expect(currency).toHaveAccessibleDescription(/Bitte prüfen.*keine passende Bezeichnung.*als Kürzel/u);
    const button = screen.getByRole('button', { name: 'Erklärung zu: Währung' });
    const text = infoOf('Währung') as HTMLElement;
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(text).toHaveClass('visually-hidden');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(text).not.toHaveClass('visually-hidden');
    await userEvent.keyboard('{Escape}');
    expect(text).toHaveClass('visually-hidden');
    expect(button).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(text).not.toHaveClass('visually-hidden');
    await userEvent.tab();
    expect(text).toHaveClass('visually-hidden');
    // a field with nothing to explain has no button
    expect(screen.queryByRole('button', { name: 'Erklärung zu: Lieferant' })).not.toBeInTheDocument();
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
    expect(screen.getByTestId('lines-mark')).toHaveTextContent('Bitte prüfen');
    expect(document.getElementById('amounts-info')).toHaveTextContent('Die Summen gehen nicht auf. Eine Zeile je Steuersatz.');
    expect(document.getElementById('amounts-lines-mark')).toBe(screen.getByTestId('lines-mark'));
    // the mark of a total stands on the total the document states, not on the sums of the lines
    expect(within(screen.getByTestId('totals')).queryByTestId('field-mark')).not.toBeInTheDocument();
    const stated = screen.getByTestId('stated-totals');
    expect(within(stated).getAllByTestId('field-mark')).toHaveLength(1);
    expect(within(screen.getByTestId('stated-gross')).getByTestId('field-mark')).toHaveTextContent('Unsicher');
    expect(screen.getByTestId('stated-gross-value')).toHaveAccessibleDescription(/Unsicher.*Die Summen gehen nicht auf/u);
    expect(screen.queryByTestId('stated-net')).not.toBeInTheDocument(); // the run proposed no net total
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

  it('a changed amount takes the mark of the lines away, not those of the stated totals or of the header', async () => {
    show(receipt());
    const printed = screen.getAllByLabelText(/Betrag laut Beleg/u)[0] as HTMLElement;
    await userEvent.type(printed, '1');
    expect(screen.queryByTestId('lines-mark')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('stated-gross')).getByTestId('field-mark')).toHaveTextContent('Unsicher');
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
    expect(infoOf('Lieferant')).toBeNull();
  });

  describe('the totals the document states (ADR-0057 section 1)', () => {
    /** The first real run: a photo, net and gross, no tax and no breakdown, no line. */
    const realRun = (extra: Record<string, unknown> = {}) =>
      receipt({
        lines: [],
        netTotal: 10_000,
        taxTotal: null,
        grossTotal: 12_000,
        serviceDateFrom: '2026-03-01',
        serviceDateTo: '2026-03-31',
        extraction: {
          ...(receipt() as unknown as { extraction: object }).extraction,
          problems: [{ code: 'lines_no_breakdown', message: 'x' }],
          fields: ['kind', 'supplierName', 'documentNumber', 'currency', 'issueDate', 'servicePeriod', 'netTotal', 'grossTotal'].map((name) => field(name, 'check', ['no_text_layer'])),
        },
        ...extra,
      });

    it('shows the read amounts, with their marks, when there is no line', () => {
      show(realRun());
      const stated = screen.getByTestId('stated-totals');
      expect(within(stated).getByRole('heading', { name: 'Laut Dokument' })).toBeInTheDocument();
      expect(screen.getByTestId('stated-net-value')).toHaveTextContent('100,00');
      expect(screen.getByTestId('stated-gross-value')).toHaveTextContent('120,00');
      expect(screen.queryByTestId('stated-tax')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('stated-net')).getByTestId('field-mark')).toHaveTextContent('Bitte prüfen');
      expect(screen.getByTestId('stated-net-value').getAttribute('aria-describedby')).toMatch(/-net-mark/u);
      expect(within(stated).getByText(/noch keine Zeile/u)).toBeInTheDocument();
    });

    it('draws as many marks as the note counts, the service period once', () => {
      const detail = realRun();
      show(detail);
      const drawn = screen.getAllByTestId('field-mark').length;
      const look = fieldsToLookAt((detail as unknown as { extraction: ModelRun }).extraction);
      expect(look).toBe(8);
      // the service period stands on two inputs and has the same mark on both
      expect(drawn - 1).toBe(look);
    });

    it('says in one sentence where the lines add up to something else, with the server check', () => {
      const detail = receipt({
        lines: [{ position: 0, description: '20 %', accountId: null, taxCodeKey: null, net: 9_000, tax: 1800, rateBpSnapshot: null, asset: null, importedAsset: false }],
        checks: [{ code: 'gross_total_differs', severity: 'warning', message: 'x' }],
      });
      show(detail);
      expect(screen.getByTestId('stated-gross-differs')).toHaveTextContent('Die gedruckte Bruttosumme weicht von den Zeilen ab.');
      // said once: not again among the hints of the block
      expect(screen.getAllByText('Die gedruckte Bruttosumme weicht von den Zeilen ab.')).toHaveLength(1);
    });

    it('shows the totals of a structured e-invoice only where they differ from the lines', () => {
      const structured = { method: 'structured', syntax: 'cii', specification: null, container: 'xml', problems: [], createdAt: '' };
      const { unmount } = show(receipt({ extraction: structured }));
      expect(screen.queryByTestId('stated-totals')).not.toBeInTheDocument();
      unmount();
      show(receipt({ extraction: structured, lines: [], checks: [] }));
      expect(screen.getByTestId('stated-gross-value')).toHaveTextContent('120,00');
      expect(screen.queryByTestId('field-mark')).not.toBeInTheDocument();
    });

    it('shows nothing for a receipt nobody read', () => {
      show(receipt({ extraction: null }));
      expect(screen.queryByTestId('stated-totals')).not.toBeInTheDocument();
    });

    it('speaks English', () => {
      show(realRun(), { locale: 'en' });
      expect(screen.getByRole('heading', { name: 'According to the document' })).toBeInTheDocument();
    });
  });

  it('speaks English', () => {
    show(receipt(), { locale: 'en' });
    expect(markOf('Supplier')).toHaveTextContent('Found in the document');
    expect(markOf('Supplier VAT ID')).toHaveTextContent('Please check');
  });
});

describe('marks of a proposal of the rules over the text of a PDF (ADR-0060)', () => {
  const rulesReceipt = (fields: unknown[]) =>
    receipt({
      extraction: { method: 'rules', outcome: 'applied', pipelineVersion: 'text-rules-2', durationMs: 8, problems: [], fields, createdAt: '2026-12-17T10:00:00Z' },
      extractionState: { providerOn: false, provider: null, model: null, setting: 'undecided' as const, jobRunning: false },
    });

  it('says where a supplier name comes from: the books, not the document, quiet when by VAT id, to look at when by search', () => {
    show(rulesReceipt([field('supplierName', 'supported', ['name_by_vat_id'])]));
    expect(markOf('Lieferant')).toHaveTextContent('Aus Ihren Kontakten oder Belegen');
    expect(infoOf('Lieferant')).toHaveTextContent('Er stammt aus Ihren Kontakten oder früheren Belegen mit dieser UID.');
    expect(markOf('Lieferant')).not.toHaveTextContent('Im Dokument gefunden');
  });

  it('asks for a look at a name found by search, and at a date beside a general label', () => {
    show(rulesReceipt([field('supplierName', 'check', ['name_by_search']), field('issueDate', 'check', ['label_generic'])]));
    expect(markOf('Lieferant')).toHaveTextContent('Bitte prüfen');
    expect(infoOf('Lieferant')).toHaveTextContent('passt zu genau einem Ihrer Kontakte');
    expect(infoOf('Belegdatum')).toHaveTextContent('nicht „Rechnungsdatum“');
  });

  it('counts the fields of a rules run like those of a model run', () => {
    const detail = rulesReceipt([field('supplierName', 'check', ['name_by_search']), field('documentNumber', 'supported')]);
    expect(fieldsToLookAt(detail.extraction as unknown as ModelRun)).toBe(1);
  });

  it('speaks English', () => {
    show(rulesReceipt([field('supplierName', 'supported', ['name_by_vat_id'])]), { locale: 'en' });
    expect(markOf('Supplier')).toHaveTextContent('From your contacts or receipts');
  });
});

describe('marks of a model run next to the rules (ADR-0060 slice 3)', () => {
  const jointReceipt = (fields: unknown[]) =>
    receipt({
      extraction: { method: 'model', outcome: 'applied', provider: 'ollama', model: 'qwen-vision:7b', modelDigest: null, pipelineVersion: 'p+text-rules-2-joint-1', durationMs: 1, problems: [], fields, createdAt: '2026-12-17T10:00:00Z' },
    });

  it('says what differs first, before every other reason, and the field is never quiet', () => {
    show(jointReceipt([field('documentNumber', 'check', ['not_grounded', 'readers_differ']), field('supplierName', 'check', ['name_by_vat_id', 'readers_differ'])]));
    expect(markOf('Belegnummer')).toHaveTextContent('Bitte prüfen');
    expect(infoOf('Belegnummer')).toHaveTextContent('MARIE und das Modell haben hier Verschiedenes gelesen');
    expect(infoOf('Belegnummer')).not.toHaveTextContent('Nicht im Text des Dokuments gefunden.');
    // a name from the books that the model contradicts says the difference, not only where it comes from
    expect(infoOf('Lieferant')).toHaveTextContent('Das Modell hat einen anderen Namen gelesen. Eingetragen ist der Name aus Ihren Kontakten oder früheren Belegen mit dieser UID.');
    expect(markOf('Lieferant')).toHaveTextContent('Bitte prüfen');
  });

  it('does not claim that a kind the readers differ on comes from the text', () => {
    show(jointReceipt([field('kind', 'check', ['kind_keyword', 'readers_differ'])]));
    expect(infoOf('Art des Belegs')).toHaveTextContent('MARIE und das Modell haben die Art des Belegs verschieden gelesen.');
    expect(infoOf('Art des Belegs')).not.toHaveTextContent('Eingetragen ist');
  });

  it('keeps a quiet name from the books quiet and with its sentence, and needs no sentence for agree or read by rules', () => {
    show(jointReceipt([field('supplierName', 'supported', ['name_by_vat_id']), field('documentNumber', 'supported', ['grounded', 'readers_agree']), field('issueDate', 'supported', ['grounded', 'read_by_rules'])]));
    expect(infoOf('Lieferant')).toHaveTextContent('Er stammt aus Ihren Kontakten oder früheren Belegen mit dieser UID.');
    expect(infoOf('Lieferant')).not.toHaveTextContent('Verschiedenes');
    expect(markOf('Belegnummer')).toHaveTextContent('Im Dokument gefunden');
    expect(infoOf('Belegnummer')).toBeNull();
    expect(infoOf('Belegdatum')).toBeNull();
  });

  it('counts a field where the readers differ as one to look at, and speaks English', () => {
    const detail = jointReceipt([field('documentNumber', 'check', ['readers_differ']), field('issueDate', 'supported', ['readers_agree'])]);
    expect(fieldsToLookAt(detail.extraction as unknown as ModelRun)).toBe(1);
    show(detail, { locale: 'en' });
    expect(infoOf('Document number')).toHaveTextContent('MARIE and the model read different things here');
  });
});

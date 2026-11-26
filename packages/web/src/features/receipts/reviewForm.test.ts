import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/errors';
import { checksByField, fieldOfValidationError, formFromReceipt, referenceDate, toDeriveInput, toUpdateInput, type Derived } from './reviewForm';
import type { ReceiptDetail } from './receiptModel';

const format = { amount: (minor: number) => (minor / 100).toFixed(2).replace('.', ','), percentBp: (bp: number) => String(bp / 100) };

const RECEIPT = {
  id: 'r-1', status: 'needs_review', origin: 'capture', kind: 'invoice', supplierName: 'Hofer', supplierVatId: null, documentNumber: '42',
  issueDate: '2026-03-15', serviceDateFrom: null, serviceDateTo: '2026-03-10', dueDate: null, currency: 'EUR', netTotal: 1500, taxTotal: 250, grossTotal: 1750,
  paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '', createdBy: { type: 'user', id: 'u' }, journalEntryId: null, files: [],
  lines: [
    { position: 1, description: 'Papier', accountId: 'a-1', taxCodeKey: 'AT:vat.standard', net: 1000, tax: 200, rateBpSnapshot: null },
    { position: 2, description: 'Kaffee', accountId: 'a-2', taxCodeKey: 'AT:vat.reduced_10', net: 500, tax: 50, rateBpSnapshot: null },
  ],
  entries: [], checks: [],
} as unknown as ReceiptDetail;

const derived = (overrides: Partial<Derived> = {}): Derived => ({
  lines: [
    { blank: false, complete: true, errors: {}, rateBp: 2000, net: 1000, tax: 200, gross: 1200, snappedFromBp: null, derived: ['net', 'rate'], codeRateBp: 2000 },
    { blank: false, complete: true, errors: {}, rateBp: 1000, net: 500, tax: 50, gross: 550, snappedFromBp: null, derived: ['net', 'rate'], codeRateBp: 1000 },
  ],
  sums: { net: 1500, tax: 250, gross: 1750 }, totals: { net: 1500, tax: 250, gross: 1750 }, overrideDiff: { net: 0, tax: 0, gross: 0 }, overrideErrors: {}, warnings: [], ok: true,
  ...overrides,
});

describe('the review form', () => {
  it('shows a stored receipt as gross amounts with the tax typed: exactly what was stored', () => {
    const form = formFromReceipt(RECEIPT, format);
    expect(form.header).toMatchObject({ supplierName: 'Hofer', issueDate: '15.03.2026', serviceTo: '10.03.2026', serviceFrom: '', dueDate: '' });
    expect(form.lines.map((line) => [line.amount, line.mode, line.tax, line.taxTyped, line.rateTyped])).toEqual([
      ['12,00', 'gross', '2,00', true, false],
      ['5,50', 'gross', '0,50', true, false],
    ]);
    expect(form.override.open).toBe(false);
  });

  it('keeps a printed total that differs from the lines as the override', () => {
    const form = formFromReceipt({ ...RECEIPT, grossTotal: 1760 } as ReceiptDetail, format);
    expect(form.override).toEqual({ open: true, net: '', tax: '', gross: '17,60' });
  });

  it('a receipt without lines starts with one empty line', () => {
    expect(formFromReceipt({ ...RECEIPT, lines: [] } as unknown as ReceiptDetail, format).lines).toHaveLength(1);
  });

  it('the date that selects the tax codes: service end, else issue date, else today', () => {
    const header = formFromReceipt(RECEIPT, format).header;
    expect(referenceDate(header, '2026-11-26')).toBe('2026-03-10');
    expect(referenceDate({ ...header, serviceTo: '' }, '2026-11-26')).toBe('2026-03-15');
    expect(referenceDate({ ...header, serviceTo: '', issueDate: '' }, '2026-11-26')).toBe('2026-11-26');
    expect(referenceDate({ ...header, serviceTo: 'x', issueDate: '' }, '2026-11-26')).toBe('2026-11-26');
  });

  it('the derive input carries the texts as typed, the code per line, and the override only when something is in it', () => {
    const form = formFromReceipt(RECEIPT, format);
    const input = toDeriveInput(form, '2026-03-10');
    expect(input.on).toBe('2026-03-10');
    expect(input.lines[0]).toEqual({ amount: '12,00', mode: 'gross', rate: '', rateTyped: false, tax: '2,00', taxTyped: true, taxCodeKey: 'AT:vat.standard' });
    expect(input.override).toBeUndefined();
    expect(toDeriveInput({ ...form, override: { open: true, net: '', tax: '', gross: '17,60' } }, '2026-03-10').override).toEqual({ net: '', tax: '', gross: '17,60' });
  });

  it('builds the update from the server’s numbers, not from anything it calculated itself', () => {
    const form = formFromReceipt(RECEIPT, format);
    const built = toUpdateInput('r-1', form, derived(), { currency: 'EUR', accountName: () => undefined });
    expect('input' in built && built.input).toMatchObject({
      id: 'r-1', supplierName: 'Hofer', issueDate: '2026-03-15', serviceDateTo: '2026-03-10', serviceDateFrom: null, dueDate: null, currency: 'EUR',
      netTotal: 1500, taxTotal: 250, grossTotal: 1750,
      lines: [
        { description: 'Papier', accountId: 'a-1', taxCodeKey: 'AT:vat.standard', net: 1000, tax: 200 },
        { description: 'Kaffee', accountId: 'a-2', taxCodeKey: 'AT:vat.reduced_10', net: 500, tax: 50 },
      ],
    });
  });

  it('a line without a description gets its category’s name; empty header texts become null', () => {
    const form = formFromReceipt({ ...RECEIPT, supplierName: null, lines: [{ ...RECEIPT.lines[0], description: '' }] } as unknown as ReceiptDetail, format);
    const built = toUpdateInput('r-1', form, derived({ lines: [derived().lines[0] as Derived['lines'][number]], sums: { net: 1000, tax: 200, gross: 1200 }, totals: { net: 1000, tax: 200, gross: 1200 } }), { currency: 'EUR', accountName: (id) => (id === 'a-1' ? 'Büromaterial' : undefined) });
    expect('input' in built && built.input.lines?.[0]?.description).toBe('Büromaterial');
    expect('input' in built && built.input.supplierName).toBeNull();
  });

  it('what stops saving is named by field: a date that cannot be read, a line the server cannot calculate', () => {
    const form = formFromReceipt(RECEIPT, format);
    const bad = { ...form, header: { ...form.header, issueDate: '31.2.2026' } };
    const failing = derived({ lines: [{ ...derived().lines[0], complete: false, net: null, errors: { amount: 'ambiguousAmount' } } as Derived['lines'][number], derived().lines[1] as Derived['lines'][number]] });
    const built = toUpdateInput('r-1', bad, failing, { currency: 'EUR', accountName: () => undefined });
    expect(built).toEqual({ problems: { issueDate: 'date.error.impossible', 'line.0.amount': 'ambiguousAmount' } });
  });

  it('removing every line sends an empty list and no totals', () => {
    const form = { ...formFromReceipt(RECEIPT, format), lines: [] };
    const built = toUpdateInput('r-1', form, derived({ lines: [], sums: null, totals: null, ok: false }), { currency: 'EUR', accountName: () => undefined });
    expect('input' in built && built.input).toMatchObject({ lines: [], netTotal: null, grossTotal: null });
  });
});

describe('errors by field', () => {
  const error = (message: string) => new ApiError(400, { reason: 'invalid_input', message });

  it('maps a rejected input to the field its message names', () => {
    expect(fieldOfValidationError(error('issueDate: Invalid ISO date'))).toMatchObject({ field: 'issueDate' });
    expect(fieldOfValidationError(error('lines.1.accountId: Invalid UUID'))).toMatchObject({ field: 'line.1.account' });
    expect(fieldOfValidationError(error('lines.0.net: Invalid input: expected int'))).toMatchObject({ field: 'line.0.amount' });
    expect(fieldOfValidationError(error('serviceDateTo: nope'))).toMatchObject({ field: 'serviceTo' });
  });

  it('a message that names no field of the screen stays a message; only invalid_input is mapped', () => {
    expect(fieldOfValidationError(error('something else'))).toBeUndefined();
    expect(fieldOfValidationError(new ApiError(422, { reason: 'domain_error', message: 'issueDate: x' }))).toBeUndefined();
  });

  it('attaches the server’s checks to the fields they are about', () => {
    const grouped = checksByField([
      { code: 'missing_issue_date', severity: 'error', message: 'x' },
      { code: 'line_missing_account', severity: 'error', message: 'x', line: 2 },
      { code: 'line_zero_net', severity: 'error', message: 'x', line: 1 },
      { code: 'gross_total_differs', severity: 'warning', message: 'x' },
      { code: 'something_new', severity: 'warning', message: 'x' },
    ]);
    expect(Object.keys(grouped).sort()).toEqual(['amounts', 'general', 'issueDate', 'line.0.amount', 'line.1.account']);
  });
});

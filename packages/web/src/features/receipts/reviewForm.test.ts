import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/errors';
import { checksByField, descriptionAfterCategory, fieldOfValidationError, formFromReceipt, privateShareFieldOf, referenceDate, toDeriveInput, toUpdateInput, emptyLine, type Derived } from './reviewForm';
import type { ReceiptDetail } from './receiptModel';

const format = { amount: (minor: number) => (minor / 100).toFixed(2).replace('.', ','), percentBp: (bp: number) => String(bp / 100) };

const RECEIPT = {
  id: 'r-1', status: 'needs_review', origin: 'capture', kind: 'invoice', direction: 'expense', supplierName: 'Hofer', supplierVatId: null, documentNumber: '42',
  issueDate: '2026-03-15', serviceDateFrom: null, serviceDateTo: '2026-03-10', dueDate: null, currency: 'EUR', netTotal: 1500, taxTotal: 250, grossTotal: 1750,
  paymentHints: {}, rejectedReason: null, reviewedAt: null, reviewedBy: null, createdAt: '', createdBy: { type: 'user', id: 'u' }, journalEntryId: null, files: [],
  lines: [
    { position: 1, description: 'Papier', accountId: 'a-1', taxCodeKey: 'AT:vat.standard', net: 1000, tax: 200, rateBpSnapshot: null, asset: null, importedAsset: false },
    { position: 2, description: 'Kaffee', accountId: 'a-2', taxCodeKey: 'AT:vat.reduced_10', net: 500, tax: 50, rateBpSnapshot: null, asset: null },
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
    expect(form.lines.every((line) => line.taxStored === true)).toBe(true);
    expect(form.document).toBeNull();
  });

  it('keeps a printed total that differs from the lines as the document’s', () => {
    const form = formFromReceipt({ ...RECEIPT, grossTotal: 1760 } as ReceiptDetail, format);
    expect(form.document).toEqual({ net: null, tax: null, gross: 1760 });
  });

  it('knows what a run read and the receipt still holds, also where it equals the lines', () => {
    const extraction = { method: 'rules', outcome: 'applied', fields: [{ name: 'grossTotal', unchanged: true }, { name: 'netTotal', unchanged: false }] };
    expect(formFromReceipt({ ...RECEIPT, extraction } as unknown as ReceiptDetail, format).document).toEqual({ net: null, tax: null, gross: 1750 });
    expect(formFromReceipt({ ...RECEIPT, extraction: { method: 'structured' } } as unknown as ReceiptDetail, format).document).toEqual({ net: 1500, tax: 250, gross: 1750 });
  });

  it('saves the document’s totals over the line sums, the sums where nothing is known, and keeps them without lines', () => {
    const options = { currency: 'EUR', accountName: () => undefined };
    const stored = formFromReceipt({ ...RECEIPT, grossTotal: 1760 } as ReceiptDetail, format);
    const built = toUpdateInput('r-1', stored, derived(), options);
    expect('input' in built && built.input).toMatchObject({ netTotal: 1500, taxTotal: 250, grossTotal: 1760 });
    const dropped = toUpdateInput('r-1', { ...stored, document: null }, derived(), options);
    expect('input' in dropped && dropped.input).toMatchObject({ netTotal: 1500, taxTotal: 250, grossTotal: 1750 });
    const blank = toUpdateInput('r-1', { ...stored, lines: [emptyLine()] }, derived({ lines: [{ blank: true, complete: false, errors: {}, rateBp: null, net: null, tax: null, gross: null, snappedFromBp: null, derived: [], codeRateBp: null }], sums: null, totals: null }), options);
    expect('input' in blank && blank.input).toMatchObject({ netTotal: null, taxTotal: null, grossTotal: 1760, lines: [] });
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

  it('the derive input carries the texts as typed, the code per line, and no printed totals', () => {
    const form = formFromReceipt(RECEIPT, format);
    const input = toDeriveInput(form, '2026-03-10', 'EUR');
    expect(input.on).toBe('2026-03-10');
    expect(input.currency).toBe('EUR');
    expect(input.lines[0]).toEqual({ amount: '12,00', mode: 'gross', rate: '', rateTyped: false, tax: '2,00', taxTyped: true, taxCodeKey: 'AT:vat.standard' });
    expect(input.override).toBeUndefined();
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

  it('sends the payment hints only when the IBAN or the reference changed, and keeps the rest of them', () => {
    const stored = { iban: 'AT611904300234573201', reference: 'RE-1', alreadyPaid: true, note: 'n' };
    const receipt = { ...RECEIPT, paymentHints: stored } as unknown as ReceiptDetail;
    const form = formFromReceipt(receipt, format);
    expect(form.header).toMatchObject({ iban: 'AT611904300234573201', paymentReference: 'RE-1' });
    const options = { currency: 'EUR', accountName: () => undefined, paymentHints: stored };
    const same = toUpdateInput('r-1', form, derived(), options);
    expect('input' in same && same.input).not.toHaveProperty('paymentHints');
    const changed = toUpdateInput('r-1', { ...form, header: { ...form.header, iban: ' DE89370400440532013000 ', paymentReference: '' } }, derived(), options);
    expect('input' in changed && changed.input.paymentHints).toEqual({ alreadyPaid: true, note: 'n', iban: 'DE89370400440532013000' });
  });

  it('the hint for the receipt recognition: read from the receipt, sent trimmed, empty clears it', () => {
    const options = { currency: 'EUR', accountName: () => undefined };
    const form = formFromReceipt({ ...RECEIPT, extractionHint: 'Tankrechnung' } as unknown as ReceiptDetail, format);
    expect(form.header.extractionHint).toBe('Tankrechnung');
    const same = toUpdateInput('r-1', form, derived(), options);
    expect('input' in same && same.input.extractionHint).toBe('Tankrechnung');
    const changed = toUpdateInput('r-1', { ...form, header: { ...form.header, extractionHint: '  Hosting ' } }, derived(), options);
    expect('input' in changed && changed.input.extractionHint).toBe('Hosting');
    const cleared = toUpdateInput('r-1', { ...form, header: { ...form.header, extractionHint: '  ' } }, derived(), options);
    expect('input' in cleared && cleared.input.extractionHint).toBeNull();
    expect(formFromReceipt({ ...RECEIPT } as unknown as ReceiptDetail, format).header.extractionHint).toBe('');
  });

  it('the tax stated in the base currency: read and sent only when the form offers it, empty clears it, a text that is no amount stops saving', () => {
    const form = formFromReceipt({ ...RECEIPT, statedTaxBase: 1600 } as unknown as ReceiptDetail, format);
    expect(form.header.statedTax).toBe('16,00');
    const options = { currency: 'USD', accountName: () => undefined };
    const without = toUpdateInput('r-1', form, derived(), options);
    expect('input' in without && without.input).not.toHaveProperty('statedTaxBase');
    const sent = toUpdateInput('r-1', form, derived(), { ...options, offersStatedTax: true });
    expect('input' in sent && sent.input.statedTaxBase).toBe(1600);
    const cleared = toUpdateInput('r-1', { ...form, header: { ...form.header, statedTax: '  ' } }, derived(), { ...options, offersStatedTax: true });
    expect('input' in cleared && cleared.input.statedTaxBase).toBeNull();
    const bad = toUpdateInput('r-1', { ...form, header: { ...form.header, statedTax: 'zwanzig' } }, derived(), { ...options, offersStatedTax: true });
    expect(bad).toEqual({ problems: { statedTax: 'amounts.error.invalidAmount' } });
    const ambiguous = toUpdateInput('r-1', { ...form, header: { ...form.header, statedTax: '1.234' } }, derived(), { ...options, offersStatedTax: true });
    expect(ambiguous).toEqual({ problems: { statedTax: 'amounts.error.ambiguousAmount' } });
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

  it('attaches the checks of an income receipt to the category and the tax code of their line', () => {
    const grouped = checksByField([
      { code: 'line_account_not_income', severity: 'error', message: 'x', line: 1 },
      { code: 'line_tax_code_not_output', severity: 'error', message: 'x', line: 2 },
    ]);
    expect(Object.keys(grouped).sort()).toEqual(['line.0.account', 'line.1.taxCode']);
  });

  describe('the private share of a line', () => {
    const withShare = (privateShareBp: number, privateShareNote: string | null) => ({ ...RECEIPT, lines: [{ ...RECEIPT.lines[0], privateShareBp, privateShareNote }] }) as unknown as ReceiptDetail;
    const answer = derived({ lines: [derived().lines[0] as Derived['lines'][number]], sums: { net: 1000, tax: 200, gross: 1200 }, totals: { net: 1000, tax: 200, gross: 1200 } });
    const options = { currency: 'EUR', accountName: () => undefined };

    it('is read from the stored line as a percentage and a note, and sent back in basis points', () => {
      const form = formFromReceipt(withShare(1250, 'geschätzt'), format);
      expect(form.lines[0]?.privateShare).toEqual({ percent: '12.5', note: 'geschätzt' });
      const built = toUpdateInput('r-1', form, answer, options);
      expect('input' in built && built.input.lines?.[0]).toMatchObject({ privateShareBp: 1250, privateShareNote: 'geschätzt' });
    });

    it('is off for a line with no share and sends 0 and no note', () => {
      const form = formFromReceipt(RECEIPT, format);
      expect(form.lines[0]?.privateShare).toBeNull();
      const built = toUpdateInput('r-1', form, derived(), options);
      expect('input' in built && built.input.lines?.map((line) => [line.privateShareBp, line.privateShareNote])).toEqual([[0, null], [0, null]]);
    });

    it('stops saving, at the field, with an empty, unreadable or out-of-range percentage', () => {
      const base = formFromReceipt(RECEIPT, format);
      const of = (percent: string) => toUpdateInput('r-1', { ...base, lines: [{ ...base.lines[0]!, privateShare: { percent, note: '' } }] }, answer, options);
      expect((of('') as { problems: Record<string, string> }).problems).toEqual({ 'line.0.privateShare': 'privateShare.error.empty' });
      expect((of('abc') as { problems: Record<string, string> }).problems).toEqual({ 'line.0.privateShare': 'privateShare.error.invalid' });
      expect((of('0') as { problems: Record<string, string> }).problems).toEqual({ 'line.0.privateShare': 'privateShare.error.range' });
      expect((of('100,5') as { problems: Record<string, string> }).problems).toEqual({ 'line.0.privateShare': 'privateShare.error.range' });
      expect('input' in of('100')).toBe(true);
    });

    it('attaches the checks of the share to the field of their line', () => {
      const grouped = checksByField([
        { code: 'private_share_on_asset', severity: 'error', message: 'x', line: 2 },
        { code: 'private_share_on_income', severity: 'error', message: 'x', line: 1 },
      ]);
      expect(Object.keys(grouped).sort()).toEqual(['line.0.privateShare', 'line.1.privateShare']);
    });

    it('finds the field of a refusal by the line named in the message', () => {
      expect(privateShareFieldOf(new ApiError(409, { reason: 'domain_error', code: 'private_share_not_supported_for_tax_code', message: 'Line 2: a private share on tax code x is not supported' }))).toBe('line.1.privateShare');
      expect(privateShareFieldOf(new ApiError(409, { reason: 'domain_error', code: 'period_closed', message: 'Line 2: closed' }))).toBeUndefined();
    });
  });

  describe('the asset choice of a line', () => {
    const withAsset = (asset: unknown) => ({ ...RECEIPT, lines: [{ ...RECEIPT.lines[0], accountId: null, asset }] }) as unknown as ReceiptDetail;
    const STORED = { designation: 'Kamera Z8', assetClass: 'AT:asset.camera', inServiceDate: '2026-03-20', usefulLifeYears: 5, supplierAddress: 'Hauptstraße 1, 1010 Wien' };
    const answer = derived({ lines: [derived().lines[0] as Derived['lines'][number]], sums: { net: 1000, tax: 200, gross: 1200 }, totals: { net: 1000, tax: 200, gross: 1200 } });
    const options = { currency: 'EUR', accountName: () => undefined, assetClasses: [{ key: 'AT:asset.camera', minLifeYears: null }, { key: 'AT:asset.passenger_car', minLifeYears: 8 }] };

    it('is read from the stored line and sent back as it was', () => {
      const form = formFromReceipt(withAsset(STORED), format);
      expect(form.lines[0]?.asset).toEqual({ designation: 'Kamera Z8', assetClass: 'AT:asset.camera', inServiceDate: '20.03.2026', life: '5', supplierAddress: 'Hauptstraße 1, 1010 Wien' });
      const built = toUpdateInput('r-1', form, answer, options);
      expect('input' in built && built.input.lines?.[0]).toMatchObject({ accountId: null, asset: STORED });
    });

    it('is null on a line that is an expense, and the address is null when empty', () => {
      const plain = toUpdateInput('r-1', formFromReceipt(RECEIPT, format), derived(), options);
      expect('input' in plain && plain.input.lines?.map((line) => line.asset)).toEqual([null, null]);
      const form = formFromReceipt(withAsset({ ...STORED, supplierAddress: null }), format);
      const built = toUpdateInput('r-1', form, answer, options);
      expect('input' in built && built.input.lines?.[0]?.asset).toMatchObject({ supplierAddress: null });
    });

    it('stops saving, by field, without a class, a date or a life, and below the minimum of the class', () => {
      const base = formFromReceipt(withAsset(STORED), format);
      const blank = { ...base, lines: [{ ...base.lines[0]!, asset: { designation: 'X', assetClass: null, inServiceDate: '', life: '0', supplierAddress: '' } }] };
      const built = toUpdateInput('r-1', blank, answer, options);
      expect('problems' in built && built.problems).toEqual({ 'line.0.asset.assetClass': 'asset.error.class', 'line.0.asset.inServiceDate': 'asset.error.date', 'line.0.asset.life': 'asset.error.life' });
      const car = { ...base, lines: [{ ...base.lines[0]!, asset: { designation: 'X', assetClass: 'AT:asset.passenger_car', inServiceDate: '01.03.2026', life: '6', supplierAddress: '' } }] };
      const refused = toUpdateInput('r-1', car, answer, options);
      expect('problems' in refused && refused.problems).toEqual({ 'line.0.asset.life': 'asset.error.lifeTooShort' });
    });

    it('takes the designation from the line when it was left empty', () => {
      const base = formFromReceipt(withAsset(STORED), format);
      const empty = { ...base, lines: [{ ...base.lines[0]!, asset: { ...base.lines[0]!.asset!, designation: ' ' } }] };
      const built = toUpdateInput('r-1', empty, answer, options);
      expect('input' in built && built.input.lines?.[0]?.asset).toMatchObject({ designation: 'Papier' });
    });

    it('names the field of a refusal of the server', () => {
      expect(fieldOfValidationError(error('lines.0.asset.usefulLifeYears: Too small'))).toMatchObject({ field: 'line.0.asset.life' });
      expect(fieldOfValidationError(error('lines.1.asset.inServiceDate: Invalid ISO date'))).toMatchObject({ field: 'line.1.asset.inServiceDate' });
    });
  });
});

describe('descriptionAfterCategory', () => {
  it('clears a description that is the name of the category before, and keeps any other text', () => {
    expect(descriptionAfterCategory('Büromaterial', 'Büromaterial')).toBe('');
    expect(descriptionAfterCategory(' Büromaterial ', 'Büromaterial')).toBe('');
    expect(descriptionAfterCategory('Diesel', 'Kfz-Kosten')).toBe('Diesel');
    expect(descriptionAfterCategory('Büromaterial', 'Bewirtung')).toBe('Büromaterial');
    expect(descriptionAfterCategory('', 'Büromaterial')).toBe('');
  });
  it('keeps the text when there was no category before', () => {
    expect(descriptionAfterCategory('Büromaterial', null)).toBe('Büromaterial');
    expect(descriptionAfterCategory('Diesel', undefined)).toBe('Diesel');
  });
});

describe('the field of a refusal of a line description', () => {
  it('is the description field of that line', () => {
    const error = new ApiError(422, { reason: 'invalid_input', message: 'lines.1.description: Too big' } as never);
    expect(fieldOfValidationError(error)).toEqual({ field: 'line.1.description', message: 'lines.1.description: Too big' });
  });
});
